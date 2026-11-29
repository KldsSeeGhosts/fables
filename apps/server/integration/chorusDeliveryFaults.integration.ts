// @effect-diagnostics nodeBuiltinImport:off globalFetch:off -- Standalone drill owns real subprocesses, sockets and SQLite readers.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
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
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import { PersistedServerRuntimeState } from "../src/serverRuntimeState.ts";

const bin = NodeURL.fileURLToPath(new URL("../src/bin.ts", import.meta.url));
const loopback = "127.0.0.1";
const modelSelection = { instanceId: ProviderInstanceId.make("devReplay"), model: "multi-turn" };
const duetId = CaptainId.make("delivery-fault-drill");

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

async function start(home: string, resources: AsyncDisposableStack) {
  const directory = NodePath.join(home, "userdata");
  await NodeFSP.mkdir(directory, { recursive: true });
  const stateFile = NodePath.join(directory, "server-runtime.json");
  await NodeFSP.rm(stateFile, { force: true });
  // The CLI does not accept port 0, so release a system-assigned port just before spawn.
  const reservation = NodeNet.createServer();
  const port = await listen(reservation);
  await reservation[Symbol.asyncDispose]();
  const token = NodeCrypto.randomBytes(32).toString("hex");
  const child = NodeChildProcess.spawn(
    process.execPath,
    [
      "--max-old-space-size=512",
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
        DO_NOT_TRACK: "1",
        T3CODE_HOME: home,
        T3CODE_DEV_AUTH_TOKEN: token,
      },
      stdio: ["ignore", "ignore", "inherit"],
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
  const stop = async (signal: NodeJS.Signals = "SIGTERM") => {
    if (closed.signal.aborted) return;
    const force = () => child.kill("SIGKILL");
    const deadline = AbortSignal.timeout(5_000);
    deadline.addEventListener("abort", force);
    child.kill(signal);
    await exited;
    deadline.removeEventListener("abort", force);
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
    const source = yield* Effect.promise(() => start(NodePath.join(root, "chorus"), resources));
    const destination = yield* Effect.promise(() => start(NodePath.join(root, "duet"), resources));
    const sourceRpc = yield* connect(source);
    const destinationRpc = yield* connect(destination);
    yield* sourceRpc[WS_METHODS.serverUpdateSettings]({
      patch: {
        linkedEnvironmentsEnabled: true,
        chorusHome: true,
        defaultModelSelection: modelSelection,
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
    yield* destinationRpc[WS_METHODS.captainsCreate]({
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
    yield* link(sourceRpc, destination, destination.origin);
    yield* Console.log("PASS: Two isolated servers linked.");
  }).pipe(Effect.scoped, Effect.timeout("2 minutes")),
);
