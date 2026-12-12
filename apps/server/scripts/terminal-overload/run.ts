#!/usr/bin/env node

// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer takes a native server factory.
import * as NodeHttp from "node:http";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The separate load client reports timings over Node IPC.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePerfHooks from "node:perf_hooks";
import * as NodeURL from "node:url";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  TerminalAttachStreamEvent,
  TerminalObserveInput,
  type TerminalEvent,
  WS_METHODS,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { HttpRouter, HttpServer } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import * as ProcessRunner from "../../src/processRunner.ts";
import {
  subscribers,
  type ClientEvent,
  type Command as ClientCommand,
  type Subscriber,
} from "./client.ts";

const MiB = 1024 * 1024;
const baselineRef = process.env["T3_TERMINAL_BASELINE_REF"] ?? null;
if (baselineRef !== null) await import("./baseline.ts");
const [TerminalManager, NodePtyAdapter, { terminalOutputStream, withOutputWindow }] =
  await Promise.all([
    import("../../src/terminal/Manager.ts"),
    import("../../src/terminal/NodePtyAdapter.ts"),
    import("../../src/terminal/OutputProtocol.ts"),
  ]);
const { performance } = NodePerfHooks;
const SESSION = { terminalId: "default" };
const tag = WS_METHODS.terminalObserve;
const group = RpcGroup.make(
  Rpc.make(tag, {
    payload: TerminalObserveInput,
    success: TerminalAttachStreamEvent,
    stream: true,
  }),
);
const processBytes = (event: TerminalEvent | TerminalAttachStreamEvent) =>
  event.type === "output"
    ? Buffer.byteLength(event.data)
    : "snapshot" in event
      ? Buffer.byteLength(event.snapshot.history)
      : 0;

function traceSubscriber() {
  let queued = 0;
  let queuedPeak = 0;
  let inFlightPeak = 0;
  let resets = 0;
  const sent: number[] = [];
  return {
    offer: (event: TerminalAttachStreamEvent) => {
      queued += processBytes(event);
      queuedPeak = Math.max(queuedPeak, queued);
    },
    discard: () => {
      if (queued > 0) resets++;
      queued = 0;
    },
    send: (events: ReadonlyArray<unknown>) => {
      const size = events.reduce<number>(
        (total, event) => total + processBytes(event as TerminalAttachStreamEvent),
        0,
      );
      queued = Math.max(0, queued - size);
      sent.push(size);
      inFlightPeak = Math.max(
        inFlightPeak,
        sent.reduce((total, bytes) => total + bytes, 0),
      );
    },
    ack: () => sent.shift(),
    close: () => {
      sent.length = 0;
    },
    read: () => ({
      queued,
      queuedPeak,
      inFlight: sent.reduce((total, bytes) => total + bytes, 0),
      inFlightPeak,
      resets,
    }),
  };
}

function percentile(values: readonly number[], fraction: number) {
  return [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * fraction) - 1)];
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export const run = Effect.fn("terminalOverload.run")(function* (
  rate: number,
  seconds: number,
  stallMs: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-terminal-overload-" });
  const ptyAdapter = yield* PtyAdapter.PtyAdapter;
  let pending = 0;
  let pendingPeak = 0;
  let seen = 0;
  let published = 0;
  let gate: Promise<void> | undefined;
  let releasedAt: number | undefined;
  let drainMs: number | undefined;
  const children = new Set<PtyAdapter.PtyProcess>();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const child of children) child.kill("SIGKILL");
    }),
  );
  const manager = yield* TerminalManager.makeWithOptions({
    logsDir: tempDir,
    shellResolver: () => "/bin/bash",
    env: { HOME: tempDir, PATH: "/usr/bin:/bin", PS1: "", TERM: "xterm-256color" },
    subprocessInspector: () =>
      Effect.succeed({
        hasRunningSubprocess: false,
        childCommand: null,
        processIds: [],
      }),
    ptyAdapter: {
      spawn: (input) =>
        ptyAdapter.spawn(input).pipe(
          Effect.map((child) => {
            children.add(child);
            child.onExit(() => children.delete(child));
            return {
              pid: child.pid,
              write: child.write.bind(child),
              resize: child.resize.bind(child),
              kill: child.kill.bind(child),
              onExit: child.onExit.bind(child),
              onData: (listener) =>
                child.onData((data) => {
                  if (input.env.T3CODE_THREAD_ID === "primary") {
                    const size = Buffer.byteLength(data);
                    seen += size;
                    pending += size;
                    pendingPeak = Math.max(pendingPeak, pending);
                  }
                  listener(data);
                }),
              // Preserve adapter capabilities added by a candidate.
              ...("pauseOutput" in child && typeof child.pauseOutput === "function"
                ? { pauseOutput: child.pauseOutput.bind(child) as () => void }
                : {}),
              ...("resumeOutput" in child && typeof child.resumeOutput === "function"
                ? { resumeOutput: child.resumeOutput.bind(child) as () => void }
                : {}),
            };
          }),
        ),
    },
  });
  yield* Effect.acquireRelease(
    manager.subscribe((event) =>
      Effect.gen(function* () {
        if (event.threadId !== "primary" || event.type !== "output") return;
        if (gate) yield* Effect.promise(() => gate!);
        const size = processBytes(event);
        pending -= size;
        published += size;
        if (releasedAt !== undefined && drainMs === undefined && pending === 0) {
          drainMs = performance.now() - releasedAt;
        }
      }),
    ),
    (stop) => Effect.sync(stop),
  );

  const traces = {
    primary: traceSubscriber(),
    stalled: traceSubscriber(),
    resumed: traceSubscriber(),
    side: traceSubscriber(),
  };
  const byClientId = new Map<number, Subscriber>();
  const routes = Layer.unwrap(
    Effect.gen(function* () {
      const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
      const window = withOutputWindow({
        ...protocol,
        run: (receive) =>
          protocol.run((clientId, message) => {
            if (message._tag === "Request" && subscribers.some((name) => name === message.id)) {
              byClientId.set(clientId, message.id as Subscriber);
            } else if (message._tag === "Ack") {
              const name = byClientId.get(clientId);
              if (name) traces[name].ack();
            }
            return receive(clientId, message);
          }),
        send: (clientId, response, transferables) => {
          const name = byClientId.get(clientId);
          if (name && response._tag === "Chunk") traces[name].send(response.values);
          return protocol.send(clientId, response, transferables);
        },
      });
      yield* RpcServer.make(group, { disableTracing: true, disableFatalDefects: true }).pipe(
        Effect.provideService(RpcServer.Protocol, window),
        Effect.provide(
          group.toLayerHandler(tag, (input, metadata) => {
            const trace = traces[byClientId.get(metadata.client.id)!];
            const subscribe =
              (from: typeof manager.observeStream) =>
              (
                listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
                register: (stop: () => void) => void,
              ) =>
                from(
                  input,
                  (event) =>
                    Effect.sync(() => trace.offer(event)).pipe(Effect.andThen(listener(event))),
                  (stop) =>
                    register(() => {
                      stop();
                      trace.discard();
                    }),
                );
            return terminalOutputStream(
              subscribe(manager.observeStream),
              subscribe(manager.resyncStream),
            ).pipe(Stream.orDie);
          }),
        ),
        Effect.forkScoped,
      );
      return HttpRouter.add("GET", "/ws", httpEffect);
    }).pipe(Effect.provide(RpcSerialization.layerJson)),
  );
  const server = yield* Layer.build(
    HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provideMerge(
        NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 }),
      ),
    ),
  );
  const address = Context.get(server, HttpServer.HttpServer).address;
  if (!("port" in address)) return yield* Effect.die("Expected TCP server");
  const url = `ws://127.0.0.1:${address.port}/ws`;

  for (const threadId of ["primary", "side"]) {
    yield* manager.open({ ...SESSION, threadId, cwd: tempDir, env: { PS1: "" } });
  }
  const fixture = NodeURL.fileURLToPath(new URL("./producer.ts", import.meta.url));
  const invocation = `exec ${quote(process.execPath)} ${quote(fixture)}`;
  const writeTerminal = (threadId: string, data: string) =>
    manager.write({ ...SESSION, threadId, data });

  const clients = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeChildProcess.fork(NodeURL.fileURLToPath(new URL("./client.ts", import.meta.url))),
    ),
    (child) => Effect.sync(() => child.kill()),
  );
  const send = (command: ClientCommand) => clients.send(command);
  const sent = new Map<number, number>();
  const latencies: number[] = [];
  const handlers = new Map<
    Subscriber,
    (event: Exclude<ClientEvent, { type: "receipt" }>) => void
  >();
  clients.on("message", (event: ClientEvent) => {
    if (event.type !== "receipt") return handlers.get(event.name)?.(event);
    const sentAt = sent.get(event.index);
    if (sentAt === undefined) return;
    latencies.push(event.at - sentAt);
    sent.delete(event.index);
  });
  const socket = (name: Subscriber, threadId: string, autoAck: boolean) => {
    const snapshot = Promise.withResolvers<void>();
    const exited = Promise.withResolvers<Extract<ClientEvent, { type: "exit" }>>();
    const closed = Promise.withResolvers<void>();
    let snapshots = 0;
    let resyncMs: number | null = null;
    let exitCode: number | null | undefined;
    let disconnected = false;
    handlers.set(name, (event) => {
      if (event.type === "snapshot") {
        snapshots = event.count;
        resyncMs = event.resyncMs;
        snapshot.resolve();
      } else if (event.type === "exit") {
        exitCode = event.code;
        exited.resolve(event);
      } else {
        disconnected = true;
        traces[name].close();
        closed.resolve();
      }
    });
    send({ type: "open", url, name, threadId, ...SESSION, tag, autoAck });
    return {
      snapshot: snapshot.promise,
      exited: exited.promise,
      closed: closed.promise,
      resume: () => send({ type: "resume", name }),
      close: () => send({ type: "close", name }),
      read: () => ({ snapshots, resyncMs, exitCode, disconnected }),
    };
  };
  const primary = socket("primary", "primary", true);
  const stalled = socket("stalled", "primary", false);
  const side = socket("side", "side", true);
  yield* Effect.promise(() => Promise.all([primary.snapshot, stalled.snapshot, side.snapshot]));
  yield* writeTerminal("side", `stty -echo; ${invocation} echo\r`);
  yield* Effect.sleep("500 millis");

  const sampleClients = () =>
    Object.fromEntries(subscribers.map((name) => [name, traces[name].read()]));
  const rssStart = process.memoryUsage.rss();
  const cpuStart = process.cpuUsage();
  const timer = NodePerfHooks.monitorEventLoopDelay({ resolution: 10 });
  const started = performance.now();
  let rssPeak = rssStart;
  const sample = () => {
    const { rss, heapUsed, external } = process.memoryUsage();
    rssPeak = Math.max(rssPeak, rss);
    const row = {
      ms: performance.now() - started,
      rss,
      heapUsed,
      external,
      processPending: pending,
      processPendingPeak: pendingPeak,
      seen,
      published,
      subscribers: sampleClients(),
      primary: primary.read(),
      stalled: stalled.read(),
      eventLoopP99Ms: timer.percentile(99) / 1e6,
      sideP99Ms: percentile(latencies, 0.99),
    };
    process.stderr.write(`${JSON.stringify(row)}\n`);
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      timer.enable();
      // oxlint-disable-next-line effecttsgo/global-timers-in-effect -- Keep sampling the host even when publication stalls.
      return setInterval(sample, 1000);
    }),
    (interval) =>
      Effect.sync(() => {
        clearInterval(interval);
        timer.disable();
      }),
  );
  const deadline = seconds * 1000;
  if (stallMs > 0) {
    yield* Effect.sleep(deadline / 5).pipe(
      Effect.andThen(
        Effect.sync(() => {
          const held = Promise.withResolvers<void>();
          gate = held.promise;
          return held;
        }),
      ),
      Effect.flatMap(({ resolve }) =>
        Effect.sleep(stallMs).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              gate = undefined;
              releasedAt = performance.now();
              if (pending === 0) drainMs = 0;
              resolve();
            }),
          ),
        ),
      ),
      Effect.forkScoped,
    );
  }
  yield* Effect.gen(function* () {
    for (let index = 0; index < seconds * 10; index++) {
      sent.set(index, performance.timeOrigin + performance.now());
      yield* writeTerminal("side", `${index}\r`);
      yield* Effect.sleep(100);
    }
  }).pipe(Effect.forkScoped);
  yield* writeTerminal("primary", `stty -onlcr; ${invocation} ${rate} ${seconds}\r`);
  yield* Effect.sleep(deadline * 0.4);
  stalled.resume();
  yield* Effect.sleep(deadline * 0.1);
  stalled.close();
  yield* Effect.promise(() => stalled.closed);
  yield* Effect.sleep(deadline * 0.25);
  const resumed = socket("resumed", "primary", true);
  const [exit, resumedExit] = yield* Effect.promise(() =>
    Promise.all([primary.exited, resumed.exited]),
  );
  yield* Effect.sleep(200);
  sample();
  const wallMs = performance.now() - started;
  const cpu = process.cpuUsage(cpuStart);
  return {
    node: process.version,
    host: {
      platform,
      release: NodeOS.release(),
      cpu: NodeOS.cpus()[0]?.model,
      parallelism: NodeOS.availableParallelism(),
    },
    config: {
      rateMiB: rate,
      seconds,
      stallMs,
      fixture: "fixture-25",
      baselineRef,
      transport: "loopback WebSocket, JSON, no compression",
    },
    wallMs,
    cpuPercent: (cpu.user + cpu.system) / 10 / wallMs,
    rssStart,
    rssPeak,
    rssGrowth: rssPeak - rssStart,
    eventLoopP99Ms: timer.percentile(99) / 1e6,
    eventLoopMaxMs: timer.max / 1e6,
    processPendingPeak: pendingPeak,
    processPendingEnd: pending,
    drainMs,
    seen,
    published,
    sideSamples: latencies.length,
    sideP50Ms: percentile(latencies, 0.5),
    sideP99Ms: percentile(latencies, 0.99),
    sideMaxMs: percentile(latencies, 1),
    subscribers: sampleClients(),
    exit: exit.code,
    resumedExit: resumedExit.code,
    primaryGaps: exit.gaps,
    sawAnsi: exit.sawAnsi,
    sawEnd: exit.sawEnd,
    primary: primary.read(),
    stalled: stalled.read(),
    resumed: resumed.read(),
  };
});

const number = (name: string, value: number, min: number, max: number) =>
  Flag.String(name).pipe(
    Flag.withSchema(
      Schema.FiniteFromString.check(
        Schema.isInt(),
        Schema.isBetween({ minimum: min, maximum: max }),
      ),
    ),
    Flag.withDefault(value),
  );
const command = Command.make(
  "terminal-overload",
  {
    rate: number("rate", 10, 1, 10),
    seconds: number("seconds", 120, 4, 120),
    stallMs: number("stall-ms", 2000, 0, 5000),
  },
  ({ rate, seconds, stallMs }) =>
    run(rate, seconds, stallMs).pipe(
      Effect.scoped,
      Effect.timeout(`${seconds + 90} seconds`),
      Effect.flatMap((result) =>
        Console.log(JSON.stringify(result)).pipe(
          Effect.andThen(
            result.seen >= rate * seconds * MiB &&
              result.exit === 23 &&
              result.resumedExit === 23 &&
              result.sawAnsi &&
              result.sawEnd
              ? Effect.void
              : Effect.die("Fixture did not deliver the full burst, ANSI output and both exits"),
          ),
        ),
      ),
    ),
);

if (import.meta.main) {
  Command.run(command, { version: "1.0.0" }).pipe(
    Effect.provide(
      Layer.merge(ProcessRunner.layer, NodePtyAdapter.layer).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
    NodeRuntime.runMain,
  );
}
