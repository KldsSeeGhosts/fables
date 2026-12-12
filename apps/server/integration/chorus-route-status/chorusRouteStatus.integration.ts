/* eslint-disable t3code/no-global-process-runtime -- standalone benchmark launcher */
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/global-console -- The benchmark uses child processes, raw SQLite, loopback HTTP, wall-clock timers, and console progress.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import * as NodePerfHooks from "node:perf_hooks";

import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  ExecutionEnvironmentDescriptor,
  ORCHESTRATION_PROTOCOL_VERSION,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import {
  compareSeries,
  Floors,
  median,
  noiseOfSeries,
  percentile,
} from "../../../../scripts/metrics/core/report.ts";
import { PersistedServerRuntimeState } from "../../src/serverRuntimeState.ts";

const decodeRuntimeState = Schema.decodeUnknownPromise(PersistedServerRuntimeState);
const decodeFloors = Schema.decodeUnknownSync(Floors);
const loopback = "127.0.0.1";
const root = new URL("../../../../", import.meta.url);
const defaultServer = NodeURL.fileURLToPath(new URL("../../dist/bin.mjs", import.meta.url));
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const encodePretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const offlineDurationMs = 12_000;
// One capped backoff, one scheduler tick, and one timed-out request may straddle reconnect.
const reconnectBudgetMs = 30_000 + 3_000 + 5_000 + 1_000;
const settlementBudgetMs = 60_000;

interface Options {
  readonly server: string;
  readonly candidate?: string;
  readonly peerServer?: string;
  readonly out: string;
  readonly rounds: number;
  readonly routes: number;
  readonly measurementSeconds: number;
  readonly floors?: string;
  readonly sqlTrace: boolean;
  readonly scenarios: ReadonlyArray<{ readonly peers: number; readonly rttMs: number }>;
}

function optionValue(args: string[], name: string) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function parseOptions(args: string[]): Options {
  const peers = optionValue(args, "--peers");
  const rtt = optionValue(args, "--rtt-ms");
  const scenarios =
    peers !== undefined || rtt !== undefined
      ? [{ peers: Number(peers ?? 4), rttMs: Number(rtt ?? 20) }]
      : [
          { peers: 4, rttMs: 20 },
          { peers: 4, rttMs: 200 },
          { peers: 8, rttMs: 20 },
          { peers: 8, rttMs: 200 },
        ];
  const out = optionValue(args, "--out");
  const floors = optionValue(args, "--floors");
  return {
    server: NodePath.resolve(optionValue(args, "--server") ?? defaultServer),
    ...(optionValue(args, "--candidate") === undefined
      ? {}
      : { candidate: NodePath.resolve(optionValue(args, "--candidate")!) }),
    ...(optionValue(args, "--peer-server") === undefined
      ? {}
      : { peerServer: NodePath.resolve(optionValue(args, "--peer-server")!) }),
    out: NodePath.resolve(
      out ?? NodePath.join(NodeURL.fileURLToPath(root), ".t3", `chorus-route-status-${Date.now()}`),
    ),
    rounds: Number(optionValue(args, "--rounds") ?? 2),
    routes: Number(optionValue(args, "--routes") ?? 128),
    measurementSeconds: Number(optionValue(args, "--measurement-seconds") ?? 32),
    ...(floors === undefined ? {} : { floors: NodePath.resolve(floors) }),
    sqlTrace: args.includes("--sql-trace"),
    scenarios,
  };
}

async function listen(server: NodeNet.Server | NodeHttp.Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, loopback, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  NodeAssert.ok(address !== null && typeof address === "object");
  return address.port;
}

async function readBody(stream: NodeJS.ReadableStream) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream)
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function httpJson<A>(
  url: string,
  schema: Schema.Decoder<A>,
  token?: string,
  payload?: object,
) {
  const response = await fetch(url, {
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(payload === undefined ? {} : { method: "POST", body: JSON.stringify(payload) }),
    signal: AbortSignal.timeout(15_000),
  });
  NodeAssert.ok(response.ok, `${new URL(url).pathname} returned HTTP ${response.status}`);
  return Schema.decodeUnknownPromise(schema)(await response.json());
}

interface RunningServer {
  readonly home: string;
  readonly directory: string;
  readonly dbPath: string;
  readonly origin: string;
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly token: string;
  readonly pid: number;
  readonly traceFile: string;
  readonly stderrFile: string;
  readonly stop: () => Promise<void>;
}

async function startServer(
  home: string,
  serverPath: string,
  environmentId: string,
  sqlTrace: boolean,
): Promise<RunningServer> {
  const directory = NodePath.join(home, "userdata");
  await NodeFSP.mkdir(directory, { recursive: true });
  const stateFile = NodePath.join(directory, "server-runtime.json");
  await NodeFSP.rm(stateFile, { force: true });
  await NodeFSP.writeFile(
    NodePath.join(directory, "settings.json"),
    JSON.stringify({ chorusHome: false }),
  );
  await NodeFSP.writeFile(NodePath.join(directory, "environment-id"), environmentId);
  const reservation = NodeNet.createServer();
  const port = await listen(reservation);
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  const token = NodeCrypto.randomBytes(32).toString("hex");
  const traceFile = NodePath.join(home, "trace.ndjson");
  const stderrFile = NodePath.join(home, "server.stderr.log");
  const stderr = NodeFS.createWriteStream(stderrFile);
  const child = NodeChildProcess.spawn(
    process.execPath,
    [
      "--max-old-space-size=256",
      serverPath,
      "serve",
      "--host",
      loopback,
      "--port",
      String(port),
      "--dev-url",
      `http://${loopback}:1`,
    ],
    {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        HOME: home,
        USERPROFILE: home,
        APPDATA: home,
        LOCALAPPDATA: home,
        TEMP: home,
        TMP: home,
        DO_NOT_TRACK: "1",
        OTEL_SDK_DISABLED: "true",
        T3CODE_HOME: home,
        T3CODE_DEV_AUTH_TOKEN: token,
        T3CODE_LOG_LEVEL: "Warn",
        T3CODE_TRACE_MIN_LEVEL: sqlTrace ? "Debug" : "Error",
        T3CODE_TRACE_FILE: traceFile,
        T3CODE_TRACE_MAX_BYTES: "67108864",
        T3CODE_TRACE_MAX_FILES: "4",
      },
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    },
  );
  child.stderr?.pipe(stderr);
  const pid = child.pid;
  NodeAssert.ok(pid !== undefined);
  let closed = false;
  const exited = new Promise<void>((resolve) => {
    child.once("close", () => {
      closed = true;
      resolve();
    });
  });
  const stop = async () => {
    if (closed) return;
    if (NodeOS.platform() === "win32") {
      await new Promise<void>((resolve) => {
        const killer = NodeChildProcess.spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.once("close", () => resolve());
        killer.once("error", () => resolve());
      });
    } else {
      child.kill("SIGTERM");
      await Promise.race([exited, sleep(3_000)]);
      if (!closed) child.kill("SIGKILL");
    }
    await exited;
    stderr.end();
  };
  const expectedOrigin = `http://${loopback}:${port}`;
  const deadline = NodePerfHooks.performance.now() + 20_000;
  try {
    let origin: string | undefined;
    while (origin === undefined) {
      if (closed)
        throw new Error(`server ${home} exited before publishing runtime state; see ${stderrFile}`);
      try {
        const state = await decodeRuntimeState(
          JSON.parse(await NodeFSP.readFile(stateFile, "utf8")),
        );
        origin = state.origin;
      } catch {}
      if (origin === undefined) {
        if (NodePerfHooks.performance.now() > deadline) {
          throw new Error(`server ${home} did not publish runtime state; see ${stderrFile}`);
        }
        await sleep(100);
      }
    }
    NodeAssert.equal(origin, expectedOrigin);
    const descriptor = await httpJson(
      `${origin}/.well-known/t3/environment`,
      ExecutionEnvironmentDescriptor,
    );
    NodeAssert.equal(descriptor.environmentId, environmentId);
    return {
      home,
      directory,
      dbPath: NodePath.join(directory, "statev2.sqlite"),
      origin,
      descriptor,
      token,
      pid,
      traceFile,
      stderrFile,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

const connect = Effect.fn("ChorusRouteStatus.connect")(function* (server: RunningServer) {
  const { ticket } = yield* Effect.promise(() =>
    httpJson(
      `${server.origin}/api/auth/websocket-ticket`,
      Schema.Struct({ ticket: Schema.String }),
      server.token,
      {},
    ),
  );
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(
          `${server.origin.replace(/^http/u, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`,
        ),
      ),
      Layer.provide(RpcSerialization.layerJson),
      Layer.provide(NodeWS.layerWebSocketConstructor),
    ),
  );
  return yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
});

interface DelayProxy {
  readonly origin: string;
  readonly port: number;
  offline: boolean;
  readonly snapshot: () => {
    rpcs: number;
    bytes: number;
    totalBytes: number;
    byTool: Record<string, number>;
  };
  readonly close: () => Promise<void>;
}

function routeCall(body: Buffer) {
  try {
    const json = JSON.parse(body.toString()) as {
      method?: string;
      params?: { name?: string };
    };
    return json.method === "tools/call" &&
      json.params?.name !== undefined &&
      ["chorus_route_receipt", "chorus_route_receipt_batch", "chorus_route_status"].includes(
        json.params.name,
      )
      ? json.params.name
      : undefined;
  } catch {
    return undefined;
  }
}

async function startDelayProxy(target: () => RunningServer, rttMs: number): Promise<DelayProxy> {
  const half = Math.max(0, rttMs / 2);
  let rpcs = 0;
  let bytes = 0;
  let totalBytes = 0;
  const byTool: Record<string, number> = {};
  const server = NodeHttp.createServer((request, response) => {
    void (async () => {
      const body = await readBody(request);
      const tool = request.url === "/mcp" ? routeCall(body) : undefined;
      const requestBytes = body.length;
      totalBytes += requestBytes;
      if (tool !== undefined) {
        rpcs += 1;
        bytes += requestBytes;
        byTool[tool] = (byTool[tool] ?? 0) + 1;
      }
      if (proxy.offline) {
        response.writeHead(503, { connection: "close" }).end();
        return;
      }
      await sleep(half);
      const upstream = NodeHttp.request(target().origin, {
        method: request.method,
        path: request.url,
        headers: { ...request.headers, "accept-encoding": "identity", connection: "close" },
      });
      response.once("close", () => upstream.destroy());
      const reply = await new Promise<NodeHttp.IncomingMessage>((resolve, reject) => {
        upstream.once("response", resolve);
        upstream.once("error", reject);
        upstream.end(body);
      });
      const replyBody = await readBody(reply);
      await sleep(half);
      totalBytes += replyBody.length;
      if (tool !== undefined) bytes += replyBody.length;
      response.writeHead(reply.statusCode ?? 502, reply.headers);
      response.end(replyBody);
    })().catch(() => response.destroy());
  });
  const port = await listen(server);
  const proxy: DelayProxy = {
    origin: `http://${loopback}:${port}`,
    port,
    offline: false,
    snapshot: () => ({ rpcs, bytes, totalBytes, byTool: { ...byTool } }),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  return proxy;
}

type SqlValue = string | number | null;
type SqlRow = Record<string, SqlValue>;

function insertRow(db: NodeSqlite.DatabaseSync, table: string, row: SqlRow, index = 0) {
  NodeAssert.match(table, /^[a-z0-9_]+$/u);
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
    type: string;
    notnull: number;
    dflt_value: string | null;
    pk: number;
  }>;
  const known = new Map(columns.map((column) => [column.name, column]));
  const complete: SqlRow = { ...row };
  for (const column of columns) {
    if (complete[column.name] !== undefined) continue;
    if (column.notnull !== 1 || column.dflt_value !== null) continue;
    if (column.pk === 1 && column.type.toUpperCase().includes("INT")) continue;
    if (column.name === "payload_json") complete[column.name] = "{}";
    else if (column.type.toUpperCase().includes("INT")) complete[column.name] = 0;
    else complete[column.name] = `${table}:${column.name}:${index}`;
  }
  const names = Object.keys(complete).filter((name) => known.has(name));
  db.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).run(...names.map((name) => complete[name]!));
}

function insertRows(
  dbPath: string,
  writes: ReadonlyArray<readonly [string, ReadonlyArray<SqlRow>]>,
) {
  const db = new NodeSqlite.DatabaseSync(dbPath, { timeout: 10_000 });
  try {
    db.exec("BEGIN IMMEDIATE");
    for (const [table, rows] of writes) {
      rows.forEach((row, index) => insertRow(db, table, row, index));
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  } finally {
    db.close();
  }
}

function sha256RouteKey(parts: ReadonlyArray<string>) {
  return NodeCrypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

interface RouteSeed {
  readonly index: number;
  readonly peerIndex: number;
  readonly requestId: string;
  readonly messageId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly duetId: string;
  readonly duetName: string;
  readonly completionDueAt: number;
}

function routeSeeds(routes: number, peers: number, seed: string): RouteSeed[] {
  return Array.from({ length: routes }, (_, index) => {
    const peerIndex = index % peers;
    const suffix = `${seed}-${index}`;
    return {
      index,
      peerIndex,
      requestId: NodeCrypto.randomUUID(),
      messageId: `bench-message-${suffix}`,
      runId: `bench-run-${suffix}`,
      threadId: `bench-peer-${peerIndex}-thread`,
      duetId: `bench-duet-${peerIndex}`,
      duetName: `benchmark duet ${peerIndex}`,
      completionDueAt: 0,
    };
  });
}

const sourceThreadId = "captain:chorus:0";
const sourceThreadPrefix = "captain:chorus";
const sourceCaptainId = "bench-chorus";

function seedPeer(peer: RunningServer, source: RunningServer, seeds: ReadonlyArray<RouteSeed>) {
  const now = iso();
  const threadId = seeds[0]?.threadId ?? "bench-peer-thread";
  const threadRows: SqlRow[] = [
    {
      thread_id: threadId,
      project_id: "bench-project",
      title: "Chorus route benchmark",
      default_provider: "codex",
      provider_instance_id: "codex",
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_at: now,
      updated_at: now,
      payload_json: "{}",
    },
  ];
  const runRows: SqlRow[] = [];
  const messageRows: SqlRow[] = [];
  const incomingRows: SqlRow[] = [];
  for (const seed of seeds) {
    runRows.push({
      run_id: seed.runId,
      thread_id: seed.threadId,
      ordinal: seed.index + 1,
      provider: "codex",
      provider_instance_id: "codex",
      status: "running",
      requested_at: now,
      payload_json: "{}",
    });
    messageRows.push({
      message_id: seed.messageId,
      thread_id: seed.threadId,
      run_id: seed.runId,
      role: "user",
      streaming: 0,
      created_at: now,
      updated_at: now,
      payload_json: "{}",
    });
    incomingRows.push({
      receipt_message_id: seed.messageId,
      delivery_key: sha256RouteKey([
        source.descriptor.environmentId,
        sourceThreadPrefix,
        seed.requestId,
      ]),
      source_environment_id: source.descriptor.environmentId,
      source_captain_id: sourceCaptainId,
      source_thread_id: sourceThreadId,
      source_duet_name: seed.duetName,
      message_id: seed.messageId,
      thread_id: seed.threadId,
      duet_id: seed.duetId,
      run_id: seed.runId,
      created_at: now,
      updated_at: now,
    });
  }
  insertRows(peer.dbPath, [
    ["orchestration_v2_projection_threads", threadRows],
    ["orchestration_v2_projection_runs", runRows],
    ["orchestration_v2_projection_messages", messageRows],
    ["chorus_incoming_routes", incomingRows],
  ]);
}

function seedSource(
  source: RunningServer,
  seeds: ReadonlyArray<RouteSeed>,
  peerEnvironmentIds: readonly string[],
) {
  const now = iso();
  insertRows(source.dbPath, [
    [
      "captains",
      [
        {
          id: sourceCaptainId,
          name: "benchmark chorus",
          role: "",
          instructions: "",
          avatar: '{"preset":"circle","color":"blue"}',
          primary_thread_id: sourceThreadId,
          report_policy: "ignore",
          created_at: now,
          updated_at: now,
          kind: "chorus",
        },
      ],
    ],
    [
      "chorus_delivery_intents",
      seeds.map((seed) => ({
        request_id: seed.requestId,
        source_captain_id: sourceCaptainId,
        source_environment_id: source.descriptor.environmentId,
        environment_id: peerEnvironmentIds[seed.peerIndex]!,
        duet_id: seed.duetId,
        fingerprint: sha256RouteKey([seed.requestId, seed.messageId]),
        sent_at: now,
        attempts: 1,
        message_id: seed.messageId,
        thread_id: seed.threadId,
        run_id: seed.runId,
        status: "running",
        delivery: "started",
        terminal: 0,
        checked_at: now,
      })),
    ],
  ]);
}

function completePeerRuns(peer: RunningServer, seeds: ReadonlyArray<RouteSeed>, when: number) {
  const db = new NodeSqlite.DatabaseSync(peer.dbPath, { timeout: 10_000 });
  try {
    db.exec("BEGIN IMMEDIATE");
    const statement = db.prepare(
      "UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = ? WHERE run_id = ?",
    );
    const settle = db.prepare(
      "UPDATE chorus_incoming_routes SET settled_run_id = ?, run_id = ? WHERE run_id = ?",
    );
    for (const seed of seeds) {
      statement.run(iso(when), seed.runId);
      settle.run(seed.runId, seed.runId, seed.runId);
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  } finally {
    db.close();
  }
}

function readIntents(dbPath: string) {
  const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true, timeout: 5_000 });
  try {
    return db
      .prepare(
        `SELECT request_id AS requestId, environment_id AS environmentId, status, terminal,
          checked_at AS checkedAt, settled_at AS settledAt
         FROM chorus_delivery_intents`,
      )
      .all() as Array<{
      requestId: string;
      environmentId: string;
      status: string | null;
      terminal: number;
      checkedAt: string | null;
      settledAt: string | null;
    }>;
  } finally {
    db.close();
  }
}

async function processCpuSeconds(pid: number) {
  if (NodeOS.platform() === "win32") {
    const output = await new Promise<string>((resolve) => {
      const child = NodeChildProcess.spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid}).CPU`],
        { windowsHide: true },
      );
      let text = "";
      child.stdout.on("data", (chunk) => (text += chunk));
      child.once("close", () => resolve(text.trim()));
      child.once("error", () => resolve(""));
    });
    return Number(output) || 0;
  }
  try {
    const stat = await NodeFSP.readFile(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(") ") + 2).split(" ");
    return (Number(fields[11]) + Number(fields[12])) / 100;
  } catch {
    return 0;
  }
}

function sqlCounts(traceFile: string, startMs: number, endMs: number) {
  let reads = 0;
  let writes = 0;
  let other = 0;
  if (!NodeFS.existsSync(traceFile)) return { reads, writes, other };
  for (const line of NodeFS.readFileSync(traceFile, "utf8").split("\n")) {
    if (!line) continue;
    let record: {
      startTimeUnixNano?: string;
      attributes?: Record<string, unknown>;
    };
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const at = Number(record.startTimeUnixNano) / 1e6;
    if (!(at >= startMs && at <= endMs)) continue;
    const query = record.attributes?.["db.query.text"];
    if (typeof query !== "string") continue;
    const text = query.trimStart().toUpperCase();
    if (/^(SELECT|WITH|PRAGMA|EXPLAIN)\b/u.test(text)) reads += 1;
    else if (/^(INSERT|UPDATE|DELETE|REPLACE)\b/u.test(text)) writes += 1;
    else other += 1;
  }
  return { reads, writes, other };
}

interface ScenarioResult {
  readonly scenario: { peers: number; rttMs: number };
  readonly metrics: Record<string, number>;
  readonly details: Record<string, unknown>;
  readonly rawFiles: Record<string, string>;
}

async function copyRaw(input: { file: string; directory: string; name: string }) {
  await NodeFSP.mkdir(input.directory, { recursive: true });
  const target = NodePath.join(input.directory, input.name);
  if (NodeFS.existsSync(input.file)) await NodeFSP.copyFile(input.file, target);
  return target;
}

async function runScenario(input: {
  readonly serverPath: string;
  readonly peerServerPath: string;
  readonly peers: number;
  readonly rttMs: number;
  readonly routes: number;
  readonly measurementSeconds: number;
  readonly sqlTrace: boolean;
  readonly rawDirectory: string;
}): Promise<ScenarioResult> {
  const temporary = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chorus-route-status-"));
  const servers: RunningServer[] = [];
  const proxies: DelayProxy[] = [];
  const timers: NodeJS.Timeout[] = [];
  let keepTemporary = true;
  try {
    const source = await startServer(
      NodePath.join(temporary, "source"),
      input.serverPath,
      "bench-source",
      input.sqlTrace,
    );
    servers.push(source);
    const startedPeers = await Promise.allSettled(
      Array.from({ length: input.peers }, async (_, index) => {
        const peer = await startServer(
          NodePath.join(temporary, `peer-${index}`),
          input.peerServerPath,
          `bench-peer-${index}`,
          input.sqlTrace,
        );
        servers.push(peer);
        return peer;
      }),
    );
    const peers = startedPeers.map((entry) => {
      if (entry.status === "rejected") throw entry.reason;
      return entry.value;
    });
    for (const peer of peers) {
      proxies.push(await startDelayProxy(() => peer, input.rttMs));
    }

    const seedName = `${input.peers}-${input.rttMs}-${input.routes}`;
    const seeds = routeSeeds(input.routes, input.peers, seedName);
    const routesByPeer = Array.from({ length: input.peers }, (_, peerIndex) =>
      seeds.filter((seed) => seed.peerIndex === peerIndex),
    );
    peers.forEach((peer, index) => seedPeer(peer, source, routesByPeer[index]!));
    const rpcScope = Scope.makeUnsafe();
    try {
      const sourceRpc = await Effect.runPromise(
        connect(source).pipe(Effect.provideService(Scope.Scope, rpcScope)),
      );
      for (const [index, peer] of peers.entries()) {
        const { credential } = await httpJson(
          `${peer.origin}/api/auth/pairing-token`,
          Schema.Struct({ credential: Schema.String }),
          peer.token,
          { purpose: "peer-link", access: "full-access" },
        );
        const linked = await Effect.runPromise(
          sourceRpc[WS_METHODS.peerLinksLink]({
            url: proxies[index]!.origin,
            pairingCode: credential,
            access: "full-access",
          }).pipe(Effect.provideService(Scope.Scope, rpcScope)),
        );
        NodeAssert.equal(linked.environmentId, peer.descriptor.environmentId);
      }
    } finally {
      await Effect.runPromise(Scope.close(rpcScope, Exit.void));
    }

    const startCounters = proxies.map((proxy) => proxy.snapshot());
    const startCpu = await processCpuSeconds(source.pid);
    const offlineIndex = input.peers - 1;
    const offlineProxy = proxies[offlineIndex]!;
    offlineProxy.offline = true;
    const measurementStart = Date.now();
    seedSource(
      source,
      seeds,
      peers.map((peer) => peer.descriptor.environmentId),
    );
    const completionStart = measurementStart + 6_000;
    const mutableSeeds = seeds.map((seed, index) => ({
      ...seed,
      completionDueAt: completionStart + index * 30,
    }));
    const completionErrors: unknown[] = [];
    for (const [peerIndex, peer] of peers.entries()) {
      for (const seed of routesByPeer[peerIndex]!) {
        const due = mutableSeeds.find((candidate) => candidate.requestId === seed.requestId)!;
        timers.push(
          setTimeout(
            () => {
              try {
                completePeerRuns(peer, [seed], due.completionDueAt);
              } catch (error) {
                completionErrors.push(error);
              }
            },
            Math.max(0, due.completionDueAt - Date.now()),
          ),
        );
      }
    }

    const offlineReturnDueAt = measurementStart + offlineDurationMs;
    let offlineReturnAt: number | undefined;
    timers.push(
      setTimeout(
        () => {
          offlineReturnAt = Date.now();
          offlineProxy.offline = false;
        },
        Math.max(0, offlineReturnDueAt - Date.now()),
      ),
    );

    const rateDeadline = measurementStart + input.measurementSeconds * 1_000;
    // Keep the rate window fixed; older servers can need more 32-route sweeps to drain the queue.
    const recoveryDeadline = Math.max(
      rateDeadline,
      measurementStart + settlementBudgetMs,
      offlineReturnDueAt + reconnectBudgetMs,
    );
    const firstSeen = new Map<string, number>();
    let recoveredAt: number | undefined;
    let allSettledAt: number | undefined;
    const offlineIds = new Set(routesByPeer[offlineIndex]!.map((seed) => seed.requestId));
    const observe = () => {
      const rows = readIntents(source.dbPath);
      const now = Date.now();
      for (const row of rows) {
        if (row.terminal === 1 && !firstSeen.has(row.requestId)) {
          NodeAssert.equal(row.status, "completed");
          NodeAssert.ok(row.settledAt !== null);
          const settledAt = Date.parse(row.settledAt);
          firstSeen.set(row.requestId, settledAt);
          if (offlineIds.has(row.requestId)) {
            NodeAssert.ok(
              offlineReturnAt !== undefined && settledAt >= offlineReturnAt,
              "an offline route settled before reconnect",
            );
            recoveredAt = Math.min(recoveredAt ?? settledAt, settledAt);
          }
        }
      }
      if (firstSeen.size === seeds.length) allSettledAt ??= now;
    };
    while (Date.now() < rateDeadline) {
      observe();
      await sleep(100);
    }
    observe();
    const measurementEnd = Date.now();
    const endCounters = proxies.map((proxy) => proxy.snapshot());
    const endCpu = await processCpuSeconds(source.pid);
    while (Date.now() < recoveryDeadline) {
      if (allSettledAt !== undefined) break;
      await sleep(100);
      observe();
    }
    NodeAssert.deepEqual(completionErrors, []);
    const missing = seeds.filter((seed) => !firstSeen.has(seed.requestId));
    NodeAssert.equal(
      missing.length,
      0,
      `unsettled routes: ${missing.filter((seed) => !offlineIds.has(seed.requestId)).length} online, ` +
        `${missing.filter((seed) => offlineIds.has(seed.requestId)).length} after reconnect; see ${temporary}`,
    );
    NodeAssert.ok(
      recoveredAt !== undefined && offlineReturnAt !== undefined && allSettledAt !== undefined,
    );
    const minutes = (measurementEnd - measurementStart) / 60_000;
    const rpcs = endCounters.reduce(
      (sum, now, index) => sum + now.rpcs - startCounters[index]!.rpcs,
      0,
    );
    const byteTotal = endCounters.reduce(
      (sum, now, index) => sum + now.bytes - startCounters[index]!.bytes,
      0,
    );
    const allBytes = endCounters.reduce(
      (sum, now, index) => sum + now.totalBytes - startCounters[index]!.totalBytes,
      0,
    );
    if (input.sqlTrace) await Promise.all(servers.map((server) => server.stop()));
    const db = input.sqlTrace
      ? sqlCounts(source.traceFile, measurementStart, measurementEnd)
      : undefined;
    const peerDb = input.sqlTrace
      ? peers
          .map((peer) => sqlCounts(peer.traceFile, measurementStart, measurementEnd))
          .reduce(
            (total, peer) => ({
              reads: total.reads + peer.reads,
              writes: total.writes + peer.writes,
            }),
            { reads: 0, writes: 0 },
          )
      : undefined;
    NodeAssert.ok(db === undefined || db.reads > 0, "source SQL trace contains no reads");
    NodeAssert.ok(peerDb === undefined || peerDb.reads > 0, "peer SQL traces contain no reads");
    const latencies = mutableSeeds
      .filter((seed) => seed.peerIndex !== offlineIndex)
      .map((seed) => (firstSeen.get(seed.requestId) ?? measurementEnd) - seed.completionDueAt)
      .filter((value) => value >= 0);
    const byTool: Record<string, number> = {};
    endCounters.forEach((now, index) => {
      for (const [tool, count] of Object.entries(now.byTool)) {
        byTool[tool] = (byTool[tool] ?? 0) + count - (startCounters[index]!.byTool[tool] ?? 0);
      }
    });

    const metrics = {
      statusRpcPerMin: rpcs / minutes,
      statusBytesPerMin: byteTotal / minutes,
      proxyBytesPerMin: allBytes / minutes,
      ...(db === undefined
        ? {}
        : { dbReadsPerMin: db.reads / minutes, dbWritesPerMin: db.writes / minutes }),
      ...(peerDb === undefined
        ? {}
        : {
            peerDbReadsPerMin: peerDb.reads / minutes,
            peerDbWritesPerMin: peerDb.writes / minutes,
          }),
      sourceCpuCores: (endCpu - startCpu) / ((measurementEnd - measurementStart) / 1_000),
      completionP50Ms: percentile(latencies, 50) ?? 0,
      completionP95Ms: percentile(latencies, 95) ?? 0,
      offlineRecoveryMs: recoveredAt - offlineReturnAt,
      offlineAllVisibleMs:
        Math.max(...[...offlineIds].map((id) => firstSeen.get(id)!)) - offlineReturnAt,
    };
    const prefix = `peers${input.peers}.rtt${input.rttMs}`;
    const rawFiles = {
      trace: await copyRaw({
        file: source.traceFile,
        directory: input.rawDirectory,
        name: "source-trace.ndjson",
      }),
      stderr: await copyRaw({
        file: source.stderrFile,
        directory: input.rawDirectory,
        name: "source-stderr.log",
      }),
    };
    if (input.sqlTrace) {
      await Promise.all(
        peers.map((peer, index) =>
          copyRaw({
            file: peer.traceFile,
            directory: input.rawDirectory,
            name: `peer-${index}-trace.ndjson`,
          }),
        ),
      );
    }
    await NodeFSP.writeFile(
      NodePath.join(input.rawDirectory, "run-detail.json"),
      encodePretty({
        scenario: { peers: input.peers, rttMs: input.rttMs, routes: input.routes },
        measurementStart: iso(measurementStart),
        measurementEnd: iso(measurementEnd),
        metrics,
        seed: seedName,
        payloadBytes: byteTotal,
        statusRpcs: rpcs,
        byTool,
        firstSeen: Object.fromEntries(firstSeen),
        completionDueAt: Object.fromEntries(
          mutableSeeds.map((seed) => [seed.requestId, seed.completionDueAt]),
        ),
        recoveredAt,
        offlineReturnAt,
        hardware: {
          cpus: NodeOS.cpus().length,
          cpuModel: NodeOS.cpus()[0]?.model,
          os: `${NodeOS.type()} ${NodeOS.release()} ${NodeOS.arch()}`,
          node: process.version,
          build: "production bundle",
          refreshRate: null,
          loadAverage: NodeOS.loadavg(),
        },
      }),
    );
    keepTemporary = false;
    return {
      scenario: { peers: input.peers, rttMs: input.rttMs },
      metrics: Object.fromEntries(
        Object.entries(metrics).map(([name, value]) => [`${prefix}.${name}`, value]),
      ),
      details: {
        measurementSeconds: (measurementEnd - measurementStart) / 1_000,
        routes: input.routes,
        byTool,
        latencies: {
          count: latencies.length,
          p50: percentile(latencies, 50),
          p95: percentile(latencies, 95),
        },
        settledAt: allSettledAt,
      },
      rawFiles,
    };
  } finally {
    for (const timer of timers) clearTimeout(timer);
    await Promise.all(proxies.map((proxy) => proxy.close().catch(() => {})));
    await Promise.all(servers.map((server) => server.stop().catch(() => {})));
    if (!keepTemporary) {
      await NodeFSP.rm(temporary, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    } else {
      console.error(`kept failed scenario state at ${temporary}`);
    }
  }
}

function seriesFrom(runs: ReadonlyArray<{ metrics: Record<string, number> }>) {
  const series = new Map<string, number[]>();
  for (const run of runs) {
    for (const [metric, value] of Object.entries(run.metrics)) {
      series.set(metric, [...(series.get(metric) ?? []), value]);
    }
  }
  return series;
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  NodeAssert.ok(options.rounds >= 1 && Number.isInteger(options.rounds));
  NodeAssert.ok(
    options.measurementSeconds * 1_000 > offlineDurationMs,
    "measurement must include the reconnect",
  );
  NodeAssert.ok(NodeFS.existsSync(options.server), `server bundle not found: ${options.server}`);
  const candidate = options.candidate ?? options.server;
  if (options.candidate !== undefined) {
    NodeAssert.ok(NodeFS.existsSync(candidate), `candidate bundle not found: ${candidate}`);
  }
  await NodeFSP.mkdir(options.out, { recursive: true });
  const runs: [
    Array<{ metrics: Record<string, number>; scenarios: ScenarioResult[] }>,
    Array<{ metrics: Record<string, number>; scenarios: ScenarioResult[] }>,
  ] = [[], []];
  const sideNames = ["A", "B"] as const;
  const sideServer = [options.server, candidate] as const;
  for (let roundIndex = 0; roundIndex < options.rounds; roundIndex++) {
    for (const side of roundIndex % 2 === 0 ? ([0, 1] as const) : ([1, 0] as const)) {
      console.error(`round ${roundIndex + 1}/${options.rounds}: ${sideNames[side]}`);
      const scenarios: ScenarioResult[] = [];
      for (const scenario of options.scenarios) {
        console.error(`  peers=${scenario.peers} rtt=${scenario.rttMs}ms routes=${options.routes}`);
        scenarios.push(
          await runScenario({
            serverPath: sideServer[side],
            peerServerPath: options.peerServer ?? sideServer[side],
            peers: scenario.peers,
            rttMs: scenario.rttMs,
            routes: options.routes,
            measurementSeconds: options.measurementSeconds,
            sqlTrace: options.sqlTrace,
            rawDirectory: NodePath.join(
              options.out,
              "raw",
              `round-${roundIndex + 1}-${sideNames[side]}`,
              `peers${scenario.peers}-rtt${scenario.rttMs}`,
            ),
          }),
        );
      }
      const metrics: Record<string, number> = {};
      for (const scenario of scenarios) Object.assign(metrics, scenario.metrics);
      runs[side].push({ metrics, scenarios });
      await NodeFSP.writeFile(
        NodePath.join(options.out, `${sideNames[side].toLowerCase()}.json`),
        encodePretty({
          server: sideServer[side],
          runs: runs[side].map((run) => ({
            metrics: run.metrics,
            scenarios: run.scenarios.map((scenario) => scenario.details),
          })),
        }),
      );
    }
  }

  const a = seriesFrom(runs[0]);
  const b = seriesFrom(runs[1]);
  const sameBundle = options.server === candidate;
  const header = [
    `server: ${options.server}`,
    `candidate: ${candidate}`,
    `rounds: ${options.rounds}; routes per scenario: ${options.routes}; measurement window: ${options.measurementSeconds}s`,
  ];
  if (sameBundle) {
    const noise = noiseOfSeries([[a, b]], NodeOS.platform());
    await NodeFSP.writeFile(NodePath.join(options.out, "floors.json"), encodePretty(noise.floors));
    await NodeFSP.writeFile(
      NodePath.join(options.out, "noise.md"),
      `${header.join("\n")}\n\n${noise.table}\n`,
    );
    console.log(noise.table);
  } else {
    const floors =
      options.floors === undefined
        ? undefined
        : decodeFloors(JSON.parse(await NodeFSP.readFile(options.floors, "utf8")));
    NodeAssert.ok(
      floors === undefined || floors.platform === NodeOS.platform(),
      "A/A floor platform mismatch",
    );
    const comparison = compareSeries(a, b, header, 10, floors);
    await NodeFSP.writeFile(NodePath.join(options.out, "compare.md"), `${comparison.table}\n`);
    console.log(comparison.table);
  }
  await NodeFSP.writeFile(
    NodePath.join(options.out, "summary.json"),
    encodePretty({
      server: options.server,
      candidate,
      rounds: options.rounds,
      sameBundle,
      medians: Object.fromEntries(
        [...new Set([...a.keys(), ...b.keys()])]
          .sort()
          .map((metric) => [
            metric,
            { a: median(a.get(metric) ?? []), b: median(b.get(metric) ?? []) },
          ]),
      ),
    }),
  );
  console.error(`wrote ${options.out}`);
}

await main();
