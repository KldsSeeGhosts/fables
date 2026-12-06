import * as NodeAssert from "node:assert/strict";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The drill owns and signals real child PIDs.
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Fixture credentials and SQL hashes are local to this CLI.
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Watch writes from other processes, including SQLite WAL.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Profile setup and cleanup run outside the Effect scope.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- This CLI passes native paths to Node SQLite and child processes.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  CaptainId,
  ExecutionEnvironmentDescriptor,
  ORCHESTRATION_PROTOCOL_VERSION,
  ProviderInstanceId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import { RouteDeliveryResult, routeDeliveryTool } from "../src/captains/chorusRouteProtocol.ts";
import * as ServerEnvironment from "../src/environment/ServerEnvironment.ts";
import * as PeerLinks from "../src/peer/PeerLinks.ts";
import * as PeerMcpClient from "../src/peer/PeerMcpClient.ts";
import { PersistedServerRuntimeState } from "../src/serverRuntimeState.ts";

const bin = NodeURL.fileURLToPath(new URL("../src/bin.ts", import.meta.url));
const modelSelection = { instanceId: ProviderInstanceId.make("devReplay"), model: "multi-turn" };
const duetId = CaptainId.make("restore-drill-duet");
const message = "One restore drill assignment.";
const decodeRuntimeState = Schema.decodePromise(Schema.fromJsonString(PersistedServerRuntimeState));

function watchValue<A>(directory: string, read: () => Promise<A | undefined>, label: string) {
  return new Promise<A>((resolve, reject) => {
    const controller = new AbortController();
    const watcher = NodeFS.watch(
      directory,
      { signal: controller.signal, persistent: false },
      check,
    );
    const deadline = AbortSignal.timeout(30_000);
    const finish = (outcome: () => void) => {
      if (controller.signal.aborted) return;
      controller.abort();
      outcome();
    };
    deadline.addEventListener("abort", () => finish(() => reject(new Error(label))), {
      signal: controller.signal,
    });
    watcher.on("error", (error) => finish(() => reject(error)));
    function check() {
      void read().then(
        (value) => {
          if (value !== undefined) finish(() => resolve(value));
        },
        (error) => finish(() => reject(error)),
      );
    }
    check();
  });
}

async function http<A>(url: string, schema: Schema.Decoder<A>, token?: string, payload?: object) {
  // @effect-diagnostics-next-line globalFetch:off -- Node-side launcher setup uses the same HTTP helper as the drill.
  const response = await fetch(url, {
    ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    ...(payload === undefined
      ? {}
      : {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(payload),
        }),
    signal: AbortSignal.timeout(15_000),
  });
  NodeAssert.ok(response.ok, `${new URL(url).pathname} returned HTTP ${response.status}`);
  return Schema.decodeUnknownPromise(schema)(await response.json());
}

async function start(root: string, name: string, resources: AsyncDisposableStack) {
  const home = NodePath.join(root, name);
  const directory = NodePath.join(home, "userdata");
  await NodeFSP.mkdir(directory, { recursive: true });
  const port = await new Promise<number>((resolve, reject) => {
    const socket = NodeNet.createServer().once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const address = socket.address();
      NodeAssert.ok(address && typeof address !== "string");
      socket.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
  const token = NodeCrypto.randomBytes(32).toString("hex");
  const child = NodeChildProcess.spawn(
    process.execPath,
    [
      "--max-old-space-size=512",
      bin,
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--dev-url",
      "http://127.0.0.1:1",
    ],
    {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        USERPROFILE: home,
        APPDATA: home,
        LOCALAPPDATA: home,
        DO_NOT_TRACK: "1",
        T3CODE_HOME: home,
        T3CODE_DEV_AUTH_TOKEN: token,
      },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const stop = async () => {
    const deadline = AbortSignal.timeout(5_000);
    const force = () => child.kill("SIGKILL");
    deadline.addEventListener("abort", force);
    child.kill("SIGTERM");
    await exited;
    deadline.removeEventListener("abort", force);
  };
  resources.defer(stop);
  const { origin } = await Promise.race([
    watchValue(
      directory,
      async () => {
        const state = await NodeFSP.readFile(
          NodePath.join(directory, "server-runtime.json"),
          "utf8",
        ).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
        return state === undefined ? undefined : decodeRuntimeState(state);
      },
      `${name} did not publish its runtime state`,
    ),
    new Promise<never>((_, reject) => child.once("error", reject)),
    exited.then(() => {
      throw new Error(`${name} exited before publishing its runtime state`);
    }),
  ]);
  const descriptor = await http(
    `${origin}/.well-known/t3/environment`,
    ExecutionEnvironmentDescriptor,
  );
  return {
    home,
    directory,
    dbPath: NodePath.join(directory, "statev2.sqlite"),
    token,
    origin,
    descriptor,
    stop,
  };
}

type Server = Awaited<ReturnType<typeof start>>;

const connect = Effect.fn("PersistentHomeRestore.connect")(function* (server: Server) {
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

function query(path: string, sql: string) {
  using db = new NodeSqlite.DatabaseSync(path, { readOnly: true, timeout: 5_000 });
  return db.prepare(sql).get();
}

const captain = (server: Server) =>
  query(server.dbPath, "SELECT primary_thread_id, archived_at FROM captains WHERE kind = 'chorus'");

const firstHomeStatus = (rpc: Effect.Success<ReturnType<typeof connect>>) =>
  rpc[WS_METHODS.captainsFleetChorus]({}).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

await using resources = new AsyncDisposableStack();
const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fables-restore-"));
resources.defer(() => NodeFSP.rm(root, { recursive: true, force: true }));

await Effect.runPromise(
  Effect.gen(function* () {
    const original = yield* Effect.promise(() => start(root, "original", resources));
    const destination = yield* Effect.promise(() => start(root, "destination", resources));
    const originalRpc = yield* connect(original);
    const destinationRpc = yield* connect(destination);
    yield* originalRpc[WS_METHODS.serverUpdateSettings]({
      patch: {
        linkedEnvironmentsEnabled: true,
        chorusHome: true,
        defaultModelSelection: modelSelection,
      },
    });
    yield* destinationRpc[WS_METHODS.serverUpdateSettings]({
      patch: { linkedEnvironmentsEnabled: true, defaultModelSelection: modelSelection },
    });
    const home = yield* firstHomeStatus(originalRpc);
    NodeAssert.equal(home.state, "ready");
    NodeAssert.ok(home.home?.threadId);
    const sender = {
      environmentId: original.descriptor.environmentId,
      threadId: home.home.threadId,
      title: "Chorus",
    };
    const duet = yield* destinationRpc[WS_METHODS.captainsCreate]({
      captainId: duetId,
      name: "Restore drill Duet",
      role: "",
      instructions: "",
      avatar: { preset: "circle", color: "orange" },
      scopedProjectIds: [],
      reportPolicy: "context",
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
    });
    const link = (
      rpc: Effect.Success<ReturnType<typeof connect>>,
      access: "full-access" | "read-only",
    ) =>
      Effect.gen(function* () {
        const { credential } = yield* Effect.promise(() =>
          http(
            `${destination.origin}/api/auth/pairing-token`,
            Schema.Struct({ credential: Schema.String }),
            destination.token,
            { purpose: "peer-link", access },
          ),
        );
        return yield* rpc[WS_METHODS.peerLinksLink]({
          url: destination.origin,
          pairingCode: credential,
          access,
        });
      });
    const linked = yield* link(originalRpc, "full-access");
    const secret = query(original.dbPath, "SELECT secret_name FROM peer_environment_links");
    NodeAssert.equal(typeof secret?.secret_name, "string");
    const linkToken = yield* Effect.promise(() =>
      NodeFSP.readFile(
        NodePath.join(original.directory, "secrets", `${secret?.secret_name}.bin`),
        "utf8",
      ),
    );
    const requestId = NodeCrypto.randomUUID();
    const hash = (parts: string[]) =>
      NodeCrypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
    const fingerprint = hash([destination.descriptor.environmentId, duetId, "queue", message]);
    // Keep the original sender from receiving the acknowledgement or checking the receipt.
    yield* originalRpc[WS_METHODS.serverUpdateSettings]({
      patch: { linkedEnvironmentsEnabled: false },
    });
    const sentAt = DateTime.formatIso(yield* DateTime.now);
    {
      using db = new NodeSqlite.DatabaseSync(original.dbPath, { timeout: 5_000 });
      db.prepare(`
        INSERT INTO chorus_delivery_intents (
          request_id, source_captain_id, source_environment_id, environment_id, duet_id,
          fingerprint, sent_at, attempts
        ) VALUES (?, 'chorus', ?, ?, ?, ?, ?, 1)
      `).run(
        requestId,
        sender.environmentId,
        destination.descriptor.environmentId,
        duetId,
        fingerprint,
        sentAt,
      );
    }

    const receipt = yield* PeerMcpClient.PeerMcpClient.pipe(
      Effect.flatMap((client) =>
        client.call({
          environmentId: destination.descriptor.environmentId,
          tool: routeDeliveryTool,
          arguments: { requestId, duetId, mode: "queue", message },
          limits: { runtimeMode: "approval-required", interactionMode: "default" },
          sender,
          senderCaptainKind: "chorus",
          success: RouteDeliveryResult,
        }),
      ),
      Effect.provide(
        PeerMcpClient.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(original.descriptor.environmentId),
              getDescriptor: Effect.succeed(original.descriptor),
            }),
          ),
          Layer.provide(
            Layer.mock(PeerLinks.PeerLinks)({
              resolve: () =>
                Effect.succeed({
                  link: linked,
                  url: destination.origin,
                  token: linkToken,
                  capabilities: destination.descriptor.capabilities,
                  descriptor: destination.descriptor,
                }),
              recordOutcome: () => Effect.void,
              recordExpiry: () => Effect.void,
            }),
          ),
        ),
      ),
    );
    NodeAssert.ok("messageId" in receipt, "The Duet must accept the assignment");
    NodeAssert.equal(receipt.threadId, duet.primaryThreadId);

    const restoredDirectory = NodePath.join(root, "restored", "userdata");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(restoredDirectory, { recursive: true });
      const snapshot = NodePath.join(root, "snapshot.sqlite");
      using reader = new NodeSqlite.DatabaseSync(original.dbPath, {
        readOnly: true,
        timeout: 5_000,
      });
      await NodeSqlite.backup(reader, snapshot);
      await NodeFSP.copyFile(snapshot, NodePath.join(restoredDirectory, "statev2.sqlite"));
    });

    const restored = yield* Effect.promise(() => start(root, "restored", resources));
    NodeAssert.notEqual(restored.origin, original.origin);
    NodeAssert.notEqual(restored.descriptor.environmentId, original.descriptor.environmentId);
    yield* Console.log(
      "PASS: The restored server is live on a separate port with a new environment ID.",
    );

    const restoredRpc = yield* connect(restored);
    NodeAssert.equal((yield* firstHomeStatus(restoredRpc)).state, "unconfigured");
    NodeAssert.ok(captain(restored)?.archived_at);
    NodeAssert.equal(captain(original)?.archived_at, null);
    yield* restoredRpc[WS_METHODS.serverUpdateSettings]({
      patch: { linkedEnvironmentsEnabled: true },
    });
    yield* link(restoredRpc, "read-only");
    const confirmed = yield* Effect.promise(() =>
      watchValue(
        restored.directory,
        async () => {
          const row = query(
            restored.dbPath,
            "SELECT attempts, message_id FROM chorus_delivery_intents",
          );
          return row?.message_id == null ? undefined : row;
        },
        "The standby did not reconcile the original destination receipt",
      ),
    );
    NodeAssert.equal(confirmed.message_id, receipt.messageId);
    NodeAssert.equal(confirmed.attempts, 1);
    const deliveryCount = () =>
      query(destination.dbPath, "SELECT count(*) AS total FROM chorus_incoming_routes")?.total;
    NodeAssert.equal(deliveryCount(), 1);
    yield* Console.log(
      "PASS: The archived standby reconciled the original receipt without another attempt or destination dispatch.",
    );

    yield* originalRpc[WS_METHODS.serverUpdateSettings]({ patch: { chorusHome: false } });
    NodeAssert.equal((yield* firstHomeStatus(originalRpc)).state, "unconfigured");
    NodeAssert.ok(captain(original)?.archived_at);
    NodeAssert.ok(captain(restored)?.archived_at);
    yield* Effect.promise(original.stop);
    yield* Console.log(
      "PASS: Only the original was eligible to dispatch before it was disabled and stopped.",
    );

    yield* restoredRpc[WS_METHODS.serverUpdateSettings]({ patch: { chorusHome: true } });
    const recovered = yield* firstHomeStatus(restoredRpc);
    NodeAssert.equal(recovered.state, "ready");
    NodeAssert.equal(recovered.home?.threadId, sender.threadId);
    NodeAssert.equal(recovered.home?.environmentId, restored.descriptor.environmentId);
    NodeAssert.equal(captain(restored)?.archived_at, null);
    NodeAssert.equal(deliveryCount(), 1);
    yield* Console.log(
      "PASS: Explicit activation recovered the Chorus conversation without replaying the route.",
    );
  }).pipe(Effect.scoped, Effect.timeout("2 minutes")),
);
