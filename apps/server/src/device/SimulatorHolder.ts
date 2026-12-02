import * as NodeNet from "node:net";

import { DeviceBootError, DeviceId, type DeviceHostId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type { DeviceOperations, DeviceHostReady, HeldBoot, HeldBoots } from "./DeviceHost.ts";
import { SIMULATOR_HOLDER_SOURCE } from "./simulatorHolderSource.ts";

// Timed power-off must never run `simctl shutdown <udid>`: by the time an idle timer fires, the
// UDID may name a newer boot that someone else started. Releasing a holder ends only its own boot.

const BUILD_TIMEOUT_MS = 120_000;
const HOLD_TIMEOUT_MS = 150_000;
const CONTROL_TIMEOUT_MS = 2_000;
const UDID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;
const TOKEN = /^[0-9a-f]{64}$/;

const HolderRecord = Schema.Struct({
  udid: Schema.String,
  pid: Schema.Int,
  port: Schema.Int,
  token: Schema.String,
});
const decodeRecord = Schema.decodeUnknownOption(Schema.fromJsonString(HolderRecord));
// Keys the compiled binary to its source, so an edited holder rebuilds.
const sourceVersion = () => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < SIMULATOR_HOLDER_SOURCE.length; index++) {
    hash = Math.imul(hash ^ SIMULATOR_HOLDER_SOURCE.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};

const HoldResult = Schema.Struct({ event: Schema.String, detail: Schema.optional(Schema.String) });
const decodeHoldResult = Schema.decodeUnknownOption(Schema.fromJsonString(HoldResult));

export interface SimulatorHolders extends HeldBoots {
  /**
   * Boots a shut-down simulator bound to a new holder. "unsupported" when this host cannot hold
   * boots and "refused" when the simulator is not shut down; the caller boots it the usual way.
   */
  readonly boot: (
    udid: string,
  ) => Effect.Effect<"held" | "unsupported" | "refused", DeviceBootError>;
}

/** Sends one line to a holder's loopback control port; null without a reply. */
export type HolderControl = (port: number, line: string) => Effect.Effect<string | null>;

const tcpControl: HolderControl = (port, line) =>
  Effect.callback<string | null>((resume) => {
    let settled = false;
    let reply = "";
    const socket = NodeNet.createConnection({ host: "127.0.0.1", port });
    const settle = (value: string | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resume(Effect.succeed(value));
    };
    socket.setTimeout(CONTROL_TIMEOUT_MS, () => settle(null));
    socket.on("connect", () => socket.write(`${line}\n`));
    socket.on("data", (chunk) => {
      reply += chunk.toString("utf8");
      const end = reply.indexOf("\n");
      if (end !== -1) settle(reply.slice(0, end));
      else if (reply.length > 64) settle(null);
    });
    socket.on("error", () => settle(null));
    socket.on("close", () => settle(reply.trim() || null));
    return Effect.sync(() => socket.destroy());
  });

const processAlive = (pid: number) =>
  Effect.sync(() => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  });

export const makeSimulatorHolders = Effect.fn("SimulatorHolder.make")(function* (options: {
  readonly hostId: DeviceHostId;
  /** Where the compiled holder is cached, keyed by its source. */
  readonly toolsDir: string;
  /** Where holders record their UDID, PID and control port; outlives server restarts. */
  readonly recordDir: string;
  readonly run: DeviceHostReady["run"];
  readonly control?: HolderControl;
  readonly isAlive?: (pid: number) => Effect.Effect<boolean>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const control = options.control ?? tcpControl;
  const isAlive = options.isAlive ?? processAlive;
  const buildLock = yield* Semaphore.make(1);
  let executable: Option.Option<string | null> = Option.none();

  const build = Effect.gen(function* () {
    const dir = path.join(options.toolsDir, "sim-holder", sourceVersion());
    const binary = path.join(dir, "sim-holder");
    if (!(yield* fs.exists(binary).pipe(Effect.orElseSucceed(() => false)))) {
      yield* fs.makeDirectory(dir, { recursive: true });
      const source = path.join(dir, "sim-holder.m");
      const partial = `${binary}.${process.pid}.tmp`;
      yield* fs.writeFileString(source, SIMULATOR_HOLDER_SOURCE);
      const compiled = yield* options.run(
        "xcrun",
        ["clang", "-fobjc-arc", "-O2", "-framework", "Foundation", source, "-o", partial],
        { timeoutMs: BUILD_TIMEOUT_MS },
      );
      if (compiled.code !== 0) {
        yield* Effect.logWarning("Simulator holder did not build; idle simulators stay booted", {
          stderr: compiled.stderr.slice(0, 2_000),
        });
        return null;
      }
      yield* fs.rename(partial, binary);
    }
    const probe = yield* options.run(binary, ["probe"]);
    if (probe.code !== 0) {
      yield* Effect.logInfo(
        "This Xcode has no non-persistent simulator boot; idle simulators stay booted",
      );
      return null;
    }
    return binary;
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Simulator holder unavailable; idle simulators stay booted", {
        cause,
      }).pipe(Effect.as(null)),
    ),
  );

  // Probed once per server process; an Xcode change takes effect on restart.
  const ensureExecutable = buildLock.withPermit(
    Effect.suspend(() =>
      Option.isSome(executable)
        ? Effect.succeed(executable.value)
        : build.pipe(Effect.tap((result) => Effect.sync(() => (executable = Option.some(result))))),
    ),
  );

  const readRecord = (file: string, udid: string) =>
    fs.readFileString(file).pipe(
      Effect.map((raw) =>
        decodeRecord(raw).pipe(
          Option.filter(
            (record) =>
              record.udid === udid &&
              TOKEN.test(record.token) &&
              record.pid > 1 &&
              record.port > 0 &&
              record.port <= 65_535,
          ),
        ),
      ),
      Effect.orElseSucceed(() => Option.none<typeof HolderRecord.Type>()),
    );

  const boot: SimulatorHolders["boot"] = Effect.fn("SimulatorHolder.boot")(function* (udid) {
    if (!UDID.test(udid)) return "unsupported" as const;
    const binary = yield* ensureExecutable;
    if (binary === null) return "unsupported" as const;
    yield* fs
      .makeDirectory(options.recordDir, { recursive: true, mode: 0o700 })
      .pipe(Effect.ignore);
    const result = yield* options.run(binary, ["hold", udid, options.recordDir], {
      timeoutMs: HOLD_TIMEOUT_MS,
    });
    const outcome = decodeHoldResult(result.stdout.trim().split("\n").at(-1) ?? "");
    const event = Option.isSome(outcome) ? outcome.value.event : undefined;
    if (event === "booted") return "held" as const;
    if (event === "refused") return "refused" as const;
    if (event === "unsupported") return "unsupported" as const;
    const detail = Option.isSome(outcome) ? outcome.value.detail : result.stderr.trim();
    return yield* new DeviceBootError({
      hostId: options.hostId,
      deviceId: DeviceId.make(udid),
      reason: result.code === 124 ? "timeout" : "launch_failed",
      ...(detail ? { diagnostics: detail.slice(0, 2_000) } : {}),
      cause: result,
    });
  });

  const held: SimulatorHolders["held"] = Effect.gen(function* () {
    const entries = yield* fs
      .readDirectory(options.recordDir)
      .pipe(Effect.orElseSucceed(() => [] as Array<string>));
    const reachable = yield* Effect.forEach(
      entries,
      (entry) =>
        Effect.gen(function* () {
          if (!entry.endsWith(".json")) return;
          const [udid, nonce, extra] = entry.slice(0, -".json".length).split(".");
          if (
            !udid ||
            !UDID.test(udid) ||
            extra !== undefined ||
            (nonce !== undefined && !UDID.test(nonce))
          )
            return;
          const file = path.join(options.recordDir, entry);
          const record = yield* readRecord(file, udid);
          if (Option.isNone(record)) return;
          const { pid, port, token: secret } = record.value;
          const reply = yield* control(port, `${secret} ping`);
          if (reply === `ok ${udid}`) {
            return {
              deviceId: udid,
              bootId: secret,
              release: control(port, `${secret} release`).pipe(
                Effect.map((response) => response === "releasing"),
              ),
            } satisfies HeldBoot;
          }
          // A crashed holder leaves its record; its boot already ended with it.
          if (!(yield* isAlive(pid))) yield* fs.remove(file, { force: true }).pipe(Effect.ignore);
        }),
      { concurrency: 4 },
    );
    return reachable.filter((holder) => holder !== undefined);
  }).pipe(Effect.withSpan("SimulatorHolder.held"));

  return { boot, held } satisfies SimulatorHolders;
});

/**
 * Boots local iOS simulators through a holder when this Xcode supports it, so idle power-off can
 * end exactly that boot. Other devices, and every fallback, boot through the hub as before.
 */
export const withHeldSimulatorBoots = (
  operations: DeviceOperations,
  holders: Pick<SimulatorHolders, "boot">,
): DeviceOperations => ({
  ...operations,
  boot: (device, context) =>
    device.platform !== "ios" || device.physical
      ? operations.boot(device, context)
      : holders
          .boot(device.id)
          .pipe(
            Effect.flatMap((outcome) =>
              outcome === "held"
                ? operations.attach(device).pipe(Effect.as(device.id))
                : operations.boot(device, context),
            ),
          ),
});
