import * as DocumentText from "../provider/DocumentText.ts";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CaptainId,
  type CaptainScratchLineageSnapshot,
  CommandId,
  ProviderDriverKind,
  EnvironmentId,
  managedPolicyDeniedMessage,
  EventId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type SourceControlCloneRepositoryInput,
  ProjectId,
  OrchestratorMcpFailure,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HandoffTestkit from "./handoff/ThreadHandoff.testkit.ts";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as CaptainStore from "../captains/CaptainStore.ts";
import * as ScratchLineage from "../captains/ScratchLineage.ts";
import {
  launchTool,
  receiptTool,
  ScratchDeliveryResult,
  ScratchReceiptResult,
  ThreadLaunchResult,
} from "../captains/scratchLineageProtocol.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import type { ProjectionTimelinePageOptions } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { layerNoTaskFolders } from "../orchestration-v2/ProviderTurnStartService.testkit.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as RemoteDelegation from "./RemoteDelegation.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerLinkRequests from "./PeerLinkRequests.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as ThreadImportService from "../orchestration-v2/ThreadImportService.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box");
const boxProject = ProjectId.make("project:box");
const boxScratch = ProjectId.make("project:box-scratch");
const boxThread = ThreadId.make("thread:box-auto");
const boxRun = RunId.make("run:box-auto");
const chorusThread = ThreadId.make("captain:chorus:0");
const duetThread = ThreadId.make("captain:duet:0");
const rolledChorusThread = ThreadId.make("captain:chorus:1");

/** What B's thread service was asked to do. */
interface Seen {
  readonly sends: ReadonlyArray<ThreadManagement.ThreadManagementSendInput>;
  readonly waits: ReadonlyArray<ThreadManagement.ThreadManagementWaitInput>;
  readonly reads: ReadonlyArray<ProjectionTimelinePageOptions>;
  readonly launches: ReadonlyArray<ThreadLaunch.ThreadLaunchInput>;
  readonly projects: ReadonlyArray<ProjectService.ProjectCreateInput>;
  readonly clones: ReadonlyArray<SourceControlCloneRepositoryInput>;
  /** Commands dispatched and delegated-task stops, as `<type> <threadId>`. */
  readonly stops: ReadonlyArray<string>;
}
const nothingSeen: Seen = {
  sends: [],
  waits: [],
  reads: [],
  launches: [],
  projects: [],
  clones: [],
  stops: [],
};

/** The box user's own thread, which no link started. */
const usersThread = ThreadId.make("thread:box-users-own");

/**
 * B's threads: one `auto` thread in `boxProject` that the laptop's link
 * started, whose run finishes on the third wait, and the box user's own.
 * Every send and wait is recorded.
 */
const boxThreads = (seen: Ref.Ref<Seen>, linkSession: Ref.Ref<string>) => {
  const base = { ...liveThreadShell(boxThread, { runtimeMode: "auto" }), projectId: boxProject };
  const linked = Ref.get(linkSession).pipe(
    Effect.map((sessionId) => ({ ...base, linkOrigin: { sessionId, label: "T3 Code · Laptop" } })),
  );
  const users = { ...liveThreadShell(usersThread, { runtimeMode: "auto" }), projectId: boxProject };
  const run = (status: OrchestrationV2Run["status"]) =>
    ({
      id: boxRun,
      ordinal: 1,
      status,
      modelSelection: base.modelSelection,
      requestedAt: base.createdAt,
      startedAt: null,
      completedAt: null,
    }) as unknown as OrchestrationV2Run;
  const shellOf = (threadId: ThreadId): Effect.Effect<OrchestrationV2ThreadShell | null> =>
    threadId === boxThread ? linked : Effect.succeed(threadId === usersThread ? users : null);
  const projectionOf = (threadId: ThreadId) =>
    shellOf(threadId).pipe(
      Effect.map(
        (thread) =>
          ({ thread, runs: [run("running")], runtimeRequests: [], providerTurns: [] }) as never,
      ),
    );
  return Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: shellOf,
    getProjectThreadRecords: (input) => projectionOf(input.threadId),
    getThreadRecords: (threadId) => projectionOf(threadId),
    getRunCount: () => Effect.succeed(1),
    getTimelinePage: (_threadId, options) =>
      Ref.update(seen, (current) => ({ ...current, reads: [...current.reads, options] })).pipe(
        Effect.as({ items: [], totalItems: 0, hasMore: false, hasEarlier: false }),
      ),
    listProjectThreads: () => linked.pipe(Effect.map((shell) => [shell] as never)),
    getShellSnapshot: () => linked.pipe(Effect.map((shell) => ({ threads: [shell] }) as never)),
    sendToThread: (input) =>
      Ref.update(seen, (current) => ({ ...current, sends: [...current.sends, input] })).pipe(
        Effect.as({ run: run("running"), delivery: "started" } as never),
      ),
    dispatch: (command) =>
      Ref.update(seen, (current) => ({
        ...current,
        stops: [
          ...current.stops,
          `${command.type} ${"threadId" in command ? command.threadId : ""}`,
        ],
      })).pipe(
        // The stop asks the provider to interrupt the thread's running turn.
        Effect.as({
          sequence: 0,
          storedEvents: [
            {
              sequence: 1,
              commandId: command.commandId,
              event: {
                type: "turn-item.updated",
                runId: boxRun,
                payload: {
                  type: "run_interrupt_request",
                  providerTurnId: "provider-turn:box-auto",
                },
              },
            },
          ],
        } as never),
      ),
    stopDelegatedTasks: (input) =>
      Ref.update(seen, (current) => ({
        ...current,
        stops: [...current.stops, `delegated-tasks.stop ${input.threadId}`],
      })),
    waitForThread: (input) =>
      Ref.update(seen, (current) => ({ ...current, waits: [...current.waits, input] })).pipe(
        Effect.as({ threadId: input.threadId, run: run("completed"), timedOut: false }),
      ),
  });
};

/** B launches whatever it is asked to, and records it. */
const boxLaunches = (seen: Ref.Ref<Seen>) =>
  Layer.mock(ThreadLaunch.ThreadLaunchService)({
    launch: (input) =>
      Ref.update(seen, (current) => ({ ...current, launches: [...current.launches, input] })).pipe(
        Effect.as({
          threadId: input.threadId,
          projection: {
            thread: {
              id: input.threadId,
              projectId: input.projectId,
              modelSelection: input.modelSelection,
              title: input.title,
            },
            runs: [],
          },
          resumed: false,
        } as unknown as ThreadLaunch.ThreadLaunchResult),
      ),
  });

/** B clones and registers whatever it is asked to, and records it. */
const boxProjects = (seen: Ref.Ref<Seen>) =>
  Layer.merge(
    Layer.mock(ProjectService.ProjectService)({
      getById: (id) =>
        Effect.succeed(
          id === boxProject || id === boxScratch
            ? Option.some({
                id,
                title: id === boxScratch ? "No project" : "t3code",
                workspaceRoot: id === boxScratch ? "/box/scratch" : "/box/t3code",
                defaultModelSelection: null,
                ...(id === boxScratch ? { defaultThreadEnvMode: "worktree" as const } : {}),
                scripts: [],
                createdAt: "2026-10-18T00:00:00.000Z",
                updatedAt: "2026-10-18T00:00:00.000Z",
                deletedAt: null,
              })
            : Option.none(),
        ),
      create: (input) =>
        Ref.update(seen, (current) => ({
          ...current,
          projects: [...current.projects, input],
        })).pipe(
          Effect.as({
            id: input.projectId,
            title: input.title,
            workspaceRoot: input.workspaceRoot,
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-10-18T00:00:00.000Z",
            updatedAt: "2026-10-18T00:00:00.000Z",
            deletedAt: null,
          }),
        ),
    }),
    Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({
      cloneRepository: (input) =>
        Ref.update(seen, (current) => ({ ...current, clones: [...current.clones, input] })).pipe(
          Effect.as({
            cwd: input.destinationPath,
            remoteUrl: "https://github.com/pingdotgg/t3code.git",
            repository: null,
          }),
        ),
    }),
  );

/**
 * The orchestrator and project toolkits on B's real `/mcp`, behind its real
 * OAuth. `linkSession` is filled in once A links, so B's fixture thread reads
 * as one that link started.
 */
const serveBox = (seen: Ref.Ref<Seen>, linkSession: Ref.Ref<string>) =>
  servePeer(
    box,
    Layer.mergeAll(
      McpHttpServer.layerOrchestratorToolkit,
      McpHttpServer.layerProjectRegistration,
      McpHttpServer.layerThreadToolkit,
    ).pipe(
      Layer.provide(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(boxThreads(seen, linkSession)),
      Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
      Layer.provide(boxLaunches(seen)),
      Layer.provide(
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          ensureScratchProject: Effect.succeed({ projectId: boxScratch }),
        }),
      ),
      Layer.provide(Layer.merge(layerNoTaskFolders, Layer.mock(GitVcsDriver.GitVcsDriver)({}))),
      Layer.provide(boxProjects(seen)),
      Layer.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-peer-forwarding-box-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
      Layer.provide(NodeServices.layer),
      Layer.provide(
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
      ),
      Layer.provide(Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({})),
      Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
      Layer.provide(Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({})),
      Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
      Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
      Layer.provide(
        Layer.merge(
          Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
          Layer.merge(
            Layer.mock(ThreadImportService.ThreadImportService)({}),
            HandoffTestkit.layerUnused,
          ),
        ),
      ),
      Layer.provide(Layer.mock(PeerLinks.PeerLinks)({ disabled: undefined })),
    ),
  );

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "peer-forwarding-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "peer-forwarding-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

/**
 * Environment A: its own orchestrator toolkit with forwarding, and a thread
 * caller whose modes the test picks. Its local threads never matter here.
 */
const makeLaptop = Effect.gen(function* () {
  const linking = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
  const realPeer = Context.get(linking, PeerMcpClient.PeerMcpClient);
  const loseReply = yield* Ref.make(false);
  const dropsReceipt = yield* Ref.make(false);
  const ids = yield* Ref.make<ReadonlyArray<string>>([]);
  const peer = PeerMcpClient.PeerMcpClient.of({
    call: (input) =>
      Effect.gen(function* () {
        if (input.tool === receiptTool && (yield* Ref.get(dropsReceipt))) {
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Peer disconnected.",
          });
        }
        const response = yield* realPeer.call(input);
        if (input.tool === launchTool && typeof input.arguments.requestId === "string") {
          const requestId = input.arguments.requestId;
          yield* Ref.update(ids, (current) => [...current, requestId]);
          if (yield* Ref.getAndSet(loseReply, false)) {
            yield* Ref.set(dropsReceipt, true);
            return yield* new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "Reply lost after commit.",
            });
          }
        }
        return response;
      }),
  });
  const layerLinking = Layer.succeedContext(
    Context.add(linking, PeerMcpClient.PeerMcpClient, peer),
  );
  const captainLayer = yield* Layer.merge(CaptainStore.layer, ScratchLineage.layer).pipe(
    Layer.provideMerge(layerLinking),
    Layer.build,
  );
  const store = Context.get(captainLayer, CaptainStore.CaptainStore);
  const chorus = {
    id: CaptainId.make("chorus"),
    primaryThreadId: chorusThread,
    name: "Chorus",
    role: "",
    instructions: "",
    avatar: { preset: "compass", color: "violet" },
    scopedProjectIds: [],
    earlierThreadIds: [],
    kind: "chorus",
    coordinatorOnly: true,
    reportPolicy: "react",
    createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z",
    archivedAt: null,
  } as const;
  yield* store.save(chorus);
  yield* store.save({
    ...chorus,
    id: CaptainId.make("duet"),
    primaryThreadId: duetThread,
    name: "Duet",
    kind: "duet",
  });
  const layerHere = Layer.mergeAll(
    McpHttpServer.layerOrchestratorToolkit,
    McpHttpServer.layerProjectRegistration,
    McpHttpServer.layerThreadToolkit,
  ).pipe(
    Layer.provide(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
    Layer.provide(Layer.mock(ThreadLaunch.ThreadLaunchService)({})),
    Layer.provide(
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/projects" }),
    ),
    Layer.provide(Layer.merge(layerNoTaskFolders, Layer.mock(GitVcsDriver.GitVcsDriver)({}))),
    Layer.provide(Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({})),
    Layer.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-peer-forwarding-laptop-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
    Layer.provide(NodeServices.layer),
    Layer.provide(PeerForwarding.layer),
    Layer.provide(Layer.succeedContext(captainLayer)),

    Layer.provide(NodeCrypto.layer),
    Layer.provideMerge(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(
            threadId === ThreadId.make("thread:laptop-from-desk")
              ? {
                  ...liveThreadShell(threadId, { runtimeMode: "full-access" }),
                  // Work another environment's link started on this laptop.
                  linkOrigin: { sessionId: "session:desk", label: "T3 Code · Desk" },
                }
              : liveThreadShell(
                  threadId,
                  threadId === ThreadId.make("thread:laptop-plan")
                    ? { runtimeMode: "full-access", interactionMode: "plan" }
                    : { runtimeMode: "full-access" },
                ),
          ),
        getProjectThreadRecords: ({ threadId }) =>
          Effect.succeed({
            thread: liveThreadShell(threadId, { runtimeMode: "full-access" }),
          } as never),
      }),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderRegistry.ProviderRegistry)({}),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        ServerSettings.layerTest(),
        // No thread here delegated to the box, so a send there is no follow-up.
        Layer.mock(RemoteDelegation.RemoteDelegation)({
          followUp: (_scope, _environmentId, _request, sent) => Effect.succeed(sent),
        }),
        Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
        Layer.merge(
          Layer.mock(ThreadImportService.ThreadImportService)({}),
          HandoffTestkit.layerUnused,
        ),
      ),
    ),
    Layer.fresh,
  );
  const here = yield* Layer.build(layerHere);
  const server = Context.get(here, McpServer.McpServer);
  const scopeOf = (
    caller: string,
    capabilities: ReadonlySet<McpInvocationContext.McpCapability> = new Set(["orchestration"]),
  ): McpInvocationContext.McpInvocationScope => ({
    environmentId: laptop.environmentId,
    requestNamespace: `provider-session:${caller}`,
    thread: {
      threadId: ThreadId.make(caller),
      providerSessionId: `provider-session:${caller}`,
      subagent: caller === "thread:laptop-solo",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    ...(caller === chorusThread || caller === rolledChorusThread
      ? { captain: true, chorus: true }
      : {}),
    ...(caller === duetThread ? { captain: true } : {}),
    capabilities,
    issuedAt: 1,
  });
  const call = (
    caller: string,
    name: string,
    args: Record<string, unknown>,
    capabilities?: ReadonlySet<McpInvocationContext.McpCapability>,
  ) =>
    server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          scopeOf(caller, capabilities),
        ),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
  const callAsClient = (name: string, args: Record<string, unknown>) =>
    server.callTool({ name, arguments: args }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        ...scopeOf("outside-client"),
        requestNamespace: "client:session-1",
        thread: undefined,
        client: { sessionId: "session-1", label: "claude.ai", access: "read-only" },
      }),
      Effect.provideService(McpSchema.McpServerClient, mcpClient),
    );
  return {
    links: Context.get(linking, PeerLinks.PeerLinks),
    peer: realPeer,
    lineage: Context.get(captainLayer, ScratchLineage.ScratchLineage),
    sourceSql: Context.get(linking, SqlClient.SqlClient),
    store,
    chorus,
    loseReply,
    dropsReceipt,
    ids,
    call,
    callAsClient,
  };
});

const failureOf = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

it.effect("an agent here works on a linked environment's threads within its own modes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop;
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);

      const listed = yield* a.call("thread:laptop-full", "t3_environment_links", {});
      expect(listed.structuredContent).toMatchObject({
        environmentId: laptop.environmentId,
        links: [
          { environmentId: box.environmentId, label: "Box", status: "reachable", access: "auto" },
        ],
      });

      const threads = yield* a.call("thread:laptop-full", "t3_thread_list", {
        environmentId: box.environmentId,
        projectId: boxProject,
      });
      expect(threads.isError).toBe(false);
      expect(threads.structuredContent).toMatchObject({
        projectId: boxProject,
        threads: [{ threadId: boxThread, runtimeMode: "auto" }],
      });

      // A full-access agent here is held to the link's `auto` there, which
      // the box's `auto` thread is within.
      const sent = yield* a.call("thread:laptop-full", "t3_thread_send", {
        environmentId: box.environmentId,
        threadId: boxThread,
        message: "Carry on there.",
        clientRequestId: "send-1",
      });
      expect(sent.isError).toBe(false);
      expect(sent.structuredContent).toMatchObject({ threadId: boxThread, delivery: "started" });
      // The box records which thread here sent it.
      expect((yield* Ref.get(seen)).sends[0]?.linkedSender).toEqual({
        environmentId: laptop.environmentId,
        threadId: "thread:laptop-full",
        title: "thread:laptop-full",
      });

      // A plan-mode agent here may not steer that thread there: the box
      // refuses it, because the call carries the agent's own modes.
      const planned = yield* a.call("thread:laptop-plan", "t3_thread_send", {
        environmentId: box.environmentId,
        threadId: boxThread,
        message: "Change course.",
      });
      expect(failureOf(planned)).toMatchObject({ code: "interaction_mode_escalation_denied" });
      expect((yield* Ref.get(seen)).sends).toHaveLength(1);

      // stop=true stops the thread there as its Stop button does: the whole
      // thread and the tasks it delegated, not just the running turn.
      const stopped = yield* a.call("thread:laptop-full", "t3_thread_interrupt", {
        environmentId: box.environmentId,
        threadId: boxThread,
        stop: true,
        clientRequestId: "stop-1",
      });
      expect(stopped.structuredContent).toMatchObject({
        threadId: boxThread,
        runId: boxRun,
        status: "interrupt_requested",
      });
      expect((yield* Ref.get(seen)).stops).toEqual([
        `thread.stop ${boxThread}`,
        `delegated-tasks.stop ${boxThread}`,
      ]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "a policy turning links off stops existing ones from reading threads or probing peers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const seen = yield* Ref.make<Seen>(nothingSeen);
        const linkSession = yield* Ref.make("");
        const b = yield* serveBox(seen, linkSession);
        const linking = yield* Layer.build(layerLinkingEnvironment(laptop));
        yield* linkTo(Context.get(linking, PeerLinks.PeerLinks), b);
        yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);

        const readThread = Effect.gen(function* () {
          const forwarding = yield* PeerForwarding.PeerForwarding;
          return yield* forwarding.readThread(
            {
              environmentId: laptop.environmentId,
              requestNamespace: "client:test",
              thread: undefined,
              client: { sessionId: "test", label: "Test", access: "full-access" },
              capabilities: new Set(["orchestration"]),
              issuedAt: 1,
            },
            box.environmentId,
            { threadId: boxThread },
          );
        }).pipe(
          Effect.provide(
            PeerForwarding.layer.pipe(
              Layer.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
            ),
          ),
        );
        yield* readThread.pipe(Effect.provideContext(linking));

        const policy = {
          organization: "Example Corp",
          lockedSettings: [],
          limits: { linkedEnvironments: false },
        };
        const locked = yield* Layer.build(
          layerLinkingEnvironment(
            laptop,
            Layer.succeed(
              ServerSecretStore.ServerSecretStore,
              Context.get(linking, ServerSecretStore.ServerSecretStore),
            ),
            Layer.succeed(SqlClient.SqlClient, Context.get(linking, SqlClient.SqlClient)),
            ServerSettings.layerTest({}, policy),
          ),
        );
        yield* Ref.set(b.probes, 0);
        yield* Ref.set(b.bearers, []);
        const read = yield* readThread.pipe(Effect.provideContext(locked), Effect.result);
        const links = yield* Context.get(locked, PeerLinks.PeerLinks).list;
        const message = managedPolicyDeniedMessage(policy.organization, "linked environments");
        expect.soft(read).toMatchObject({ _tag: "Failure", failure: { message } });
        expect
          .soft(links)
          .toMatchObject([
            { environmentId: box.environmentId, status: "unreachable", lastError: message },
          ]);
        expect.soft(yield* Ref.get(b.probes)).toBe(0);
        expect(yield* Ref.get(b.bearers)).toHaveLength(0);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("keeps a forwarded wait short and its retries scoped to the caller", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop;
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);

      const overCap = yield* a.call("thread:laptop-full", "t3_thread_wait", {
        environmentId: box.environmentId,
        threadId: boxThread,
        timeoutMs: 600_000,
      });
      expect(failureOf(overCap)).toMatchObject({ code: "invalid_request" });
      expect(failureOf(overCap)?.message).toContain("45000");
      expect((yield* Ref.get(seen)).waits).toEqual([]);

      const waited = yield* a.call("thread:laptop-full", "t3_thread_wait", {
        environmentId: box.environmentId,
        threadId: boxThread,
        timeoutMs: 45_000,
      });
      expect(waited.structuredContent).toEqual({
        threadId: boxThread,
        runId: boxRun,
        status: "completed",
        timedOut: false,
      });
      expect((yield* Ref.get(seen)).waits.map(({ timeoutMs }) => timeoutMs)).toEqual([45_000]);

      const send = (caller: string, clientRequestId: string) =>
        a.call(caller, "t3_thread_send", {
          environmentId: box.environmentId,
          threadId: boxThread,
          message: "Once.",
          clientRequestId,
        });
      yield* send("thread:laptop-full", "same-key");
      yield* send("thread:laptop-full", "same-key");
      yield* send("thread:laptop-other", "same-key");
      const [first, retried, other] = (yield* Ref.get(seen)).sends.map((input) => input.commandId);
      // The box sees every caller here as the one link, so the key is scoped
      // to its caller before it leaves: a retry matches, another agent's same
      // key does not.
      expect(retried).toBe(first);
      expect(other).not.toBe(first);
      expect(first).not.toContain("same-key");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("launches in a linked environment with the caller's modes, retry-safe", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop;
      yield* linkTo(a.links, b, "full-access");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);
      const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
      const launch = (caller: string, args: Record<string, unknown> = {}) =>
        a.call(caller, "t3_thread_launch", {
          environmentId: box.environmentId,
          projectId: boxProject,
          title: "Run the suite there",
          modelSelection: codex,
          message: "Run the suite.",
          clientRequestId: "launch-1",
          ...args,
        });

      const first = yield* launch("thread:laptop-plan");
      expect(first.isError).toBe(false);
      expect(first.structuredContent).toMatchObject({
        projectId: boxProject,
        modelSelection: codex,
      });
      const retried = yield* launch("thread:laptop-plan");
      const [launched, relaunched] = (yield* Ref.get(seen)).launches;
      // The thread there runs with the caller's own modes here, below the
      // link's full access, and a retry asks for the same thread.
      expect(launched).toMatchObject({ runtimeMode: "full-access", interactionMode: "plan" });
      expect(relaunched?.threadId).toBe(launched?.threadId);
      expect(retried.structuredContent).toEqual(first.structuredContent);

      // An escalation past the caller's own modes is refused here.
      const escalated = yield* launch("thread:laptop-plan", { interactionMode: "default" });
      expect(failureOf(escalated)).toMatchObject({ code: "interaction_mode_escalation_denied" });
      // A pending upload lives here, so it cannot go along.
      yield* Ref.set(b.bearers, []);
      const withUpload = yield* launch("thread:laptop-full", {
        clientRequestId: "launch-2",
        attachments: [
          { type: "image", id: "upload-1", name: "a.png", mimeType: "image/png", sizeBytes: 1 },
        ],
      });
      expect(failureOf(withUpload)).toMatchObject({ code: "invalid_request" });
      expect(yield* Ref.get(b.bearers)).toEqual([]);
      expect((yield* Ref.get(seen)).launches).toHaveLength(2);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

const scratchModel = { instanceId: ProviderInstanceId.make("codex"), model: "scratch-test" };

const serveScratchBox = Effect.gen(function* () {
  const layerDatabase = Sqlite.layerMemory;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // The server reports canonical paths; macOS temp folders sit behind the /var symlink.
  const workspace = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "t3-scratch-lineage-box-" }),
  );
  const turns = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2TurnInput>();
  const instanceId = scratchModel.instanceId;
  const driver = ProviderDriverKind.make("codex");
  const layerAdapters = ProviderAdapterRegistry.layerFromAdapters([
    {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: (input) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const cwd = input.runtimePolicy.cwd;
          if (cwd === null)
            return yield* Effect.die("Scratch execution requires a destination workspace.");
          return {
            instanceId,
            driver,
            providerSessionId: input.providerSessionId,
            providerSession: {
              id: input.providerSessionId,
              driver,
              providerInstanceId: instanceId,
              status: "ready",
              cwd,
              model: scratchModel.model,
              capabilities: CodexProviderCapabilitiesV2,
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
            events: Stream.never,
            ensureThread: ({ threadId }) =>
              Effect.succeed({
                id: ProviderThreadId.make(`provider-thread:${threadId}`),
                driver,
                providerInstanceId: instanceId,
                providerSessionId: input.providerSessionId,
                appThreadId: threadId,
                ownerNodeId: null,
                nativeThreadRef: { driver, nativeId: threadId, strength: "strong" },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }),
            resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
            startTurn: (turn) => Queue.offer(turns, turn).pipe(Effect.asVoid),
            steerTurn: () => Effect.die("unexpected steer"),
            interruptTurn: () => Effect.die("unexpected interrupt"),
            respondToRuntimeRequest: () => Effect.die("unexpected approval response"),
            readThreadSnapshot: () => Effect.die("unexpected snapshot"),
            rollbackThread: () => Effect.die("unexpected rollback"),
            forkThread: () => Effect.die("unexpected fork"),
          };
        }),
    },
  ]);
  const replay = ProviderReplayHarness.layerWithRegistry(
    { name: "linked-scratch-lineage" },
    layerAdapters,
    { databaseLayer: layerDatabase },
  );
  const layerThreadServices = ThreadManagement.layer.pipe(
    Layer.provide(replay),
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provide(ServerSettings.layerTest()),
  );
  const projects = Layer.mock(ProjectService.ProjectService)({
    getById: (id) =>
      Effect.succeed(
        id === boxScratch
          ? Option.some({
              id,
              title: "No project",
              workspaceRoot: workspace,
              defaultModelSelection: scratchModel,
              defaultThreadEnvMode: "worktree",
              scripts: [],
              createdAt: "2026-11-24T00:00:00.000Z",
              updatedAt: "2026-11-24T00:00:00.000Z",
              deletedAt: null,
            })
          : Option.none(),
      ),
  });
  const folders = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: workspace,
    ensureScratchProject: Effect.succeed({ projectId: boxScratch }),
    isScratchProject: (id) => Effect.succeed(id === boxScratch),
    folderForThread: ({ threadId }) => {
      const folder = path.join(workspace, threadId.replace(/[^a-z0-9]/gi, ""));
      return fs
        .makeDirectory(folder, { recursive: true })
        .pipe(Effect.orDie, Effect.as(Option.some(folder)));
    },
  });
  const settings = ServerSettings.layerTest();
  const models = Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Effect.succeed([]),
  });
  const clones = Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({
    get: () => Effect.succeed(null),
  });
  const layerLaunch = ThreadLaunch.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        projects,
        folders,
        settings,
        models,
        clones,
        replay,
        layerThreadServices,
        WorktreeSetupTracker.layer,
        layerNoTaskFolders,
        IdAllocator.layer,
        CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase)),
        ProjectionStore.layer.pipe(
          Layer.provide(Layer.merge(layerDatabase, NodeCrypto.layerDigest)),
        ),
        Layer.mock(TerminalManager.TerminalManager)({}),
        Layer.mock(GitWorkflow.GitWorkflowService)({ currentBranch: () => Effect.succeed(null) }),
        Layer.mock(CheckpointStore.CheckpointStore)({
          isGitRepository: () => Effect.succeed(false),
        }),
        Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
          runForThread: () => Effect.succeed({ status: "no-script" }),
        }),
        Layer.mock(TextGeneration.TextGeneration)({}),
        NodeServices.layer,
      ),
    ),
    Layer.provideMerge(NodeCrypto.layer),
  );
  const layerScratch = ScratchLineage.layer.pipe(
    Layer.provide(layerDatabase),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(Layer.mock(PeerMcpClient.PeerMcpClient)({})),
    Layer.provide(Layer.mock(PeerLinks.PeerLinks)({ disabled: undefined })),
  );
  const services = yield* Layer.build(
    Layer.mergeAll(
      layerDatabase,
      replay,
      layerThreadServices,
      layerLaunch,
      projects,
      folders,
      settings,
      models,
      clones,
      layerScratch,
      layerNoTaskFolders,
      layerAdapters,
      CaptainStore.layer.pipe(Layer.provide(layerDatabase)),
    ),
  );
  const peer = yield* servePeer(
    box,
    Layer.merge(
      McpHttpServer.layerProjectRegistration,
      McpHttpServer.layerOrchestratorToolkit,
    ).pipe(
      Layer.provide(Layer.succeedContext(services)),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(PeerForwarding.PeerForwarding)({}),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
          Layer.mock(PeerLinks.PeerLinks)({ disabled: undefined }),
          Layer.mock(ThreadImportService.ThreadImportService)({}),
          HandoffTestkit.layerUnused,
        ),
      ),
      Layer.provide(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(GitVcsDriver.GitVcsDriver)({}),
          Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({}),
        ),
      ),
    ),
  );
  return {
    ...peer,
    workspace,
    turns,
    store: Context.get(services, CaptainStore.CaptainStore),
    sql: Context.get(services, SqlClient.SqlClient),
    orchestrator: Context.get(services, Orchestrator.OrchestratorV2),
    sink: Context.get(services, EventSink.EventSinkV2),
  };
});

it.effect(
  "queues attributed messages from linked root chats and primary Duets to a busy Duet",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveScratchBox;
        const a = yield* makeLaptop;
        yield* linkTo(a.links, b, "full-access");
        const id = CaptainId.make("02738ee3-6179-43c0-8564-2aab470a7673");
        const threadId = ThreadId.make(`captain:${id}:0`);
        yield* b.store.save({
          ...a.chorus,
          id,
          kind: "duet",
          name: "Recipient",
          primaryThreadId: threadId,
          coordinatorOnly: false,
          reportPolicy: "context",
        });
        yield* b.orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("create-duet"),
          threadId,
          projectId: boxScratch,
          title: "Recipient",
          modelSelection: scratchModel,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: b.workspace,
        });
        const target = { environmentId: box.environmentId, threadId };
        const args = { ...target, mode: "queue", message: "Please follow up." };
        const root = "b441373b-b4d7-4173-bd63-690587e127bd";
        for (const caller of [duetThread, root]) {
          const sent = yield* a.call(caller, "t3_thread_send", args);
          expect(failureOf(sent), caller).toBeUndefined();
          expect(sent.structuredContent).toMatchObject({
            threadId,
            delivery: caller === duetThread ? "started" : "queued",
          });
          expect(failureOf(yield* a.call(caller, "t3_thread_interrupt", target))).toMatchObject({
            code: "capability_denied",
          });
        }
        const retry = { ...args, mode: "auto", clientRequestId: "retry" };
        for (let attempt = 0; attempt < 2; attempt++) {
          expect(
            (yield* a.call(duetThread, "t3_thread_send", retry)).structuredContent,
          ).toMatchObject({
            delivery: "queued",
          });
        }
        for (const caller of [
          chorusThread,
          "thread:laptop-solo",
          "thread:delegated-task:legacy",
          "captain:duet:1",
        ]) {
          expect(failureOf(yield* a.call(caller, "t3_thread_send", args))).toMatchObject({
            code: "capability_denied",
          });
        }
        expect(
          failureOf(yield* a.call("thread:laptop-plan", "t3_thread_send", args)),
        ).toMatchObject({ code: "interaction_mode_escalation_denied" });
        const projection = yield* b.orchestrator.getThreadProjection(threadId);
        expect(projection.messages.map((message) => message.linkedSender)).toEqual(
          [duetThread, root, duetThread].map((caller) => ({
            environmentId: laptop.environmentId,
            threadId: caller,
            title: caller,
          })),
        );
      }),
    ).pipe(Effect.provide(Layer.merge(NodeHttpServer.layerTest, NodeServices.layer))),
);

it.effect(
  "launches ownerless work as linked Scratch and keeps its initiating Captain and receipt",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveScratchBox;
        const a = yield* makeLaptop;
        yield* linkTo(a.links, b, "approval-required");
        const decode = Schema.decodeUnknownEffect(ThreadLaunchResult);
        const launchArgs = {
          environmentId: box.environmentId,
          scratch: true,
          title: "CLI maintenance",
          modelSelection: scratchModel,
          message: "Disable the machine-local Acme CLI override.",
          clientRequestId: "original",
        };
        const launch = (threadId: ThreadId, fields: Record<string, unknown> = {}) =>
          a.call(
            threadId,
            "t3_thread_launch",
            Object.fromEntries(
              Object.entries({ ...launchArgs, ...fields }).filter(
                ([, value]) => value !== undefined,
              ),
            ),
          );
        const lineage = (conversationThreadId: ThreadId, captainId = a.chorus.id) =>
          a.lineage.subscribe({ captainId, conversationThreadId }, a.store);
        const updates = yield* Queue.unbounded<CaptainScratchLineageSnapshot>();
        yield* lineage(chorusThread).pipe(
          Stream.runForEach((snapshot) => Queue.offer(updates, snapshot)),
          Effect.forkScoped,
        );
        expect(yield* Queue.take(updates)).toEqual({ entries: [] });

        for (const fields of [
          { projectId: boxProject },
          { workspaceStrategy: { type: "root" } },
          { environmentId: laptop.environmentId },
          {
            delegatedFrom: {
              environmentId: laptop.environmentId,
              threadId: duetThread,
              title: "Duet",
            },
          },
          {
            workflowRun: {
              environmentId: laptop.environmentId,
              runId: "run",
              workflow: "Work",
              step: "Launch",
            },
          },
        ]) {
          expect(failureOf(yield* launch(chorusThread, fields))).toMatchObject({
            code: "capability_denied",
          });
        }
        expect(
          failureOf(
            yield* launch(duetThread, {
              delegatedFrom: {
                environmentId: laptop.environmentId,
                threadId: chorusThread,
                title: "Chorus",
              },
            }),
          ),
        ).toMatchObject({ code: "capability_denied" });
        expect(
          failureOf(yield* launch(chorusThread, { runtimeMode: "full-access" })),
        ).toMatchObject({
          code: "runtime_mode_escalation_denied",
        });
        const withoutAttestation = yield* a.peer
          .call({
            environmentId: box.environmentId,
            tool: launchTool,
            arguments: {
              requestId: "00000000-0000-4000-8000-000000000001",
              title: "Forged source",
            },
            limits: { runtimeMode: "approval-required", interactionMode: "default" },
            success: ScratchDeliveryResult,
          })
          .pipe(Effect.flip);
        expect(withoutAttestation.code).toBe("capability_denied");

        const response = yield* launch(chorusThread);
        expect(response.isError, JSON.stringify(response.content)).toBe(false);
        const first = yield* decode(response.structuredContent);
        expect(first).toMatchObject({ projectId: boxScratch, modelSelection: scratchModel });
        expect(first.runId).not.toBeNull();
        expect(first.link).toBe(
          formatThreadLink(
            {
              environmentId: box.environmentId,
              threadId: first.threadId,
            },
            "CLI maintenance",
          ),
        );
        expect((yield* Queue.take(updates)).entries).toMatchObject([
          {
            origin: {
              captainId: a.chorus.id,
              kind: "chorus",
              threadId: chorusThread,
              environmentId: laptop.environmentId,
            },
            destination: {
              environmentId: box.environmentId,
              label: box.label,
              threadId: first.threadId,
              link: first.link,
            },
            statusAvailable: true,
          },
        ]);

        const thread = yield* b.orchestrator.getThreadProjection(first.threadId);
        expect(thread.thread).toMatchObject({
          projectId: boxScratch,
          runtimeMode: "approval-required",
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: first.threadId,
          },
          linkOrigin: { access: "approval-required" },
        });
        expect(thread.thread).not.toHaveProperty("delegatedFrom");
        expect(thread.thread).not.toHaveProperty("workflowRun");
        expect(thread.thread.worktreePath).toContain(b.workspace);
        const turn = yield* Queue.take(b.turns);
        expect(turn.providerThread.appThreadId).toBe(first.threadId);
        expect(turn.runtimePolicy.cwd).toBe(thread.thread.worktreePath);

        const [requestId] = yield* Ref.get(a.ids);
        const forgedReceipt = yield* a.peer
          .call({
            environmentId: box.environmentId,
            tool: receiptTool,
            arguments: { requestId },
            limits: { runtimeMode: "approval-required", interactionMode: "default" },
            sender: { environmentId: laptop.environmentId, threadId: duetThread, title: "Duet" },
            senderCaptainKind: "duet",
            success: ScratchReceiptResult,
          })
          .pipe(Effect.flip);
        expect(forgedReceipt.code).toBe("capability_denied");

        const replayAtDestination = (title: string) =>
          a.peer.call({
            environmentId: box.environmentId,
            tool: launchTool,
            arguments: {
              requestId,
              title,
              modelSelection: scratchModel,
              message: launchArgs.message,
            },
            limits: { runtimeMode: "approval-required", interactionMode: "default" },
            sender: {
              environmentId: laptop.environmentId,
              threadId: chorusThread,
              title: "Chorus",
            },
            senderCaptainKind: "chorus",
            success: ScratchDeliveryResult,
          });
        expect(yield* replayAtDestination(launchArgs.title)).toMatchObject({
          receipt: { launch: { threadId: first.threadId, runId: first.runId } },
        });
        expect((yield* replayAtDestination("Changed launch").pipe(Effect.flip)).code).toBe(
          "invalid_request",
        );

        const duplicate = yield* launch(chorusThread);
        expect(yield* decode(duplicate.structuredContent)).toEqual(first);
        expect(yield* b.sql`SELECT count(*) AS count FROM captain_scratch_launch_receipts`).toEqual(
          [{ count: 1 }],
        );
        expect(failureOf(yield* launch(chorusThread, { message: "Changed prompt" }))).toMatchObject(
          {
            code: "invalid_request",
          },
        );
        expect(yield* Stream.runHead(lineage(duetThread)).pipe(Effect.flip)).toMatchObject({
          code: "not_found",
        });
        const duetArgs = { message: undefined, title: "Duet Scratch", clientRequestId: undefined };
        const duet = yield* launch(duetThread, duetArgs);
        const duetResult = yield* decode(duet.structuredContent);
        const unkeyedRetry = yield* launch(duetThread, duetArgs);
        expect(yield* decode(unkeyedRetry.structuredContent)).toEqual(duetResult);
        expect(duetResult.runId).toBeNull();
        expect(yield* Stream.runHead(lineage(duetThread, CaptainId.make("duet")))).toMatchObject({
          value: {
            entries: [
              {
                origin: { kind: "duet", threadId: duetThread },
                destination: { threadId: duetResult.threadId },
              },
            ],
          },
        });

        yield* Ref.set(a.loseReply, true);
        const lost = yield* launch(chorusThread, {
          title: "Lost reply",
          message: undefined,
          clientRequestId: "lost",
        });
        expect(failureOf(lost)).toMatchObject({
          message: expect.stringContaining("has not confirmed"),
        });
        expect(yield* b.sql`SELECT count(*) AS count FROM captain_scratch_launch_receipts`).toEqual(
          [{ count: 3 }],
        );
        yield* a.store.save({
          ...a.chorus,
          primaryThreadId: rolledChorusThread,
          earlierThreadIds: [chorusThread],
        });

        yield* Ref.set(a.dropsReceipt, false);
        const sessions = yield* b.linkedSessions;
        yield* b.auth.revokeSession(sessions[0]!.sessionId);
        yield* a.lineage.refresh();
        const offline = yield* Queue.take(updates);
        expect(offline.entries).toMatchObject([
          {
            destination: { threadId: first.threadId, label: box.label, link: first.link },
            state: { title: "CLI maintenance" },
            statusAvailable: false,
          },
        ]);

        yield* TestClock.adjust("1 second");
        yield* b.orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("scratch-renamed"),
          threadId: first.threadId,
          title: "Renamed while offline",
        });
        const now = yield* DateTime.now;
        yield* b.sink.write({
          events: [
            {
              id: EventId.make("scratch-approval"),
              type: "runtime-request.updated",
              threadId: first.threadId,
              runId: turn.runId,
              occurredAt: now,
              payload: {
                id: RuntimeRequestId.make("scratch-approval"),
                nodeId: turn.rootNodeId,
                providerTurnId: null,
                nativeRequestRef: null,
                kind: "command",
                status: "pending",
                responseCapability: { type: "message" },
                createdAt: now,
                resolvedAt: null,
              },
            },
          ],
        });
        yield* linkTo(a.links, b, "read-only");
        yield* a.lineage.refresh();
        const original = yield* Stream.runHead(lineage(chorusThread));
        expect(original).toMatchObject({
          value: {
            entries: [
              {
                origin: { threadId: chorusThread },
                state: { title: "Lost reply" },
                statusAvailable: true,
              },
              {
                origin: { threadId: chorusThread },
                state: { title: "Renamed while offline", pendingRequestKind: "command" },
                statusAvailable: true,
              },
            ],
          },
        });
        expect(yield* Stream.runHead(lineage(rolledChorusThread))).toEqual(
          Option.some({ entries: [] }),
        );
        const recovered = yield* launch(rolledChorusThread, {
          title: "Lost reply",
          message: undefined,
          clientRequestId: "lost",
        });
        expect(recovered.isError, JSON.stringify(recovered.content)).toBe(false);
        expect(
          failureOf(yield* launch(rolledChorusThread, { clientRequestId: "denied" })),
        ).toMatchObject({
          code: "capability_denied",
          message: expect.stringContaining("read-only"),
        });
        yield* linkTo(a.links, b, "approval-required");
        const legacyLaunch = (arguments_: Record<string, unknown>) =>
          a.peer.call({
            environmentId: box.environmentId,
            tool: "t3_thread_launch",
            arguments: { title: "Legacy sender", modelSelection: scratchModel, ...arguments_ },
            limits: { runtimeMode: "approval-required", interactionMode: "default" },
            sender: {
              environmentId: laptop.environmentId,
              threadId: rolledChorusThread,
              title: "Chorus",
            },
            senderCaptainKind: "chorus",
            success: ThreadLaunchResult,
          });
        expect((yield* legacyLaunch({ projectId: boxProject }).pipe(Effect.flip)).code).toBe(
          "capability_denied",
        );
        expect((yield* legacyLaunch({ scratch: true })).projectId).toBe(boxScratch);
        expect(yield* b.sql`SELECT count(*) AS count FROM captain_scratch_launch_receipts`).toEqual(
          [{ count: 3 }],
        );
        expect(
          yield* a.sourceSql`SELECT count(*) AS count FROM captain_scratch_launches WHERE receipt_json IS NOT NULL`,
        ).toEqual([{ count: 3 }]);
      }),
    ).pipe(Effect.provide(Layer.merge(NodeHttpServer.layerTest, NodeServices.layer))),
);

it.effect("refuses a Captain Scratch launch on a receiver without durable acceptance", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* servePeer(box, Layer.empty);
      const a = yield* makeLaptop;
      yield* linkTo(a.links, b, "full-access");
      expect(
        failureOf(
          yield* a.call(chorusThread, "t3_thread_launch", {
            environmentId: box.environmentId,
            scratch: true,
            title: "Legacy receiver",
            modelSelection: scratchModel,
          }),
        ),
      ).toMatchObject({ code: "capability_denied", message: expect.stringContaining("Upgrade") });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("brings a repository to a linked environment, only through full access", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const b = yield* serveBox(seen, yield* Ref.make(""));
      const a = yield* makeLaptop;
      const clone = { repository: "pingdotgg/t3code", destinationPath: "/home/box/t3code" };
      const register = { title: "t3code", workspaceRoot: "/home/box/t3code" };

      yield* linkTo(a.links, b, "full-access");
      const cloned = yield* a.call("thread:laptop-full", "t3_project_clone", {
        environmentId: box.environmentId,
        ...clone,
      });
      expect(cloned.structuredContent).toMatchObject({ cwd: clone.destinationPath });
      const created = yield* a.call("thread:laptop-full", "t3_project_create", {
        environmentId: box.environmentId,
        ...register,
      });
      expect(created.structuredContent).toMatchObject(register);
      expect((yield* Ref.get(seen)).clones).toEqual([clone]);
      expect((yield* Ref.get(seen)).projects).toMatchObject([register]);

      // A plan-mode agent here may not, and nothing leaves.
      yield* Ref.set(b.bearers, []);
      const planned = yield* a.call("thread:laptop-plan", "t3_project_create", {
        environmentId: box.environmentId,
        ...register,
      });
      expect(failureOf(planned)).toMatchObject({ code: "capability_denied" });
      expect(yield* Ref.get(b.bearers)).toEqual([]);

      // Nor may a full-access agent through a link with less: the box holds it.
      yield* linkTo(a.links, b, "auto");
      for (const [name, args] of [
        ["t3_project_clone", clone],
        ["t3_project_create", register],
      ] as const) {
        const refused = yield* a.call("thread:laptop-full", name, {
          environmentId: box.environmentId,
          ...args,
        });
        const failure = failureOf(refused);
        expect(failure, name).toMatchObject({ code: "capability_denied" });
        // The agent's thread is full access; what holds it is the link's access.
        expect(failure.message, name).toContain("linked environment");
        expect(failure.message, name).not.toContain("calling thread");
      }
      expect((yield* Ref.get(seen)).clones).toHaveLength(1);
      expect((yield* Ref.get(seen)).projects).toHaveLength(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("runs any tool that takes a linked environment there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop;
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);

      const there = yield* a.call("thread:laptop-full", "t3_thread_configure", {
        environmentId: box.environmentId,
        threadId: boxThread,
      });
      expect(there.structuredContent).toMatchObject({ threadId: boxThread, runtimeMode: "auto" });
      const archived = yield* a.call("thread:laptop-full", "t3_thread_organize", {
        environmentId: box.environmentId,
        threadId: boxThread,
        action: "archive",
      });
      expect(archived.isError).toBe(false);
      expect((yield* Ref.get(seen)).stops).toEqual([`thread.archive ${boxThread}`]);
      // A cursorless read from here gets the newest page there, as it does locally.
      const read = yield* a.call("thread:laptop-full", "t3_thread_read", {
        environmentId: box.environmentId,
        threadId: boxThread,
      });
      expect(read.isError).toBe(false);
      const clientRead = yield* a.callAsClient("t3_thread_read", {
        environmentId: box.environmentId,
        threadId: boxThread,
      });
      expect(clientRead.isError).toBe(false);
      expect((yield* Ref.get(seen)).reads).toEqual([
        { beforePosition: Number.MAX_SAFE_INTEGER, limit: 10, view: "messages" },
        { beforePosition: Number.MAX_SAFE_INTEGER, limit: 10, view: "messages" },
      ]);

      // This environment's own id keeps the call here.
      const own = yield* a.call("thread:laptop-full", "t3_thread_configure", {
        environmentId: laptop.environmentId,
      });
      expect(own.structuredContent).toMatchObject({
        threadId: "thread:laptop-full",
        runtimeMode: "full-access",
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("refuses what a linked environment cannot take before anything leaves", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop;
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);
      yield* Ref.set(b.bearers, []);

      const unknown = yield* a.call("thread:laptop-full", "t3_thread_read", {
        environmentId: EnvironmentId.make("environment-elsewhere"),
        threadId: boxThread,
      });
      expect(failureOf(unknown)).toMatchObject({ code: "invalid_request" });
      expect(yield* Ref.get(b.bearers)).toEqual([]);

      // The box sees only the link's credential, so one that may not control
      // threads here may not reach them there either.
      const previewOnly = new Set<McpInvocationContext.McpCapability>(["preview"]);
      for (const [name, args] of [
        ["t3_environment_links", {}],
        ["t3_project_list", { environmentId: box.environmentId }],
        ["t3_thread_list", { environmentId: box.environmentId, projectId: boxProject }],
        ["t3_thread_read", { environmentId: box.environmentId, threadId: boxThread }],
        ["t3_thread_wait", { environmentId: box.environmentId, threadId: boxThread }],
        [
          "t3_thread_send",
          { environmentId: box.environmentId, threadId: boxThread, message: "Carry on there." },
        ],
        [
          "t3_thread_organize",
          { environmentId: box.environmentId, threadId: boxThread, action: "archive" },
        ],
        [
          "t3_thread_launch",
          {
            environmentId: box.environmentId,
            projectId: boxProject,
            title: "Start there",
            modelSelection: { instanceId: "codex", model: "gpt-5" },
            message: "Start there.",
          },
        ],
      ] as const) {
        const refused = yield* a.call("thread:laptop-full", name, args, previewOnly);
        expect(failureOf(refused), name).toMatchObject({ code: "capability_denied" });
      }
      expect(yield* Ref.get(b.bearers)).toEqual([]);

      // Work a desk's link started here never uses this laptop's links: the
      // box would see the laptop, not the desk, so its fence could not hold.
      for (const [name, args] of [
        ["t3_thread_read", { environmentId: box.environmentId, threadId: boxThread }],
        [
          "t3_thread_send",
          { environmentId: box.environmentId, threadId: boxThread, message: "From the desk." },
        ],
        [
          "t3_thread_launch",
          { environmentId: box.environmentId, projectId: boxProject, title: "x" },
        ],
      ] as const) {
        const relayed = yield* a.call("thread:laptop-from-desk", name, args);
        expect(failureOf(relayed), name).toMatchObject({ code: "capability_denied" });
      }
      expect(yield* Ref.get(b.bearers)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("refuses a launch there above the link's access, naming the link", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop;
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);

      // A full-access agent here asks for more than the link allows there.
      const launchAboveLink = a.call("thread:laptop-full", "t3_thread_launch", {
        environmentId: box.environmentId,
        projectId: boxProject,
        title: "Run the suite there",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        message: "Run the suite.",
        runtimeMode: "full-access",
      });
      const { message } = failureOf(yield* launchAboveLink);
      expect(message).toContain('"Box"');
      expect(message).toContain("auto");
      expect(message).toContain("full-access");
      expect(message).not.toContain("parent mode");
      expect((yield* Ref.get(seen)).launches).toEqual([]);

      // Once the link has expired, that is what the agent needs to hear.
      yield* TestClock.adjust(Duration.days(31));
      expect(failureOf(yield* launchAboveLink).message).toContain("expired");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

const refusedRead = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const beforePositionRefusal = refusedRead(
  `Invalid parameters for tool 't3_thread_read': Unknown argument "beforePosition". Accepted arguments: limit, view.`,
);

it("recognizes only a validation refusal of beforePosition", () => {
  const cases: Array<[OrchestratorMcpFailure, boolean]> = [
    [beforePositionRefusal, true],
    [
      refusedRead(
        `Invalid parameters for tool 't3_thread_read': Unknown arguments "runLimit", "beforePosition". Accepted arguments: limit.`,
      ),
      true,
    ],
    [refusedRead(`Invalid parameters for tool 't3_thread_read': Unknown argument "limit".`), false],
    // A thread id can carry the same words; only the refusal's code and prefix count.
    [
      new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: `Thread Unknown argument "beforePosition". Accepted arguments: x. is no longer available.`,
      }),
      false,
    ],
  ];
  for (const [failure, expected] of cases) {
    expect(PeerForwarding.refusesBeforePosition(failure)).toBe(expected);
  }
});

it.effect("retries a newest-page read without its cursor when the peer refuses the cursor", () =>
  Effect.gen(function* () {
    const sent: Array<unknown> = [];
    const olderPeer = (args: unknown): Effect.Effect<string, OrchestratorMcpFailure> => {
      sent.push(args);
      return "beforePosition" in (args as object)
        ? Effect.fail(beforePositionRefusal)
        : Effect.succeed("forward page");
    };
    const params = { threadId: "thread:box-auto", limit: 35 };
    const newest = { ...params, beforePosition: Number.MAX_SAFE_INTEGER };

    const page = yield* PeerForwarding.readNewestOrRetry(olderPeer, newest, params);

    expect(page).toBe("forward page");
    expect(sent).toEqual([newest, params]);
  }),
);
