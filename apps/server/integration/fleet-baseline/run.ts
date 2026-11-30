import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthPairingCredentialResult,
  CommandId,
  MessageId,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION,
  type OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  descendantsOf,
  freePort,
  MetricsError,
  nowMs,
  runAbRounds,
  watchMachine,
} from "../../../../scripts/metrics/core/run.ts";
import {
  compareSeries,
  Floors,
  median,
  noiseOfSeries,
  percentile,
} from "../../../../scripts/metrics/core/report.ts";
import { run } from "../../../../scripts/scenarios/shell.ts";
import {
  measureHttpGet,
  openMeasuredWsClient,
  type MeasuredWsClient,
} from "../NetworkTransferMeasurement.integration.ts";
import { activeCount, activeId, historyId, replay, seedFleet } from "./fixture.ts";
import { fleetReceiptCounts, profileDatabase } from "./profile.ts";

const fail = (message: string) => new MetricsError({ message });
const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(schema)));
const encode = (value: unknown) => JSON.stringify(value);
const encodePretty = (value: unknown) => JSON.stringify(value, null, 2);
const jsonDecode = (bytes: Uint8Array, profile: boolean) => {
  const decoder = new TextDecoder();
  const start = performance.now();
  JSON.parse(decoder.decode(bytes));
  const wallMs = performance.now() - start;
  if (!profile) return { wallMs };
  const samples = 64;
  const cpu = process.threadCpuUsage();
  for (let i = 0; i < samples; i++) JSON.parse(decoder.decode(bytes));
  const { user, system } = process.threadCpuUsage(cpu);
  return { wallMs, cpuMsPerParse: (user + system) / 1_000 / samples, samples };
};
const version = String(ORCHESTRATION_PROTOCOL_VERSION);
const protocols = { [ORCHESTRATION_PROTOCOL_HEADER]: version };
const root = new URL("../../../../", import.meta.url);
const windows = [1, 4, 16] as const;

const measured = Effect.fn("FleetBaseline.timed")(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) {
  const start = yield* nowMs;
  const value = yield* effect;
  return { value, ms: (yield* nowMs) - start };
});

const post = Effect.fn("FleetBaseline.post")(function* (
  origin: string,
  token: string,
  endpoint: string,
  body?: unknown,
) {
  const http = yield* HttpClient.HttpClient;
  const request = HttpClientRequest.post(`${origin}${endpoint}`).pipe(
    HttpClientRequest.bearerToken(token),
  );
  const result = yield* http.execute(
    body === undefined ? request : HttpClientRequest.bodyJsonUnsafe(request, body),
  );
  if (result.status !== 200) return yield* fail(`${endpoint} returned HTTP ${result.status}`);
  return yield* result.text;
}, Effect.timeout("15 seconds"));

const stopOversized = Effect.fn("FleetBaseline.rssGuard")(function* (pid: number) {
  const fs = yield* FileSystem.FileSystem;
  let peakKiB = 0;
  for (const current of [pid, ...(yield* descendantsOf(pid))]) {
    const status = yield* fs
      .readFileString(`/proc/${current}/status`)
      .pipe(Effect.orElseSucceed(() => ""));
    const rss = Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0);
    peakKiB = Math.max(peakKiB, rss);
    if (rss > 3_906_250) {
      yield* run("kill", ["-KILL", `${current}`]);
      return yield* fail(`Stopped benchmark PID ${current} after RSS exceeded 4 GB`);
    }
  }
  return peakKiB;
});

const start = Effect.fn("FleetBaseline.start")(function* (input: {
  readonly home: string;
  readonly server: string;
  readonly peer: boolean;
  readonly profile: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const node = yield* HostProcess.ExecutablePath;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const http = yield* HttpClient.HttpClient;
  const home = path.join(input.home, input.peer ? "peer" : "main");
  const workspace = path.join(home, "project");
  const state = path.join(home, "userdata");
  const db = path.join(state, "statev2.sqlite");
  yield* fs.makeDirectory(workspace, { recursive: true });
  const env = {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_DATA_HOME: path.join(home, "data"),
    PATH: `${path.dirname(node)}:/usr/bin:/bin`,
    DO_NOT_TRACK: "1",
    OTEL_SDK_DISABLED: "true",
    T3CODE_LOG_LEVEL: "Warn",
    T3CODE_TRACE_MIN_LEVEL: input.profile ? "Debug" : "Info",
    T3CODE_TRACE_MAX_BYTES: "33554432",
    T3CODE_TRACE_MAX_FILES: "4",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    NODE_OPTIONS: "--max-old-space-size=2048",
  };
  const local = { cwd: workspace, env };
  yield* run("git", ["init", "-q", "-b", "main"], local);
  yield* run(
    "git",
    [
      "-c",
      "user.name=Fleet baseline",
      "-c",
      "user.email=bench@localhost",
      "commit",
      "--allow-empty",
      "-qm",
      "seed",
    ],
    local,
  );
  const fixture = yield* seedFleet({ db, workspace, chorus: input.peer }).pipe(
    Effect.provideService(References.MinimumLogLevel, "Warn"),
  );
  yield* fs.writeFileString(
    path.join(state, "settings.json"),
    encode({
      linkedEnvironmentsEnabled: true,
      chorusHome: input.peer,
      textGenerationModelSelection: replay,
      providerInstances: {
        codex: { driver: "codex", enabled: false },
        claudeAgent: { driver: "claudeAgent", enabled: false },
        [replay.instanceId]: {
          driver: "acpRegistry",
          config: {
            source: "local",
            commandPath: node,
            commandArgs: [
              path.join(yield* path.fromFileUrl(root), "apps/server/scripts/dev-replay-agent.ts"),
            ],
          },
        },
      },
    }),
  );
  const port = yield* freePort;
  const origin = `http://127.0.0.1:${port}`;
  const guardFailure = yield* Deferred.make<never, MetricsError>();
  const peakKiB = yield* Ref.make(0);
  const child = yield* spawner.spawn(
    ChildProcess.make(
      node,
      [
        "--import",
        path.join(import.meta.dirname, "observe.ts"),
        input.server,
        "serve",
        "--base-dir",
        home,
        "--host",
        "127.0.0.1",
        "--port",
        `${port}`,
        workspace,
      ],
      {
        ...local,
        env: {
          ...env,
          FLEET_BENCH_OBSERVATION: path.join(home, "observation.json"),
          ...(input.profile ? { FLEET_BENCH_SQL: path.join(home, "sqlite.ndjson") } : {}),
        },
        extendEnv: false,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
        forceKillAfter: "5 seconds",
      },
    ),
  );
  const stderr = yield* Ref.make("");
  yield* child.stderr.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) => Ref.update(stderr, (text) => (text + chunk).slice(-6000))),
    Effect.ignore,
    Effect.forkScoped,
  );
  yield* stopOversized(Number(child.pid)).pipe(
    Effect.tap((rss) => Ref.update(peakKiB, (peak) => Math.max(peak, rss))),
    Effect.repeat(Schedule.spaced("1 second")),
    // Stop polling once the server exits, so a reused PID is never killed.
    Effect.raceFirst(child.exitCode.pipe(Effect.ignore)),
    Effect.catch((error) => Deferred.fail(guardFailure, fail(String(error)))),
    Effect.forkScoped,
  );
  const stopped = child.exitCode.pipe(
    Effect.flatMap((code) =>
      Ref.get(stderr).pipe(
        Effect.flatMap((text) => fail(`Isolated server exited with ${code}: ${text}`)),
      ),
    ),
  );
  const ready = Effect.gen(function* () {
    yield* http.get(origin).pipe(Effect.timeout("1 second"));
    const exists = yield* fs.exists(path.join(state, "server-runtime.json"));
    if (!exists) return yield* fail("Server runtime not ready");
  }).pipe(Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 300 }));
  yield* Effect.raceFirst(ready, stopped);
  const { stdout } = yield* run(
    node,
    [input.server, "auth", "session", "issue", "--base-dir", home, "--token-only"],
    local,
  );
  const token = stdout.trim();
  if (!token || token.includes("\n")) return yield* fail("Expected one disposable session token");
  return {
    home,
    db,
    origin,
    token,
    fixture,
    observations: path.join(home, "observation.json"),
    sqlLog: path.join(home, "sqlite.ndjson"),
    trace: path.join(state, "logs", "server.trace.ndjson"),
    peakKiB,
    guardFailure,
    stop: child
      .kill({ killSignal: "SIGTERM", forceKillAfter: "5 seconds" })
      .pipe(Effect.andThen(child.exitCode), Effect.timeout("10 seconds")),
  };
});

type Server = Effect.Success<ReturnType<typeof start>>;
const connect = Effect.fn("FleetBaseline.connect")(function* (server: Server) {
  const body = yield* post(server.origin, server.token, "/api/auth/websocket-ticket");
  const { ticket } = yield* decode(Schema.Struct({ ticket: Schema.String }))(body);
  return yield* openMeasuredWsClient({
    cookie: "",
    url: `${server.origin.replace("http:", "ws:")}/ws?orchestrationProtocol=${version}&wsTicket=${encodeURIComponent(ticket)}`,
  });
});

const synchronized = (item: { readonly kind: string }) => item.kind === "synchronized";
const shell = (ws: MeasuredWsClient) =>
  ws.client["orchestration.subscribeShell"]({
    requestCompletionMarker: true,
    omitIdleSubagents: true,
    omitOlderSettled: true,
  });
const thread = (ws: MeasuredWsClient, threadId: ReturnType<typeof activeId>) =>
  ws.client["orchestration.subscribeThread"]({
    threadId,
    requestCompletionMarker: true,
    acceptBoundedSnapshot: true,
    acceptDeferredWork: true,
    acceptCompactTurnItems: true,
    acceptCompactIds: true,
    acceptDedupedBodies: true,
  });

const subscribe = Effect.fn("FleetBaseline.subscribe")(function* <A, E>(
  stream: Stream.Stream<A, E>,
  ready: (item: A) => boolean,
  observe: (item: A) => Effect.Effect<unknown> = () => Effect.void,
) {
  const synced = yield* Deferred.make<void, E | MetricsError>();
  yield* stream.pipe(
    Stream.runForEach((item) =>
      observe(item).pipe(
        Effect.andThen(ready(item) ? Deferred.succeed(synced, undefined) : Effect.void),
      ),
    ),
    Effect.andThen(Deferred.fail(synced, fail("Subscription ended before synchronization"))),
    Effect.catch((error) => Deferred.fail(synced, error)),
    Effect.forkIn(yield* Effect.scope),
  );
  yield* Deferred.await(synced).pipe(Effect.timeout("20 seconds"));
});

const transferDelta = (
  before: ReturnType<MeasuredWsClient["recorder"]["totals"]>,
  after: ReturnType<MeasuredWsClient["recorder"]["totals"]>,
) => ({
  wireBytes: after.wireBytes - before.wireBytes,
  decodedBytes: after.decodedBytes - before.decodedBytes,
  messages: after.messages - before.messages,
});

const turns = Effect.fn("FleetBaseline.turns")(function* (
  ws: MeasuredWsClient,
  count: number,
  offset: number,
) {
  const before = ws.recorder.totals();
  const milestones = yield* Effect.forEach(
    Array.from({ length: count }, (_, i) => offset + i),
    (i) =>
      Effect.gen(function* () {
        const threadId = activeId(i);
        const finished = yield* Deferred.make<void, MetricsError>();
        const observe = (item: OrchestrationV2ThreadStreamItem) =>
          item.kind === "event" && item.event.type === "run.updated"
            ? item.event.payload.status === "completed"
              ? Deferred.succeed(finished, undefined)
              : item.event.payload.status === "failed"
                ? Deferred.fail(finished, fail(`Replay turn failed on ${threadId}`))
                : Effect.void
            : Effect.void;
        yield* subscribe(thread(ws, threadId), synchronized, observe);
        return { threadId, finished };
      }),
    { concurrency: "unbounded" },
  );
  const subscribed = ws.recorder.totals();
  const accept = yield* Effect.forEach(
    milestones,
    ({ threadId }) =>
      measured(
        ws.client["orchestration.dispatchCommand"]({
          type: "message.dispatch",
          commandId: CommandId.make(`fleet-turn-${threadId}`),
          threadId,
          messageId: MessageId.make(`fleet-message-${threadId}`),
          text: "Summarize the fixture workspace.",
          createdBy: "user",
          creationSource: "web",
          modelSelection: replay,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        }),
      ).pipe(Effect.map(({ ms }) => ms)),
    { concurrency: "unbounded" },
  );
  yield* Effect.forEach(milestones, ({ finished }) => Deferred.await(finished), {
    concurrency: "unbounded",
    discard: true,
  }).pipe(Effect.timeout("45 seconds"));
  return {
    accept,
    subscription: transferDelta(before, subscribed),
    traffic: transferDelta(subscribed, ws.recorder.totals()),
  };
});

const probeRead = Effect.fn("FleetBaseline.snapshots")(function* (main: Server, profile: boolean) {
  const headers = { ...protocols, authorization: `Bearer ${main.token}` };
  const shell = yield* measured(
    measureHttpGet({
      url: `${main.origin}/api/orchestration/shell?omitIdleSubagents=1&omitOlderSettled=1`,
      headers,
    }),
  );
  const thread = yield* measured(
    measureHttpGet({
      url: `${main.origin}/api/orchestration/threads/${historyId}`,
      headers,
    }),
  );
  if (shell.value.status !== 200 || thread.value.status !== 200) {
    return yield* fail(
      `Snapshot HTTP status: shell ${shell.value.status}, thread ${thread.value.status}`,
    );
  }
  return [shell, thread].map(({ ms, value }) => ({
    ms,
    wireBytes: value.wireBytes,
    decodedBytes: value.decodedBodyBytes,
    jsonDecode: jsonDecode(value.decodedBody, profile),
  }));
});

const boundedSnapshot = Effect.fn("FleetBaseline.boundedSnapshot")(function* (main: Server) {
  const headers = { ...protocols, authorization: `Bearer ${main.token}` };
  const query = "compactTurnItems=1&dedupeBodies=1&compactIds=1&deferWork=1";
  const { ms, value } = yield* measured(
    measureHttpGet({
      url: `${main.origin}/api/orchestration/threads/${historyId}/bounded?${query}`,
      headers,
    }),
  );
  if (value.status !== 200) return yield* fail(`Bounded snapshot returned HTTP ${value.status}`);
  return {
    ms,
    wireBytes: value.wireBytes,
    decodedBytes: value.decodedBodyBytes,
    jsonDecode: jsonDecode(value.decodedBody, true),
  };
});

const sizeOfWal = Effect.fn("FleetBaseline.walBytes")(function* (db: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.stat(`${db}-wal`).pipe(
    Effect.map((stat) => Number(stat.size)),
    Effect.orElseSucceed(() => 0),
  );
});

const runOnce = Effect.fn("FleetBaseline.runOnce")(function* (input: {
  readonly server: string;
  readonly idleSeconds: number;
  readonly profileDir?: string;
  readonly samples: number;
  readonly stateParent: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({
    directory: input.stateParent,
    prefix: "t3-fleet-baseline-",
  });
  const machine = yield* watchMachine;
  const profile = input.profileDir !== undefined;
  const main = yield* start({ home, server: input.server, peer: false, profile });
  const peer = yield* start({ home, server: input.server, peer: true, profile });
  const { credential } = yield* decode(AuthPairingCredentialResult)(
    yield* post(peer.origin, peer.token, "/api/auth/pairing-token", {
      purpose: "peer-link",
      access: "read-only",
    }),
  );
  const workloadStart = yield* Clock.currentTimeMillis;
  const workload = Effect.scoped(
    Effect.gen(function* () {
      const ws = yield* connect(main);
      const link = yield* ws.client["peerLinks.link"]({
        url: peer.origin,
        pairingCode: credential,
        access: "read-only",
      });
      const homeReady = yield* Deferred.make<void>();
      const chorus = ws.client["captains.fleetChorus"]({});
      yield* subscribe(
        chorus,
        () => true,
        (item) =>
          item.state === "ready" && item.home?.environmentId === link.environmentId
            ? Deferred.succeed(homeReady, undefined)
            : Effect.void,
      );
      yield* Deferred.await(homeReady).pipe(Effect.timeout("20 seconds"));
      yield* subscribe(shell(ws), synchronized);
      const snapshots = yield* probeRead(main, profile);
      const peerReads = yield* Effect.forEach(Array.from({ length: 20 }), () =>
        Effect.gen(function* () {
          const before = ws.recorder.totals();
          const { ms, value } = yield* measured(ws.client["peerLinks.list"]({}));
          if (
            value.links.find((entry) => entry.environmentId === link.environmentId)?.status !==
            "reachable"
          ) {
            return yield* fail("Expected a reachable status from the paired loopback server");
          }
          return { ms, ...transferDelta(before, ws.recorder.totals()) };
        }),
      );
      const walBefore = yield* sizeOfWal(main.db);
      const idleStart = ws.recorder.totals();
      yield* Effect.sleep(`${input.idleSeconds} seconds`);
      const idle = transferDelta(idleStart, ws.recorder.totals());
      const walAfterIdle = yield* sizeOfWal(main.db);
      const acceptance = [];
      for (const concurrency of windows) {
        const timings = [];
        for (let batch = 0; batch < Math.ceil(input.samples / concurrency); batch++) {
          const samples = yield* Effect.forEach(
            Array.from({ length: concurrency }, (_, i) => i),
            (i) =>
              measured(
                ws.client["orchestration.dispatchCommand"]({
                  type: "thread.metadata.update",
                  threadId: activeId(i),
                  commandId: CommandId.make(`fleet-meta-${concurrency}-${batch}-${i}`),
                  title: `Fleet ${concurrency}:${batch}:${i}`,
                }),
              ).pipe(Effect.map(({ ms }) => ms)),
            { concurrency },
          );
          timings.push(...samples);
        }
        acceptance.push({ concurrency, timings });
      }
      const replayTurns = [];
      let offset = 0;
      for (const count of windows) {
        replayTurns.push({ concurrency: count, ...(yield* turns(ws, count, offset)) });
        offset += count;
      }
      yield* ws.close;
      const reconnect = yield* measured(
        Effect.forEach(
          Array.from({ length: 20 }, (_, i) => i),
          (i) =>
            Effect.scoped(
              Effect.gen(function* () {
                const reconnecting = yield* connect(main);
                const start = reconnecting.recorder.totals();
                yield* Effect.all(
                  [
                    subscribe(shell(reconnecting), synchronized),
                    subscribe(thread(reconnecting, activeId(i % activeCount)), synchronized),
                  ],
                  { concurrency: 2 },
                );
                return transferDelta(start, reconnecting.recorder.totals());
              }),
            ),
          { concurrency: 20 },
        ),
      );
      return {
        snapshots,
        peerReads,
        acceptance,
        replayTurns,
        reconnect,
        idle: { seconds: input.idleSeconds, ...idle },
        wal: {
          beforeIdle: walBefore,
          afterIdle: walAfterIdle,
          afterReconnect: yield* sizeOfWal(main.db),
        },
      };
    }),
  );
  const result = yield* Effect.raceFirst(
    workload,
    Effect.raceFirst(Deferred.await(main.guardFailure), Deferred.await(peer.guardFailure)),
  );
  const bounded = profile ? yield* boundedSnapshot(main) : undefined;
  if (profile) yield* Effect.sleep("500 millis");
  const workloadEnd = yield* Clock.currentTimeMillis;
  yield* Effect.all([main.stop, peer.stop], { concurrency: 2 });
  const receipts = yield* Effect.sync(() => fleetReceiptCounts(main.db));
  const expectedMetadata = result.acceptance.reduce((sum, row) => sum + row.timings.length, 0);
  const expectedTurns = result.replayTurns.reduce((sum, row) => sum + row.accept.length, 0);
  if (receipts.metadata !== expectedMetadata || receipts.turns !== expectedTurns) {
    return yield* fail(
      `Persisted receipts: ${receipts.metadata}/${expectedMetadata} metadata, ${receipts.turns}/${expectedTurns} turns`,
    );
  }
  const observations = yield* Effect.forEach([main, peer], (server) =>
    fs.readFileString(server.observations).pipe(Effect.map((text) => JSON.parse(text) as unknown)),
  );
  if (input.profileDir !== undefined) {
    const profileDir = input.profileDir;
    yield* Effect.forEach([main, peer], (server, i) =>
      Effect.gen(function* () {
        const prefix = i === 0 ? "main" : "peer";
        const inspect = path.join(server.home, "userdata", "logs");
        const logs = yield* fs.readDirectory(inspect);
        const traces = logs.filter((name) => name.startsWith("server.trace.ndjson"));
        for (const name of traces) {
          yield* fs.copyFile(path.join(inspect, name), path.join(profileDir, `${prefix}-${name}`));
        }
        yield* fs.copyFile(server.sqlLog, path.join(profileDir, `${prefix}-sqlite.ndjson`));
        const summary = yield* profileDatabase({
          db: server.db,
          sqlLog: server.sqlLog,
          traceLogs: traces.map((name) => path.join(inspect, name)),
          workloadStart,
          workloadEnd,
        });
        if (!summary.workers.some((worker) => worker > 0)) {
          return yield* fail(`No worker SQLite samples reached the ${prefix} trace`);
        }
        if (i === 0 && summary.commandSql.length !== expectedMetadata + expectedTurns) {
          return yield* fail(
            `Expected SQL spans for ${expectedMetadata + expectedTurns} commands, found ${summary.commandSql.length}`,
          );
        }
        yield* fs.writeFileString(
          path.join(profileDir, `${prefix}-sql-summary.json`),
          encodePretty(summary),
        );
      }),
    );
  }
  return {
    ...result,
    ...(bounded ? { boundedSnapshot: bounded } : {}),
    receipts,
    fixture: [main.fixture, peer.fixture],
    observations,
    peakKiB: [yield* Ref.get(main.peakKiB), yield* Ref.get(peer.peakKiB)],
    machine: yield* machine,
  };
}, Effect.scoped);

type Sample = Effect.Success<ReturnType<typeof runOnce>>;
const distribution = (values: ReadonlyArray<number>) => ({
  p50: percentile(values, 50),
  p95: percentile(values, 95),
  p99: percentile(values, 99),
});
const metricRows = (sample: Sample) =>
  [
    ...sample.acceptance.flatMap(({ concurrency, timings }) =>
      Object.entries(distribution(timings)).map(
        ([key, value]) => [`accept.${concurrency}.${key}.ms`, value] as const,
      ),
    ),
    ...sample.replayTurns.flatMap(
      ({ concurrency, accept, traffic }) =>
        [
          [`turn.${concurrency}.accept.p50.ms`, percentile(accept, 50)],
          [`turn.${concurrency}.wire.bytesPerTurn`, traffic.wireBytes / concurrency],
          [`turn.${concurrency}.wire.messagesPerTurn`, traffic.messages / concurrency],
        ] as const,
    ),
    ["idle.wire.bytesPerSecond", sample.idle.wireBytes / sample.idle.seconds],
    ["idle.wire.messagesPerSecond", sample.idle.messages / sample.idle.seconds],
    [
      "peer.read.p50.ms",
      percentile(
        sample.peerReads.map((p) => p.ms),
        50,
      ),
    ],
    [
      "peer.read.bytes",
      percentile(
        sample.peerReads.map((p) => p.wireBytes),
        50,
      ),
    ],
    [
      "peer.read.messages",
      percentile(
        sample.peerReads.map((p) => p.messages),
        50,
      ),
    ],
    ["reconnect.20.wall.ms", sample.reconnect.ms],
  ] as const;
const series = (samples: ReadonlyArray<Sample>) => {
  const values = new Map<string, number[]>();
  for (const sample of samples) {
    for (const [key, value] of metricRows(sample)) {
      if (value === null) continue;
      const entries = values.get(key) ?? [];
      entries.push(value);
      values.set(key, entries);
    }
  }
  return values;
};

const command = Command.make(
  "fleet-baseline",
  {
    out: Flag.String("out").pipe(Flag.withDescription("Artifact directory outside live app state")),
    server: Flag.String("server").pipe(Flag.withDefault("apps/server/dist/bin.mjs")),
    candidate: Flag.String("candidate").pipe(Flag.optional),
    floors: Flag.String("floors").pipe(
      Flag.withDescription("Noise floors from a matching A/A run"),
      Flag.optional,
    ),
    rounds: Flag.Int("rounds").pipe(Flag.withDefault(3)),
    idleSeconds: Flag.Int("idle-seconds").pipe(Flag.withDefault(60)),
    samples: Flag.Int("samples").pipe(Flag.withDefault(128)),
    stateParent: Flag.String("state-parent").pipe(
      Flag.withDefault("apps/server/node_modules"),
      Flag.withDescription(
        "Existing directory for temporary SQLite state; use a disk-backed directory",
      ),
    ),
    profile: Flag.Boolean("profile").pipe(Flag.withDefault(false)),
  },
  (flags) =>
    Effect.gen(function* () {
      if (flags.rounds < 1 || flags.samples < 1 || flags.idleSeconds < 1) {
        return yield* fail("--rounds, --samples and --idle-seconds must be positive");
      }
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = yield* path.fromFileUrl(root);
      const host = yield* HostProcess.Platform;
      if (host !== "linux") return yield* fail("This baseline uses Linux /proc for the RSS guard");
      const output = path.resolve(flags.out);
      yield* fs.makeDirectory(output);
      const resolve = (p: string) => path.resolve(repo, p);
      const servers = [
        resolve(flags.server),
        resolve(flags.candidate._tag === "Some" ? flags.candidate.value : flags.server),
      ] as const;
      const options = {
        idleSeconds: flags.idleSeconds,
        samples: flags.samples,
        stateParent: resolve(flags.stateParent),
      };
      if (flags.profile) {
        const result = yield* runOnce({ ...options, server: servers[0], profileDir: output });
        yield* fs.writeFileString(path.join(output, "profile.json"), encode(result));
        return;
      }
      const [a, b] = yield* runAbRounds({
        rounds: flags.rounds,
        outDir: output,
        runSide: (side) => runOnce({ ...options, server: servers[side] }),
        save: (side, samples) =>
          fs
            .writeFileString(path.join(output, side === 0 ? "a.json" : "b.json"), encode(samples))
            .pipe(Effect.as(samples)),
      });
      const x = series(a);
      const y = series(b);
      const aa = flags.candidate._tag === "None";
      const pooled = series([...a, ...b]);
      const noise = aa ? noiseOfSeries([[x, y]], host) : undefined;
      const summary = {
        servers,
        options,
        rounds: flags.rounds,
        a: Object.fromEntries([...x].map(([key, value]) => [key, median(value)])),
        b: Object.fromEntries([...y].map(([key, value]) => [key, median(value)])),
        ...(noise
          ? {
              baseline: Object.fromEntries([...pooled].map(([key, value]) => [key, median(value)])),
              noise,
            }
          : {}),
      };
      yield* fs.writeFileString(path.join(output, "summary.json"), encodePretty(summary));
      if (noise) {
        yield* fs.writeFileString(path.join(output, "floors.json"), encodePretty(noise.floors));
      } else {
        const floors =
          flags.floors._tag === "Some"
            ? yield* fs
                .readFileString(path.resolve(flags.floors.value))
                .pipe(Effect.flatMap((text) => decode(Floors)(text)))
            : undefined;
        const comparison = compareSeries(x, y, ["# Fleet comparison"], 10, floors);
        yield* fs.writeFileString(path.join(output, "compare.md"), comparison.table);
      }
      yield* Console.log(`Wrote ${output}`);
    }),
).pipe(
  Command.withDescription(
    "Measure a disposable two-server fleet baseline. Default is A/A; pass --candidate for alternating A/B.",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "1" }).pipe(
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, NodeCrypto.layerDigest),
    ),
    NodeRuntime.runMain,
  );
}
