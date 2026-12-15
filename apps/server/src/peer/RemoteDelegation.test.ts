import * as DocumentText from "../provider/DocumentText.ts";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CALM_HOST_PRESSURE,
  type Captain,
  CaptainId,
  CommandId,
  OrchestratorMcpFailure,
  EventId,
  FleetProjectId,
  fleetProjectIdForProject,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2Run,
  type OrchestratorMcpThreadReadInput,
  type FleetProjectCapabilityRequirement,
  type ExecutionEnvironmentDescriptor,
  type ExecutionEnvironmentPlatform,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  type Project,
  type RepositoryIdentity,
  RunId,
  type ServerProvider,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HandoffTestkit from "./handoff/ThreadHandoff.testkit.ts";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Tracer from "effect/Tracer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as SqlClient from "effect/sql/SqlClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { McpSchema, McpServer } from "effect/ai";
import { layer as layerIds } from "@t3tools/provider-core/server/IdAllocator";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as CaptainStore from "../captains/CaptainStore.ts";
import * as DuetSoloJournal from "./DuetSoloJournal.ts";
import {
  DuetSoloReceiptResult,
  duetSoloPreflightTool,
  duetSoloClaimTool,
  duetSoloReceiptTool,
  durableDuetSoloTool,
} from "./duetSoloProtocol.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { DuetSoloToolkit, ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as ServerConfig from "../config.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { layerNoTaskFolders } from "../orchestration-v2/ProviderTurnStartService.testkit.ts";
import { makeCaptainAssignments } from "../captains/captainAssignments.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";
import * as RemoteDelegation from "./RemoteDelegation.ts";
import * as PeerLinkRequests from "./PeerLinkRequests.ts";
import * as ThreadImportService from "../orchestration-v2/ThreadImportService.ts";

// The laptop's agent delegates a task to the box through a link. The box is
// its real /mcp behind real OAuth, with one thread the test finishes; the
// laptop is its real orchestrator and toolkits. The parent here wakes as it
// would for a local child.

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box", { runScopedThreadWait: true });
/** The box on a version whose thread waits name the thread's latest answer, whoever sent it. */
const olderBox = descriptorOf("environment-box", "Box");
const boxProject = ProjectId.make("project:box");
const laptopProject = ProjectId.make("project:laptop");
const duetProject = ProjectId.make("project:laptop-duet-scope");
const secondDuetProject = ProjectId.make("project:second-duet-scope");
const duetThread = ThreadId.make("captain:source-duet:0");
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };

type LaunchedWith = Pick<
  ThreadLaunch.ThreadLaunchInput,
  "modelSelection" | "runtimeMode" | "interactionMode"
>;

/** The thread the box launches for the task, which the test finishes. */
interface TimelineEntry {
  readonly id: TurnItemId;
  readonly runId: RunId;
  readonly text: string;
  readonly type: "assistant_message" | "error";
}

interface BoxThread {
  readonly timeline: Ref.Ref<ReadonlyArray<TimelineEntry> | null>;
  readonly pageSize: Ref.Ref<number>;
  readonly holdRefill: Ref.Ref<boolean>;
  readonly beforeTail: Ref.Ref<Effect.Effect<void>>;
  readonly launched: Ref.Ref<ThreadId | null>;
  /** The link session that launched it, as the box stamps it. */
  readonly linkOrigin: Ref.Ref<{ readonly sessionId: string; readonly label: string } | null>;
  /** The parent the launch names, so the thread there can link back to it. */
  readonly delegatedFrom: Ref.Ref<ThreadLaunch.ThreadLaunchInput["delegatedFrom"] | null>;
  /** The model and modes it was launched with. */
  readonly launchedWith: Ref.Ref<LaunchedWith | null>;
  /** The workspace strategy it was launched with. */
  readonly launchedStrategy: Ref.Ref<ThreadLaunch.ThreadLaunchInput["workspaceStrategy"] | null>;
  /** The first message the thread there was launched with. */
  readonly message: Ref.Ref<string | null>;
  readonly status: Ref.Ref<OrchestrationV2Run["status"]>;
  readonly reply: Ref.Ref<string | null>;
  readonly error: Ref.Ref<string | null>;
  readonly laterError: Ref.Ref<string | null>;
  /** A later run's reply, after the task's own, as a follow-up message would leave. */
  readonly laterReply: Ref.Ref<string | null>;
  /** The reply of the wake for the later run's delegated work. */
  readonly nestedReply: Ref.Ref<string | null>;
  /** The run the box names as that wake's answer, and the reply's run. */
  readonly nestedRunId: Ref.Ref<RunId>;
  /** A run there restarted, which its continuation finished with this reply. */
  readonly restart: Ref.Ref<{ readonly of: RunId; readonly reply: string } | null>;
  /** The model the provider there reported running the task's run. */
  readonly executedModel: Ref.Ref<string | null>;
  /** The run each wait asked for, in order. */
  readonly waitedFor: Ref.Ref<ReadonlyArray<RunId | undefined>>;
  /** The thread's run ends with a task of its own still running, whose result wakes it again. */
  readonly nested: Ref.Ref<boolean>;
  /** Completed once a wait there blocks on that task. */
  readonly nestedWaiting: Deferred.Deferred<void>;
  /** That task settled and the run it woke answered, with `laterReply`. */
  readonly nestedSettled: Deferred.Deferred<void>;
  /** Waiting there fails with this, as a thread deleted there does. */
  readonly gone: Ref.Ref<boolean>;
  readonly interrupted: Ref.Ref<number>;
  /** What each interrupt or stop there did, once per command id. */
  readonly stops: Ref.Ref<ReadonlyArray<"interrupt" | "thread.stop" | "delegated-tasks">>;
  /** The launch starts no run, as one recorded before its run was kept. */
  readonly runless: Ref.Ref<boolean>;
  /** Completed on the first interrupt there. */
  readonly interruptedOnce: Deferred.Deferred<void>;
  readonly finished: Deferred.Deferred<void>;
  /** Ends the later run a message sent there started, for a wait pinned to it. */
  readonly laterFinished: Deferred.Deferred<void>;
  /** While set, reading the thread there waits: completed once a read starts, released by `releaseRead`. */
  readonly holdRead: Ref.Ref<boolean>;
  readonly readStarted: Deferred.Deferred<void>;
  readonly releaseRead: Deferred.Deferred<void>;
  readonly holdFirstStop: Ref.Ref<boolean>;
  readonly stopStarted: Deferred.Deferred<void>;
  readonly releaseStop: Deferred.Deferred<void>;
  /** Messages sent to the thread there after its launch, each starting a later run. */
  readonly sent: Ref.Ref<ReadonlyArray<string>>;
  /** The queued run started there; one wait on it then ends without it, as a timed-out wait does. */
  readonly queuedStarted: Deferred.Deferred<void>;
  /** Runs as the launch there is answered, before the laptop hears back. */
  readonly afterLaunch: Ref.Ref<Effect.Effect<void>>;
  /** Once set, the box's thread calls go to this real orchestration. */
  readonly real: Ref.Ref<ThreadManagement.ThreadManagementService["Service"] | null>;
}

const makeBoxThread = Effect.gen(function* () {
  return {
    timeline: yield* Ref.make<ReadonlyArray<TimelineEntry> | null>(null),
    pageSize: yield* Ref.make(1),
    holdRefill: yield* Ref.make(false),
    beforeTail: yield* Ref.make<Effect.Effect<void>>(Effect.void),
    launched: yield* Ref.make<ThreadId | null>(null),
    linkOrigin: yield* Ref.make<{ readonly sessionId: string; readonly label: string } | null>(
      null,
    ),
    delegatedFrom: yield* Ref.make<ThreadLaunch.ThreadLaunchInput["delegatedFrom"] | null>(null),
    launchedWith: yield* Ref.make<LaunchedWith | null>(null),
    launchedStrategy: yield* Ref.make<ThreadLaunch.ThreadLaunchInput["workspaceStrategy"] | null>(
      null,
    ),
    message: yield* Ref.make<string | null>(null),
    status: yield* Ref.make<OrchestrationV2Run["status"]>("running"),
    reply: yield* Ref.make<string | null>("Working…"),
    error: yield* Ref.make<string | null>(null),
    laterError: yield* Ref.make<string | null>(null),
    laterReply: yield* Ref.make<string | null>(null),
    nestedReply: yield* Ref.make<string | null>(null),
    nestedRunId: yield* Ref.make(boxWakeRunId),
    restart: yield* Ref.make<{ readonly of: RunId; readonly reply: string } | null>(null),
    executedModel: yield* Ref.make<string | null>(null),
    waitedFor: yield* Ref.make<ReadonlyArray<RunId | undefined>>([]),
    nested: yield* Ref.make(false),
    nestedWaiting: yield* Deferred.make<void>(),
    nestedSettled: yield* Deferred.make<void>(),
    gone: yield* Ref.make(false),
    interrupted: yield* Ref.make(0),
    stops: yield* Ref.make<ReadonlyArray<"interrupt" | "thread.stop" | "delegated-tasks">>([]),
    runless: yield* Ref.make(false),
    interruptedOnce: yield* Deferred.make<void>(),
    finished: yield* Deferred.make<void>(),
    laterFinished: yield* Deferred.make<void>(),
    holdRead: yield* Ref.make(false),
    readStarted: yield* Deferred.make<void>(),
    releaseRead: yield* Deferred.make<void>(),
    holdFirstStop: yield* Ref.make(false),
    stopStarted: yield* Deferred.make<void>(),
    releaseStop: yield* Deferred.make<void>(),
    sent: yield* Ref.make<ReadonlyArray<string>>([]),
    queuedStarted: yield* Deferred.make<void>(),
    afterLaunch: yield* Ref.make<Effect.Effect<void>>(Effect.void),
    real: yield* Ref.make<ThreadManagement.ThreadManagementService["Service"] | null>(null),
  } satisfies BoxThread;
});

/** The box's projects: more than a page, with this repository's last. */
const boxProjects: ReadonlyArray<Project> = [
  ...Array.from({ length: 120 }, (_, index) => ({
    id: ProjectId.make(`project:box-other-${index}`),
    title: `other ${index}`,
    workspaceRoot: `/srv/other-${index}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    deletedAt: null,
  })),
  {
    id: boxProject,
    title: "app",
    workspaceRoot: "/srv/app",
    repositoryIdentity: {
      canonicalKey: "github.com/acme/app",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "git@github.com:acme/app.git",
      },
    },
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    deletedAt: null,
  },
];

const serveBox = (thread: BoxThread, descriptor = box) => {
  return servePeer(descriptor, boxToolkitLayer(thread));
};

it.effect(
  "a linked Chorus cannot launch a Solo in a covered project or bypass the guarded launch",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const thread = yield* makeBoxThread;
        const covering = yield* Ref.make<Array<string>>(["Maria"]);
        const receiver = yield* servePeer(
          box,
          boxToolkitLayer(thread).pipe(
            Layer.provide(
              Layer.mock(CaptainStore.CaptainStore)({
                reconcileFleetProjects: () => Effect.void,
                listFleetProjects: () => Effect.succeed([]),
                coveringDuetNames: (projectId) =>
                  projectId === boxProject ? Ref.get(covering) : Effect.succeed([]),
                withProfileLock: (effect) => effect,
              }),
            ),
          ),
        );
        const linking = yield* Layer.build(layerLinkingEnvironment(laptop));
        yield* linkTo(Context.get(linking, PeerLinks.PeerLinks), receiver, "auto");
        const peer = Context.get(linking, PeerMcpClient.PeerMcpClient);
        const sender = {
          environmentId: laptop.environmentId,
          threadId: ThreadId.make("captain:chorus:0"),
          title: "Chorus",
        };
        const launch = (
          arguments_: Record<string, unknown>,
          tool: "chorus_solo_launch" | "t3_thread_launch" = "chorus_solo_launch",
          attestation: Pick<Parameters<typeof peer.call>[0], "sender" | "senderCaptainKind"> = {
            sender,
            senderCaptainKind: "chorus",
          },
        ) =>
          peer.call({
            environmentId: box.environmentId,
            tool,
            arguments: {
              projectId: boxProject,
              title: "One-off Solo",
              message: "Run a focused test.",
              modelSelection: { instanceId: boxClaude.instanceId, model: "claude-sonnet-4-6" },
              ...arguments_,
            },
            limits: { runtimeMode: "full-access", interactionMode: "default" },
            ...attestation,
            success: ProjectToolkit.tools.t3_thread_launch.successSchema,
          });
        const direct = yield* launch({}).pipe(Effect.flip);
        expect(direct.code).toBe("capability_denied");
        expect(direct.message).toContain("delegate_task");
        const worktree = { type: "worktree", baseRef: "HEAD", startFromOrigin: false };
        const namedTask = {
          workspaceStrategy: worktree,
          delegatedFrom: sender,
          clientRequestId: "solo",
        };
        expect((yield* launch(namedTask, "t3_thread_launch").pipe(Effect.flip)).code).toBe(
          "capability_denied",
        );
        expect(
          (yield* launch(namedTask, "chorus_solo_launch", { sender }).pipe(Effect.flip)).code,
        ).toBe("capability_denied");
        const malformedSender = { ...sender, threadId: ThreadId.make("captain:chorus") };
        const malformed = yield* launch(
          { ...namedTask, delegatedFrom: malformedSender },
          "chorus_solo_launch",
          { sender: malformedSender, senderCaptainKind: "chorus" },
        ).pipe(Effect.flip);
        expect(malformed.code).toBe("capability_denied");
        const covered = yield* launch(namedTask).pipe(Effect.flip);
        expect(covered.code).toBe("invalid_request");
        expect(covered.message).toContain("Route this with duet_send to Maria");
        expect(yield* Ref.get(thread.launched)).toBeNull();

        yield* Ref.set(covering, []);
        const launched = yield* launch(namedTask);
        expect(launched.threadId).toBe(yield* Ref.get(thread.launched));
        expect(yield* Ref.get(thread.delegatedFrom)).toEqual(sender);
        expect(yield* Ref.get(thread.launchedWith)).toMatchObject({ runtimeMode: "auto" });
        const broader = yield* launch({
          ...namedTask,
          clientRequestId: "too-broad",
          runtimeMode: "full-access",
        }).pipe(Effect.flip);
        expect(broader).toBeInstanceOf(OrchestratorMcpFailure);
        expect(broader.code).toBe("runtime_mode_escalation_denied");
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

const boxRunId = RunId.make("run:box");
const boxLaterRunId = RunId.make("run:box-later");
const boxQueuedRunId = RunId.make("run:box-queued");
const boxWakeRunId = RunId.make("run:box-wake");
const continuationOf = (runId: RunId) => RunId.make(`${runId}:restarted`);

const boxToolkitLayer = (thread: BoxThread) => {
  const runId = boxRunId;
  const interrupts = new Set<string>();
  const shellOf = (threadId: ThreadId) =>
    Effect.gen(function* () {
      if ((yield* Ref.get(thread.launched)) !== threadId) return null;
      const linkOrigin = yield* Ref.get(thread.linkOrigin);
      return {
        ...liveThreadShell(threadId, { runtimeMode: "full-access" }),
        projectId: boxProject,
        ...(linkOrigin === null ? {} : { linkOrigin }),
      };
    });
  const runOf = (status: OrchestrationV2Run["status"]) =>
    ({
      id: runId,
      threadId: ThreadId.make("thread:box"),
      ordinal: 1,
      status,
      modelSelection,
      activeAttemptId: "attempt:box",
      requestedAt: DateTime.makeUnsafe(0),
      startedAt: DateTime.makeUnsafe(0),
      completedAt: null,
    }) as unknown as OrchestrationV2Run;
  const projectionOf = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const shell = yield* shellOf(threadId);
      const status = yield* Ref.get(thread.status);
      const runless = yield* Ref.get(thread.runless);
      const model = yield* Ref.get(thread.executedModel);
      const sent = yield* Ref.get(thread.sent);
      const laterEnded = yield* Deferred.isDone(thread.laterFinished);
      return shell === null
        ? (null as never)
        : {
            ...idleThreadProjection(shell),
            runs: runless
              ? []
              : [
                  runOf(status),
                  ...(sent.length === 0
                    ? []
                    : [
                        {
                          ...runOf(laterEnded ? "completed" : "running"),
                          id: boxLaterRunId,
                          ordinal: 2,
                        },
                      ]),
                ],
            providerTurns: (model === null
              ? []
              : [{ runAttemptId: "attempt:box", ordinal: 1, model }]) as never,
          };
    });
  // One record per command id, as its receipt replays a repeat.
  const recordStop = (commandId: string, kind: "interrupt" | "thread.stop" | "delegated-tasks") =>
    Effect.gen(function* () {
      if (interrupts.has(`${kind}:${commandId}`)) return;
      interrupts.add(`${kind}:${commandId}`);
      yield* Ref.update(thread.stops, (seen) => [...seen, kind]);
      if (kind !== "delegated-tasks") {
        yield* Ref.update(thread.interrupted, (count) => count + 1);
        yield* Deferred.succeed(thread.interruptedOnce, undefined);
      }
    });
  type Threads = ThreadManagement.ThreadManagementService["Service"];
  // Once `thread.real` is set, each call goes to that orchestration instead of the fakes below.
  const there = <A, E, B, F>(
    fake: Effect.Effect<A, E>,
    real: (threads: Threads) => Effect.Effect<B, F>,
  ) =>
    Ref.get(thread.real).pipe(
      Effect.flatMap((threads): Effect.Effect<A | B, E | F> =>
        threads === null ? fake : real(threads),
      ),
    );
  let queuedStartSeen = false;
  const mocked = {
    getThreadShell: shellOf,
    getProjectThreadRecords: (input) => projectionOf(input.threadId),
    getThreadRecords: (threadId) => projectionOf(threadId),
    getRunCount: (threadId) =>
      projectionOf(threadId).pipe(Effect.map((projection) => projection.runs.length)),
    waitForThread: (input) =>
      Effect.gen(function* () {
        yield* Ref.update(thread.waitedFor, (seen) => [...seen, input.runId]);
        // A thread with no run has nothing to wait for.
        if (yield* Ref.get(thread.runless)) {
          return { threadId: input.threadId, run: null, timedOut: false };
        }
        if (yield* Ref.get(thread.gone)) {
          return yield* new ThreadManagement.ThreadManagementThreadNotFoundError({
            projectId: boxProject,
            threadId: input.threadId,
          });
        }
        // The queued run's own task stays open while the follow-up ahead of it settles.
        if (input.runId === boxQueuedRunId) {
          yield* Deferred.await(thread.queuedStarted);
          if (queuedStartSeen) return yield* Effect.never;
          queuedStartSeen = true;
          return {
            threadId: input.threadId,
            run: { id: boxQueuedRunId, status: "running" } as OrchestrationV2Run,
            timedOut: true,
          };
        }
        if (input.runId === boxLaterRunId) {
          const laterDone = yield* Deferred.await(thread.laterFinished).pipe(
            Effect.timeoutOption(input.timeoutMs),
          );
          // As the box does, the run's own task holds the wait; a message queued behind does not.
          if (
            Option.isSome(laterDone) &&
            input.untilDelegatedWorkSettled === true &&
            (yield* Ref.get(thread.nested))
          ) {
            yield* Deferred.succeed(thread.nestedWaiting, undefined);
            yield* Deferred.await(thread.nestedSettled);
          }
          const woke =
            Option.isSome(laterDone) &&
            input.untilDelegatedWorkSettled === true &&
            (yield* Ref.get(thread.nestedReply)) !== null;
          // A restarted run is reported as its continuation, as the box follows the chain.
          const restarted = (yield* Ref.get(thread.restart))?.of;
          const latest = (runId: RunId) => (runId === restarted ? continuationOf(runId) : runId);
          return {
            threadId: input.threadId,
            run: {
              id: latest(boxLaterRunId),
              status: Option.isSome(laterDone) ? "completed" : "running",
            } as OrchestrationV2Run,
            timedOut: Option.isNone(laterDone),
            ...(woke
              ? {
                  resultRun: {
                    id: latest(yield* Ref.get(thread.nestedRunId)),
                    status: "completed",
                  } as OrchestrationV2Run,
                }
              : {}),
          };
        }
        const done = yield* Deferred.await(thread.finished).pipe(
          Effect.timeoutOption(input.timeoutMs),
        );
        // Only a waiter that asks waits past the run for the thread's own task.
        if (
          Option.isSome(done) &&
          input.untilDelegatedWorkSettled === true &&
          (yield* Ref.get(thread.nested))
        ) {
          yield* Deferred.succeed(thread.nestedWaiting, undefined);
          const settled = yield* Deferred.await(thread.nestedSettled).pipe(
            Effect.timeoutOption(input.timeoutMs),
          );
          return {
            threadId: input.threadId,
            run: { id: runId, status: yield* Ref.get(thread.status) } as OrchestrationV2Run,
            timedOut: Option.isNone(settled),
            ...(Option.isSome(settled)
              ? { resultRun: { id: boxLaterRunId, status: "completed" } as OrchestrationV2Run }
              : {}),
          };
        }
        // Unpinned, a wait reports the latest run: a later one once there is one.
        const later = input.runId === undefined && (yield* Ref.get(thread.laterReply)) !== null;
        return {
          threadId: input.threadId,
          run: {
            id: later ? boxLaterRunId : runId,
            status: later ? "completed" : yield* Ref.get(thread.status),
          } as OrchestrationV2Run,
          timedOut: Option.isNone(done),
        };
      }),
    getTimelinePage: (threadId, options) =>
      Effect.gen(function* () {
        if (options.afterPosition === 299 && options.itemId === undefined) {
          yield* Ref.getAndSet(thread.beforeTail, Effect.void).pipe(Effect.flatten);
        }
        if (
          (yield* Ref.get(thread.holdRead)) ||
          (options.itemId !== undefined && (yield* Ref.get(thread.holdRefill)))
        ) {
          yield* Deferred.succeed(thread.readStarted, undefined);
          yield* Deferred.await(thread.releaseRead);
        }
        const reply = yield* Ref.get(thread.reply);
        const later = yield* Ref.get(thread.laterReply);
        const wakeReply = yield* Ref.get(thread.nestedReply);
        const wakeRunId = yield* Ref.get(thread.nestedRunId);
        const error = yield* Ref.get(thread.error);
        const laterError = yield* Ref.get(thread.laterError);
        const restart = yield* Ref.get(thread.restart);
        // One item per page, with errors available only in the activity view.
        const replies = (
          (yield* Ref.get(thread.timeline)) ?? [
            ...(reply === null
              ? []
              : [
                  {
                    id: TurnItemId.make("item:reply"),
                    runId,
                    text: reply,
                    type: "assistant_message",
                  },
                ]),
            ...(error === null
              ? []
              : [{ id: TurnItemId.make("item:error"), runId, text: error, type: "error" }]),
            ...(later === null
              ? []
              : [
                  {
                    id: TurnItemId.make("item:later-reply"),
                    runId: boxLaterRunId,
                    text: later,
                    type: "assistant_message",
                  },
                ]),
            ...(laterError === null
              ? []
              : [
                  {
                    id: TurnItemId.make("item:later-error"),
                    runId: boxLaterRunId,
                    text: laterError,
                    type: "error",
                  },
                ]),
            ...(wakeReply === null
              ? []
              : [
                  {
                    id: TurnItemId.make("item:wake-reply"),
                    runId: wakeRunId,
                    text: wakeReply,
                    type: "assistant_message",
                  },
                ]),
            ...(restart === null
              ? []
              : [
                  {
                    id: TurnItemId.make("item:restarted-reply"),
                    runId: continuationOf(restart.of),
                    text: restart.reply,
                    type: "assistant_message",
                  },
                ]),
          ]
        )
          // Position 0 is the task's prompt, which the follower reads past.
          .map((entry, index) => ({ ...entry, position: index + 1 }));
        const visible =
          options.itemId === undefined
            ? replies.filter(
                (entry) => options.view === "activity" || entry.type === "assistant_message",
              )
            : replies.filter((entry) => entry.id === options.itemId);
        const matching = visible
          .filter((entry) => entry.position > (options.afterPosition ?? -1))
          .slice(0, yield* Ref.get(thread.pageSize));
        return {
          items: matching.map(({ id, runId: itemRunId, text, position, type }) => ({
            position,
            visibility: "local" as const,
            sourceThreadId: threadId,
            sourceItemId: id,
            item: {
              id,
              threadId,
              runId: itemRunId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "completed" as const,
              title: null,
              startedAt: DateTime.makeUnsafe(0),
              completedAt: DateTime.makeUnsafe(0),
              updatedAt: DateTime.makeUnsafe(0),
              ...(type === "error"
                ? { type, failure: { message: text } }
                : {
                    type: "assistant_message" as const,
                    messageId: MessageId.make(`message:${id}`),
                    text,
                    streaming: false,
                  }),
            } as never,
          })),
          totalItems: replies.length + 1,
          hasMore:
            options.itemId === undefined &&
            matching.length > 0 &&
            visible.some((entry) => entry.position > matching.at(-1)!.position),
          hasEarlier: false,
        };
      }),
    interruptThread: (input) =>
      recordStop(input.commandId, "interrupt").pipe(
        Effect.as({ type: "interrupt_requested", run: runOf("running") } as never),
      ),
    dispatch: (command) =>
      command.type === "thread.stop"
        ? recordStop(command.commandId, "thread.stop").pipe(
            Effect.tap(() =>
              Effect.gen(function* () {
                if (!(yield* Ref.getAndSet(thread.holdFirstStop, false))) return;
                yield* Deferred.succeed(thread.stopStarted, undefined);
                yield* Deferred.await(thread.releaseStop);
              }),
            ),
            Effect.as({ sequence: 0, storedEvents: [] } as never),
          )
        : Effect.die(`The box does not expect ${command.type}`),
    stopDelegatedTasks: (input) => recordStop(input.commandId, "delegated-tasks"),
    sendToThread: (input) =>
      Ref.update(thread.sent, (seen) => [...seen, input.text]).pipe(
        Effect.as(
          (input.mode === "queue"
            ? { run: { id: boxQueuedRunId, status: "queued" }, delivery: "queued" }
            : { run: { id: boxLaterRunId, status: "running" }, delivery: "started" }) as never,
        ),
      ),
  } satisfies Partial<Threads>;
  const layerBoxThreads = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) =>
      there(mocked.getThreadShell(threadId), (real) => real.getThreadShell(threadId)),
    getProjectThreadRecords: ((...args: Parameters<Threads["getProjectThreadRecords"]>) =>
      there(mocked.getProjectThreadRecords(args[0]), (real) =>
        real.getProjectThreadRecords(...args),
      )) as never,
    getThreadRecords: ((...args: Parameters<Threads["getThreadRecords"]>) =>
      there(mocked.getThreadRecords(args[0]), (real) => real.getThreadRecords(...args))) as never,
    getRunCount: (threadId) =>
      there(mocked.getRunCount(threadId), (real) => real.getRunCount(threadId)),
    waitForThread: (input) =>
      there(mocked.waitForThread(input), (real) => real.waitForThread(input)),
    getTimelinePage: (threadId, options) =>
      there(mocked.getTimelinePage(threadId, options), (real) =>
        real.getTimelinePage(threadId, options),
      ),
    getMessagesById: (threadId, ids) =>
      there(Effect.succeed(new Map()), (real) => real.getMessagesById(threadId, ids)),
    interruptThread: (input) =>
      there(mocked.interruptThread(input), (real) => real.interruptThread(input)),
    dispatch: (command) =>
      there(mocked.dispatch(command), (real) =>
        recordStop(command.commandId, "thread.stop").pipe(
          Effect.when(Effect.succeed(command.type === "thread.stop")),
          Effect.andThen(real.dispatch(command)),
        ),
      ),
    stopDelegatedTasks: (input) =>
      there(mocked.stopDelegatedTasks(input), (real) =>
        recordStop(input.commandId, "delegated-tasks").pipe(
          Effect.andThen(real.stopDelegatedTasks(input)),
        ),
      ),
    sendToThread: (input) => there(mocked.sendToThread(input), (real) => real.sendToThread(input)),
  });
  const layerBoxLaunches = Layer.mock(ThreadLaunch.ThreadLaunchService)({
    checkWorktreeBase: () => Effect.void,
    launch: (input) =>
      Ref.get(thread.runless).pipe(
        Effect.flatMap((runless) =>
          Ref.set(thread.launched, input.threadId!).pipe(
            Effect.andThen(Ref.set(thread.linkOrigin, input.linkOrigin ?? null)),
            Effect.andThen(Ref.set(thread.delegatedFrom, input.delegatedFrom ?? null)),
            Effect.andThen(Ref.set(thread.message, input.initialMessage?.text ?? null)),
            Effect.andThen(
              Ref.set(thread.launchedWith, {
                modelSelection: input.modelSelection,
                runtimeMode: input.runtimeMode,
                interactionMode: input.interactionMode,
              }),
            ),
            Effect.andThen(Ref.set(thread.launchedStrategy, input.workspaceStrategy)),
            Effect.andThen(Effect.flatten(Ref.get(thread.afterLaunch))),
            Effect.as({
              threadId: input.threadId,
              projection: {
                thread: {
                  id: input.threadId,
                  projectId: input.projectId,
                  title: input.title,
                  modelSelection: input.modelSelection,
                },
                runs:
                  input.initialMessage?.messageId && !runless
                    ? [
                        {
                          id: runId,
                          status: "running",
                          userMessageId: input.initialMessage.messageId,
                        },
                      ]
                    : [],
              },
              resumed: false,
            } as unknown as ThreadLaunch.ThreadLaunchResult),
          ),
        ),
      ),
  });
  return Layer.mergeAll(
    McpHttpServer.layerOrchestratorToolkit,
    McpHttpServer.layerThreadToolkit,
    McpHttpServer.layerProjectRegistration,
  ).pipe(
    Layer.provide(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(layerBoxThreads),
    Layer.provide(layerBoxLaunches),
    Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
    Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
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
    Layer.provide(
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/p",
        isScratchProject: () => Effect.succeed(false),
      }),
    ),
    Layer.provide(
      Layer.merge(
        layerNoTaskFolders,
        Layer.mock(GitVcsDriver.GitVcsDriver)({
          resolveCommit: () => Effect.succeed({ commitSha: "a".repeat(40) }),
          resolvePrimaryRemoteName: () => Effect.succeed("origin"),
          resolveDefaultBranchName: () => Effect.succeed("main"),
        }),
      ),
    ),
    Layer.provide(Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({})),
    Layer.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-remote-delegation-box-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
    Layer.provide(
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed([boxClaude]),
      }),
    ),
    Layer.provide(
      Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
        list: () => Effect.succeed([boxClaude.instanceId]),
      }),
    ),
    Layer.provide(
      Layer.merge(
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        Layer.mock(ThreadSearch.ThreadSearch)({}),
      ),
    ),
    Layer.provide(
      Layer.mock(ProjectService.ProjectService)({
        getById: (id) =>
          Effect.succeed(Option.fromNullishOr(boxProjects.find((project) => project.id === id))),
        // More than a page, so finding the project with this repository pages.
        listPage: ({ cursor, limit }) =>
          Effect.succeed({
            projects: boxProjects.slice(cursor, cursor + limit),
            nextCursor: cursor + limit < boxProjects.length ? cursor + limit : null,
          }),
      }),
    ),
    Layer.provide(Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({})),
    Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(NodeServices.layer),
  );
};

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "remote-delegation", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "remote-delegation", version: "1" },
  },
  getClient: Effect.die("unused"),
});

/** The box's only provider: a Claude instance, under its own id. */
const boxClaude: ServerProvider = {
  instanceId: ProviderInstanceId.make("claude-box"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-13T00:00:00.000Z",
  models: [
    // Enough similar slugs that a search for the launched model omits it from the capped list.
    ...Array.from({ length: 8 }, (_, index) => ({
      slug: `claude-sonnet-4-6-variant-${index}`,
      name: `Claude Sonnet variant ${index}`,
      isCustom: false,
      capabilities: null,
    })),
    { slug: "claude-sonnet-4-6", name: "Claude Sonnet", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
};

const adapter = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const placementResources = (
  cpuUtilization: Effect.Effect<number>,
  ageMs = Effect.succeed(0),
  pressure = CALM_HOST_PRESSURE,
  diskFreeBytes = Effect.succeed(100_000_000_000),
  overrides: {
    readonly cpuCount?: number;
    readonly totalMemoryBytes?: number;
    readonly availableMemoryBytes?: number;
  } = {},
) =>
  Layer.mock(HostResources.HostResources)({
    read: Effect.gen(function* () {
      const cpu = yield* cpuUtilization;
      return {
        cpuCount: overrides.cpuCount ?? 8,
        cpuUtilization: cpu,
        totalMemoryBytes: overrides.totalMemoryBytes ?? 16_000_000_000,
        availableMemoryBytes: overrides.availableMemoryBytes ?? 12_000_000_000,
        diskFreeBytes: yield* diskFreeBytes,
        sampledAt: DateTime.toEpochMillis(yield* DateTime.now) - (yield* ageMs),
      };
    }),
    readPressure: Effect.succeed(pressure),
  });

const sourcePlacementProvider: ServerProvider = {
  ...boxClaude,
  models: boxClaude.models.map((model) => ({
    ...model,
    capabilities: {
      optionDescriptors: [{ id: "cyberAccessProgram", label: "Test option", type: "boolean" }],
    },
  })),
};

const seedFleetCheckout = (sql: SqlClient.SqlClient, id: ProjectId, cwd: string) =>
  sql`
    INSERT INTO projection_projects (
      project_id, title, has_custom_title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES (
      ${id}, ${id}, 0, ${cwd}, '[]', '2026-11-24T10:00:00.000Z', '2026-11-24T10:00:00.000Z'
    )
  `;

/**
 * The laptop: a real orchestrator (in-memory SQLite) whose parent thread has
 * a live run, the real orchestrator toolkit, and RemoteDelegation. Built in
 * its own scope so a test can tear it down and build it again on the same
 * database, as a restart does.
 */
const makeLaptop = (
  database: Context.Context<SqlClient.SqlClient>,
  offers: SubscriptionRef.SubscriptionRef<
    ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
  >,
  /** The laptop's links from before a restart, which keep their sessions there. */
  kept?: Context.Context<Layer.Success<ReturnType<typeof layerLinkingEnvironment>>>,
  /** Runs as each follow attempt here starts, on its follower's fiber. */
  beforeFollow: Effect.Effect<void, Orchestrator.OrchestratorV2Error> = Effect.void,
  auto?: {
    readonly pressure?: typeof CALM_HOST_PRESSURE;
    readonly baseRevision: string;
    readonly cpu: Ref.Ref<number>;
    readonly loadAgeMs?: Ref.Ref<number>;
  },
) =>
  Effect.gen(function* () {
    const linking = kept ?? (yield* layerLinkingEnvironment(laptop).pipe(Layer.build));
    const layerDatabase = Layer.succeedContext(database);
    const layerCaptains = CaptainStore.layer.pipe(Layer.provide(layerDatabase));
    const mockProjects = Layer.mock(ProjectService.ProjectService)({
      getById: (id) =>
        Effect.succeedSome({
          id,
          title: id,
          workspaceRoot:
            id === duetProject
              ? "/home/me/duet"
              : id === secondDuetProject
                ? "/home/me/second"
                : "/home/me/app",
          repositoryIdentity: null,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-11-24T10:00:00.000Z",
          updatedAt: "2026-11-24T10:00:00.000Z",
          deletedAt: null,
        } satisfies Project),
    });
    const layerOrchestrator = Layer.mergeAll(
      layerDatabase,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer), Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "remote-delegation-laptop" },
        ProviderAdapterRegistry.layerFromAdapters(
          auto === undefined
            ? [adapter]
            : [adapter, { ...adapter, instanceId: boxClaude.instanceId, driver: boxClaude.driver }],
        ),
        {
          databaseLayer: layerDatabase,
          runEffectWorker: false,
          continuationRequests: Layer.succeed(
            ProviderContinuationRequests.ProviderContinuationRequests,
            {
              offer: (request) => SubscriptionRef.update(offers, (seen) => [...seen, request]),
              take: Effect.never,
            },
          ),
        },
      ),
    );
    const layerThreads = ThreadManagement.layer.pipe(
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
      Layer.provideMerge(
        Layer.merge(
          layerOrchestrator,
          ServerSettings.layerTest(
            auto === undefined
              ? {}
              : {
                  providerInstances: {
                    [boxClaude.instanceId]: { driver: boxClaude.driver, enabled: true },
                  },
                },
          ),
        ),
      ),
    );
    const layerHere = McpHttpServer.layerOrchestratorToolkit.pipe(
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provideMerge(
        RemoteDelegation.layer.pipe(
          Layer.provide(
            Layer.effect(
              ThreadManagement.ThreadManagementService,
              Effect.gen(function* () {
                const threads = yield* ThreadManagement.ThreadManagementService;
                return {
                  ...threads,
                  getThreadEventSequence: (threadId: ThreadId) =>
                    beforeFollow.pipe(Effect.andThen(threads.getThreadEventSequence(threadId))),
                };
              }),
            ),
          ),
          Layer.provideMerge(PeerForwarding.layer),
          Layer.provide(DuetSoloJournal.layer.pipe(Layer.provide(layerDatabase))),
          Layer.provide(mockProjects),
          Layer.provide(
            placementResources(
              auto === undefined ? Effect.succeed(0) : Ref.get(auto.cpu),
              auto === undefined || auto.loadAgeMs === undefined
                ? Effect.succeed(0)
                : Ref.get(auto.loadAgeMs),
              auto?.pressure,
            ),
          ),
          Layer.provide(
            Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
              resolve: (cwd) =>
                Effect.succeed(
                  cwd === "/home/me/duet" || cwd === "/home/me/second"
                    ? ({
                        rootPath: cwd,
                        canonicalKey: "github.com/acme/upstream",
                        origin: { canonicalKey: "github.com/acme/fables" },
                      } as RepositoryIdentity)
                    : cwd === "/home/me/app"
                      ? ({ canonicalKey: "github.com/acme/app" } as RepositoryIdentity)
                      : null,
                ),
            }),
          ),
        ),
      ),
      Layer.provide(Layer.succeedContext(linking)),
      Layer.provideMerge(layerCaptains),
      Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
      Layer.provide(
        Layer.merge(
          Layer.mock(ThreadImportService.ThreadImportService)({}),
          HandoffTestkit.layerUnused,
        ),
      ),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(NodeServices.layer),
      Layer.provideMerge(layerThreads),
      Layer.provide(
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed(auto === undefined ? [] : [sourcePlacementProvider]),
          refreshInstance: () => Effect.succeed([]),
          refreshWorkspaceSnapshot: () => Effect.succeed([]),
        }),
      ),
      Layer.provide(
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed(auto === undefined ? [] : [boxClaude.instanceId]),
        }),
      ),
      Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
      Layer.provide(mockProjects),
      Layer.provide(Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({})),
      Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
      Layer.provide(
        Layer.mock(ThreadLaunch.ThreadLaunchService)({
          prepareRun: () => Effect.void,
        }),
      ),
      Layer.provide(
        Layer.merge(
          layerNoTaskFolders,
          Layer.mock(GitVcsDriver.GitVcsDriver)({
            resolveCommit: () =>
              Effect.succeed({ commitSha: auto?.baseRevision ?? soloSourceRevision }),
          }),
        ),
      ),
      Layer.fresh,
    );
    const here = yield* Layer.build(layerHere);
    const server = Context.get(here, McpServer.McpServer);
    return {
      sql: Context.get(database, SqlClient.SqlClient),
      links: Context.get(linking, PeerLinks.PeerLinks),
      settings: Context.get(linking, ServerSettings.ServerSettingsService),
      orchestrator: Context.get(here, Orchestrator.OrchestratorV2),
      remote: Context.get(here, RemoteDelegation.RemoteDelegation),
      threads: Context.get(here, ThreadManagement.ThreadManagementService),
      captains: Context.get(here, CaptainStore.CaptainStore),
      projections: Context.get(here, ProjectionStore.ProjectionStoreV2),
      sink: Context.get(here, EventSink.EventSinkV2),
      call: (name: string, args: Record<string, unknown>, scope = parentScope) =>
        server
          .callTool({ name, arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, mcpClient),
          ),
    };
  });

const parentThreadId = ThreadId.make("thread:laptop-parent");
const parentRunId = RunId.make("run:laptop-parent");
const parentRootNode = NodeId.make("node:laptop-parent:root");
const parentScope: McpInvocationContext.McpInvocationScope = {
  environmentId: laptop.environmentId,
  requestNamespace: "provider-session:laptop-parent",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session:laptop-parent",
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

/** The laptop's parent thread, mid-turn when its agent delegates. */
const seedParent = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  parentModelSelection: ModelSelection = modelSelection,
  threadId = parentThreadId,
  projectId: ProjectId = laptopProject,
) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const providerThreadId = ProviderThreadId.make("provider-thread:laptop-parent");
    yield* laptopEnv.orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:create:laptop-parent"),
      threadId,
      projectId,
      title: "Laptop parent",
      modelSelection: parentModelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    yield* laptopEnv.sink.write({
      commandId: CommandId.make("command:seed:laptop-parent"),
      events: [
        {
          id: EventId.make("event:seed-provider-thread:laptop-parent"),
          type: "provider-thread.updated",
          threadId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: parentRootNode,
            nativeThreadRef: { driver, nativeId: "native:laptop-parent", strength: "strong" },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make("event:seed-node:laptop-parent"),
          type: "node.updated",
          threadId,
          runId: parentRunId,
          nodeId: parentRootNode,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: parentRootNode,
            threadId,
            runId: parentRunId,
            parentNodeId: null,
            rootNodeId: parentRootNode,
            kind: "root_turn",
            status: "running",
            countsForRun: true,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        },
        {
          id: EventId.make("event:seed-run:laptop-parent"),
          type: "run.updated",
          threadId,
          runId: parentRunId,
          nodeId: parentRootNode,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: parentRunId,
            threadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection: parentModelSelection,
            providerThreadId,
            userMessageId: MessageId.make("message:seed-user:laptop-parent"),
            rootNodeId: parentRootNode,
            activeAttemptId: null,
            status: "running",
            requestedAt: now,
            startedAt: now,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ],
    });
  });

const duetScope = {
  ...parentScope,
  thread: { ...parentScope.thread!, threadId: duetThread },
};

const seedScopedDuet = Effect.fnUntraced(function* (
  source: Effect.Success<ReturnType<typeof makeLaptop>>,
  parentProjectId: ProjectId = laptopProject,
  placement?: {
    readonly parentModel?: typeof modelSelection;
    readonly weights?: Readonly<Record<string, number>> | null;
    readonly second?: boolean;
  },
) {
  const threadId = placement?.second ? ThreadId.make("captain:second-duet:0") : duetThread;
  const projectId = placement?.second ? secondDuetProject : duetProject;
  const profile = {
    id: CaptainId.make(placement?.second ? "second-duet" : "source-duet"),
    kind: "duet",
    primaryThreadId: threadId,
    earlierThreadIds: [],
    name: placement?.second ? "Second Duet" : "Source Duet",
    role: "",
    instructions: "",
    avatar: { preset: "compass", color: "violet" },
    scopedProjectIds: [projectId],
    coordinatorOnly: true,
    reportPolicy: "react",
    createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z",
    archivedAt: null,
  } satisfies Captain;
  yield* source.captains.save(profile);
  yield* seedFleetCheckout(
    source.sql,
    projectId,
    placement?.second ? "/home/me/second" : "/home/me/duet",
  );
  if (placement === undefined) {
    yield* seedParent(source, modelSelection, duetThread, parentProjectId);
  } else {
    yield* source.orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      createdBy: "user",
      creationSource: "web",
      threadId,
      projectId: parentProjectId,
      title: profile.name,
      modelSelection: placement.parentModel ?? modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    yield* source.orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}`),
      threadId,
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make(`message:${threadId}`),
      text: "Run the focused checks.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      ...(placement.weights === null ? {} : { soloLoadBalancingWeights: placement.weights ?? {} }),
    });
  }
  return profile;
});

// The source mock and the linked fixture checkouts share a reproducible initial commit.
const soloSourceRevision = "1d6f3a136973b56f5a026606a11dd2ca242363c5";

const layerSoloGit = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-linked-solo-git-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const serveSoloBoxOn = Effect.fnUntraced(function* (
  descriptor: ExecutionEnvironmentDescriptor,
  resources?: {
    readonly cpuUtilization?: Effect.Effect<number>;
    readonly pressure?: typeof CALM_HOST_PRESSURE;
    readonly diskFreeBytes?: Effect.Effect<number>;
    readonly cpuCount?: number;
    readonly totalMemoryBytes?: number;
    readonly availableMemoryBytes?: number;
  },
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-linked-solo-" }));
  const checkout = Effect.fnUntraced(function* (name: string, origin: string) {
    const cwd = path.join(root, name);
    yield* fs.makeDirectory(cwd);
    for (const args of [
      ["init", "--object-format=sha1", "-b", "dev"],
      ["config", "user.name", "Linked Solo test"],
      ["config", "user.email", "solo@example.test"],
      ["commit", "--allow-empty", "--no-gpg-sign", "-m", name],
      ["remote", "add", "upstream", "https://github.com/acme/upstream.git"],
      ["remote", "add", "origin", `git@github.com:acme/${origin}.git`],
    ]) {
      yield* git.execute({
        operation: "linked-solo-test",
        cwd,
        args,
        env: { GIT_AUTHOR_DATE: "1795478400 +0000", GIT_COMMITTER_DATE: "1795478400 +0000" },
      });
    }
    return cwd;
  });
  const workspace = yield* checkout("fables", "fables");
  const bareRemote = path.join(root, "origin.git");
  yield* git.execute({
    operation: "linked-solo-test",
    cwd: root,
    args: ["init", "--bare", bareRemote],
  });
  const otherFork = yield* checkout("same-title", "other-fork");
  const duplicate = yield* checkout("duplicate", "fables");
  const nested = path.join(workspace, "packages", "client");
  yield* fs.makeDirectory(nested, { recursive: true });
  const model = { instanceId: boxClaude.instanceId, model: "claude-sonnet-4-6" };
  const project = (id: ProjectId, workspaceRoot: string) => ({
    id,
    title: "Same title",
    workspaceRoot,
    repositoryIdentity: null,
    defaultModelSelection: model,
    scripts: [],
    createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z",
    deletedAt: null,
  });
  const match = project(boxProject, workspace);
  const unrelated = project(ProjectId.make("project:other-fork"), otherFork);
  const nestedMatch = project(ProjectId.make("project:monorepo-client"), nested);
  const secondMatch = project(ProjectId.make("project:duplicate"), duplicate);
  const registrations = yield* Ref.make([unrelated, nestedMatch, match]);
  const projects = Layer.mock(ProjectService.ProjectService)({
    listShells: () => Ref.get(registrations),
    getById: (id) =>
      Ref.get(registrations).pipe(
        Effect.map((listed) => Option.fromNullishOr(listed.find((entry) => entry.id === id))),
      ),
  });
  const database = Layer.succeedContext(
    yield* Layer.build(Layer.fresh(SqlitePersistence.layerMemory)),
  );
  yield* SqlClient.SqlClient.pipe(
    Effect.flatMap((sql) => seedFleetCheckout(sql, match.id, match.workspaceRoot)),
    Effect.provide(database),
  );
  const receipts = CommandReceiptStore.layer.pipe(Layer.provide(database));
  const adapters = ProviderAdapterRegistry.layerFromAdapters([
    { ...adapter, instanceId: model.instanceId, driver: boxClaude.driver },
  ]);
  const replay = ProviderReplayHarness.layerWithRegistry(
    { name: "scoped-duet-solo-box" },
    adapters,
    { databaseLayer: database, runEffectWorker: false },
  );
  const settings = ServerSettings.layerTest({
    providerInstances: { [boxClaude.instanceId]: { driver: boxClaude.driver, enabled: true } },
  });
  const threads = ThreadManagement.layer.pipe(
    Layer.provide(Layer.mergeAll(replay, receipts, settings)),
  );
  const launchCount = yield* Ref.make(0);
  const loadAgeMs = yield* Ref.make(0);
  const diskFreeBytes = yield* Ref.make(100_000_000_000);
  const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([boxClaude]);
  const layerServices = Layer.mergeAll(
    projects,
    CaptainStore.layer.pipe(Layer.provide(database)),
    placementResources(
      resources?.cpuUtilization ?? Effect.succeed(0.25),
      Ref.get(loadAgeMs),
      resources?.pressure ?? CALM_HOST_PRESSURE,
      resources?.diskFreeBytes ?? Ref.get(diskFreeBytes),
      resources,
    ),
    settings,
    Layer.succeed(GitVcsDriver.GitVcsDriver, git),
    Layer.mock(GitWorkflow.GitWorkflowService)({
      repositoryRoot: (cwd) =>
        git
          .execute({ operation: "linked-solo-test", cwd, args: ["rev-parse", "--show-toplevel"] })
          .pipe(Effect.map((result) => result.stdout.trim())),
      currentBranch: (cwd) =>
        git
          .execute({ operation: "linked-solo-test", cwd, args: ["branch", "--show-current"] })
          .pipe(Effect.map((result) => result.stdout.trim() || null)),
      hasCommit: ({ cwd, refName }) =>
        git.resolveCommit({ cwd, revision: refName }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
      renameBranch: git.renameBranch,
      listLocalBranchNames: git.listLocalBranchNames,
      resolveWorktreeBaseRemote: git.resolveWorktreeBaseRemote,
      fetchWorktreeBaseCommit: git.fetchWorktreeBaseCommit,
      createWorktree: (input, options) =>
        Ref.update(launchCount, (count) => count + 1).pipe(
          Effect.andThen(
            git.createWorktree({ ...input, path: path.join(root, "solo-worktree") }, options),
          ),
        ),
    }),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: root,
      isScratchProject: () => Effect.succeed(false),
      folderForThread: () => Effect.succeedNone,
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Ref.get(providers) }),
    Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ get: () => Effect.succeed(null) }),
    Layer.mock(CheckpointStore.CheckpointStore)({ isGitRepository: () => Effect.succeed(true) }),
    Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
      runForThread: () => Effect.succeed({ status: "no-script" }),
    }),
    Layer.mock(TextGeneration.TextGeneration)({
      generateBranchName: () => Effect.succeed({ branch: "scope-test" }),
    }),
    Layer.mock(TerminalManager.TerminalManager)({}),
    layerNoTaskFolders,
    layerIds,
    WorktreeSetupTracker.layer,
    DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
    ProjectionStore.layer.pipe(Layer.provide(Layer.merge(database, NodeCrypto.layerDigest))),
    RepositoryIdentityResolver.layer.pipe(Layer.provide(NodeServices.layer)),
    Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({}),
    replay,
    receipts,
    threads,
    database,
  ).pipe(Layer.provideMerge(NodeCrypto.layer));
  const services = yield* Layer.build(
    Layer.merge(ThreadLaunch.layer, DuetSoloJournal.layer).pipe(Layer.provideMerge(layerServices)),
  );
  const peer = yield* servePeer(
    {
      ...descriptor,
      capabilities: {
        ...descriptor.capabilities,
        fleetProjectOwnership: true,
        duetSoloReplicaMatching: true,
      },
    },
    Layer.mergeAll(
      McpHttpServer.layerDuetSoloRegistration,
      McpHttpServer.layerOrchestratorToolkit,
      McpHttpServer.layerProjectRegistration,
    ).pipe(
      Layer.provide(Layer.succeedContext(services)),
      Layer.provide(adapters),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          Layer.mock(PeerForwarding.PeerForwarding)({}),
          Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
          Layer.mock(PeerLinks.PeerLinks)({ disabled: undefined }),
          Layer.mock(ThreadImportService.ThreadImportService)({}),
          HandoffTestkit.layerUnused,
        ),
      ),
    ),
  );
  return {
    peer,
    workspace,
    bareRemote,
    match,
    unrelated,
    nestedMatch,
    secondMatch,
    registrations,
    loadAgeMs,
    diskFreeBytes,
    journal: Context.get(services, DuetSoloJournal.DuetSoloJournal),
    providers,
    launchCount,
    captains: Context.get(services, CaptainStore.CaptainStore),
    threads: Context.get(services, ThreadManagement.ThreadManagementService),
    sink: Context.get(services, EventSink.EventSinkV2),
    sql: Context.get(services, SqlClient.SqlClient),
    advanceHead: git.execute({
      operation: "linked-solo-test",
      cwd: workspace,
      args: ["commit", "--allow-empty", "-m", "Different base"],
    }),
    runGit: (args: ReadonlyArray<string>) =>
      git.execute({ operation: "linked-solo-test", cwd: workspace, args }),
    head: (cwd: string) =>
      git
        .execute({ operation: "linked-solo-head", cwd, args: ["rev-parse", "HEAD"] })
        .pipe(Effect.map((result) => result.stdout.trim())),
  };
}, Effect.provide(layerSoloGit));
const serveSoloBox = serveSoloBoxOn(box);

const awaitSoloWorktree = (destination: Effect.Success<typeof serveSoloBox>, threadId: ThreadId) =>
  destination.threads.streamStoredEventsFrom({ threadId }).pipe(
    Stream.filter(
      (stored) =>
        stored.event.type === "run.updated" &&
        (stored.commandId?.endsWith(":release") === true ||
          stored.event.payload.status === "failed"),
    ),
    Stream.runHead,
    Effect.andThen(destination.threads.getThreadProjection(threadId)),
  );

type TestLaptop = Effect.Success<ReturnType<typeof makeLaptop>>;
const makeSoloLaptop = Effect.fnUntraced(function* (
  intercept: (
    peer: PeerMcpClient.PeerMcpClient["Service"],
  ) => PeerMcpClient.PeerMcpClient["Service"] = (peer) => peer,
  auto?: {
    readonly pressure?: typeof CALM_HOST_PRESSURE;
    readonly weights?: Readonly<Record<string, number>> | null;
    readonly parentModel?: typeof modelSelection;
    readonly baseRevision: string;
    readonly cpu: Ref.Ref<number>;
    readonly loadAgeMs?: Ref.Ref<number>;
  },
  here: ExecutionEnvironmentDescriptor = laptop,
  parentProjectId: ProjectId = laptopProject,
) {
  const linking = yield* Layer.build(layerLinkingEnvironment(here));
  const peer = Context.get(linking, PeerMcpClient.PeerMcpClient);
  const linked = Context.add(linking, PeerMcpClient.PeerMcpClient, intercept(peer));
  const database = yield* Layer.build(SqlitePersistence.layerMemory);
  const offers = yield* SubscriptionRef.make<
    ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
  >([]);
  const source = yield* makeLaptop(database, offers, linked, Effect.void, auto);
  const profile = yield* seedScopedDuet(source, parentProjectId, auto);
  return { source, peer, profile, database, offers, linking: linked };
});

const scopedSolo = (
  source: TestLaptop,
  overrides: Record<string, unknown> = {},
  scope: McpInvocationContext.McpInvocationScope = duetScope,
) =>
  source.call(
    "delegate_task",
    {
      task: "Run the focused checks on the linked checkout.",
      title: "Scoped Solo",
      target: {
        environmentId: box.environmentId,
        projectId: duetProject,
        providerInstanceId: boxClaude.instanceId,
        model: "claude-sonnet-4-6",
      },
      clientRequestId: "linked-solo",
      ...overrides,
    },
    scope,
  );

const soloFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

const automaticSoloTarget = {
  projectId: duetProject,
  providerInstanceId: boxClaude.instanceId,
  model: "claude-sonnet-4-6",
};
const automaticSolo = (
  source: TestLaptop,
  key: string,
  overrides: Record<string, unknown> = {},
  scope = duetScope,
) =>
  scopedSolo(
    source,
    {
      clientRequestId: key,
      runtimeMode: "auto-accept-edits",
      target: automaticSoloTarget,
      ...overrides,
    },
    scope,
  );

const soloTask = (result: McpSchema.CallToolResult) => {
  expect(result.isError, JSON.stringify(result.content)).toBe(false);
  return result.structuredContent as {
    taskId: NodeId;
    childThreadId: ThreadId | null;
    remoteChild?: { environmentId: string; threadId: ThreadId } | null;
  };
};

it.live("falls back to source-side reservations for a receiver without capacity claims", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const baseRevision = yield* destination.head(destination.workspace);
      const calls = yield* Ref.make<ReadonlyArray<string>>([]);
      const { source } = yield* makeSoloLaptop(
        (peer) => ({
          call: (input) =>
            Ref.update(calls, (seen) => [...seen, input.tool]).pipe(
              Effect.andThen(
                Effect.gen(function* () {
                  if (input.tool === duetSoloClaimTool) {
                    return yield* PeerMcpClient.beforeTool(
                      new OrchestratorMcpFailure({
                        code: "invalid_request",
                        message: `Tool '${input.tool}' not found`,
                      }),
                    );
                  }
                  const result = yield* peer.call(input);
                  if (input.tool !== duetSoloPreflightTool) return result;
                  const {
                    assignments: _a,
                    diskFreeBytes: _d,
                    ...older
                  } = result as unknown as Record<string, unknown>;
                  return older as unknown as typeof result;
                }),
              ),
            ),
        }),
        { baseRevision, cpu: yield* Ref.make(0.99) },
      );
      yield* linkTo(source.links, destination.peer, "auto");
      const task = soloTask(yield* automaticSolo(source, "legacy-claim"));
      expect(task.remoteChild?.environmentId).toBe(box.environmentId);
      expect(yield* Ref.get(calls)).not.toContain(duetSoloClaimTool);
      expect(yield* destination.journal.placementLoad).toBe(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("counts a running local Solo as assigned work when placing the next", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const { source } = yield* makeSoloLaptop(undefined, {
        baseRevision: yield* destination.head(destination.workspace),
        cpu: yield* Ref.make(0.1),
      });
      yield* linkTo(source.links, destination.peer, "auto");
      const first = soloTask(yield* automaticSolo(source, "local-first"));
      expect(first.childThreadId).not.toBeNull();
      const second = soloTask(yield* automaticSolo(source, "after-local"));
      expect(second.remoteChild?.environmentId).toBe(box.environmentId);
      expect(yield* destination.journal.placementLoad).toBe(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("automatic placement skips a host missing the exact base commit", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const missing = "2".repeat(40);
      const { source } = yield* makeSoloLaptop(undefined, {
        baseRevision: missing,
        cpu: yield* Ref.make(0.99),
      });
      yield* linkTo(source.links, destination.peer, "auto");
      const task = soloTask(yield* automaticSolo(source, "missing-base"));
      expect(task.childThreadId).not.toBeNull();
      expect(yield* Ref.get(destination.launchCount)).toBe(0);
      expect(
        soloFailure(
          yield* scopedSolo(source, {
            clientRequestId: "pinned-missing-base",
            target: {
              environmentId: box.environmentId,
              projectId: duetProject,
              providerInstanceId: boxClaude.instanceId,
              model: "claude-sonnet-4-6",
              requiredCapabilities: { baseRevision: missing },
            },
          }),
        ),
      ).toMatchObject({ code: "invalid_request" });
      expect(yield* Ref.get(destination.launchCount)).toBe(0);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("claim tool refuses read-only links and unattested callers", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const { source, peer } = yield* makeSoloLaptop();
      const token = "123e4567-e89b-42d3-a456-426614174010";
      const claim = {
        environmentId: box.environmentId,
        tool: duetSoloClaimTool,
        arguments: {
          token,
          expected: 0,
          runtimeMode: "auto-accept-edits",
          interactionMode: "default",
        },
        sender: {
          environmentId: laptop.environmentId,
          threadId: duetThread,
          title: "Source Duet",
        },
        senderCaptainKind: "duet" as const,
        limits: { runtimeMode: "auto-accept-edits", interactionMode: "default" } as const,
        success: DuetSoloToolkit.tools.duet_solo_claim.successSchema,
      };
      yield* linkTo(source.links, destination.peer, "read-only");
      expect((yield* peer.call(claim).pipe(Effect.flip)).code).toBe("capability_denied");
      yield* linkTo(source.links, destination.peer, "auto");
      const { senderCaptainKind: _kind, ...unattested } = claim;
      expect((yield* peer.call(unattested).pipe(Effect.flip)).code).toBe("capability_denied");
      expect((yield* peer.call(claim)).accepted).toBe(true);
      expect(yield* destination.journal.placementLoad).toBe(1);
      expect(
        (yield* peer.call({ ...claim, arguments: { ...claim.arguments, expected: null } })).load,
      ).toBe(0);
      expect(yield* destination.journal.placementLoad).toBe(0);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("picks a calm Ubuntu host over an elevated Studio and a busy Windows host", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const studio = descriptorOf("environment-studio", "Studio", { runScopedThreadWait: true });
      const windows = descriptorOf("environment-windows", "Windows", {
        runScopedThreadWait: true,
      });
      const ubuntu = descriptorOf("environment-ubuntu", "Ubuntu", { runScopedThreadWait: true });
      const windowsServer = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const ubuntuServer = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const [studioBox, windowsBox, ubuntuBox] = yield* Effect.all(
        [
          serveSoloBoxOn(studio, {
            cpuUtilization: Effect.succeed(0.05),
            pressure: { ...CALM_HOST_PRESSURE, memory: "elevated" },
            cpuCount: 12,
            totalMemoryBytes: 32_000_000_000,
            availableMemoryBytes: 2_800_000_000,
          }),
          serveSoloBoxOn(windows, {
            cpuUtilization: Effect.succeed(1),
            cpuCount: 16,
            totalMemoryBytes: 64_000_000_000,
            availableMemoryBytes: 35_000_000_000,
          }).pipe(Effect.provide(windowsServer)),
          serveSoloBoxOn(ubuntu, {
            cpuUtilization: Effect.succeed(0.06),
            cpuCount: 8,
            totalMemoryBytes: 16_000_000_000,
            availableMemoryBytes: 12_000_000_000,
          }).pipe(Effect.provide(ubuntuServer)),
        ],
        { concurrency: "unbounded" },
      );
      const baseRevision = yield* studioBox.head(studioBox.workspace);
      const { source } = yield* makeSoloLaptop(undefined, {
        baseRevision,
        cpu: yield* Ref.make(0.99),
      });
      yield* linkTo(source.links, studioBox.peer, "auto");
      yield* linkTo(source.links, windowsBox.peer, "auto");
      yield* linkTo(source.links, ubuntuBox.peer, "auto");
      const task = soloTask(yield* automaticSolo(source, "pressure"));
      expect(task.remoteChild?.environmentId).toBe(ubuntu.environmentId);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("bounds wait on a hanging preflight peer and falls back locally", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const preflights = yield* Ref.make(0);
      const { source } = yield* makeSoloLaptop(
        (peer) => ({
          call: (input) =>
            input.tool === duetSoloPreflightTool
              ? Ref.update(preflights, (n) => n + 1).pipe(Effect.andThen(Effect.never))
              : peer.call(input),
        }),
        {
          baseRevision: yield* destination.head(destination.workspace),
          cpu: yield* Ref.make(0.25),
        },
      );
      yield* linkTo(source.links, destination.peer, "auto");
      const task = soloTask(
        yield* automaticSolo(source, "hanging-peer").pipe(Effect.timeout("8 seconds")),
      );
      expect(task.childThreadId).not.toBeNull();
      expect(yield* Ref.get(preflights)).toBe(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live.each([
  "source HEAD",
  "explicit base with a Fleet ID",
  "linked project in a multi-project Duet",
])("launches a same-repo linked worktree using %s", (selector) =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const { source, profile } = yield* makeSoloLaptop();
      yield* linkTo(source.links, destination.peer, "auto");
      expect(yield* destination.head(destination.workspace)).toBe(soloSourceRevision);
      yield* destination.advanceHead;
      const baseRevision =
        selector === "explicit base with a Fleet ID"
          ? yield* destination.head(destination.workspace)
          : soloSourceRevision;
      yield* destination.advanceHead;
      if (selector === "linked project in a multi-project Duet") {
        yield* source.captains.save({
          ...profile,
          scopedProjectIds: [duetProject, ProjectId.make("project:another-source")],
        });
      }
      const target = {
        environmentId: box.environmentId,
        providerInstanceId: boxClaude.instanceId,
        model: "claude-sonnet-4-6",
        ...(selector === "explicit base with a Fleet ID"
          ? {
              requiredCapabilities: {
                baseRevision,
                fleetProjectId: fleetProjectIdForProject(laptop.environmentId, duetProject),
              },
            }
          : { projectId: boxProject }),
      };
      if (selector === "explicit base with a Fleet ID") {
        expect(
          soloFailure(
            yield* scopedSolo(source, {
              target: { ...target, requiredCapabilities: { fleetProjectId: duetProject } },
            }),
          ),
        ).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("requested Fleet project"),
        });
      }
      const task = soloTask(yield* scopedSolo(source, { target }));
      const child = yield* awaitSoloWorktree(destination, task.remoteChild!.threadId);
      expect(child.thread.projectId).toBe(boxProject);
      expect(yield* destination.head(child.thread.worktreePath!)).toBe(baseRevision);
      if (selector === "linked project in a multi-project Duet") {
        yield* destination.captains.save({ ...profile, scopedProjectIds: [boxProject] });
        const replayed = soloTask(yield* scopedSolo(source, { target }));
        expect(replayed.taskId).toBe(task.taskId);
      }
      const [ownership] = yield* source.captains.listFleetProjects(
        laptop.environmentId,
        duetProject,
      );
      expect(ownership?.owner?.captainId).toBe(profile.id);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("refuses an unlinked replica or a required commit missing on the linked host", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const launches = yield* Ref.make(0);
      const { source } = yield* makeSoloLaptop((peer) => ({
        call: (input) =>
          (input.tool === durableDuetSoloTool
            ? Ref.update(launches, (n) => n + 1)
            : Effect.void
          ).pipe(Effect.andThen(peer.call(input))),
      }));
      const target = {
        environmentId: box.environmentId,
        projectId: boxProject,
        providerInstanceId: boxClaude.instanceId,
        model: "claude-sonnet-4-6",
        requiredCapabilities: { baseRevision: "1111111111111111111111111111111111111111" },
      };
      expect(
        soloFailure(yield* scopedSolo(source, { target, clientRequestId: "unlinked" })),
      ).toMatchObject({ code: "invalid_request", message: expect.stringContaining("not linked") });
      expect(yield* Ref.get(launches)).toBe(0);
      yield* linkTo(source.links, destination.peer, "auto");
      expect(
        soloFailure(yield* scopedSolo(source, { target, clientRequestId: "missing-base" })),
      ).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("Fetch it on the linked machine first"),
      });
      expect(yield* Ref.get(launches)).toBe(1);
      expect(yield* Ref.get(destination.launchCount)).toBe(0);
      expect(
        yield* destination.sql`SELECT thread_id FROM orchestration_v2_projection_threads`,
      ).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live(
  "asks for the source project when a linked checkout cannot disambiguate the Duet scope",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const destination = yield* serveSoloBox;
        const { source, profile } = yield* makeSoloLaptop();
        yield* source.captains.save({
          ...profile,
          scopedProjectIds: [duetProject, ProjectId.make("project:another-source")],
        });
        yield* linkTo(source.links, destination.peer, "auto");
        const result = yield* scopedSolo(source, {
          target: { environmentId: box.environmentId, projectId: ProjectId.make("unknown-linked") },
        });
        expect(soloFailure(result)).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("Name the Duet's source project"),
        });
        expect(yield* Ref.get(destination.launchCount)).toBe(0);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("routes a multi-project Duet's linked project to its matching source, on replay too", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const { source, profile } = yield* makeSoloLaptop(
        undefined,
        undefined,
        laptop,
        ProjectId.make("project:another-source"),
      );
      yield* source.captains.save({
        ...profile,
        scopedProjectIds: [duetProject, ProjectId.make("project:another-source")],
      });
      yield* linkTo(source.links, destination.peer, "auto");
      yield* destination.advanceHead;
      const target = {
        environmentId: box.environmentId,
        projectId: boxProject,
        providerInstanceId: boxClaude.instanceId,
        model: "claude-sonnet-4-6",
      };
      const task = soloTask(
        yield* scopedSolo(source, { target, clientRequestId: "multi-linked-b" }),
      );
      const child = yield* awaitSoloWorktree(destination, task.remoteChild!.threadId);
      expect(child.thread.projectId).toBe(boxProject);
      expect(yield* destination.head(child.thread.worktreePath!)).toBe(soloSourceRevision);
      yield* destination.captains.save({ ...profile, scopedProjectIds: [boxProject] });
      yield* source.captains.save({
        ...profile,
        scopedProjectIds: [
          ProjectId.make("project:another-source"),
          ProjectId.make("project:third-source"),
        ],
      });
      const replayed = soloTask(
        yield* scopedSolo(source, { target, clientRequestId: "multi-linked-b" }),
      );
      expect(replayed.taskId).toBe(task.taskId);
      expect(yield* Ref.get(destination.launchCount)).toBe(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("refuses a competing Duet on either side of a matched replica", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const { source, profile } = yield* makeSoloLaptop();
      const other = {
        ...profile,
        id: CaptainId.make("other-duet"),
        primaryThreadId: ThreadId.make("captain:other-duet:0"),
        name: "Other Duet",
        scopedProjectIds: [],
      };
      yield* linkTo(source.links, destination.peer, "auto");
      yield* destination.captains.save({ ...other, scopedProjectIds: [boxProject] });
      const target = {
        environmentId: box.environmentId,
        projectId: boxProject,
        providerInstanceId: boxClaude.instanceId,
        model: "claude-sonnet-4-6",
      };
      expect(
        soloFailure(yield* scopedSolo(source, { target, clientRequestId: "owned-target" })),
      ).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("unassigned or a Fleet replica"),
      });

      yield* source.captains.save(other);
      yield* source.captains.reconcileFleetProjects(laptop.environmentId);
      const [owned] = yield* source.captains.listFleetProjects(laptop.environmentId, duetProject);
      yield* source.captains.changeFleetProjectOwnership(laptop.environmentId, {
        _tag: "assign",
        projectId: duetProject,
        owner: { environmentId: laptop.environmentId, captainId: other.id },
        expectedRevision: owned!.revision,
      });
      expect(
        soloFailure(yield* scopedSolo(source, { target, clientRequestId: "not-owner" })),
      ).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("current Duet owner"),
      });
      expect(yield* Ref.get(destination.launchCount)).toBe(0);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live.each([
  { label: "implicit defaults", weights: null, cpu: 0.99, linked: true, probes: 1 },
  { label: "normal", weights: {}, cpu: 0.99, linked: true, probes: 1 },
  {
    label: "manual peer",
    weights: { [box.environmentId]: 0 },
    cpu: 0.99,
    linked: false,
    probes: 0,
  },
  {
    label: "prefer local",
    weights: { [laptop.environmentId]: 100 },
    cpu: 0.55,
    linked: false,
    probes: 1,
  },
  {
    label: "prefer peer",
    weights: { [box.environmentId]: 100 },
    cpu: 0.1,
    linked: true,
    probes: 1,
  },
])("applies the initiating client's Solo preference: $label", ({ weights, cpu, linked, probes }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const baseRevision = yield* destination.head(destination.workspace);
      const count = yield* Ref.make(0);
      const { source } = yield* makeSoloLaptop(
        (peer) => ({
          call: (input) =>
            (input.tool === duetSoloPreflightTool
              ? Ref.update(count, (n) => n + 1)
              : Effect.void
            ).pipe(Effect.andThen(peer.call(input))),
        }),
        { baseRevision, cpu: yield* Ref.make(cpu), weights },
      );
      yield* linkTo(source.links, destination.peer, "auto");
      const task = soloTask(yield* automaticSolo(source, "preference"));
      expect(task.childThreadId === null).toBe(linked);
      expect(yield* Ref.get(count)).toBe(probes);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("never falls back to a manual-only home but honors explicit pins", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const { source } = yield* makeSoloLaptop(undefined, {
        baseRevision: yield* destination.head(destination.workspace),
        cpu: yield* Ref.make(0.01),
        weights: { [laptop.environmentId]: 0, [box.environmentId]: 0 },
      });
      yield* linkTo(source.links, destination.peer, "auto");
      expect(soloFailure(yield* automaticSolo(source, "no-host"))).toMatchObject({
        code: "invalid_request",
      });
      expect(
        soloTask(
          yield* automaticSolo(source, "home", {
            target: { ...automaticSoloTarget, environmentId: laptop.environmentId },
          }),
        ).childThreadId,
      ).not.toBeNull();
      expect(soloTask(yield* scopedSolo(source)).remoteChild?.environmentId).toBe(
        box.environmentId,
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live(
  "splits simultaneous implicit Solos across equal peers for two independent pressured owners",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const other = descriptorOf("environment-other", "Other", { runScopedThreadWait: true });
        const otherServer = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
        const [first, second] = yield* Effect.all(
          [serveSoloBox, serveSoloBoxOn(other).pipe(Effect.provide(otherServer))],
          { concurrency: "unbounded" },
        );
        const baseRevision = yield* first.head(first.workspace);
        const bothReady = yield* Deferred.make<void>();
        const arrivals = yield* Ref.make(0);
        const submit = Effect.fnUntraced(function* (owner: ExecutionEnvironmentDescriptor) {
          const { source } = yield* makeSoloLaptop(
            (peer) => ({
              call: (input) =>
                Effect.gen(function* () {
                  if (input.tool === duetSoloClaimTool && input.arguments.expected === 0) {
                    if ((yield* Ref.updateAndGet(arrivals, (n) => n + 1)) === 2)
                      yield* Deferred.succeed(bothReady, undefined);
                    yield* Deferred.await(bothReady);
                  }
                  return yield* peer.call(input);
                }),
            }),
            {
              baseRevision,
              cpu: yield* Ref.make(0.01),
              weights: null,
              parentModel: { instanceId: boxClaude.instanceId, model: "claude-sonnet-4-6" },
              pressure: { ...CALM_HOST_PRESSURE, memory: "severe" },
            },
            owner,
          );
          yield* linkTo(source.links, first.peer);
          yield* linkTo(source.links, second.peer);
          const scope = {
            ...duetScope,
            environmentId: owner.environmentId,
            thread: { ...duetScope.thread, providerInstanceId: boxClaude.instanceId },
          };
          const launch = source.call(
            "delegate_task",
            {
              task: "Run the focused checks.",
              clientRequestId: "simultaneous",
              runtimeMode: "auto-accept-edits",
            },
            scope,
          );
          const task = soloTask(yield* launch);
          expect(soloTask(yield* launch).taskId).toBe(task.taskId);
          return task.remoteChild;
        });
        const children = yield* Effect.forEach(
          [laptop, descriptorOf("second-owner", "Second owner")],
          submit,
          { concurrency: "unbounded" },
        );
        const hosts = children.map((child) => child?.environmentId);
        expect(hosts.toSorted()).toEqual([box.environmentId, other.environmentId]);
        for (const destination of [first, second]) {
          const { environmentId } = yield* Ref.get(destination.peer.descriptor);
          const child = children.find((entry) => entry?.environmentId === environmentId);
          yield* awaitSoloWorktree(destination, child!.threadId);
          expect(yield* destination.journal.placementLoad).toBe(1);
          expect(yield* Ref.get(destination.launchCount)).toBe(1);
        }
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("releases placement on refused launch and cancellation, and skips an offline peer", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const refuse = yield* Ref.make(true);
      const { source } = yield* makeSoloLaptop(
        (peer) => ({
          call: (input) =>
            Effect.gen(function* () {
              if (input.tool === durableDuetSoloTool && (yield* Ref.get(refuse))) {
                return yield* PeerMcpClient.beforeTool(
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "Refused before launch.",
                  }),
                );
              }
              return yield* peer.call(input);
            }),
        }),
        { baseRevision: yield* destination.head(destination.workspace), cpu: yield* Ref.make(0.6) },
      );
      yield* linkTo(source.links, destination.peer);
      expect(soloFailure(yield* automaticSolo(source, "refused"))).toMatchObject({
        code: "invalid_request",
      });
      expect(yield* destination.journal.placementLoad).toBe(0);
      yield* Ref.set(refuse, false);
      const task = soloTask(yield* automaticSolo(source, "accepted"));
      expect(task.remoteChild?.environmentId).toBe(box.environmentId);
      yield* awaitSoloWorktree(destination, task.remoteChild!.threadId);
      expect(yield* destination.journal.placementLoad).toBe(1);
      const cancelled = yield* source.call("task_cancel", { taskId: task.taskId }, duetScope);
      expect(cancelled.isError).toBe(false);
      expect(yield* destination.journal.placementLoad).toBe(0);
      yield* Ref.set(destination.peer.asleep, true);
      expect(soloTask(yield* automaticSolo(source, "offline")).childThreadId).not.toBeNull();
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("shares burst reservations between scoped Duets on one owner", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const { source } = yield* makeSoloLaptop(undefined, {
        baseRevision: yield* destination.head(destination.workspace),
        cpu: yield* Ref.make(0.6),
      });
      const second = yield* seedScopedDuet(source, laptopProject, { second: true });
      yield* linkTo(source.links, destination.peer, "auto");
      const tasks = yield* Effect.all(
        [
          automaticSolo(source, "burst"),
          automaticSolo(
            source,
            "burst",
            {
              target: { ...automaticSoloTarget, projectId: secondDuetProject },
            },
            { ...duetScope, thread: { ...duetScope.thread, threadId: second.primaryThreadId } },
          ),
        ],
        { concurrency: "unbounded" },
      );
      expect(
        tasks.map(soloTask).filter((task) => task.remoteChild?.environmentId === box.environmentId),
      ).toHaveLength(1);
      expect(tasks.map(soloTask).filter((task) => task.childThreadId !== null)).toHaveLength(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("places a scoped Duet burst on both hosts and leaves explicit and shared work local", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const cpu = yield* Ref.make(0.6);
      const baseRevision = yield* destination.head(destination.workspace);
      const preflights = yield* Ref.make<ReadonlyArray<Record<string, unknown>>>([]);
      const { source } = yield* makeSoloLaptop(
        (peer) => ({
          call: (input) =>
            (input.tool === duetSoloPreflightTool
              ? Ref.update(preflights, (calls) => [...calls, input.arguments])
              : Effect.void
            ).pipe(Effect.andThen(peer.call(input))),
        }),
        { baseRevision, cpu },
      );
      yield* linkTo(source.links, destination.peer, "auto");
      const burst = yield* Effect.all(
        [automaticSolo(source, "burst-one"), automaticSolo(source, "burst-two")],
        { concurrency: "unbounded" },
      );
      const tasks = burst.map(soloTask);
      expect(
        tasks.filter((task) => task.remoteChild?.environmentId === box.environmentId),
      ).toHaveLength(1);
      expect(tasks.filter((task) => task.childThreadId !== null)).toHaveLength(1);
      const localIndex = tasks.findIndex((task) => task.childThreadId !== null);
      yield* Ref.set(cpu, 0.99);
      expect(
        soloTask(
          yield* automaticSolo(
            source,
            localIndex === 0 ? "burst-one" : "burst-two",
            {},
            { ...duetScope, requestNamespace: "provider-session:resumed-duet" },
          ),
        ).taskId,
      ).toBe(tasks[localIndex]!.taskId);
      expect(
        soloTask(
          yield* automaticSolo(source, "pinned-local", {
            target: { ...automaticSoloTarget, environmentId: laptop.environmentId },
          }),
        ).childThreadId,
      ).not.toBeNull();
      expect(
        soloTask(yield* automaticSolo(source, "shared", { isolation: "shared" })).childThreadId,
      ).not.toBeNull();
      const probes = yield* Ref.get(preflights);
      expect(probes).toHaveLength(2);
      expect(
        probes.every(
          (probe) => !("message" in probe) && probe.verifiedBaseRevision === baseRevision,
        ),
      ).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("excludes peers whose exact options, project, access or samples cannot be verified", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const cpu = yield* Ref.make(0.99);
      const baseRevision = yield* destination.head(destination.workspace);
      const { source } = yield* makeSoloLaptop(undefined, { baseRevision, cpu });
      yield* linkTo(source.links, destination.peer, "read-only");
      expect(soloTask(yield* automaticSolo(source, "read-only")).childThreadId).not.toBeNull();
      yield* linkTo(source.links, destination.peer, "auto");
      expect(
        soloTask(
          yield* automaticSolo(source, "incompatible-option", {
            target: { ...automaticSoloTarget, options: { cyberAccessProgram: true } },
          }),
        ).childThreadId,
      ).not.toBeNull();
      yield* Ref.update(destination.registrations, (entries) => [
        ...entries,
        destination.secondMatch,
      ]);
      expect(
        soloTask(yield* automaticSolo(source, "ambiguous-project")).childThreadId,
      ).not.toBeNull();
      yield* Ref.update(destination.registrations, (entries) =>
        entries.filter((project) => project.id !== destination.secondMatch.id),
      );
      yield* Ref.set(destination.providers, []);
      expect(
        soloTask(yield* automaticSolo(source, "missing-provider")).childThreadId,
      ).not.toBeNull();
      yield* Ref.set(destination.providers, [boxClaude]);
      yield* Ref.set(destination.loadAgeMs, 30_000);
      expect(soloTask(yield* automaticSolo(source, "stale")).childThreadId).not.toBeNull();
      yield* Ref.set(destination.loadAgeMs, 0);
      yield* Ref.set(destination.diskFreeBytes, 100_000_000);
      expect(soloTask(yield* automaticSolo(source, "disk-full")).childThreadId).not.toBeNull();
      yield* Ref.set(destination.diskFreeBytes, 100_000_000_000);
      expect(
        soloFailure(
          yield* automaticSolo(source, "no-sdk", {
            target: { ...automaticSoloTarget, requiredCapabilities: { iosSimulatorSdk: true } },
          }),
        ),
      ).toMatchObject({ code: "provider_unavailable" });
      expect(yield* Ref.get(destination.launchCount)).toBe(0);
      yield* destination.advanceHead;
      const placed = soloTask(yield* automaticSolo(source, "different-head"));
      expect(placed.remoteChild?.environmentId).toBe(box.environmentId);
      const child = yield* awaitSoloWorktree(destination, placed.remoteChild!.threadId);
      expect(yield* destination.head(child.thread.worktreePath!)).toBe(baseRevision);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("recovers automatic placement after restart without resending an ambiguous launch", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const cpu = yield* Ref.make(0.99);
      const baseRevision = yield* destination.head(destination.workspace);
      const canRead = yield* Ref.make(false);
      const launches = yield* Ref.make(0);
      const lost = new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "Reply lost.",
      });
      const { source, database, offers, linking } = yield* makeSoloLaptop(
        (peer) => ({
          call: (input) =>
            input.tool === durableDuetSoloTool
              ? Ref.update(launches, (count) => count + 1).pipe(
                  Effect.andThen(peer.call(input)),
                  Effect.andThen(Effect.fail(lost)),
                )
              : input.tool === duetSoloReceiptTool
                ? Ref.get(canRead).pipe(
                    Effect.flatMap((read) => (read ? peer.call(input) : Effect.fail(lost))),
                  )
                : peer.call(input),
        }),
        { baseRevision, cpu },
      );
      yield* linkTo(source.links, destination.peer, "auto");
      expect(soloFailure(yield* automaticSolo(source, "uncertain"))).toMatchObject({
        message: expect.stringContaining("unconfirmed"),
      });
      expect(
        soloFailure(
          yield* automaticSolo(source, "uncertain", {
            target: { ...automaticSoloTarget, environmentId: laptop.environmentId },
          }),
        ),
      ).toMatchObject({ code: "invalid_request" });
      yield* Ref.set(cpu, 0);
      expect(soloFailure(yield* automaticSolo(source, "uncertain"))).toMatchObject({
        message: expect.stringContaining("unconfirmed"),
      });
      yield* Ref.set(canRead, true);
      const after = yield* makeLaptop(database, offers, linking, Effect.void, {
        baseRevision,
        cpu,
      });
      const recovered = soloTask(yield* automaticSolo(after, "uncertain"));
      expect(recovered.remoteChild?.environmentId).toBe(box.environmentId);
      expect(yield* Ref.get(launches)).toBe(1);
      expect(
        (yield* after.threads.getThreadRecords(duetThread, ["subagents"])).subagents,
      ).toHaveLength(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live(
  "places automatic work on a fresh peer when local load is stale, and locally when both are stale",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const destination = yield* serveSoloBox;
        const cpu = yield* Ref.make(0);
        const loadAgeMs = yield* Ref.make(30_000);
        const baseRevision = yield* destination.head(destination.workspace);
        const { source } = yield* makeSoloLaptop(undefined, { baseRevision, cpu, loadAgeMs });
        yield* linkTo(source.links, destination.peer, "auto");
        const placed = soloTask(yield* automaticSolo(source, "stale-local"));
        expect(placed.remoteChild?.environmentId).toBe(box.environmentId);
        expect(placed.childThreadId).toBeNull();
        yield* Ref.set(destination.loadAgeMs, 30_000);
        const fallback = soloTask(yield* automaticSolo(source, "stale-both"));
        expect(fallback.childThreadId).not.toBeNull();
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live(
  "prefers an always-on local host over a higher-scored intermittent peer, unless it is the only positive one",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const destination = yield* serveSoloBoxOn({ ...box, alwaysOn: false });
        const cpu = yield* Ref.make(0.6);
        const loadAgeMs = yield* Ref.make(0);
        const baseRevision = yield* destination.head(destination.workspace);
        const { source } = yield* makeSoloLaptop(undefined, { baseRevision, cpu, loadAgeMs });
        yield* linkTo(source.links, destination.peer, "auto");
        const local = soloTask(yield* automaticSolo(source, "intermittent-peer"));
        expect(local.childThreadId).not.toBeNull();
        yield* Ref.set(loadAgeMs, 30_000);
        const placed = soloTask(yield* automaticSolo(source, "only-intermittent-peer"));
        expect(placed.remoteChild?.environmentId).toBe(box.environmentId);
        expect(placed.childThreadId).toBeNull();
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("prefers an always-on peer over a higher-scored intermittent local host", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const cpu = yield* Ref.make(0.1);
      const baseRevision = yield* destination.head(destination.workspace);
      const { source } = yield* makeSoloLaptop(
        undefined,
        { baseRevision, cpu },
        { ...laptop, alwaysOn: false },
      );
      yield* linkTo(source.links, destination.peer, "auto");
      const placed = soloTask(yield* automaticSolo(source, "intermittent-local"));
      expect(placed.remoteChild?.environmentId).toBe(box.environmentId);
      expect(placed.childThreadId).toBeNull();
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("keeps automatic work local on an equal score in the same tier", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const cpu = yield* Ref.make(0.25);
      const baseRevision = yield* destination.head(destination.workspace);
      const { source } = yield* makeSoloLaptop(undefined, { baseRevision, cpu });
      yield* linkTo(source.links, destination.peer, "auto");
      const placed = soloTask(yield* automaticSolo(source, "equal-score"));
      expect(placed.childThreadId).not.toBeNull();
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live(
  "persists a linked Solo's typed result on the Duet host after the worker goes offline",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { source } = yield* makeSoloLaptop();
        const { workerThreadId, expected } = yield* Effect.scoped(
          Effect.gen(function* () {
            const destination = yield* serveSoloBox;
            yield* linkTo(source.links, destination.peer, "auto");
            const launched = yield* scopedSolo(source);
            expect(launched.isError, JSON.stringify(launched.content)).toBe(false);
            const taskId = (launched.structuredContent as { taskId: NodeId }).taskId;
            const [task] = (yield* source.threads.getThreadRecords(duetThread, ["subagents"]))
              .subagents;
            const threadId = task?.remoteChild?.threadId;
            expect(threadId).toBeDefined();
            const { thread, runs } = yield* awaitSoloWorktree(destination, threadId!);
            const run = runs[0]!;
            const assignments = yield* makeCaptainAssignments.pipe(
              Effect.provideService(SqlClient.SqlClient, destination.sql),
            );
            const expected = {
              runId: run.id,
              environmentId: box.environmentId,
              projectId: boxProject,
              repositoryKey: "github.com/acme/fables",
              branch: thread.branch,
              evidence: [{ kind: "diff", id: "patch-reference" }],
              tests: [{ command: "vp test run src/solo.test.ts", outcome: "passed" }],
              testsOmitted: 0,
              push: "failed",
              review: "approved",
              reviewer: { kind: "captain", id: "source-duet", environmentId: laptop.environmentId },
            } as const;
            yield* assignments.record({
              threadId: thread.id,
              runId: run.id,
              expectedRevision: 0,
              change: {
                kind: "produce",
                result: {
                  source: {
                    environmentId: box.environmentId,
                    repositoryKey: expected.repositoryKey,
                  },
                  evidence: [
                    { ...expected.evidence[0], content: "full captured patch stays on the worker" },
                  ],
                  tests: expected.tests,
                  limitations: [],
                  push: expected.push,
                },
              },
            });
            yield* assignments.record({
              threadId: thread.id,
              runId: run.id,
              expectedRevision: 1,
              change: { kind: "review", decision: "approved", reviewer: expected.reviewer },
            });
            const now = yield* DateTime.now;
            yield* destination.sink.write({
              events: [
                {
                  id: EventId.make("event:linked-solo-done"),
                  type: "run.updated",
                  threadId: thread.id,
                  runId: run.id,
                  occurredAt: now,
                  payload: { ...run, status: "completed", completedAt: now },
                },
              ],
            });
            expect(
              (yield* taskResult(source, taskId, duetThread))?.remoteChild?.assignmentResult,
            ).toEqual(expected);
            return { workerThreadId: thread.id, expected };
          }),
        );
        const assignments = yield* makeCaptainAssignments.pipe(
          Effect.provideService(SqlClient.SqlClient, source.sql),
        );
        const page = yield* assignments.page(laptop.environmentId, {});
        expect(
          page.assignments.find((assignment) => assignment.threadId === workerThreadId),
        ).toMatchObject({
          linkedResult: expected,
          settlement: "reviewed",
        });
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("restarts a linked Solo on another host as a new attempt of the same assignment", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { source } = yield* makeSoloLaptop();
      const first = yield* serveSoloBox;
      const secondHost = descriptorOf("environment-box-two", "Box two");
      const secondServer = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const second = yield* serveSoloBoxOn(secondHost).pipe(Effect.provideContext(secondServer));
      yield* linkTo(source.links, first.peer, "auto");
      yield* linkTo(source.links, second.peer, "auto");
      const initial = yield* scopedSolo(source);
      expect(initial.isError, JSON.stringify(initial.content)).toBe(false);
      const sameHost = yield* scopedSolo(source, {
        clientRequestId: "same-host",
        restartFromClientRequestId: "linked-solo",
      });
      expect(soloFailure(sameHost)).toMatchObject({ code: "invalid_request" });

      const restart = {
        clientRequestId: "portable-restart",
        restartFromClientRequestId: "linked-solo",
        task: "Continue from the saved commit. The checkout tests passed on the first host.",
        target: {
          environmentId: secondHost.environmentId,
          projectId: duetProject,
          providerInstanceId: boxClaude.instanceId,
          model: "claude-sonnet-4-6",
        },
      };
      const accepted = yield* scopedSolo(source, restart);
      expect(accepted.isError, JSON.stringify(accepted.content)).toBe(false);
      expect((yield* scopedSolo(source, restart)).structuredContent).toMatchObject(
        accepted.structuredContent as object,
      );
      const sourceAssignments = yield* makeCaptainAssignments.pipe(
        Effect.provideService(SqlClient.SqlClient, source.sql),
      );
      const { assignments } = yield* sourceAssignments.page(laptop.environmentId, {});
      expect(assignments).toHaveLength(1);
      const [assignment] = assignments;
      expect(assignment?.attempts).toHaveLength(2);
      const [original, restarted] = assignment!.attempts!;
      const previous = {
        environmentId: box.environmentId,
        threadId: original!.threadId,
        runId: original!.runId,
      };
      expect(assignment?.assignmentId).toBe(original?.threadId);
      expect(assignment?.threadId).toBe(restarted?.threadId);
      expect(original).toMatchObject({ previous: null, ...previous });
      expect(restarted).toMatchObject({ previous, environmentId: secondHost.environmentId });
      expect(restarted?.threadId).not.toBe(original?.threadId);
      expect(restarted?.runId).not.toBe(original?.runId);
      const restartedThread = yield* awaitSoloWorktree(second, restarted!.threadId!);
      const originalThread = yield* awaitSoloWorktree(first, original!.threadId!);
      expect(restartedThread.thread.worktreePath).not.toBe(originalThread.thread.worktreePath);
      expect(yield* Ref.get(second.launchCount)).toBe(1);

      const workerAssignments = yield* makeCaptainAssignments.pipe(
        Effect.provideService(SqlClient.SqlClient, second.sql),
      );
      expect(
        (yield* workerAssignments.page(secondHost.environmentId, {})).assignments[0],
      ).toMatchObject({
        assignmentId: assignment?.assignmentId,
        attempts: [{ previous, threadId: restarted?.threadId, runId: restarted?.runId }],
      });
      const tasks = (yield* source.threads.getThreadRecords(duetThread, ["subagents"])).subagents;
      for (const [worker, projection] of [
        [first, originalThread],
        [second, restartedThread],
      ] as const) {
        const run = projection.runs[0]!;
        const now = yield* DateTime.now;
        yield* worker.sink.write({
          events: [
            {
              id: EventId.make(`event:restart-test-finished:${run.id}`),
              type: "run.updated",
              threadId: projection.thread.id,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", completedAt: now },
            },
          ],
        });
        const task = tasks.find(
          (candidate) => candidate.remoteChild?.threadId === projection.thread.id,
        )!;
        yield* taskResult(source, task.id, duetThread);
      }
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("confirms a lost scoped Solo launch reply with a read-only receipt", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const attempted = yield* Ref.make<ReadonlyArray<string>>([]);
      const { source } = yield* makeSoloLaptop((peer) => ({
        call: (input) =>
          Ref.update(attempted, (seen) => [...seen, input.tool]).pipe(
            Effect.andThen(peer.call(input)),
            Effect.tap(() =>
              input.tool === durableDuetSoloTool
                ? Effect.fail(
                    new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message: "Lost the reply after the linked machine accepted the launch.",
                    }),
                  )
                : Effect.void,
            ),
          ),
      }));
      yield* linkTo(source.links, destination.peer, "auto");
      const accepted = yield* scopedSolo(source);
      expect(accepted.isError, JSON.stringify(accepted.content)).toBe(false);
      const { subagents } = yield* source.threads.getThreadRecords(duetThread, ["subagents"]);
      expect(subagents).toHaveLength(1);
      const solo = subagents[0]!;
      expect(solo).toMatchObject({
        threadId: duetThread,
        runId: parentRunId,
        remoteChild: { environmentId: box.environmentId, projectId: boxProject },
      });
      expect(accepted.structuredContent).toMatchObject({ taskId: solo.id });
      expect((yield* scopedSolo(source)).structuredContent).toMatchObject({ taskId: solo.id });
      expect(
        (yield* Ref.get(attempted)).filter(
          (tool) => tool === durableDuetSoloTool || tool === duetSoloReceiptTool,
        ),
      ).toEqual([durableDuetSoloTool, duetSoloReceiptTool]);
      yield* awaitSoloWorktree(destination, solo.remoteChild!.threadId);
      expect(yield* Ref.get(destination.launchCount)).toBe(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live(
  "reconciles an unconfirmed scoped Solo after restart and rollover over a read-only relink",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const destination = yield* serveSoloBox;
        const database = yield* Layer.build(SqlitePersistence.layerMemory);
        const offers = yield* SubscriptionRef.make<
          ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
        >([]);
        const linking = yield* Layer.build(layerLinkingEnvironment(laptop));
        const peer = Context.get(linking, PeerMcpClient.PeerMcpClient);
        const attempted = yield* Ref.make<ReadonlyArray<string>>([]);
        const dropReceiptReply = yield* Ref.make(true);
        const sql = Context.get(database, SqlClient.SqlClient);
        const tracked = Context.add(linking, PeerMcpClient.PeerMcpClient, {
          call: (input) =>
            Ref.update(attempted, (seen) => [...seen, input.tool]).pipe(
              Effect.andThen(
                input.tool === durableDuetSoloTool
                  ? sql`SELECT status FROM duet_solo_launch_intents`.pipe(
                      Effect.orDie,
                      Effect.tap((rows) =>
                        Effect.sync(() => expect(rows).toEqual([{ status: "pending" }])),
                      ),
                    )
                  : Effect.void,
              ),
              Effect.andThen(peer.call(input)),
              Effect.tap(
                Effect.fnUntraced(function* () {
                  if (
                    input.tool === durableDuetSoloTool ||
                    (input.tool === duetSoloReceiptTool && (yield* Ref.get(dropReceiptReply)))
                  ) {
                    return yield* new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message: "Lost the linked machine's reply.",
                    });
                  }
                }),
              ),
            ),
        });
        const limited = { ...duetScope, runtimeModeCeiling: "auto-accept-edits" as const };
        const { profile, lookup } = yield* Effect.scoped(
          Effect.gen(function* () {
            const before = yield* makeLaptop(database, offers, tracked);
            const profile = yield* seedScopedDuet(before);
            yield* linkTo(before.links, destination.peer, "auto");
            const lost = yield* scopedSolo(before, {}, limited);
            expect(soloFailure(lost)).toMatchObject({
              code: "orchestration_error",
              message: expect.stringContaining("linked-solo"),
            });
            expect(yield* Ref.get(attempted)).toEqual([
              "orchestrator_capabilities",
              durableDuetSoloTool,
              duetSoloReceiptTool,
            ]);
            expect(
              (yield* before.threads.getThreadRecords(duetThread, ["subagents"])).subagents,
            ).toEqual([]);
            const [row] = yield* sql<{
              intentJson: string;
              receiptJson: string | null;
              status: string;
            }>`
              SELECT intent_json AS intentJson, receipt_json AS receiptJson, status
              FROM duet_solo_launch_intents
            `;
            expect(row).toMatchObject({ receiptJson: null, status: "pending" });
            const { lookup } = JSON.parse(row!.intentJson);
            const run = (yield* before.threads.getThreadRecords(duetThread, ["runs"])).runs[0]!;
            const now = yield* DateTime.now;
            yield* before.sink.write({
              events: [
                {
                  id: EventId.make("event:ended-duet-solo-parent"),
                  type: "run.updated",
                  threadId: duetThread,
                  runId: parentRunId,
                  occurredAt: now,
                  payload: { ...run, status: "completed", completedAt: now },
                },
              ],
            });
            return { profile, lookup };
          }),
        );

        const after = yield* makeLaptop(database, offers, tracked);
        const newConversation = ThreadId.make("captain:source-duet:1");
        yield* after.orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:rolled-solo-duet"),
          threadId: newConversation,
          projectId: laptopProject,
          title: "New Duet conversation",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const rolled = yield* after.captains.save({
          ...profile,
          primaryThreadId: newConversation,
          earlierThreadIds: [duetThread],
          earlierThreadEndReasons: ["manual"],
        });
        yield* linkTo(after.links, destination.peer, "read-only");
        yield* Ref.set(dropReceiptReply, false);
        const check = {
          environmentId: box.environmentId,
          tool: duetSoloReceiptTool,
          arguments: lookup,
          limits: { runtimeMode: "approval-required", interactionMode: "default" } as const,
          success: DuetSoloReceiptResult,
        };
        const sender = {
          environmentId: laptop.environmentId,
          threadId: duetThread,
          title: "Laptop parent",
        };
        expect((yield* peer.call(check).pipe(Effect.flip)).code).toBe("capability_denied");
        expect(
          (yield* peer
            .call({
              ...check,
              sender,
              senderCaptainKind: "chorus",
            })
            .pipe(Effect.flip)).code,
        ).toBe("capability_denied");
        for (const claimant of [
          { ...sender, threadId: newConversation },
          { ...sender, environmentId: box.environmentId },
        ]) {
          const attempt = yield* peer
            .call({
              ...check,
              sender: claimant,
              senderCaptainKind: "duet",
            })
            .pipe(Effect.result);
          expect(attempt._tag === "Failure" ? attempt.failure.code : attempt.success.receipt).toBe(
            claimant.environmentId === box.environmentId ? "capability_denied" : null,
          );
        }
        expect(
          yield* peer.call({
            ...check,
            sender,
            senderCaptainKind: "duet",
            arguments: { ...lookup, fingerprint: "0".repeat(64) },
          }),
        ).toEqual({ receipt: null });
        expect(
          yield* peer.call({
            ...check,
            sender,
            senderCaptainKind: "duet",
            arguments: { ...lookup, receiptId: "00000000-0000-4000-a000-000000000000" },
          }),
        ).toEqual({ receipt: null });

        yield* after.remote.start();
        const recovered = yield* after.threads
          .streamStoredEventsFrom({ threadId: duetThread })
          .pipe(
            Stream.filter((stored) => stored.event.type === "subagent.updated"),
            Stream.runHead,
          );
        expect(Option.isSome(recovered)).toBe(true);
        expect(yield* after.captains.findByConversation(duetThread)).toEqual(rolled);
        const { subagents } = yield* after.threads.getThreadRecords(duetThread, ["subagents"]);
        expect(subagents).toHaveLength(1);
        const solo = subagents[0]!;
        const child = solo.remoteChild!;
        expect(solo).toMatchObject({
          threadId: duetThread,
          runId: parentRunId,
          origin: "app_owned",
          childThreadId: null,
          remoteChild: { environmentId: box.environmentId, projectId: boxProject, label: "Box" },
        });
        expect(
          (yield* after.threads.getThreadRecords(newConversation, ["subagents"])).subagents,
        ).toEqual([]);
        expect(
          (yield* Ref.get(attempted)).filter(
            (tool) => tool === durableDuetSoloTool || tool === duetSoloReceiptTool,
          ),
        ).toEqual([durableDuetSoloTool, duetSoloReceiptTool, duetSoloReceiptTool]);
        const stale = yield* scopedSolo(after, { clientRequestId: "stale-conversation" });
        expect(soloFailure(stale)).toMatchObject({ code: "parent_not_active" });

        const remote = yield* awaitSoloWorktree(destination, child.threadId);
        expect(remote.thread).toMatchObject({
          projectId: boxProject,
          runtimeMode: "auto-accept-edits",
          linkOrigin: { access: "auto" },
          delegatedFrom: sender,
        });
        expect(solo.prompt).toContain("Rules for Solos from Duet Source Duet");
        expect(remote.thread.worktreePath).not.toBeNull();
        expect(remote.thread.worktreePath).not.toBe(destination.workspace);
        expect(yield* destination.head(remote.thread.worktreePath!)).toBe(
          yield* destination.head(destination.workspace),
        );
        expect(yield* Ref.get(destination.launchCount)).toBe(1);
        expect(
          yield* destination.sql`SELECT thread_id AS id FROM orchestration_v2_projection_threads`,
        ).toEqual([{ id: child.threadId }]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("binds the scoped Solo key to its original source and receiver payload", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const calls = yield* Ref.make<ReadonlyArray<Record<string, unknown>>>([]);
      const { source, peer, profile } = yield* makeSoloLaptop((peer) => ({
        call: (input) =>
          (input.tool === durableDuetSoloTool
            ? Ref.update(calls, (seen) => [...seen, input.arguments])
            : Effect.void
          ).pipe(Effect.andThen(peer.call(input))),
      }));
      const alternateProject = ProjectId.make("project:alternate-scope");
      yield* source.captains.save({
        ...profile,
        scopedProjectIds: [duetProject, alternateProject],
      });
      yield* linkTo(source.links, destination.peer, "auto");
      const accepted = yield* scopedSolo(source);
      expect(accepted.isError, JSON.stringify(accepted.content)).toBe(false);
      for (const changed of [
        { task: "Different task" },
        { title: "Different title" },
        { isolation: "shared" },
        { repositories: ["/different-repository"] },
        { runtimeMode: "approval-required" },
        {
          target: {
            environmentId: box.environmentId,
            projectId: alternateProject,
            providerInstanceId: boxClaude.instanceId,
            model: "claude-sonnet-4-6",
          },
        },
        { target: { environmentId: laptop.environmentId + "-other", projectId: duetProject } },
      ]) {
        const retry = yield* scopedSolo(source, changed);
        expect(soloFailure(retry)).toMatchObject({ code: "invalid_request" });
      }
      const retry = yield* scopedSolo(
        source,
        {},
        {
          ...duetScope,
          requestNamespace: "provider-session:resumed-duet",
        },
      );
      expect(retry.structuredContent).toMatchObject({
        taskId: (accepted.structuredContent as { taskId: string }).taskId,
      });
      const sent = yield* Ref.get(calls);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ isolation: "worktree" });
      const launch = {
        environmentId: box.environmentId,
        tool: durableDuetSoloTool,
        sender: {
          environmentId: laptop.environmentId,
          threadId: duetThread,
          title: "Laptop parent",
        },
        senderCaptainKind: "duet" as const,
        limits: { runtimeMode: "auto", interactionMode: "default" } as const,
        success: DuetSoloToolkit.tools.duet_solo_launch_durable.successSchema,
      };
      for (const changed of [
        { message: "Different prompt" },
        { title: "Different title" },
        { repositoryKey: "github.com/acme/other-fork" },
        { isolation: "shared" },
        { modelSelection: { instanceId: boxClaude.instanceId, model: "different-model" } },
      ]) {
        const refused = yield* peer
          .call({
            ...launch,
            arguments: { ...sent[0], ...changed },
          })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("original"),
        });
      }
      const reordered = Object.fromEntries(Object.entries(sent[0]!).reverse());
      expect((yield* peer.call({ ...launch, arguments: reordered })).threadId).toBe(
        (accepted.structuredContent as { remoteChild: { threadId: string } }).remoteChild.threadId,
      );
      const { taskId, remoteChild } = accepted.structuredContent as {
        taskId: NodeId;
        remoteChild: { threadId: ThreadId };
      };
      const remote = yield* awaitSoloWorktree(destination, remoteChild.threadId);
      const childRun = remote.runs[0]!;
      const now = yield* DateTime.now;
      yield* destination.sink.write({
        events: [
          {
            id: EventId.make("event:complete-scoped-solo"),
            type: "run.updated",
            threadId: remoteChild.threadId,
            runId: childRun.id,
            occurredAt: now,
            payload: { ...childRun, status: "completed", completedAt: now },
          },
        ],
      });
      expect(yield* taskResult(source, taskId, duetThread)).toMatchObject({
        threadId: duetThread,
        status: "completed",
        remoteChild: { threadId: remoteChild.threadId },
      });
      yield* linkTo(source.links, destination.peer, "read-only");
      expect((yield* peer.call({ ...launch, arguments: reordered }).pipe(Effect.flip)).code).toBe(
        "capability_denied",
      );
      expect(yield* Ref.get(destination.launchCount)).toBe(1);
      expect(
        (yield* source.threads.getThreadRecords(duetThread, ["subagents"])).subagents,
      ).toHaveLength(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("an unconfirmed scoped Solo only checks for a receipt on a same-key retry", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const calls = yield* Ref.make<ReadonlyArray<string>>([]);
      const { source } = yield* makeSoloLaptop((peer) => ({
        call: (input) =>
          Ref.update(calls, (seen) => [...seen, input.tool]).pipe(
            Effect.andThen(
              input.tool === durableDuetSoloTool
                ? Effect.fail(
                    new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message: "Transport failed before the launch arrived.",
                    }),
                  )
                : peer.call(input),
            ),
          ),
      }));
      yield* linkTo(source.links, destination.peer, "auto");
      expect(soloFailure(yield* scopedSolo(source))).toMatchObject({
        code: "orchestration_error",
        message: expect.stringContaining("unconfirmed"),
      });
      const changed = yield* scopedSolo(source, { task: "Different while pending" });
      expect(soloFailure(changed)).toMatchObject({ code: "invalid_request" });
      yield* linkTo(source.links, destination.peer, "read-only");
      expect(soloFailure(yield* scopedSolo(source))).toMatchObject({
        code: "orchestration_error",
        message: expect.stringContaining("unconfirmed"),
      });
      expect(yield* Ref.get(calls)).toEqual([
        "orchestrator_capabilities",
        durableDuetSoloTool,
        duetSoloReceiptTool,
        duetSoloReceiptTool,
      ]);
      expect(yield* Ref.get(destination.launchCount)).toBe(0);
      expect(
        yield* destination.sql`SELECT thread_id FROM orchestration_v2_projection_threads`,
      ).toEqual([]);
      expect((yield* source.threads.getThreadRecords(duetThread, ["subagents"])).subagents).toEqual(
        [],
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("checks new legacy and replica requests while replaying an accepted Solo", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const { source, peer, profile } = yield* makeSoloLaptop();
      yield* linkTo(source.links, destination.peer, "auto");
      const launch = {
        environmentId: box.environmentId,
        tool: "duet_solo_launch",
        arguments: {
          repositoryKey: "github.com/acme/fables",
          title: "Legacy Solo",
          message: "A scoped Solo from an older source.",
          modelSelection: { instanceId: boxClaude.instanceId, model: "claude-sonnet-4-6" },
          clientRequestId: "legacy-solo",
        },
        sender: {
          environmentId: laptop.environmentId,
          threadId: duetThread,
          title: "Laptop parent",
        },
        senderCaptainKind: "duet" as const,
        limits: { runtimeMode: "auto", interactionMode: "default" } as const,
        success: DuetSoloToolkit.tools.duet_solo_launch.successSchema,
      };
      const accepted = yield* peer.call(launch);
      expect(accepted.projectId).toBe(boxProject);
      const spoofed = yield* peer
        .call({
          ...launch,
          arguments: {
            ...launch.arguments,
            clientRequestId: "spoofed-source",
            replicaSource: { environmentId: box.environmentId, projectId: duetProject },
            verifiedBaseRevision: soloSourceRevision,
          },
        })
        .pipe(Effect.flip);
      expect(spoofed.code).toBe("capability_denied");

      yield* destination.captains.save({ ...profile, scopedProjectIds: [boxProject] });
      const covered = yield* peer
        .call({
          ...launch,
          arguments: { ...launch.arguments, clientRequestId: "covered-legacy-solo" },
        })
        .pipe(Effect.flip);
      expect(covered).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("unassigned or a Fleet replica"),
      });
      expect((yield* peer.call(launch)).threadId).toBe(accepted.threadId);
      yield* destination.captains.save({
        ...profile,
        scopedProjectIds: [],
        archivedAt: profile.updatedAt,
      });
      const [unassigned] = yield* destination.captains.listFleetProjects(
        box.environmentId,
        boxProject,
      );
      const released = yield* destination.captains.changeFleetProjectOwnership(box.environmentId, {
        _tag: "assign",
        projectId: boxProject,
        owner: null,
        expectedRevision: unassigned!.revision,
      });
      yield* destination.captains.changeFleetProjectOwnership(box.environmentId, {
        _tag: "replica",
        projectId: boxProject,
        replicaOf: { environmentId: laptop.environmentId, projectId: duetProject },
        expectedRevision: released.revision,
      });
      const wrongProject = yield* peer
        .call({
          ...launch,
          arguments: {
            ...launch.arguments,
            clientRequestId: "wrong-source",
            replicaSource: { environmentId: laptop.environmentId, projectId: laptopProject },
            verifiedBaseRevision: soloSourceRevision,
          },
        })
        .pipe(Effect.flip);
      expect(wrongProject).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("unassigned or a Fleet replica"),
      });

      expect((yield* peer.call(launch)).threadId).toBe(accepted.threadId);
      const changed = yield* peer
        .call({
          ...launch,
          arguments: { ...launch.arguments, message: "Change the original prompt" },
        })
        .pipe(Effect.flip);
      expect(changed).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("original"),
      });
      expect(
        yield* destination.sql`SELECT thread_id AS id FROM orchestration_v2_projection_threads`,
      ).toEqual([{ id: accepted.threadId }]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live(
  "scoped Duet Solo refuses out-of-scope projects, missing or ambiguous counterparts, and lower link grants",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const destination = yield* serveSoloBox;
        const { source, peer } = yield* makeSoloLaptop();
        yield* linkTo(source.links, destination.peer, "read-only");
        const readOnly = yield* scopedSolo(source, { clientRequestId: "read-only" });
        expect(soloFailure(readOnly)).toMatchObject({
          code: "capability_denied",
          message: expect.stringContaining("read-only"),
        });
        yield* linkTo(source.links, destination.peer, "auto");
        const valid = {
          environmentId: box.environmentId,
          providerInstanceId: boxClaude.instanceId,
          model: "claude-sonnet-4-6",
        };
        for (const projectId of [laptopProject, destination.unrelated.id]) {
          const wrong = yield* scopedSolo(source, {
            clientRequestId: `wrong-project:${projectId}`,
            target: { ...valid, projectId },
          });
          expect(soloFailure(wrong)).toMatchObject({
            code: "invalid_request",
            message: expect.stringContaining("No registered Git project"),
          });
        }
        const escalation = yield* scopedSolo(source, {
          runtimeMode: "full-access",
          clientRequestId: "escalated",
        });
        expect(soloFailure(escalation)).toMatchObject({
          code: "runtime_mode_escalation_denied",
        });
        const provider = yield* scopedSolo(source, {
          target: { ...valid, providerInstanceId: ProviderInstanceId.make("missing") },
          clientRequestId: "unavailable-provider",
        });
        expect(soloFailure(provider)).toMatchObject({ code: "provider_unavailable" });
        yield* Ref.set(destination.registrations, [destination.unrelated, destination.nestedMatch]);
        const missing = yield* scopedSolo(source, { target: valid, clientRequestId: "missing" });
        expect(soloFailure(missing)).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("No registered Git project"),
        });
        yield* Ref.set(destination.registrations, [destination.match, destination.secondMatch]);
        const ambiguous = yield* scopedSolo(source, {
          target: valid,
          clientRequestId: "ambiguous",
        });
        expect(soloFailure(ambiguous)).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("Several projects"),
        });
        const unattested = yield* peer
          .call({
            environmentId: box.environmentId,
            tool: "duet_solo_launch",
            arguments: {
              repositoryKey: "github.com/acme/fables",
              title: "Untrusted Solo",
              message: "A free-form source claim.",
              modelSelection: { instanceId: boxClaude.instanceId, model: "claude-sonnet-4-6" },
              clientRequestId: "untrusted",
            },
            limits: { runtimeMode: "auto", interactionMode: "default" },
            success: DuetSoloToolkit.tools.duet_solo_launch.successSchema,
          })
          .pipe(Effect.flip);
        expect(unattested.code).toBe("capability_denied");
        expect(
          yield* destination.sql`SELECT thread_id FROM orchestration_v2_projection_threads`,
        ).toEqual([]);
        expect(
          (yield* source.threads.getThreadRecords(duetThread, ["subagents"])).subagents,
        ).toEqual([]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live(
  "a scoped Duet is told to upgrade a linked receiver that does not support its Solo tool",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const legacy = yield* servePeer(box, Layer.empty);
        const attempted = yield* Ref.make<ReadonlyArray<string>>([]);
        const { source } = yield* makeSoloLaptop((peer) => ({
          call: (input) =>
            Ref.update(attempted, (tools) => [...tools, input.tool]).pipe(
              Effect.andThen(peer.call(input)),
            ),
        }));
        yield* linkTo(source.links, legacy, "auto");
        const result = yield* scopedSolo(source);
        expect(soloFailure(result)).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("Upgrade the linked machine"),
        });
        expect(yield* Ref.get(attempted)).toEqual([durableDuetSoloTool]);
        expect(
          (yield* source.threads.getThreadRecords(duetThread, ["subagents"])).subagents,
        ).toEqual([]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

const delegateToBox = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  selection = { providerInstanceId: instanceId, model: "gpt-5.4" },
) =>
  laptopEnv
    .call("delegate_task", {
      task: "Run the full suite on the box.",
      target: {
        environmentId: box.environmentId,
        ...selection,
      },
      mode: "async",
      clientRequestId: "suite-on-box",
    })
    .pipe(
      Effect.map((result) => {
        expect(result.isError, JSON.stringify(result.content)).toBe(false);
        return result.structuredContent as {
          taskId: NodeId;
          status: string;
          childThreadId: null;
          remoteChild: { environmentId: string; threadId: ThreadId; label: string };
          link?: string;
        };
      }),
    );

/** A laptop parent that delegates an ordinary worktree task to the real box. */
const delegateWorktreeToBox = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  input: { readonly baseRevision?: string; readonly clientRequestId: string },
) =>
  laptopEnv
    .call("delegate_task", {
      task: "Run the focused checks on the linked worktree.",
      target: {
        environmentId: box.environmentId,
        projectId: boxProject,
        providerInstanceId: boxClaude.instanceId,
        model: "claude-sonnet-4-6",
        ...(input.baseRevision === undefined
          ? {}
          : { requiredCapabilities: { baseRevision: input.baseRevision } }),
      },
      isolation: "worktree",
      mode: "async",
      clientRequestId: input.clientRequestId,
    })
    .pipe(
      Effect.map((result) => {
        expect(result.isError, JSON.stringify(result.content)).toBe(false);
        return (
          result.structuredContent as {
            remoteChild: { environmentId: string; threadId: ThreadId };
          }
        ).remoteChild;
      }),
    );

/** The laptop and its parent thread, linked to a real box with no Duet profile. */
const ordinaryLaptop = (destination: Effect.Success<typeof serveSoloBox>) =>
  Effect.gen(function* () {
    const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
    const offers = yield* SubscriptionRef.make<
      ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
    >([]);
    const laptopEnv = yield* makeLaptop(database, offers);
    yield* linkTo(laptopEnv.links, destination.peer, "auto");
    yield* seedParent(laptopEnv);
    return laptopEnv;
  });

it.live("starts an ordinary linked worktree at its required base when the peer default moved", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const laptopEnv = yield* ordinaryLaptop(destination);
      const base = soloSourceRevision;
      yield* destination.advanceHead;
      const peerDefault = yield* destination.head(destination.workspace);
      expect(peerDefault).not.toBe(base);
      yield* destination.runGit(["push", destination.bareRemote, `${peerDefault}:refs/heads/dev`]);
      yield* destination.runGit(["remote", "set-url", "origin", destination.bareRemote]);
      yield* destination.runGit(["reset", "--hard", base]);
      yield* destination.runGit(["fetch", "origin", "dev"]);
      yield* destination.runGit([
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/dev",
      ]);
      expect(yield* destination.head(destination.workspace)).toBe(base);

      const child = yield* delegateWorktreeToBox(laptopEnv, {
        baseRevision: base,
        clientRequestId: "ordinary-pinned-base",
      });
      const remote = yield* awaitSoloWorktree(destination, child.threadId);
      expect(remote.thread.worktreePath).not.toBeNull();
      expect(yield* destination.head(remote.thread.worktreePath!)).toBe(base);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("keeps an unpinned ordinary linked worktree on the peer default", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const destination = yield* serveSoloBox;
      const laptopEnv = yield* ordinaryLaptop(destination);
      yield* destination.advanceHead;
      const peerDefault = yield* destination.head(destination.workspace);
      yield* destination.runGit(["push", destination.bareRemote, `${peerDefault}:refs/heads/dev`]);
      yield* destination.runGit(["remote", "set-url", "origin", destination.bareRemote]);
      yield* destination.runGit(["reset", "--hard", soloSourceRevision]);
      yield* destination.runGit(["fetch", "origin", "dev"]);
      yield* destination.runGit([
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/dev",
      ]);

      const child = yield* delegateWorktreeToBox(laptopEnv, {
        clientRequestId: "ordinary-unpinned-base",
      });
      const remote = yield* awaitSoloWorktree(destination, child.threadId);
      expect(remote.thread.worktreePath).not.toBeNull();
      expect(yield* destination.head(remote.thread.worktreePath!)).toBe(peerDefault);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

const ordinaryRepositoryCases: ReadonlyArray<{
  readonly name: string;
  readonly repositories: ReadonlyArray<string> | undefined;
  readonly forwarded: ReadonlyArray<{ readonly path: string }> | undefined;
}> = [
  { name: "omitted", repositories: undefined, forwarded: undefined },
  { name: "empty", repositories: [], forwarded: [] },
  {
    name: "subset",
    repositories: ["/srv/app/packages/api", "/srv/app/packages/web"],
    forwarded: [{ path: "/srv/app/packages/api" }, { path: "/srv/app/packages/web" }],
  },
];

it.effect.each(ordinaryRepositoryCases)(
  "forwards $name repositories to an ordinary linked worktree",
  ({ name, repositories, forwarded }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const thread = yield* makeBoxThread;
        const b = yield* serveBox(thread);
        const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
        const offers = yield* SubscriptionRef.make<
          ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
        >([]);
        const laptopEnv = yield* makeLaptop(database, offers);
        yield* linkTo(laptopEnv.links, b, "auto");
        yield* seedParent(laptopEnv);

        const result = yield* laptopEnv.call("delegate_task", {
          task: "Run the focused checks.",
          target: {
            environmentId: box.environmentId,
            projectId: boxProject,
            providerInstanceId: boxClaude.instanceId,
            model: "claude-sonnet-4-6",
          },
          isolation: "worktree",
          ...(repositories === undefined ? {} : { repositories }),
          mode: "async",
          clientRequestId: `ordinary-repositories-${name}`,
        });
        expect(result.isError, JSON.stringify(result.content)).toBe(false);
        const launched = yield* Ref.get(thread.launchedStrategy);
        expect(launched).toMatchObject({
          type: "worktree",
          baseRef: "origin/main",
          startFromOrigin: true,
        });
        if (forwarded === undefined) {
          expect(launched).not.toHaveProperty("repositories");
        } else {
          expect(launched).toMatchObject({ repositories: forwarded });
        }
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "only launches on verified platform and SDK targets and refuses an unknown fleet replica",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const thread = yield* makeBoxThread;
        const sdkAvailable = yield* Ref.make(false);
        const descriptor = {
          ...box,
          capabilities: { ...box.capabilities, fleetProjectOwnership: true },
        };
        const b = yield* servePeer(
          descriptor,
          boxToolkitLayer(thread).pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Platform, "darwin"),
                Layer.mock(ProcessRunner.ProcessRunner)({
                  run: ({ command, args }) =>
                    Ref.get(sdkAvailable).pipe(
                      Effect.map((available) => {
                        expect([command, ...args]).toEqual([
                          "xcrun",
                          "--sdk",
                          "iphonesimulator",
                          "--show-sdk-version",
                        ]);
                        return {
                          code: ChildProcessSpawner.ExitCode(available ? 0 : 1),
                          stdout: available ? "26.1\n" : "",
                          stderr: "",
                          timedOut: false,
                          stdoutTruncated: false,
                          stderrTruncated: false,
                          stdoutInvalidUtf8: false,
                          stderrInvalidUtf8: false,
                        };
                      }),
                    ),
                }),
                Layer.mock(CaptainStore.CaptainStore)({
                  reconcileFleetProjects: () => Effect.void,
                  listFleetProjects: () => Effect.succeed([]),
                }),
              ),
            ),
          ),
        );
        const offers = yield* SubscriptionRef.make<
          ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
        >([]);
        const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
        const a = yield* makeLaptop(database, offers);
        yield* linkTo(a.links, b, "full-access");
        yield* seedParent(a);
        const request = (key: string, requiredCapabilities: FleetProjectCapabilityRequirement) =>
          a.call("delegate_task", {
            task: "Run the target's build.",
            target: {
              environmentId: box.environmentId,
              projectId: boxProject,
              providerInstanceId: boxClaude.instanceId,
              model: "claude-sonnet-4-6",
              requiredCapabilities,
            },
            mode: "async",
            clientRequestId: key,
          });
        const cases: ReadonlyArray<{
          platform: ExecutionEnvironmentPlatform;
          requested: FleetProjectCapabilityRequirement;
          reason: string;
        }> = [
          {
            platform: { os: "windows", arch: "x64", wsl: false },
            requested: { os: "darwin" },
            reason: "os windows, not darwin",
          },
          {
            platform: { os: "linux", arch: "x64", wsl: true },
            requested: { os: "windows" },
            reason: "os linux, not windows",
          },
          {
            platform: { os: "linux", arch: "x64", wsl: false },
            requested: { os: "linux", wsl: true },
            reason: "not WSL",
          },
          {
            platform: { os: "linux", arch: "x64" },
            requested: { os: "linux", wsl: false },
            reason: "WSL status unverified",
          },
          {
            platform: { os: "darwin", arch: "arm64" },
            requested: { os: "darwin", iosSimulatorSdk: true },
            reason: "iOS Simulator SDK not verified",
          },
          {
            platform: { os: "darwin", arch: "arm64" },
            requested: { fleetProjectId: FleetProjectId.make("unknown-replica") },
            reason: "no verified workspace matches",
          },
        ];
        for (const [i, test] of cases.entries()) {
          yield* Ref.set(b.descriptor, { ...descriptor, platform: test.platform });
          const denied = yield* request(`block-${i}`, test.requested);
          expect(denied.isError).toBe(true);
          expect(JSON.stringify(denied.content)).toContain(test.reason);
        }
        yield* Ref.set(b.descriptor, box);
        const legacy = yield* request("legacy-explicit", { os: "linux" });
        expect(legacy.isError).toBe(true);
        expect(JSON.stringify(legacy.content)).toContain("Upgrade Box");
        expect(yield* Ref.get(thread.launched)).toBeNull();
        for (const platform of [
          { os: "windows", arch: "x64", wsl: false },
          { os: "linux", arch: "x64", wsl: true },
        ] satisfies ReadonlyArray<ExecutionEnvironmentPlatform>) {
          yield* Ref.set(b.descriptor, { ...descriptor, platform });
          const accepted = yield* request(`accept-${platform.os}`, {
            os: platform.os,
            wsl: platform.wsl,
          });
          expect(accepted.isError, JSON.stringify(accepted.content)).toBe(false);
        }
        yield* Ref.set(b.descriptor, { ...descriptor, platform: { os: "darwin", arch: "arm64" } });
        yield* Ref.set(sdkAvailable, true);
        const ios = yield* request("accept-ios", {
          os: "darwin",
          arch: "arm64",
          iosSimulatorSdk: true,
        });
        expect(ios.isError, JSON.stringify(ios.content)).toBe(false);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** Waits until the task here has the result its thread there ended with. */
const taskResult = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  taskId: NodeId,
  threadId = parentThreadId,
) =>
  laptopEnv.orchestrator
    .streamStoredEventsFrom({
      threadId,
      afterSequence: 0,
      eventType: "subagent.updated",
    })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "subagent.updated" &&
          stored.event.payload.id === taskId &&
          stored.event.payload.result !== null,
      ),
      Stream.runHead,
      Effect.map((stored) =>
        Option.isSome(stored) && stored.value.event.type === "subagent.updated"
          ? stored.value.event.payload
          : undefined,
      ),
    );

const captureThreadReads = (
  nativeFetch: typeof globalThis.fetch,
  dropRead?: (input: OrchestratorMcpThreadReadInput) => boolean,
) => {
  const reads: Array<OrchestratorMcpThreadReadInput> = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : null;
    if (body?.startsWith("{")) {
      const rpc: {
        method?: string;
        params?: { name?: string; arguments?: OrchestratorMcpThreadReadInput };
      } = JSON.parse(body);
      if (
        rpc.method === "tools/call" &&
        rpc.params?.name === "t3_thread_read" &&
        rpc.params.arguments !== undefined
      ) {
        reads.push(rpc.params.arguments);
        if (dropRead?.(rpc.params.arguments)) {
          return Promise.resolve(new Response(null, { status: 503 }));
        }
      }
    }
    return nativeFetch(input, init);
  };
  return { reads, fetch };
};

it.effect("a task delegated to the box wakes the laptop's parent when it ends there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const descriptor = {
        ...box,
        capabilities: { ...box.capabilities, fleetProjectOwnership: true },
      };
      const b = yield* serveBox(thread, descriptor);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);

      const selection = { providerInstanceId: boxClaude.instanceId, model: "claude-sonnet-4-6" };
      const delegated = yield* delegateToBox(a, selection);
      expect(delegated).toMatchObject({
        status: "running",
        childThreadId: null,
        remoteChild: { environmentId: box.environmentId, label: "Box" },
      });
      // The box launched it in the project with the same repository.
      expect(yield* Ref.get(thread.launched)).toBe(delegated.remoteChild.threadId);
      // Its link opens the thread there, so the parent can mention it like any other.
      expect(delegated.link).toBe(
        `[Laptop parent](t3-thread://v2/${box.environmentId}/${delegated.remoteChild.threadId})`,
      );
      const verified = yield* a.captains.listFleetEnvironmentCapabilities();
      expect(verified).toHaveLength(1);
      expect(verified[0]).toMatchObject({
        environmentId: box.environmentId,
        capabilities: {
          platform: box.platform,
          access: "full-access",
          concurrencyBudget: null,
        },
      });
      expect(verified[0]?.capabilities.providers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            providerInstanceId: boxClaude.instanceId,
            canRunChildTask: true,
          }),
        ]),
      );
      // ...naming the parent here, so the thread there links back to it.
      expect(yield* Ref.get(thread.delegatedFrom)).toEqual({
        environmentId: laptop.environmentId,
        threadId: parentThreadId,
        title: "Laptop parent",
      });
      // A retry with the same key launches nothing new and records nothing new.
      const retried = yield* delegateToBox(a, selection);
      expect(retried.taskId).toBe(delegated.taskId);
      expect((yield* a.orchestrator.getThreadProjection(parentThreadId)).subagents).toHaveLength(1);

      // Its provider there has not started the turn yet.
      yield* Ref.set(thread.status, "starting");
      const starting = yield* a.call("task_status", { taskId: delegated.taskId });
      expect(starting.structuredContent).toMatchObject({
        status: "starting",
        workState: "working",
      });
      yield* Ref.set(thread.status, "running");

      const historyReads: Array<string> = [];
      const historyTracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (endTime, exit) => {
            end(endTime, exit);
            const query = span.attributes.get("db.query.text");
            if (
              typeof query === "string" &&
              /\bSELECT\s+payload_json\s+FROM orchestration_v2_projection_(?:runs|context_transfers)\b/i.test(
                query,
              )
            ) {
              historyReads.push(query);
            }
          };
          return span;
        },
      });
      const running = yield* a
        .call("task_status", { taskId: delegated.taskId })
        .pipe(Effect.withTracer(historyTracer));
      expect(running.structuredContent).toMatchObject({
        taskId: delegated.taskId,
        childThreadId: null,
        remoteChild: delegated.remoteChild,
        status: "running",
        workState: "working",
        summary: null,
        hasPendingQuestion: false,
        pendingApproval: null,
      });
      // A running task there needs its local row, not the parent's run or transfer history.
      expect(historyReads).toEqual([]);

      yield* Ref.set(thread.reply, "All 412 tests pass on the box.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      const task = yield* taskResult(a, delegated.taskId);
      expect(task).toMatchObject({ status: "completed", result: "All 412 tests pass on the box." });
      // The parent's live run claims the result, as for a child here.
      const parentRun = (yield* a.orchestrator.getThreadProjection(parentThreadId)).runs.find(
        (run) => run.id === parentRunId,
      );
      expect(parentRun?.delegatedCompletion?.delivery?.taskIds).toEqual([delegated.taskId]);
      // The wake is offered after the result commits, so the result can be seen first.
      const offered = yield* SubscriptionRef.changes(offers).pipe(
        Stream.filter((seen) => seen.some((offer) => offer.threadId === parentThreadId)),
        Stream.runHead,
      );
      expect(Option.isSome(offered)).toBe(true);

      const messageReads: Array<string> = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (endTime, exit) => {
            end(endTime, exit);
            const query = span.attributes.get("db.query.text");
            if (
              typeof query === "string" &&
              /SELECT[\s\S]*FROM orchestration_v2_projection_messages/i.test(query)
            ) {
              messageReads.push(query);
            }
          };
          return span;
        },
      });
      const status = yield* a
        .call("task_status", { taskId: delegated.taskId })
        .pipe(Effect.withTracer(tracer));
      expect(status.structuredContent).toMatchObject({
        status: "completed",
        summary: "All 412 tests pass on the box.",
        latestTerminalStatus: "completed",
        latestTerminalSummary: null,
      });
      // Delivery validation still reads messages; choosing the observer does not need another read.
      expect(messageReads).toHaveLength(2);
      expect(messageReads.filter((query) => !/\bmessage_id\s+IN\b/i.test(query))).toHaveLength(1);
      const acknowledged = yield* a.projections.getThreadRecords(parentThreadId, ["subagents"], {
        subagentIds: [delegated.taskId],
      });
      expect(acknowledged.subagents[0]?.completionDelivery).toEqual({
        state: "acknowledged",
        observedByRunId: parentRunId,
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each(["no active parent run"] as const)(
  "preserves remote observation guards with %s",
  (observer) =>
    Effect.scoped(
      Effect.gen(function* () {
        const thread = yield* makeBoxThread;
        const b = yield* serveBox(thread);
        const offers = yield* SubscriptionRef.make<
          ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
        >([]);
        const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
        const a = yield* makeLaptop(database, offers);
        yield* linkTo(a.links, b, "full-access");
        yield* seedParent(a);
        const delegated = yield* delegateToBox(a);

        yield* Ref.set(thread.reply, "Remote result remains available.");
        yield* Ref.set(thread.status, "completed");
        yield* Deferred.succeed(thread.finished, undefined);
        yield* taskResult(a, delegated.taskId);
        yield* SubscriptionRef.changes(offers).pipe(
          Stream.filter((seen) => seen.some((offer) => offer.threadId === parentThreadId)),
          Stream.runHead,
        );

        const parent = yield* a.projections.getThreadRecords(
          parentThreadId,
          ["runs", "subagents"],
          {
            subagentIds: [delegated.taskId],
          },
        );
        expect(parent.subagents[0]?.completionDelivery?.state).not.toBe("acknowledged");
        const parentRun = parent.runs.find((run) => run.id === parentRunId);
        if (parentRun === undefined) return yield* Effect.die("The parent run was not seeded.");
        const now = yield* DateTime.now;
        const otherInstanceId = ProviderInstanceId.make("codex-other");
        const observingRun: OrchestrationV2Run =
          observer === "no active parent run"
            ? { ...parentRun, status: "completed", completedAt: now }
            : {
                id: RunId.make("run:laptop-other-provider"),
                threadId: parentThreadId,
                ordinal: parentRun.ordinal + 1,
                providerInstanceId: otherInstanceId,
                modelSelection: { instanceId: otherInstanceId, model: "gpt-5.4" },
                providerThreadId: null,
                userMessageId: MessageId.make("message:laptop-other-provider"),
                rootNodeId: null,
                activeAttemptId: null,
                status: "preparing",
                requestedAt: now,
                startedAt: null,
                completedAt: null,
                checkpointId: null,
                contextHandoffId: null,
              };
        yield* a.sink.write({
          commandId: CommandId.make("command:change-remote-result-observer"),
          events: [
            {
              id: EventId.make("event:change-remote-result-observer"),
              type: "run.updated",
              threadId: parentThreadId,
              runId: observingRun.id,
              providerInstanceId: observingRun.providerInstanceId,
              occurredAt: now,
              payload: observingRun,
            },
          ],
        });

        const status = yield* a.call("task_status", { taskId: delegated.taskId });
        if (observer === "no active parent run") {
          expect(status.isError).toBe(true);
          expect(status.content).toEqual([
            {
              type: "text",
              text: JSON.stringify({
                _tag: "OrchestratorMcpFailure",
                code: "parent_not_active",
                message: "The calling provider no longer owns an active thread run.",
              }),
            },
          ]);
          const unacknowledged = yield* a.projections.getThreadRecords(
            parentThreadId,
            ["subagents"],
            { subagentIds: [delegated.taskId] },
          );
          expect(unacknowledged.subagents[0]?.result).toBe("Remote result remains available.");
          expect(unacknowledged.subagents[0]?.completionDelivery?.state).not.toBe("acknowledged");
          return;
        }
        expect(status.isError, JSON.stringify(status.content)).not.toBe(true);
        expect(status.structuredContent).toMatchObject({
          status: "completed",
          summary: "Remote result remains available.",
        });
        const acknowledged = yield* a.projections.getThreadRecords(parentThreadId, ["subagents"], {
          subagentIds: [delegated.taskId],
        });
        expect(acknowledged.subagents[0]?.completionDelivery).toEqual({
          state: "acknowledged",
          observedByRunId: parentRunId,
        });
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task named only by environment inherits the parent's model, within the link", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      // The parent runs with full access; the link allows less.
      yield* linkTo(a.links, b, "auto-accept-edits");
      // An explicit Standard must survive, or a Daybreak default there would replace it.
      const parentModelSelection = {
        ...modelSelection,
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "cyberAccessProgram", value: "standard" },
        ],
      };
      yield* seedParent(a, parentModelSelection);

      const result = yield* a.call("delegate_task", {
        task: "Run the suite on the box.",
        target: { environmentId: box.environmentId },
      });
      expect(result.isError, JSON.stringify(result.content)).toBe(false);
      // The parent's model and options, and the link's modes rather than the parent's.
      expect(yield* Ref.get(thread.launchedWith)).toEqual({
        modelSelection: parentModelSelection,
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
      });

      // Asking for more than the link allows is still refused there.
      const broader = yield* a.call("delegate_task", {
        task: "Run the suite on the box.",
        target: { environmentId: box.environmentId },
        runtimeMode: "full-access",
        clientRequestId: "broader",
      });
      expect(broader.isError).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each([
  { access: "auto-accept-edits", keepsMode: false },
  { access: "full-access", keepsMode: true },
] as const)(
  "a task inheriting over a $access link carries the parent's agent mode: $keepsMode",
  ({ access, keepsMode }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const thread = yield* makeBoxThread;
        const b = yield* serveBox(thread);
        const offers = yield* SubscriptionRef.make<
          ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
        >([]);
        const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
        const a = yield* makeLaptop(database, offers);
        yield* linkTo(a.links, b, access);
        const effort = { id: "reasoningEffort", value: "high" };
        const mode = { id: "_t3/session-mode", value: "yolo" };
        yield* seedParent(a, { ...modelSelection, options: [effort, mode] });

        const result = yield* a.call("delegate_task", {
          task: "Run the suite on the box.",
          target: { environmentId: box.environmentId },
        });
        expect(result.isError, JSON.stringify(result.content)).toBe(false);
        expect((yield* Ref.get(thread.launchedWith))?.modelSelection.options).toEqual(
          keepsMode ? [effort, mode] : [effort],
        );
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task naming another driver there never runs its model on the parent's instance", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);

      const result = yield* a.call("delegate_task", {
        task: "Run the suite on the box.",
        target: {
          environmentId: box.environmentId,
          driverKind: "claudeAgent",
          model: "claude-sonnet-4-6",
        },
      });
      expect(result.isError).toBe(false);
      expect((yield* Ref.get(thread.launchedWith))?.modelSelection.instanceId).toBe(
        boxClaude.instanceId,
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("points a projectless linked Chorus delegation to Scratch without launching", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* linkTo(a.links, b, "approval-required");
      yield* seedParent(a);
      const scope = { ...parentScope, thread: parentScope.thread!, chorus: true };
      const delegate = (projectId?: ProjectId) =>
        a.remote
          .delegate(scope, {
            task: "Run the check on the box.",
            target: {
              environmentId: box.environmentId,
              ...(projectId === undefined ? {} : { projectId }),
            },
          })
          .pipe(Effect.flip);

      const projectless = yield* delegate();
      expect(projectless.code).toBe("invalid_request");
      expect(projectless.message).toContain("t3_thread_launch");
      expect(projectless.message).toContain("scratch: true");
      const projectWork = yield* delegate(boxProject);
      expect(projectWork.code).toBe("invalid_request");
      expect(projectWork.message).toContain('isolation "worktree"');
      expect(projectWork.message).not.toContain("Scratch");
      expect(yield* Ref.get(thread.launched)).toBeNull();
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("follows an open task again after the laptop restarts", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      // The laptop before the restart delegates, then goes away.
      const delegated = yield* Effect.scoped(
        Effect.gen(function* () {
          const before = yield* makeLaptop(database, offers);
          yield* linkTo(before.links, b, "full-access");
          yield* seedParent(before);
          return yield* delegateToBox(before);
        }),
      );
      // The task finishes on the box while the laptop is down.
      yield* Ref.set(thread.reply, "Finished while you were away.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);

      const after = yield* makeLaptop(database, offers);
      // The link lives in the laptop's own store, so it needs linking again here.
      yield* linkTo(after.links, b, "full-access");
      yield* after.remote.start();
      const task = yield* taskResult(after, delegated.taskId);
      expect(task).toMatchObject({ status: "completed", result: "Finished while you were away." });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("fails the task when the box revokes the link, and cancel interrupts it there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);

      const cancelled = yield* delegateToBox(a);
      const cancel = yield* a.call("task_cancel", {
        taskId: cancelled.taskId,
        reason: "Not needed",
      });
      expect(cancel.structuredContent).toEqual({
        taskId: cancelled.taskId,
        status: "cancel_requested",
      });
      // Cancelling stops the thread there as Stop does: its queue and its own tasks too.
      expect(yield* Ref.get(thread.stops)).toEqual(["thread.stop", "delegated-tasks"]);
      expect(yield* taskResult(a, cancelled.taskId)).toMatchObject({ status: "cancelled" });

      // Cancelling again, once the result is in, still stops what came after it there.
      const again = yield* a.call("task_cancel", {
        taskId: cancelled.taskId,
        clientRequestId: "cancel-again",
      });
      expect(again.structuredContent).toEqual({ taskId: cancelled.taskId, status: "cancelled" });
      expect(yield* Ref.get(thread.interrupted)).toBe(2);
      // ...and a retry of that cancel stops nothing new.
      yield* a.call("task_cancel", { taskId: cancelled.taskId, clientRequestId: "cancel-again" });
      expect(yield* Ref.get(thread.interrupted)).toBe(2);

      // A second task, then the box revokes the link before it ends.
      const revoked = yield* a
        .call("delegate_task", {
          task: "Another one.",
          target: {
            environmentId: box.environmentId,
            providerInstanceId: instanceId,
            model: "gpt-5.4",
          },
          clientRequestId: "second",
        })
        .pipe(Effect.map((result) => result.structuredContent as { taskId: NodeId }));
      const [session] = yield* b.linkedSessions;
      yield* b.auth.revokeSession(session!.sessionId);
      yield* Deferred.succeed(thread.finished, undefined);
      const failed = yield* taskResult(a, revoked.taskId);
      expect(failed?.status).toBe("failed");
      expect(failed?.result).toBe(
        "The linked environment no longer accepts this link. It may have been revoked there; link it again.",
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task's result is its own run's whole last reply, not a later run's", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);

      const result = yield* a.call("delegate_task", {
        task: "Review the diff.",
        role: "review",
        target: { environmentId: box.environmentId },
        clientRequestId: "review-on-box",
      });
      expect(result.isError, JSON.stringify(result.content)).toBe(false);
      const { taskId } = result.structuredContent as { taskId: NodeId };
      // The role reaches the thread there, as it does a child here.
      expect(yield* Ref.get(thread.message)).toBe(
        "Act as the review sub-agent for this task.\n\nReview the diff.",
      );

      // A reply longer than one read, then a later run's reply on the same thread.
      const long = "x".repeat(45_000);
      yield* Ref.set(thread.reply, long);
      yield* Ref.set(thread.laterReply, "Someone else asked a follow-up.");
      yield* Ref.set(thread.executedModel, "gpt-5.4-mini");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      const task = yield* taskResult(a, taskId);
      expect(task?.status).toBe("completed");
      expect(task?.result).toBe(
        `Requested model gpt-5.4; the provider reported running gpt-5.4-mini.\n\n${long}`,
      );
      const status = yield* a.call("task_status", { taskId });
      expect(status.structuredContent).toMatchObject({
        status: "completed",
        executedModel: "gpt-5.4-mini",
        summary: task?.result,
        latestTerminalSummary: null,
      });
      // Every wait was for the run the launch started.
      const waits = yield* Ref.get(thread.waitedFor);
      expect(waits.length).toBeGreaterThan(0);
      expect(waits.every((runId) => runId === boxRunId)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task whose thread there waits on its own task ends with the answer after it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);
      const delegated = yield* delegateToBox(a);

      // The task's run there ends after delegating a review of its own.
      yield* Ref.set(thread.executedModel, "gpt-5.4-mini");
      yield* Ref.set(thread.nested, true);
      yield* Ref.set(thread.reply, "Started a review; I will answer when it reports.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      const first = yield* Effect.raceFirst(
        Deferred.await(thread.nestedWaiting).pipe(Effect.as("waiting there" as const)),
        taskResult(a, delegated.taskId).pipe(Effect.as("completed here" as const)),
      );
      expect(first).toBe("waiting there");

      // The review reports and wakes the thread there, whose next run answers.
      yield* Ref.set(thread.laterReply, "The review found two issues; both are fixed.");
      yield* Deferred.succeed(thread.nestedSettled, undefined);
      expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
        status: "completed",
        result: "The review found two issues; both are fixed.",
      });
      const status = yield* a.call("task_status", { taskId: delegated.taskId });
      expect(status.structuredContent).toMatchObject({
        status: "completed",
        executedModel: null,
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("the same key from another provider session is another task", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);

      const first = yield* delegateToBox(a);
      const later = yield* a.call(
        "delegate_task",
        {
          task: "Run the full suite on the box.",
          target: { environmentId: box.environmentId },
          clientRequestId: "suite-on-box",
        },
        { ...parentScope, requestNamespace: "provider-session:laptop-parent-2" },
      );
      expect(later.isError, JSON.stringify(later.content)).toBe(false);
      const second = later.structuredContent as {
        taskId: NodeId;
        remoteChild: { threadId: ThreadId };
      };
      expect(second.taskId).not.toBe(first.taskId);
      expect(second.remoteChild.threadId).not.toBe(first.remoteChild.threadId);
      expect((yield* a.orchestrator.getThreadProjection(parentThreadId)).subagents).toHaveLength(2);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each(["Working before the provider failed."])(
  "reports the failed remote run's error instead of its earlier reply (%s)",
  (reply) =>
    Effect.scoped(
      Effect.gen(function* () {
        const thread = yield* makeBoxThread;
        const b = yield* serveBox(thread);
        const offers = yield* SubscriptionRef.make<
          ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
        >([]);
        const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
        const a = yield* makeLaptop(database, offers);
        yield* linkTo(a.links, b, "full-access");
        yield* seedParent(a);
        const delegated = yield* delegateToBox(a);
        yield* Ref.set(thread.reply, reply);
        const error = "Provider failed: authentication expired on the destination.";
        yield* Ref.set(thread.error, error);
        yield* Ref.set(thread.status, "failed");
        yield* Deferred.succeed(thread.finished, undefined);
        expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
          status: "failed",
          result: error,
        });
        const status = yield* a.call("task_status", { taskId: delegated.taskId });
        expect(status.structuredContent).toMatchObject({
          status: "failed",
          summary: error,
          latestTerminalStatus: "failed",
          latestTerminalSummary: null,
        });
        const offered = yield* SubscriptionRef.changes(offers).pipe(
          Stream.filter((seen) => seen.some((offer) => offer.threadId === parentThreadId)),
          Stream.runHead,
        );
        expect(Option.isSome(offered)).toBe(true);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each(["tail-error", "middle-error", "reply-fallback", "cancel-refill"] as const)(
  "reads a failed task through full activity pages (%s)",
  (scenario) =>
    Effect.gen(function* () {
      const { reads, fetch } = captureThreadReads(yield* FetchHttpClient.Fetch);
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const thread = yield* makeBoxThread;
          const b = yield* serveBox(thread);
          const offers = yield* SubscriptionRef.make<
            ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
          >([]);
          const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
          const a = yield* makeLaptop(database, offers);
          yield* linkTo(a.links, b, "full-access");
          yield* seedParent(a);
          const delegated = yield* delegateToBox(a);
          const result = `Provider details: ${"detail ".repeat(8_000)}end.`;
          const middle = scenario !== "tail-error";
          const ownType = scenario === "reply-fallback" ? "assistant_message" : "error";
          const history = (count: number, runId: RunId, prefix: string): Array<TimelineEntry> =>
            Array.from({ length: count }, (_, index) => ({
              id: TurnItemId.make(`${prefix}:${index}`),
              runId,
              text: "discarded history ".repeat(120),
              type: "assistant_message",
            }));
          const timeline: Array<TimelineEntry> = [
            ...history(middle ? 150 : 300, boxRunId, "before"),
            { id: TurnItemId.make("selected"), runId: boxRunId, text: result, type: ownType },
            ...(middle ? history(200, boxLaterRunId, "later") : []),
            {
              id: TurnItemId.make("other-error"),
              runId: boxLaterRunId,
              text: "Wrong run",
              type: "error",
            },
          ];
          yield* Ref.set(thread.timeline, timeline);
          yield* Ref.set(thread.pageSize, 100);
          yield* Ref.set(thread.status, "failed");
          if (scenario === "cancel-refill") yield* Ref.set(thread.holdRefill, true);
          yield* Deferred.succeed(thread.finished, undefined);
          if (scenario === "cancel-refill") {
            yield* Deferred.await(thread.readStarted);
            yield* a.threads.stopDelegatedTasks({
              threadId: parentThreadId,
              commandId: CommandId.make("command:stop:mid-refill"),
            });
            yield* Deferred.succeed(thread.releaseRead, undefined);
            expect(yield* taskResult(a, delegated.taskId)).toMatchObject({ status: "interrupted" });
            yield* Deferred.await(thread.interruptedOnce);
            expect(yield* Ref.get(thread.stops)).toContain("thread.stop");
          } else {
            expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
              status: "failed",
              result,
            });
          }
          const pages = reads.filter((read) => read.itemId === undefined && read.limit === 100);
          // A page moves on by however many items the response budget left it.
          const remaining = (read: OrchestratorMcpThreadReadInput) =>
            timeline.length - (read.afterPosition ?? 0);
          expect(pages[0]).toMatchObject({
            view: "activity",
            limit: 100,
            maxCharsPerItem: 20_000,
          });
          expect(pages.slice(1).some((read) => remaining(read) > 100)).toBe(true);
          for (const read of pages.slice(1))
            expect(read.maxCharsPerItem).toBe(remaining(read) > 100 ? 1 : 20_000);
          const forwards = pages.slice(1).map((read) => read.afterPosition ?? -1);
          expect(forwards).toEqual([...forwards].sort((left, right) => left - right));
          expect(new Set(forwards).size).toBe(forwards.length);
          const refills = reads.filter((read) => read.itemId !== undefined);
          expect(refills[0]).toMatchObject({ itemId: "selected", textOffset: middle ? 1 : 20_000 });
          if (scenario !== "cancel-refill") expect(refills).toHaveLength(middle ? 3 : 2);
        }),
      ).pipe(
        Effect.provide(NodeHttpServer.layerTest),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      );
    }),
);

it.effect.each([
  "terminal",
  "long",
  "later-run",
  "sparse",
  "growing",
  "shrinking",
  "cancel",
  "no-run",
  "cancelled",
  "interrupted",
] as const)("reads a successful task with an aligned tail probe (%s)", (scenario) =>
  Effect.gen(function* () {
    const { reads, fetch } = captureThreadReads(yield* FetchHttpClient.Fetch);
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const thread = yield* makeBoxThread;
        const b = yield* serveBox(thread);
        const offers = yield* SubscriptionRef.make<
          ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
        >([]);
        const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
        const a = yield* makeLaptop(database, offers);
        yield* linkTo(a.links, b, "full-access");
        yield* seedParent(a);
        const result =
          scenario === "long"
            ? `Complete ${"detail ".repeat(12_000)}end.`
            : "Authoritative result.";
        const middle = scenario === "later-run" || scenario === "shrinking";
        const history = (count: number, runId: RunId, prefix: string): Array<TimelineEntry> =>
          Array.from({ length: count }, (_, index) => ({
            id: TurnItemId.make(`${prefix}:${index}`),
            runId,
            text: "History",
            type: scenario === "sparse" && index % 2 === 0 ? "error" : "assistant_message",
          }));
        const timeline: Array<TimelineEntry> = [
          ...history(middle ? 150 : 300, boxRunId, "before"),
          {
            id: TurnItemId.make("selected"),
            runId: scenario === "no-run" ? boxLaterRunId : boxRunId,
            text: result,
            type: "assistant_message",
          },
          ...(middle ? history(200, boxLaterRunId, "later") : []),
        ];
        yield* Ref.set(thread.timeline, timeline);
        yield* Ref.set(thread.pageSize, 100);
        if (scenario === "growing") {
          yield* Ref.set(
            thread.beforeTail,
            Ref.set(thread.timeline, [...timeline, ...history(101, boxLaterRunId, "growth")]),
          );
        }
        if (scenario === "shrinking") {
          yield* Ref.set(thread.beforeTail, Ref.set(thread.timeline, timeline.slice(0, 151)));
        }
        if (scenario === "cancel") {
          yield* Ref.set(
            thread.beforeTail,
            Effect.gen(function* () {
              yield* Deferred.succeed(thread.readStarted, undefined);
              yield* Deferred.await(thread.releaseRead);
            }),
          );
        }
        if (scenario === "no-run") yield* Ref.set(thread.runless, true);
        const delegated = yield* delegateToBox(a);
        const status =
          scenario === "cancelled" || scenario === "interrupted" ? scenario : "completed";
        const modelNote = scenario === "terminal" || scenario === "long";
        if (modelNote) yield* Ref.set(thread.executedModel, "gpt-5.4-mini");
        yield* Ref.set(thread.status, status);
        yield* Deferred.succeed(thread.finished, undefined);
        if (scenario === "cancel") {
          yield* Deferred.await(thread.readStarted);
          yield* a.threads.stopDelegatedTasks({
            threadId: parentThreadId,
            commandId: CommandId.make("command:stop:tail-probe"),
          });
          yield* Deferred.succeed(thread.releaseRead, undefined);
          expect(yield* taskResult(a, delegated.taskId)).toMatchObject({ status: "interrupted" });
          yield* Deferred.await(thread.interruptedOnce);
          expect(yield* Ref.get(thread.stops)).toContain("thread.stop");
        } else {
          expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
            status,
            result: modelNote
              ? `Requested model gpt-5.4; the provider reported running gpt-5.4-mini.\n\n${result}`
              : result,
          });
        }
        const pages = reads.filter((read) => read.itemId === undefined && read.limit === 100);
        // The thread's final page starts at its canonical 100-item boundary.
        const tailPosition = Math.floor(timeline.length / 100) * 100 - 1;
        // Starts after the prompt, a cursor every peer accepts.
        expect(pages.at(0)?.afterPosition).toBe(0);
        expect(
          pages.every(
            (read) =>
              read.view === "messages" && read.limit === 100 && read.maxCharsPerItem === 20_000,
          ),
        ).toBe(true);
        if (scenario === "cancelled" || scenario === "interrupted") {
          // A run that did not complete keeps the established scan, without the probe.
          expect(pages.map((read) => read.afterPosition)).not.toContain(tailPosition);
          const forwards = pages.slice(1).map((read) => read.afterPosition ?? -1);
          expect(forwards.length).toBeGreaterThan(0);
          expect(forwards).toEqual([...forwards].sort((left, right) => left - right));
        } else {
          expect(pages.at(1)?.afterPosition).toBe(tailPosition);
          const rest = pages.slice(2);
          if (scenario === "later-run" || scenario === "shrinking" || scenario === "growing") {
            // An inconclusive tail falls back to scanning from where the first page ended.
            expect(rest.length).toBeGreaterThan(0);
            const resumed = rest.map((read) => read.afterPosition ?? -1);
            expect(resumed[0]).toBeLessThan(tailPosition);
            expect(resumed).toEqual([...resumed].sort((left, right) => left - right));
          } else {
            // A terminal page holding the run's last reply ends the read there.
            expect(rest).toHaveLength(0);
          }
        }
        const refills = reads.filter((read) => read.itemId !== undefined);
        expect(refills).toHaveLength(scenario === "long" ? 4 : 0);
        if (scenario === "long")
          expect(refills.map((read) => read.textOffset)).toEqual([20_000, 40_000, 60_000, 80_000]);
      }),
    ).pipe(
      Effect.provide(NodeHttpServer.layerTest),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
  }),
);

it.effect("fails the task when its thread there is gone, or the link here is", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);

      yield* Ref.set(thread.gone, true);
      const gone = yield* delegateToBox(a);
      const failed = yield* taskResult(a, gone.taskId);
      expect(failed?.status).toBe("failed");
      expect(failed?.result).toContain("was not found");

      // The link is forgotten here while the task runs there.
      yield* Ref.set(thread.gone, false);
      const forgotten = yield* a
        .call("delegate_task", {
          task: "Another one.",
          target: { environmentId: box.environmentId },
          clientRequestId: "forgotten",
        })
        .pipe(Effect.map((result) => result.structuredContent as { taskId: NodeId }));
      yield* a.links.unlink(box.environmentId);
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      const unlinked = yield* taskResult(a, forgotten.taskId);
      expect(unlinked?.status).toBe("failed");
      expect(unlinked?.result).toContain("not linked to");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("cancel ends the task here even when the link is gone", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);

      const delegated = yield* delegateToBox(a);
      yield* a.links.unlink(box.environmentId);
      const cancel = yield* a.call("task_cancel", { taskId: delegated.taskId });
      expect(cancel.structuredContent).toEqual({
        taskId: delegated.taskId,
        status: "cancel_requested",
      });
      const task = yield* taskResult(a, delegated.taskId);
      expect(task?.status).toBe("cancelled");
      expect(task?.result).toContain("could not be stopped in Box");
      expect(yield* Ref.get(thread.interrupted)).toBe(0);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("stopping the parent stops its task there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);

      const delegated = yield* delegateToBox(a);
      // What the delegated-tasks.stop effect runs once the parent's Stop commits.
      yield* a.threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("command:stop:laptop-parent"),
        reason: "User stopped",
      });
      expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
        status: "interrupted",
        result: "Stopped with its parent: User stopped",
      });
      // The follower sees it ended here and stops it there.
      yield* Deferred.await(thread.interruptedOnce);
      expect(yield* Ref.get(thread.interrupted)).toBe(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("the parent's Stop queues stopping a task that runs only there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);

      yield* delegateToBox(a);
      yield* a.orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("command:thread-stop:remote-only"),
        threadId: parentThreadId,
        reason: "User stopped",
      });
      const sql = Context.get(database, SqlClient.SqlClient);
      const outbox = yield* sql<{ readonly effect_type: string }>`
        SELECT effect_type
        FROM orchestration_v2_effect_outbox
        WHERE thread_id = ${parentThreadId}
      `;
      expect(outbox.some((row) => row.effect_type === "delegated-tasks.stop")).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** A follower retry schedule the test steps: each failed attempt is offered, then waits for `retry`. */
const steppedRetries = Effect.gen(function* () {
  const failed = yield* Queue.unbounded<void>();
  const retry = yield* Queue.unbounded<void>();
  const schedule = Schedule.forever.pipe(
    Schedule.tap(() => Queue.offer(failed, undefined).pipe(Effect.andThen(Queue.take(retry)))),
  );
  return { failed, retry, schedule };
});

it.effect("a follower that keeps hitting defects fails the task and wakes the parent", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const retries = yield* steppedRetries;
      const attempts = yield* Ref.make(0);
      // The defect carries internal detail that the task's result must not.
      const beforeFollow = Ref.update(attempts, (count) => count + 1).pipe(
        Effect.andThen(Effect.die(new Error("A follow attempt hit a bug: defect-detail-4f1c9e"))),
      );
      const a = yield* makeLaptop(database, offers, undefined, beforeFollow).pipe(
        Effect.provideService(RemoteDelegation.FollowRetrySchedule, retries.schedule),
      );
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);
      yield* Queue.take(retries.failed).pipe(
        Effect.andThen(Queue.offer(retries.retry, undefined)),
        Effect.forever,
        Effect.forkScoped,
      );

      const delegated = yield* delegateToBox(a);
      const task = yield* taskResult(a, delegated.taskId);
      expect(yield* Ref.get(attempts)).toBe(3);
      expect(task?.status).toBe("failed");
      expect(task?.result).toContain(delegated.remoteChild.threadId);
      expect(task?.result).not.toContain("defect-detail-4f1c9e");
      const offered = yield* SubscriptionRef.changes(offers).pipe(
        Stream.filter((seen) => seen.some((offer) => offer.threadId === parentThreadId)),
        Stream.runHead,
      );
      expect(Option.isSome(offered)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** Waits until the task here records that the `stopCount`th Stop after its result reached there. */
const stoppedThere = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  taskId: NodeId,
  // `null` for a cancel's stop, which carries no count.
  stopCount: number | null = 1,
) =>
  laptopEnv.orchestrator
    .streamStoredEventsFrom({
      threadId: parentThreadId,
      afterSequence: 0,
      eventType: "subagent.updated",
    })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "subagent.updated" &&
          stored.event.payload.id === taskId &&
          stored.event.payload.remoteChild?.stoppedThere === true &&
          stored.event.payload.remoteChild.stopCount === (stopCount ?? undefined),
      ),
      Stream.runHead,
      Effect.map((stored) =>
        Option.isSome(stored) && stored.value.event.type === "subagent.updated"
          ? stored.value.event.payload
          : undefined,
      ),
    );

it.effect("stopping the parent stops follow-up work on a task there that has its result", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* a.remote.start();
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);
      const delegated = yield* delegateToBox(a);
      yield* Ref.set(thread.reply, "All green.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
        status: "completed",
        result: "All green.",
      });

      // The parent sends the thread there a follow-up, which starts a run there as a new task.
      const sent = yield* a.call("t3_thread_send", {
        environmentId: box.environmentId,
        threadId: delegated.remoteChild.threadId,
        message: "Now run the slow suite too.",
      });
      expect(sent.isError, JSON.stringify(sent.content)).toBe(false);
      const followUpId = (sent.structuredContent as { taskId: NodeId }).taskId;
      expect(yield* Ref.get(thread.sent)).toEqual(["Now run the slow suite too."]);
      expect(yield* Ref.get(thread.interrupted)).toBe(0);

      yield* a.threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("command:stop:laptop-parent-after-result"),
      });
      // The thread there is stopped as Stop does, for each task, and the first keeps its result.
      const task = yield* stoppedThere(a, delegated.taskId);
      expect(yield* stoppedThere(a, followUpId, null)).toMatchObject({ status: "interrupted" });
      expect((yield* Ref.get(thread.stops)).toSorted()).toEqual([
        "delegated-tasks",
        "delegated-tasks",
        "thread.stop",
        "thread.stop",
      ]);
      expect(task).toMatchObject({ status: "completed", result: "All green." });
      expect(yield* a.projections.getOpenRemoteDelegatedTasks).toEqual([]);

      // A second Stop owes a second stop there, not a replay of the first.
      yield* a.threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("command:stop:laptop-parent-again"),
      });
      expect(yield* stoppedThere(a, delegated.taskId, 2)).toMatchObject({ status: "completed" });
      expect(yield* stoppedThere(a, followUpId, 1)).toMatchObject({ status: "interrupted" });
      expect(yield* Ref.get(thread.interrupted)).toBe(4);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up sent after the parent's own run ended is still a task", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const a = yield* makeLaptop(database, offers);
      yield* a.remote.start();
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);
      const delegated = yield* delegateToBox(a);
      yield* Ref.set(thread.reply, "All green.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      yield* taskResult(a, delegated.taskId);

      // The parent's turn ends, while a background agent of its own still holds its credential.
      const now = yield* DateTime.now;
      const projection = yield* a.orchestrator.getThreadProjection(parentThreadId);
      const run = projection.runs.find((candidate) => candidate.id === parentRunId)!;
      yield* a.sink.write({
        commandId: CommandId.make("command:seed:laptop-parent-ended"),
        events: [
          {
            id: EventId.make("event:seed-background-agent:laptop-parent"),
            type: "provider-thread.updated",
            threadId: parentThreadId,
            driver,
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: {
              ...projection.providerThreads[0]!,
              pendingBackgroundTasks: [{ taskId: "native-agent", kind: "subagent" }],
              updatedAt: now,
            },
          },
          {
            id: EventId.make("event:seed-run-ended:laptop-parent"),
            type: "run.updated",
            threadId: parentThreadId,
            runId: parentRunId,
            nodeId: parentRootNode,
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: { ...run, status: "completed", completedAt: now },
          },
        ],
      });

      const sent = yield* a.call("t3_thread_send", {
        environmentId: box.environmentId,
        threadId: delegated.remoteChild.threadId,
        message: "Now run the slow suite too.",
      });
      expect(sent.isError, JSON.stringify(sent.content)).toBe(false);
      const followUp = sent.structuredContent as { taskId?: NodeId };
      expect(followUp.taskId, JSON.stringify(followUp)).toBeDefined();
      const tasks = (yield* a.orchestrator.getThreadProjection(parentThreadId)).subagents;
      expect(tasks.find((task) => task.id === followUp.taskId)).toMatchObject({
        runId: parentRunId,
        status: "running",
      });

      // Its run there ends with its own reply, and the parent wakes for it.
      const wakes = (
        seen: ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>,
      ) => seen.filter((offer) => offer.threadId === parentThreadId).length;
      const wokenBefore = wakes(yield* SubscriptionRef.get(offers));
      yield* Ref.set(thread.laterReply, "The slow suite passes too.");
      yield* Deferred.succeed(thread.laterFinished, undefined);
      expect(yield* taskResult(a, followUp.taskId!)).toMatchObject({
        status: "completed",
        result: "The slow suite passes too.",
      });
      const offered = yield* SubscriptionRef.changes(offers).pipe(
        Stream.filter((seen) => wakes(seen) > wokenBefore),
        Stream.runHead,
      );
      expect(Option.isSome(offered)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** A finished task there, then one follow-up that starts its run and, unless told not to, one queued behind it. */
const followUpsBehindEachOther = Effect.fnUntraced(function* (
  queueBehind = true,
  realRuns = false,
) {
  const thread = yield* makeBoxThread;
  const b = yield* serveBox(thread);
  const offers = yield* SubscriptionRef.make<
    ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
  >([]);
  const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
  const a = yield* makeLaptop(database, offers);
  yield* a.remote.start();
  yield* linkTo(a.links, b, "full-access");
  yield* seedParent(a);
  const delegated = yield* delegateToBox(a);
  yield* Ref.set(thread.reply, "All green.");
  yield* Ref.set(thread.status, "completed");
  yield* Deferred.succeed(thread.finished, undefined);
  yield* taskResult(a, delegated.taskId);
  const remoteThreadId = delegated.remoteChild.threadId;
  if (realRuns) {
    yield* a.orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("command:create:box-follow-ups"),
      createdBy: "user",
      creationSource: "web",
      threadId: remoteThreadId,
      projectId: boxProject,
      title: "Suite on the box",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    yield* Ref.set(thread.real, a.threads);
  }
  const send = (message: string, mode?: "queue") =>
    a
      .call("t3_thread_send", {
        environmentId: box.environmentId,
        threadId: remoteThreadId,
        message,
        ...(mode === undefined ? {} : { mode }),
      })
      .pipe(
        Effect.map((sent) => {
          expect(sent.isError, JSON.stringify(sent.structuredContent)).toBe(false);
          return (sent.structuredContent as { taskId: NodeId }).taskId;
        }),
      );
  const started = yield* send("Now run the slow suite too.");
  const queued = queueBehind ? yield* send("Then the e2e suite.", "queue") : undefined;
  return { thread, a, b, started, queued, remoteThreadId, send };
});

it.effect(
  "cancelling a queued remote task leaves the rest of the queue unheld after a failed read",
  () =>
    Effect.gen(function* () {
      let statusUnavailable = false;
      const { fetch } = captureThreadReads(
        yield* FetchHttpClient.Fetch,
        (input) => statusUnavailable && input.limit === 1 && input.runLimit === 50,
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { a, queued, remoteThreadId } = yield* followUpsBehindEachOther(true, true);
          const localMessageId = MessageId.make("message:box-local");
          yield* a.orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("command:send:box-local"),
            createdBy: "user",
            creationSource: "web",
            threadId: remoteThreadId,
            messageId: localMessageId,
            text: "Summarize the suite results afterward.",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
          });
          const before = yield* a.orchestrator.getThreadProjection(remoteThreadId);
          const parent = yield* a.orchestrator.getThreadProjection(parentThreadId);
          const targetRunId = parent.subagents.find((task) => task.id === queued)?.remoteChild
            ?.runId;
          expect(before.runs.find((run) => run.id === targetRunId)?.status).toBe("queued");
          const localRun = before.runs.find((run) => run.userMessageId === localMessageId);
          expect(localRun?.status).toBe("queued");
          expect(localRun?.queueHeld ?? false).toBe(false);
          statusUnavailable = true;
          const cancel = yield* a.call("task_cancel", { taskId: queued });
          expect(cancel.structuredContent).toEqual({ taskId: queued, status: "cancel_requested" });

          const after = yield* a.orchestrator.getThreadProjection(remoteThreadId);
          expect(after.runs.find((run) => run.id === localRun?.id)?.queueHeld ?? false).toBe(false);
        }),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("cancels a queued remote follow-up beyond the recent runs page", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a, queued, remoteThreadId } = yield* followUpsBehindEachOther(true, true);
      const parent = yield* a.orchestrator.getThreadProjection(parentThreadId);
      const targetId = parent.subagents.find((task) => task.id === queued)?.remoteChild?.runId;
      for (let i = 0; i < 50; i++) {
        yield* a.orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`command:newer:${i}`),
          messageId: MessageId.make(`message:newer:${i}`),
          createdBy: "user",
          creationSource: "web",
          threadId: remoteThreadId,
          text: "Newer work",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
        });
      }
      const before = yield* a.orchestrator.getThreadProjection(remoteThreadId);
      const target = before.runs.find((run) => run.id === targetId)!;
      const active = before.runs.find((run) => run.status === "starting")!;
      expect(target.status).toBe("queued");
      expect(before.runs.filter((run) => run.ordinal > target.ordinal)).toHaveLength(50);

      yield* a.call("task_cancel", { taskId: queued });

      const { runs } = yield* a.orchestrator.getThreadProjection(remoteThreadId);
      expect({
        target: runs.find((run) => run.id === targetId)?.status,
        active: runs.find((run) => run.id === active.id)?.status,
        newerHeld: runs.filter((run) => run.ordinal > target.ordinal && run.queueHeld).length,
      }).toEqual({ target: "cancelled", active: "starting", newerHeld: 0 });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "cancelling an active remote follow-up beyond the recent runs page stops its thread",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { a, started, remoteThreadId } = yield* followUpsBehindEachOther(false, true);
        const parent = yield* a.orchestrator.getThreadProjection(parentThreadId);
        const activeId = parent.subagents.find((task) => task.id === started)?.remoteChild?.runId;
        for (let i = 0; i < 50; i++) {
          yield* a.orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`command:newer:${i}`),
            messageId: MessageId.make(`message:newer:${i}`),
            createdBy: "user",
            creationSource: "web",
            threadId: remoteThreadId,
            text: "Newer work",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
          });
        }
        const before = yield* a.orchestrator.getThreadProjection(remoteThreadId);
        const active = before.runs.find((run) => run.id === activeId)!;
        expect(active.status).toBe("starting");
        expect(before.runs.filter((run) => run.ordinal > active.ordinal)).toHaveLength(50);

        yield* a.call("task_cancel", { taskId: started });

        const { runs } = yield* a.orchestrator.getThreadProjection(remoteThreadId);
        expect({
          active: runs.find((run) => run.id === activeId)?.status,
          newerHeld: runs.filter((run) => run.ordinal > active.ordinal && run.queueHeld).length,
        }).toEqual({ active: "interrupted", newerHeld: 50 });
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up queued there is pending here until its run starts there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a, queued } = yield* followUpsBehindEachOther();
      const tasks = (yield* a.orchestrator.getThreadProjection(parentThreadId)).subagents;
      expect(tasks.find((task) => task.id === queued)?.status).toBe("pending");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up queued there runs here once its run starts there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a, queued } = yield* followUpsBehindEachOther();
      yield* Deferred.succeed(thread.queuedStarted, undefined);
      const started = yield* a.orchestrator
        .streamStoredEventsFrom({
          threadId: parentThreadId,
          afterSequence: 0,
          eventType: "subagent.updated",
        })
        .pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "subagent.updated" &&
              stored.event.payload.id === queued &&
              stored.event.payload.status === "running",
          ),
          Stream.runHead,
        );
      expect(Option.isSome(started)).toBe(true);
      const projection = yield* a.orchestrator.getThreadProjection(parentThreadId);
      expect(projection.nodes.find((node) => node.id === queued)?.status).toBe("running");
      expect(
        projection.turnItems.find((item) => item.type === "subagent" && item.subagentId === queued)
          ?.status,
      ).toBe("running");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up ends here when its own run ends there, with another queued behind it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a, started } = yield* followUpsBehindEachOther();
      yield* Ref.set(thread.laterReply, "The slow suite passes too.");
      yield* Deferred.succeed(thread.laterFinished, undefined);
      expect(yield* taskResult(a, started)).toMatchObject({
        status: "completed",
        result: "The slow suite passes too.",
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up whose run there waits on its own task ends with the answer after it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a, started, send } = yield* followUpsBehindEachOther(false);
      // The follow-up's run there ends after delegating a review of its own.
      yield* Ref.set(thread.nested, true);
      yield* Ref.set(thread.laterReply, "Started the review.");
      yield* Deferred.succeed(thread.laterFinished, undefined);
      const first = yield* Effect.raceFirst(
        Deferred.await(thread.nestedWaiting).pipe(Effect.as("waiting there" as const)),
        taskResult(a, started).pipe(Effect.as("completed here" as const)),
      );
      expect(first).toBe("waiting there");

      // The next send queues while the thread there is answering the review's result.
      yield* send("Then the e2e suite.", "queue");
      yield* Ref.set(thread.nestedReply, "The review found nothing.");
      yield* Deferred.succeed(thread.nestedSettled, undefined);
      expect(yield* taskResult(a, started)).toMatchObject({
        status: "completed",
        result: "The review found nothing.",
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up keeps its own answer when an older box names another's restarted run", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a, b, started, send } = yield* followUpsBehindEachOther(false);
      yield* Ref.set(b.descriptor, olderBox);
      yield* Ref.set(thread.nested, true);
      yield* Ref.set(thread.laterReply, "The slow suite passes too.");
      yield* Deferred.succeed(thread.laterFinished, undefined);
      yield* Deferred.await(thread.nestedWaiting);

      // The send queued behind it runs and restarts there, and the box names that as the answer.
      yield* send("Then the e2e suite.", "queue");
      yield* Ref.set(thread.nestedRunId, continuationOf(boxQueuedRunId));
      yield* Ref.set(thread.nestedReply, "The e2e suite passes.");
      yield* Deferred.succeed(thread.nestedSettled, undefined);
      expect(yield* taskResult(a, started)).toMatchObject({
        status: "completed",
        result: "The slow suite passes too.",
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a parent stopped while the box is unreachable still stops its task there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const retries = yield* steppedRetries;
      const a = yield* makeLaptop(database, offers).pipe(
        Effect.provideService(RemoteDelegation.FollowRetrySchedule, retries.schedule),
      );
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);
      // The box sleeps as soon as the task is there, so its follower's first attempt fails.
      yield* Ref.set(
        thread.afterLaunch,
        Ref.set(b.descriptor, descriptorOf("environment-elsewhere", "Elsewhere")),
      );
      const delegated = yield* delegateToBox(a);
      yield* Queue.take(retries.failed);
      // The parent is stopped meanwhile.
      yield* a.threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("command:stop:laptop-parent-offline"),
      });
      expect(yield* taskResult(a, delegated.taskId)).toMatchObject({ status: "interrupted" });

      // Once the box is back, the follower's next attempt stops the task there.
      yield* Ref.set(b.descriptor, box);
      yield* Queue.offer(retries.retry, undefined);
      yield* Deferred.await(thread.interruptedOnce);
      expect(yield* Ref.get(thread.interrupted)).toBe(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task cancelled while the box is unreachable is stopped there after a restart", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      // Its links outlive the restart, so the box knows it as the same link session.
      const linking = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
      // The laptop cancels while the box sleeps, then restarts before it wakes.
      const delegated = yield* Effect.scoped(
        Effect.gen(function* () {
          const before = yield* makeLaptop(database, offers, linking);
          yield* linkTo(before.links, b, "full-access");
          yield* seedParent(before);
          const task = yield* delegateToBox(before);
          yield* Ref.set(b.descriptor, descriptorOf("environment-elsewhere", "Elsewhere"));
          yield* before.call("task_cancel", { taskId: task.taskId });
          expect(yield* taskResult(before, task.taskId)).toMatchObject({ status: "cancelled" });
          return task;
        }),
      );
      expect(yield* Ref.get(thread.interrupted)).toBe(0);

      yield* Ref.set(b.descriptor, box);
      const after = yield* makeLaptop(database, offers, linking);
      yield* after.remote.start();
      yield* Deferred.await(thread.interruptedOnce);
      // Once the stop is recorded, nothing is owed there any more.
      yield* stoppedThere(after, delegated.taskId, null);
      expect(yield* after.projections.getOpenRemoteDelegatedTasks).toEqual([]);
      expect(yield* Ref.get(thread.stops)).toEqual(["thread.stop", "delegated-tasks"]);
      // The result here is still the cancel's.
      expect(yield* taskResult(after, delegated.taskId)).toMatchObject({ status: "cancelled" });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
