import { describe, expect, it } from "@effect/vitest";
import { DeviceId, LOCAL_DEVICE_HOST_ID } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { DeviceOperations, HostDevice } from "./DeviceHost.ts";
import { makeSimulatorHolders, withHeldSimulatorBoots } from "./SimulatorHolder.ts";

const UDID = "B5222AD0-A7F2-44D9-9510-0508C666323A";
const NONCE = "A8FCBDA8-97EE-4B40-99E6-8EE6E40DF1B8";
const SECRET = "a".repeat(64);

const holderFixture = Effect.fn("holderFixture")(function* (behavior: {
  readonly compiles?: boolean;
  readonly probe?: number;
  readonly hold?: string;
  readonly replies?: Record<string, string | null>;
  readonly alive?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const commands: Array<ReadonlyArray<string>> = [];
  const sent: Array<{ port: number; line: string }> = [];
  const holders = yield* makeSimulatorHolders({
    hostId: LOCAL_DEVICE_HOST_ID,
    toolsDir: path.join(root, "tools"),
    recordDir: path.join(root, "records"),
    run: (command, args) =>
      Effect.gen(function* () {
        commands.push([command, ...args]);
        if (command === "xcrun") {
          if (behavior.compiles === false) return { code: 1, stdout: "", stderr: "no clang" };
          yield* fs.writeFileString(args.at(-1)!, "binary").pipe(Effect.orDie);
          return { code: 0, stdout: "", stderr: "" };
        }
        if (args[0] === "probe") return { code: behavior.probe ?? 0, stdout: "", stderr: "" };
        return { code: 0, stdout: `${behavior.hold ?? ""}\n`, stderr: "" };
      }),
    control: (port, line) =>
      Effect.sync(() => {
        sent.push({ port, line });
        return behavior.replies?.[line] ?? null;
      }),
    isAlive: () => Effect.succeed(behavior.alive ?? false),
  });
  const recordPath = (udid: string, nonce?: string) =>
    path.join(root, "records", `${nonce ? `${udid}.${nonce}` : udid}.json`);
  const writeRecord = (udid: string, port: number, token = SECRET, nonce?: string) =>
    fs
      .makeDirectory(path.join(root, "records"), { recursive: true })
      .pipe(
        Effect.andThen(
          fs.writeFileString(
            recordPath(udid, nonce),
            JSON.stringify({ udid, pid: 4242, port, token }),
          ),
        ),
      );
  const recordExists = (udid: string, nonce?: string) => fs.exists(recordPath(udid, nonce));
  return { holders, commands, sent, writeRecord, recordExists };
});

const simulator: HostDevice = {
  id: DeviceId.make(UDID),
  name: "iPhone",
  platform: "ios",
  version: "26",
  booted: false,
  physical: false,
};

const fakeOperations = () => {
  const calls: string[] = [];
  const operations = {
    list: Effect.die("unused"),
    boot: (device) => Effect.sync(() => (calls.push(`hub boot ${device.id}`), device.id)),
    attach: (device) => Effect.sync(() => void calls.push(`attach ${device.id}`)),
    shutdown: (device) => Effect.sync(() => void calls.push(`shutdown ${device.id}`)),
    screenshot: () => Effect.die("unused"),
  } satisfies DeviceOperations;
  return { operations, calls };
};

const usedSimctlShutdown = (commands: Array<ReadonlyArray<string>>) =>
  commands.some((command) => command.includes("simctl") || command.includes("shutdown"));

describe("SimulatorHolder", () => {
  it.effect("falls back to the hub boot when the holder does not build", () =>
    Effect.gen(function* () {
      const { holders, commands } = yield* holderFixture({ compiles: false });
      const { operations, calls } = fakeOperations();
      const devices = withHeldSimulatorBoots(operations, holders);
      expect(yield* devices.boot(simulator)).toBe(UDID);
      expect(yield* devices.boot(simulator)).toBe(UDID);
      expect(calls).toEqual([`hub boot ${UDID}`, `hub boot ${UDID}`]);
      // The failed probe is remembered rather than rebuilt for every boot.
      expect(commands.filter(([command]) => command === "xcrun")).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("falls back to the hub boot when this Xcode lacks non-persistent boots", () =>
    Effect.gen(function* () {
      const { holders, commands } = yield* holderFixture({ probe: 1 });
      const { operations, calls } = fakeOperations();
      yield* withHeldSimulatorBoots(operations, holders).boot(simulator);
      expect(calls).toEqual([`hub boot ${UDID}`]);
      expect(commands.some((command) => command[1] === "hold")).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("boots shut-down simulators through a holder and attaches the stream", () =>
    Effect.gen(function* () {
      const { holders, commands } = yield* holderFixture({
        hold: JSON.stringify({ event: "booted", detail: UDID }),
      });
      const { operations, calls } = fakeOperations();
      const devices = withHeldSimulatorBoots(operations, holders);
      expect(yield* devices.boot(simulator)).toBe(UDID);
      expect(calls).toEqual([`attach ${UDID}`]);
      expect(commands.find((command) => command[1] === "hold")?.slice(1, 3)).toEqual([
        "hold",
        UDID,
      ]);
      // Android and physical devices never get a holder.
      yield* devices.boot({ ...simulator, physical: true });
      yield* devices.boot({ ...simulator, platform: "android" });
      expect(commands.filter((command) => command[1] === "hold")).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("leaves a simulator that is already booted to the hub", () =>
    Effect.gen(function* () {
      const { holders } = yield* holderFixture({
        hold: JSON.stringify({ event: "refused", detail: "Simulator is not shut down" }),
      });
      const { operations, calls } = fakeOperations();
      yield* withHeldSimulatorBoots(operations, holders).boot(simulator);
      expect(calls).toEqual([`hub boot ${UDID}`]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a holder boot failure with its diagnostics", () =>
    Effect.gen(function* () {
      const { holders } = yield* holderFixture({
        hold: JSON.stringify({ event: "boot-failed", detail: "Unable to boot device" }),
      });
      const error = yield* holders.boot(UDID).pipe(Effect.flip);
      expect(error).toMatchObject({
        reason: "launch_failed",
        diagnostics: "Unable to boot device",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("lists and releases only holders that answer, without any UDID shutdown", () =>
    Effect.gen(function* () {
      const { holders, sent, commands, writeRecord, recordExists } = yield* holderFixture({
        replies: { [`${SECRET} ping`]: `ok ${UDID}`, [`${SECRET} release`]: "releasing" },
      });
      yield* writeRecord(UDID, 50_001, SECRET, NONCE);
      const held = yield* holders.held;
      expect(held.map(({ deviceId }) => deviceId)).toEqual([UDID]);
      expect(yield* held[0]!.release).toBe(true);
      expect(sent.at(-1)).toEqual({ port: 50_001, line: `${SECRET} release` });
      expect(yield* recordExists(UDID, NONCE)).toBe(true);
      expect(usedSimctlShutdown(commands)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("drops a crashed holder's record and keeps one whose holder is alive but silent", () =>
    Effect.gen(function* () {
      const crashed = yield* holderFixture({ alive: false });
      yield* crashed.writeRecord(UDID, 50_002);
      expect(yield* crashed.holders.held).toEqual([]);
      expect(yield* crashed.recordExists(UDID)).toBe(false);

      const silent = yield* holderFixture({ alive: true });
      yield* silent.writeRecord(UDID, 50_003);
      expect(yield* silent.holders.held).toEqual([]);
      expect(yield* silent.recordExists(UDID)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("does not release a replacement for a holder observed earlier", () =>
    Effect.gen(function* () {
      const { holders, sent, writeRecord } = yield* holderFixture({
        replies: { [`${SECRET} ping`]: `ok ${UDID}`, [`${SECRET} release`]: "releasing" },
      });
      yield* writeRecord(UDID, 50_001);
      const [held] = yield* holders.held;
      yield* writeRecord(UDID, 50_002, "b".repeat(64));
      yield* held!.release;
      expect(sent.at(-1)).toEqual({ port: 50_001, line: `${SECRET} release` });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
