// @effect-diagnostics nodeBuiltinImport:off globalFetch:off -- The drill uses child IPC, SQLite WAL notifications and raw HTTP socket cuts.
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

import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  CaptainId,
  CommandId,
  ExecutionEnvironmentDescriptor,
  MessageId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import {
  DuetRouteStatusResult,
  DuetSendResult,
  RouteDeliveryResult,
  routeDeliveryTool,
  routeReceiptBatchTool,
  routeReceiptTool,
} from "../src/captains/chorusRouteProtocol.ts";
import { PersistedServerRuntimeState } from "../src/serverRuntimeState.ts";
import { beforeDelivery, crashMessage, routeCall } from "./fixtures/chorusDeliveryFaults.ts";

const bin = NodeURL.fileURLToPath(new URL("../src/bin.ts", import.meta.url));
const fixture = new URL("./fixtures/chorusDeliveryFaults.ts", import.meta.url);
const loopback = "127.0.0.1";
const modelSelection = { instanceId: ProviderInstanceId.make("devReplay"), model: "multi-turn" };
const sourceModel = { instanceId: ProviderInstanceId.make("faultSource"), model: "parked" };
const duetId = CaptainId.make("delivery-fault-drill");
const protocolVersion = "2025-06-18";
const Credential = Schema.Struct({ authorization: Schema.String, threadId: ThreadId });
const CrashNotice = Schema.Struct({
  kind: Schema.Literal(beforeDelivery),
  requestId: Schema.String,
});
const decodeCrashNotice = Schema.decodeUnknownOption(CrashNotice);
const ToolReply = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.optionalKey(Schema.Boolean),
    content: Schema.Array(
      Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) }),
    ),
  }),
});
const decodeToolReply = Schema.decodePromise(Schema.fromJsonString(ToolReply));
const decodeDelivery = Schema.decodePromise(Schema.fromJsonString(RouteDeliveryResult));

async function readJsonFile<A>(path: string, schema: Schema.Decoder<A>) {
  try {
    return await Schema.decodePromise(Schema.fromJsonString(schema))(
      await NodeFSP.readFile(path, "utf8"),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function watchValue<A>(
  directory: string,
  read: () => A | undefined | Promise<A | undefined>,
  label: string,
  signal = AbortSignal.timeout(30_000),
) {
  return new Promise<A>((resolve, reject) => {
    const controller = new AbortController();
    const watcher = NodeFS.watch(
      directory,
      { signal: controller.signal, persistent: false },
      check,
    );
    const finish = (outcome: () => void) => {
      if (controller.signal.aborted) return;
      controller.abort();
      outcome();
    };
    signal.addEventListener("abort", () => finish(() => reject(new Error(label))), {
      signal: controller.signal,
    });
    watcher.on("error", (error) => finish(() => reject(error)));
    function check() {
      void Promise.resolve()
        .then(read)
        .then(
          (value) => {
            if (value !== undefined) finish(() => resolve(value));
          },
          (error) => finish(() => reject(error)),
        );
    }
    if (signal.aborted) finish(() => reject(new Error(label)));
    else check();
  });
}

async function http<A>(url: string, schema: Schema.Decoder<A>, token?: string, payload?: object) {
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

async function listen(server: NodeNet.Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, loopback, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  NodeAssert.ok(address && typeof address !== "string");
  return address.port;
}

async function start(home: string, resources: AsyncDisposableStack, enableCrash = false) {
  const directory = NodePath.join(home, "userdata");
  await NodeFSP.mkdir(directory, { recursive: true });
  const stateFile = NodePath.join(directory, "server-runtime.json");
  await NodeFSP.rm(stateFile, { force: true });
  // The CLI does not accept port 0, so release a system-assigned port just before spawn.
  const reservation = NodeNet.createServer();
  const port = await listen(reservation);
  await reservation[Symbol.asyncDispose]();
  const token = NodeCrypto.randomBytes(32).toString("hex");
  const preload = new URL(fixture);
  preload.searchParams.set("crash", "");
  const child = NodeChildProcess.spawn(
    process.execPath,
    [
      "--max-old-space-size=512",
      ...(enableCrash ? ["--import", preload.href] : []),
      bin,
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
        T3CODE_HOME: home,
        T3CODE_DEV_AUTH_TOKEN: token,
      },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      windowsHide: true,
    },
  );
  const closed = new AbortController();
  const exited = new Promise<void>((resolve) =>
    child.once("close", () => {
      closed.abort();
      resolve();
    }),
  );
  const spawnError = new Promise<never>((_, reject) => child.once("error", reject));
  const crash = Promise.withResolvers<string>();
  child.on("message", (message) => {
    const notice = decodeCrashNotice(message);
    if (Option.isSome(notice)) crash.resolve(notice.value.requestId);
  });
  const stop = async (signal: NodeJS.Signals = "SIGTERM") => {
    if (closed.signal.aborted) {
      NodeAssert.notEqual(signal, "SIGKILL", "The source exited before the crash injection");
      return;
    }
    const force = () => child.kill("SIGKILL");
    const deadline = AbortSignal.timeout(5_000);
    deadline.addEventListener("abort", force);
    try {
      const signaled = child.kill(signal);
      if (signal === "SIGKILL") NodeAssert.ok(signaled, "Could not kill the isolated source");
      await exited;
    } finally {
      deadline.removeEventListener("abort", force);
    }
  };
  resources.defer(stop);
  const { origin } = await Promise.race([
    watchValue(
      directory,
      () => readJsonFile(stateFile, PersistedServerRuntimeState),
      `${NodePath.basename(home)} did not publish its runtime state`,
      AbortSignal.any([closed.signal, AbortSignal.timeout(30_000)]),
    ),
    spawnError,
  ]);
  NodeAssert.equal(origin, `http://${loopback}:${port}`);
  const descriptor = await http(
    `${origin}/.well-known/t3/environment`,
    ExecutionEnvironmentDescriptor,
  );
  return {
    home,
    directory,
    dbPath: NodePath.join(directory, "statev2.sqlite"),
    origin,
    descriptor,
    token,
    beforeDelivery: crash.promise,
    stop,
  };
}

type Server = Awaited<ReturnType<typeof start>>;

const connect = Effect.fn("ChorusDeliveryFaults.connect")(function* (server: Server) {
  const { ticket } = yield* Effect.promise(() =>
    http(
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

type Rpc = Effect.Success<ReturnType<typeof connect>>;

async function toolText(contentType: string, body: string) {
  const json = contentType.includes("text/event-stream")
    ? body
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("")
    : body;
  const { result } = await decodeToolReply(json);
  const text = result.content.map((item) => item.text ?? "").join("");
  NodeAssert.ok(!result.isError, text);
  return text;
}

async function openMcp(origin: string, authorization: string) {
  const headers = {
    authorization,
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  };
  const post = (request: object, sessionId?: string, signal?: AbortSignal) =>
    fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        ...headers,
        ...(sessionId === undefined
          ? {}
          : {
              "mcp-session-id": sessionId,
              "mcp-protocol-version": protocolVersion,
            }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...request }),
      signal:
        signal === undefined
          ? AbortSignal.timeout(15_000)
          : AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
  const initialized = await post({
    id: 0,
    method: "initialize",
    params: {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "delivery-drill", version: "1" },
    },
  });
  const sessionId = initialized.headers.get("mcp-session-id");
  NodeAssert.ok(initialized.ok && sessionId, `MCP initialize returned ${initialized.status}`);
  await initialized.text();
  const ready = await post({ method: "notifications/initialized" }, sessionId);
  NodeAssert.ok(ready.ok, `MCP notification returned ${ready.status}`);
  await ready.text();
  return async <A>(name: string, args: object, output: Schema.Decoder<A>, signal?: AbortSignal) => {
    const response = await post(
      { id: 1, method: "tools/call", params: { name, arguments: args } },
      sessionId,
      signal,
    );
    NodeAssert.ok(response.ok, `${name} returned HTTP ${response.status}`);
    return Schema.decodePromise(Schema.fromJsonString(output))(
      await toolText(response.headers.get("content-type") ?? "", await response.text()),
    );
  };
}

const openChorusMcp = Effect.fn("ChorusDeliveryFaults.openChorusMcp")(function* (
  source: Server,
  rpc: Rpc,
  threadId: ThreadId,
  credentialFile: string,
) {
  yield* Effect.promise(() => NodeFSP.rm(credentialFile, { force: true }));
  yield* rpc[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
    type: "message.dispatch",
    commandId: CommandId.make(NodeCrypto.randomUUID()),
    threadId,
    messageId: MessageId.make(NodeCrypto.randomUUID()),
    text: "Start the isolated Chorus session.",
    createdBy: "user",
    creationSource: "web",
    modelSelection: sourceModel,
    attachments: [],
    dispatchMode: { type: "start_immediately" },
  });
  const credential = yield* Effect.promise(() =>
    watchValue(
      NodePath.dirname(credentialFile),
      () => readJsonFile(credentialFile, Credential),
      "The parked provider did not start with the Chorus thread credential",
    ),
  );
  NodeAssert.equal(credential.threadId, threadId);
  return yield* Effect.promise(() => openMcp(source.origin, credential.authorization));
});

function readRow(server: Server, sql: string, ...params: NodeSqlite.SQLInputValue[]) {
  using db = new NodeSqlite.DatabaseSync(server.dbPath, { readOnly: true, timeout: 5_000 });
  return db.prepare(sql).get(...params);
}

function intent(source: Server, id: string) {
  const row = readRow(
    source,
    `
    SELECT request_id, environment_id, duet_id, attempts, attempt_lease_until, message_id,
      failure_state, terminal, sent_at, last_confirmed_at, checked_at, status_unavailable
    FROM chorus_delivery_intents WHERE request_id = ?
  `,
    id,
  );
  NodeAssert.ok(row, `Source intent ${id} is missing`);
  return row;
}

function expectDispatches(destination: Server, message: string, count: number) {
  const row = readRow(
    destination,
    `
    SELECT
      (SELECT count(*) FROM orchestration_v2_projection_messages
        WHERE role = 'user' AND json_extract(payload_json, '$.text') = ?) AS messages,
      count(*) AS receipts,
      count(command.command_id) AS commands,
      min(route.message_id) AS message_id,
      min(route.thread_id) AS thread_id,
      min(route.settled_run_id) AS settled_run_id
    FROM chorus_incoming_routes AS route
    JOIN orchestration_v2_projection_messages AS prompt ON prompt.message_id = route.message_id
    LEFT JOIN orchestration_command_receipts AS command
      ON command.command_id = 'command:mcp:chorus-delivery:duet-send:' || route.delivery_key
      AND command.command_type = 'message.dispatch'
      AND command.status = 'accepted'
    WHERE json_extract(prompt.payload_json, '$.text') = ?
  `,
    message,
    message,
  );
  NodeAssert.ok(row);
  NodeAssert.equal(row.messages, count, `${message}: destination messages`);
  NodeAssert.equal(row.receipts, count, `${message}: destination route receipts`);
  NodeAssert.equal(row.commands, count, `${message}: destination command receipts`);
  return row;
}

function chorusRuns(source: Server, threadId: ThreadId) {
  return readRow(
    source,
    "SELECT count(*) AS total FROM orchestration_v2_projection_runs WHERE thread_id = ?",
    threadId,
  )?.total;
}

function waitForQuietConversation(source: Server, threadId: ThreadId) {
  return watchValue(
    source.directory,
    () =>
      readRow(
        source,
        `SELECT 1 FROM orchestration_v2_projection_runs
          WHERE thread_id = ? AND status IN ('preparing', 'queued', 'starting', 'running')
          LIMIT 1`,
        threadId,
      ) === undefined
        ? true
        : undefined,
    "The pre-crash Chorus turn did not settle after restart",
  );
}

async function readBody(stream: NodeHttp.IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

type ProxyOutcome = "blocked-request" | "dropped-ack" | "forwarded";

async function startProxy(
  destination: () => Server | undefined,
  onDelivery: (id: string) => void,
  resources: AsyncDisposableStack,
) {
  const faults = new Map<string, "request" | "ack">();
  const holdReceipts = new Set<string>();
  const deliveries: { id: string; outcome: ProxyOutcome; messageId?: MessageId }[] = [];
  const errors: unknown[] = [];
  const forward = async (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
    const body = await readBody(request);
    const call = request.url === "/mcp" ? routeCall(body.toString()) : undefined;
    if (
      (call?.name === routeReceiptTool && holdReceipts.has(call.arguments.requestId)) ||
      (call?.name === routeReceiptBatchTool &&
        call.arguments.routes.some(([requestId]) => holdReceipts.has(requestId)))
    ) {
      response.destroy();
      return;
    }
    let attempt: (typeof deliveries)[number] | undefined;
    let dropAckFor: string | undefined;
    if (call?.name === routeDeliveryTool) {
      const { requestId, message } = call.arguments;
      onDelivery(requestId);
      const fault = faults.get(message);
      attempt = { id: requestId, outcome: fault === "request" ? "blocked-request" : "forwarded" };
      deliveries.push(attempt);
      if (fault === "request") {
        response.destroy();
        return;
      }
      if (fault === "ack") {
        dropAckFor = message;
        holdReceipts.add(requestId);
      }
    }
    const target = destination();
    if (target === undefined) {
      response.writeHead(503).end();
      return;
    }
    const upstream = NodeHttp.request(target.origin, {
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
    if (dropAckFor !== undefined && reply.statusCode === 200 && attempt !== undefined) {
      const receipt = await decodeDelivery(
        await toolText(reply.headers["content-type"] ?? "", (await readBody(reply)).toString()),
      );
      NodeAssert.ok("messageId" in receipt, "Proxy must see a successful destination acceptance");
      attempt.outcome = "dropped-ack";
      attempt.messageId = receipt.messageId;
      faults.delete(dropAckFor);
      response.destroy();
      return;
    }
    response.writeHead(reply.statusCode ?? 502, reply.headers);
    reply.on("error", () => response.destroy());
    reply.pipe(response);
  };
  const server = NodeHttp.createServer((request, response) => {
    void forward(request, response).catch((error: unknown) => {
      errors.push(error);
      response.destroy();
    });
  });
  const port = await listen(server);
  resources.defer(async () => {
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
  });
  return {
    origin: `http://${loopback}:${port}`,
    faults,
    holdReceipts,
    expect(id: string, outcomes: ProxyOutcome[]) {
      NodeAssert.deepEqual(errors, [], "Fault proxy had an unexpected error");
      const attempts = deliveries.filter((attempt) => attempt.id === id);
      NodeAssert.deepEqual(
        attempts.map((attempt) => attempt.outcome),
        outcomes,
      );
      return attempts;
    },
    count: () => deliveries.length,
  };
}

function waitForTerminal(source: Server, requestId: string) {
  return watchValue(
    source.directory,
    () => {
      const row = intent(source, requestId);
      return row.terminal === 1 ? row : undefined;
    },
    `Chorus did not settle ${requestId}`,
  );
}

function waitForMissingReceipt(source: Server, requestId: string, after = "") {
  return watchValue(
    source.directory,
    () => {
      const row = intent(source, requestId);
      return typeof row.checked_at === "string" &&
        row.checked_at >= after &&
        row.status_unavailable === 1
        ? row
        : undefined;
    },
    `Chorus did not check the missing receipt for ${requestId}`,
  );
}

function routeId(
  result: typeof DuetSendResult.Type,
  state: typeof DuetSendResult.Type.deliveryState,
) {
  NodeAssert.equal(result.deliveryState, state);
  NodeAssert.ok(result.requestId);
  return result.requestId;
}

function expectPending(source: Server, id: string) {
  const row = intent(source, id);
  NodeAssert.equal(row.attempts, 1);
  NodeAssert.equal(row.message_id, null);
  NodeAssert.equal(row.last_confirmed_at, null);
  NodeAssert.equal(row.failure_state, null);
  NodeAssert.equal(row.terminal, 0);
  return row;
}

function expectTerminal(
  status: typeof DuetSendResult.Type,
  id: string,
  receipt: ReturnType<typeof expectDispatches>,
) {
  NodeAssert.equal(routeId(status, "terminal"), id);
  NodeAssert.equal(status.status, "completed");
  NodeAssert.equal(status.messageId, receipt.message_id);
  NodeAssert.equal(status.threadId, receipt.thread_id);
  NodeAssert.ok(status.sentAt && status.lastConfirmedAt);
  return Date.parse(status.lastConfirmedAt) - Date.parse(status.sentAt);
}

const link = Effect.fn("ChorusDeliveryFaults.link")(function* (
  source: Rpc,
  destination: Server,
  url: string,
) {
  const descriptor = yield* Effect.promise(() =>
    http(`${url}/.well-known/t3/environment`, ExecutionEnvironmentDescriptor),
  );
  NodeAssert.equal(descriptor.environmentId, destination.descriptor.environmentId);
  const { credential } = yield* Effect.promise(() =>
    http(
      `${destination.origin}/api/auth/pairing-token`,
      Schema.Struct({ credential: Schema.String }),
      destination.token,
      { purpose: "peer-link", access: "full-access" },
    ),
  );
  const linked = yield* source[WS_METHODS.peerLinksLink]({
    url,
    pairingCode: credential,
    access: "full-access",
  });
  NodeAssert.equal(linked.environmentId, destination.descriptor.environmentId);
});

await using resources = new AsyncDisposableStack();
// Chorus needs a scratch project, which the server disables for homes inside Git repositories.
const scratch = await NodeFSP.realpath(NodeOS.tmpdir());
const root = await NodeFSP.mkdtemp(NodePath.join(scratch, "chorus-delivery-"));
NodeAssert.equal(NodePath.dirname(await NodeFSP.realpath(root)), scratch);
resources.defer(() => NodeFSP.rm(root, { recursive: true, force: true, maxRetries: 3 }));

await Effect.runPromise(
  Effect.gen(function* () {
    let source = yield* Effect.promise(() => start(NodePath.join(root, "chorus"), resources, true));
    let destination = yield* Effect.promise(() => start(NodePath.join(root, "duet"), resources));
    let sourceRpc = yield* connect(source);
    let destinationRpc = yield* connect(destination);
    const credentialFile = NodePath.join(source.home, "chorus-credential.json");
    yield* sourceRpc[WS_METHODS.serverUpdateSettings]({
      patch: {
        linkedEnvironmentsEnabled: true,
        chorusHome: true,
        defaultModelSelection: sourceModel,
      },
      providerInstanceMutation: {
        operation: "upsert",
        instanceId: sourceModel.instanceId,
        instance: {
          displayName: "Chorus drill provider",
          driver: ProviderDriverKind.make("acpRegistry"),
          config: {
            source: "local",
            commandPath: process.execPath,
            commandArgs: [NodeURL.fileURLToPath(fixture), credentialFile],
          },
        },
      },
    });
    yield* destinationRpc[WS_METHODS.serverUpdateSettings]({
      patch: { linkedEnvironmentsEnabled: true, defaultModelSelection: modelSelection },
    });
    const home = yield* sourceRpc[WS_METHODS.captainsFleetChorus]({}).pipe(
      Stream.filter((status) => status.state === "ready"),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
    NodeAssert.equal(home.state, "ready");
    NodeAssert.ok(home.home?.threadId);
    let chorusThread = home.home.threadId;
    const duet = yield* destinationRpc[WS_METHODS.captainsCreate]({
      captainId: duetId,
      name: "Delivery drill Duet",
      role: "",
      instructions: "",
      avatar: { preset: "circle", color: "orange" },
      scopedProjectIds: [],
      reportPolicy: "context",
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
    });
    const environmentId = destination.descriptor.environmentId;
    let destinationOnline = true;
    const proxy = yield* Effect.promise(() =>
      startProxy(
        () => (destinationOnline ? destination : undefined),
        (id) => {
          const row = intent(source, id);
          NodeAssert.equal(row.environment_id, environmentId, "Intent destination before I/O");
          NodeAssert.equal(row.duet_id, duetId, "Intent Duet before I/O");
        },
        resources,
      ),
    );
    yield* link(sourceRpc, destination, proxy.origin);
    let mcp = yield* openChorusMcp(source, sourceRpc, chorusThread, credentialFile);
    let baselineRuns = chorusRuns(source, chorusThread);
    const send = (message: string, retry: { clientRequestId?: string; requestId?: string } = {}) =>
      Effect.promise((signal) =>
        mcp(
          "duet_send",
          { environmentId, duetId, mode: "queue", message, ...retry },
          DuetSendResult,
          signal,
        ),
      );
    const status = Effect.fn("ChorusDeliveryFaults.status")(function* (requestId: string) {
      const { routes } = yield* Effect.promise((signal) =>
        mcp("duet_route_status", { requestId }, DuetRouteStatusResult, signal),
      );
      NodeAssert.equal(routes.length, 1);
      return routes[0]!;
    });
    const verifyTerminal = Effect.fn("ChorusDeliveryFaults.verifyTerminal")(function* (
      id: string,
      message: string,
      attempts: number,
    ) {
      const row = yield* Effect.promise(() => waitForTerminal(source, id));
      NodeAssert.equal(row.attempts, attempts);
      const receipt = expectDispatches(destination, message, 1);
      NodeAssert.ok(receipt.settled_run_id);
      const confirmed = yield* status(id);
      NodeAssert.equal(confirmed.runId, receipt.settled_run_id);
      const age = expectTerminal(confirmed, id, receipt);
      NodeAssert.equal(chorusRuns(source, chorusThread), baselineRuns, "A route woke Chorus");
      return { receipt, age };
    });

    const a = "Accept this assignment and drop the delivery acknowledgment.";
    proxy.faults.set(a, "ack");
    const lostAck = routeId(yield* send(a), "confirmation_pending");
    expectPending(source, lostAck);
    const [dropped] = proxy.expect(lostAck, ["dropped-ack"]);
    NodeAssert.ok(dropped?.messageId);
    NodeAssert.equal(expectDispatches(destination, a, 1).message_id, dropped.messageId);
    NodeAssert.equal(routeId(yield* status(lostAck), "confirmation_pending"), lostAck);
    yield* Effect.promise(() =>
      watchValue(
        destination.directory,
        () => {
          const receipt = expectDispatches(destination, a, 1);
          return receipt.settled_run_id == null ? undefined : receipt;
        },
        "Duet did not finish the accepted assignment before rollover",
      ),
    );

    destinationOnline = false;
    yield* Effect.promise(() => destination.stop());
    destination = yield* Effect.promise(() => start(destination.home, resources));
    destinationOnline = true;
    NodeAssert.equal(destination.descriptor.environmentId, environmentId);
    destinationRpc = yield* connect(destination);
    const nextDuet = yield* destinationRpc[WS_METHODS.captainsResetConversation]({
      captainId: duetId,
      expectedThreadId: duet.primaryThreadId,
    });
    NodeAssert.notEqual(nextDuet.primaryThreadId, duet.primaryThreadId);
    const unlinked = yield* sourceRpc[WS_METHODS.peerLinksUnlink]({ environmentId });
    NodeAssert.ok(unlinked.removed && unlinked.endedThere, "Unlink must revoke the old peer grant");
    yield* link(sourceRpc, destination, proxy.origin);
    proxy.holdReceipts.delete(lostAck);
    const ackResult = yield* verifyTerminal(lostAck, a, 1);
    NodeAssert.equal(ackResult.receipt.message_id, dropped.messageId);
    NodeAssert.equal(ackResult.receipt.thread_id, duet.primaryThreadId);
    proxy.expect(lostAck, ["dropped-ack"]);
    yield* Console.log(
      `PASS (a) lost acknowledgment: 1 dispatch, confirmation_pending -> terminal/completed after destination restart, rollover, and relink (${ackResult.age} ms to confirmation).`,
    );

    const b = "Drop this assignment before it reaches the Duet.";
    proxy.faults.set(b, "request");
    const lostRequest = routeId(yield* send(b), "confirmation_pending");
    yield* Effect.promise(() => waitForMissingReceipt(source, lostRequest));
    expectPending(source, lostRequest);
    expectDispatches(destination, b, 0);
    proxy.expect(lostRequest, ["blocked-request"]);
    proxy.faults.delete(b);
    const retriedB = yield* send(b, { requestId: lostRequest });
    NodeAssert.equal(retriedB.requestId, lostRequest);
    const requestResult = yield* verifyTerminal(lostRequest, b, 2);
    proxy.expect(lostRequest, ["blocked-request", "forwarded"]);
    yield* Console.log(
      `PASS (b) lost request: 0 dispatches after the worker checked, 1 after explicit retry; confirmation_pending -> terminal/completed (${requestResult.age} ms).`,
    );

    const sendsBeforeCrash = proxy.count();
    const crashing = source;
    const crashSend = yield* send(crashMessage).pipe(Effect.exit, Effect.forkScoped);
    const crashedRequest = yield* Effect.raceFirst(
      Effect.promise(() => crashing.beforeDelivery),
      Fiber.join(crashSend).pipe(
        Effect.flatMap((exit) =>
          Effect.die(new Error("Crash hook was not reached", { cause: exit })),
        ),
      ),
    );
    const saved = expectPending(crashing, crashedRequest);
    NodeAssert.equal(saved.environment_id, environmentId);
    NodeAssert.equal(saved.duet_id, duetId);
    NodeAssert.equal(proxy.count(), sendsBeforeCrash, "Crash hook must run before network I/O");
    expectDispatches(destination, crashMessage, 0);
    yield* Effect.promise(() => crashing.stop("SIGKILL"));
    NodeAssert.ok(Exit.isFailure(yield* Fiber.join(crashSend)), "Killed sender cannot answer");
    source = yield* Effect.promise(() => start(crashing.home, resources));
    NodeAssert.equal(source.descriptor.environmentId, crashing.descriptor.environmentId);
    NodeAssert.equal(chorusRuns(source, chorusThread), baselineRuns);
    NodeAssert.equal(expectPending(source, crashedRequest).sent_at, saved.sent_at);
    NodeAssert.equal(typeof saved.attempt_lease_until, "string");
    yield* Effect.promise(() =>
      waitForMissingReceipt(source, crashedRequest, String(saved.attempt_lease_until)),
    );
    expectDispatches(destination, crashMessage, 0);
    proxy.expect(crashedRequest, []);
    sourceRpc = yield* connect(source);
    yield* Effect.promise(() => waitForQuietConversation(source, chorusThread));
    const nextChorus = yield* sourceRpc[WS_METHODS.captainsResetConversation]({
      captainId: CaptainId.make("chorus"),
      expectedThreadId: chorusThread,
    });
    NodeAssert.notEqual(nextChorus.primaryThreadId, chorusThread);
    chorusThread = nextChorus.primaryThreadId;
    mcp = yield* openChorusMcp(source, sourceRpc, chorusThread, credentialFile);
    baselineRuns = chorusRuns(source, chorusThread);
    const retriedC = yield* send(crashMessage, { requestId: crashedRequest });
    NodeAssert.equal(retriedC.requestId, crashedRequest);
    const crashResult = yield* verifyTerminal(crashedRequest, crashMessage, 2);
    proxy.expect(crashedRequest, ["forwarded"]);
    yield* Console.log(
      `PASS (c) SIGKILL before send: 0 dispatches through source restart and receipt check, 1 after explicit retry in the new Chorus conversation; confirmation_pending -> terminal/completed (${crashResult.age} ms).`,
    );

    const d = "Retry this accepted assignment with the same client request ID.";
    const key = { clientRequestId: NodeCrypto.randomUUID() };
    proxy.faults.set(d, "ack");
    const repeated = routeId(yield* send(d, key), "confirmation_pending");
    expectPending(source, repeated);
    const [original] = proxy.expect(repeated, ["dropped-ack"]);
    NodeAssert.equal(expectDispatches(destination, d, 1).message_id, original?.messageId);
    const replayed = yield* send(d, key);
    NodeAssert.equal(routeId(replayed, "accepted"), repeated);
    NodeAssert.ok(original?.messageId);
    NodeAssert.equal(replayed.messageId, original.messageId);
    proxy.holdReceipts.delete(repeated);
    const repeatResult = yield* verifyTerminal(repeated, d, 2);
    const settledReplay = yield* send(d, key);
    expectTerminal(settledReplay, repeated, repeatResult.receipt);
    proxy.expect(repeated, ["dropped-ack", "forwarded"]);
    yield* Console.log(
      `PASS (d) same clientRequestId: 1 dispatch across two delivery calls and a settled retry; confirmation_pending -> accepted -> terminal/completed (${repeatResult.age} ms).`,
    );
    NodeAssert.equal(
      readRow(destination, "SELECT count(*) AS total FROM chorus_incoming_routes")?.total,
      4,
    );
    NodeAssert.equal(
      readRow(source, "SELECT count(*) AS total FROM chorus_delivery_intents")?.total,
      4,
    );
  }).pipe(Effect.scoped, Effect.timeout("3 minutes")),
);
