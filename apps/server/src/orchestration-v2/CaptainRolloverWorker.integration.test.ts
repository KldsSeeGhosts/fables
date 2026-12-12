import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CaptainId,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ScheduledTaskId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type * as Tool from "effect/ai/Tool";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as CaptainService from "../captains/CaptainService.ts";
import * as CaptainStore from "../captains/CaptainStore.ts";
import { CAPTAIN_DOCUMENT_MAX_LENGTH } from "../captains/captainHandoff.ts";
import {
  incomingRouteKey,
  packRouteReceipt,
  RouteDeliveryInput,
  RouteReceiptBatchInput,
  RouteReceiptBatchResult,
} from "../captains/chorusRouteProtocol.ts";
import * as RemoteChorusRoutes from "../captains/remoteChorusRoutes.ts";
import { makeReadCaptainTurnContext } from "../captains/captainTurnContext.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcp from "../mcp/OrchestratorMcpService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import * as CaptainRolloverWorker from "./CaptainRolloverWorker.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import { layerNoTaskFolders } from "./ProviderTurnStartService.testkit.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const decodeRouteDelivery = Schema.decodeUnknownEffect(RouteDeliveryInput);
const decodeReceiptBatch = Schema.decodeUnknownEffect(RouteReceiptBatchInput);
const decodeReceiptBatchResult = Schema.decodeUnknownEffect(RouteReceiptBatchResult);

const projectId = ProjectId.make("rollover-project");
const driver = ProviderDriverKind.make("claude");
const providerInstanceId = ProviderInstanceId.make("claudeAgent");
const providerThreadId = ProviderThreadId.make("rollover-session");
const modelSelection = { instanceId: providerInstanceId, model: "claude-test" };
const at = (second: number) => DateTime.makeUnsafe(Date.UTC(2026, 0, 1, 0, 0, second));

const newCaptain = (id: string) => ({
  captainId: CaptainId.make(id),
  name: "Maria",
  role: "Coordinator",
  instructions: "",
  avatar: { preset: "compass", color: "violet" } as const,
  scopedProjectIds: [],
  reportPolicy: "context" as const,
  modelSelection,
  runtimeMode: "approval-required" as const,
  interactionMode: "default" as const,
});

const layerPersistence = EventSink.layer.pipe(
  Layer.provideMerge(EventStore.layerFromOrchestrationEventStore),
  Layer.provideMerge(ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest))),
  Layer.provideMerge(OrchestrationEventStore.layer),
);

type TestDatabase = Layer.Layer<
  SqlClient.SqlClient,
  Layer.Error<ReturnType<typeof Sqlite.layerFromPath>>
>;

const makeFixture = Effect.fn("CaptainRolloverWorkerTest.makeFixture")(function* (
  observeRunUpdates = false,
  database: TestDatabase = Sqlite.layerMemory,
  withCaptainStore = false,
) {
  const firstSend = yield* Deferred.make<void>();
  const nextSent = yield* Deferred.make<ThreadManagement.ThreadManagementSendInput>();
  const sends: ThreadManagement.ThreadManagementSendInput[] = [];
  let sendsToFail = 0;
  let missingText: string | undefined;
  const testServices = Layer.unwrap(
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      return Layer.mergeAll(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (id) => projections.getThreadShell(id).pipe(Effect.orDie),
          getThreadRecords: (id, fields, filter) =>
            projections.getThreadRecords(id, fields, filter).pipe(Effect.orDie),
          sendToThread: (input) =>
            Effect.gen(function* () {
              if (sendsToFail > 0) {
                sendsToFail--;
                yield* Deferred.succeed(firstSend, undefined);
                return yield* new ThreadManagement.ThreadManagementWorktreeRestoreError({
                  threadId: input.threadId,
                  cause: "temporary workspace error",
                });
              }
              if (input.text === missingText) {
                return yield* new ThreadManagement.ThreadManagementThreadNotFoundError({
                  projectId: input.projectId,
                  threadId: input.threadId,
                });
              }
              sends.push(input);
              yield* Deferred.succeed(nextSent, input);
              return {} as ThreadManagement.ThreadManagementSendResult;
            }),
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({
          launch: ({ threadId, ...input }) =>
            Effect.gen(function* () {
              if (threadId === undefined) return yield* Effect.die("Expected a Captain primary ID");
              yield* sink
                .write({
                  events: [
                    {
                      id: EventId.make(`launch:${threadId}`),
                      type: "thread.created",
                      threadId,
                      occurredAt: at(0),
                      payload: {
                        ...input,
                        id: threadId,
                        providerInstanceId,
                        branch: null,
                        worktreePath: null,
                        activeProviderThreadId: null,
                        lineage: {
                          parentThreadId: null,
                          relationshipToParent: null,
                          rootThreadId: threadId,
                        },
                        forkedFrom: null,
                        createdAt: at(0),
                        updatedAt: at(0),
                        archivedAt: null,
                        settledOverride: null,
                        settledAt: null,
                        lastVisitedAt: null,
                        deletedAt: null,
                      },
                    },
                  ],
                })
                .pipe(Effect.orDie);
              return { threadId } as never;
            }),
        }),
      );
    }),
  );
  const registry = ProviderAdapterRegistry.layerFromAdaptersEffect(
    ProviderAdapter.ProviderAdapterV2.pipe(
      Effect.map((adapter) => [adapter]),
      Effect.provide(
        Layer.mock(ProviderAdapter.ProviderAdapterV2)({
          instanceId: providerInstanceId,
          driver,
          getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
        }),
      ),
    ),
  );
  const replay = ProviderReplayHarness.layerWithRegistry(
    { name: "captain-rollover-steering" },
    registry,
    { runEffectWorker: false, databaseLayer: database, withCaptainStore },
  );
  const persistence: Layer.Layer<
    | EventSink.EventSinkV2
    | ProjectionStore.ProjectionStoreV2
    | Orchestrator.OrchestratorV2
    | ThreadCommandExecutor.ThreadCommandExecutor,
    Error,
    SqlClient.SqlClient
  > = observeRunUpdates
    ? Layer.merge(ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)), replay)
    : Layer.mergeAll(
        layerPersistence,
        ThreadCommandExecutor.layer,
        Layer.mock(Orchestrator.OrchestratorV2)({ resumeCaptainQueue: () => Effect.void }),
      );
  const base = CaptainService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        CaptainStore.layer,
        testServices,
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/unused",
          ensureScratchProject: Effect.succeed({ projectId }),
        }),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          rebindThreadTasks: () => Effect.void,
          invalidateList: Effect.void,
        }),
      ),
    ),
    Layer.provideMerge(persistence),
    Layer.provideMerge(database),
  );
  return {
    base,
    replay,
    sends,
    firstSend,
    nextSent,
    failNext: (count = 1) => {
      sendsToFail = count;
    },
    rejectMissing: (text: string) => {
      missingText = text;
    },
  };
});

const makeRun = (
  threadId: ThreadId,
  ordinal: number,
  status: OrchestrationV2Run["status"],
): OrchestrationV2Run => ({
  id: RunId.make(`run:${threadId}:${ordinal}`),
  threadId,
  ordinal,
  providerInstanceId,
  modelSelection,
  providerThreadId,
  userMessageId: MessageId.make(`message:${threadId}:${ordinal}`),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: at(ordinal),
  startedAt: status === "queued" ? null : at(ordinal),
  completedAt: status === "queued" ? null : at(ordinal),
  checkpointId: null,
  contextHandoffId: null,
});

const message = (run: OrchestrationV2Run, text: string): OrchestrationV2ConversationMessage => ({
  id: run.userMessageId,
  threadId: run.threadId,
  runId: run.id,
  nodeId: null,
  role: "user",
  text,
  attachments: [],
  streaming: false,
  createdBy: "user",
  creationSource: "web",
  createdAt: run.requestedAt,
  updatedAt: run.requestedAt,
});

const itemBase = (threadId: ThreadId, second: number, runId: RunId | null) => ({
  id: TurnItemId.make(`item:${threadId}:${second}`),
  threadId,
  runId,
  nodeId: null,
  providerThreadId,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: second,
  title: null,
  startedAt: at(second),
  completedAt: at(second),
  updatedAt: at(second),
});

const providerThreadEvent = (threadId: ThreadId) =>
  ({
    id: EventId.make("rollover-provider-thread"),
    type: "provider-thread.updated",
    threadId,
    occurredAt: at(0),
    payload: {
      id: providerThreadId,
      appThreadId: threadId,
      driver,
      providerInstanceId,
      providerSessionId: null,
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      lastRunOrdinal: null,
      handoffIds: [],
      forkedFrom: null,
      status: "active",
      firstRunOrdinal: 1,
      createdAt: at(0),
      updatedAt: at(0),
    },
  }) satisfies OrchestrationV2DomainEvent;

it.effect(
  "uses persisted compaction, failures and crew settlement at a Captain's turn boundary",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const captains = yield* CaptainService.CaptainService;
        const store = yield* CaptainStore.CaptainStore;
        const commands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
        const sink = yield* EventSink.EventSinkV2;
        const captain = yield* captains.create(newCaptain("rollover-boundary"));
        const threadId = captain.primaryThreadId;
        const write = (event: OrchestrationV2DomainEvent) => sink.write({ events: [event] });
        const assertPrimary = (id: ThreadId) =>
          store
            .requireCaptain(captain.id)
            .pipe(
              Effect.tap((state) => Effect.sync(() => assert.equal(state.primaryThreadId, id))),
            );
        const usage = (second: number) =>
          write({
            id: EventId.make(`usage:${second}`),
            type: "provider-turn.updated",
            threadId,
            occurredAt: at(second),
            payload: {
              id: ProviderTurnId.make("rollover-usage"),
              providerThreadId,
              nodeId: NodeId.make("rollover-provider-node"),
              runAttemptId: null,
              nativeTurnRef: null,
              ordinal: 1,
              status: "completed",
              startedAt: at(0),
              completedAt: at(second),
              tokenUsage: {
                usedTokens: 95_000,
                maxTokens: 100_000,
                updatedAt: DateTime.formatIso(at(second)),
              },
            },
          });
        const terminal = (run: OrchestrationV2Run) =>
          write({
            id: EventId.make(`end:${run.id}`),
            type: "run.updated",
            threadId,
            occurredAt: run.requestedAt,
            payload: run,
          }).pipe(Effect.andThen(commands.handleCaptainTurnEnd(threadId, run)));
        yield* write(providerThreadEvent(threadId));
        yield* usage(1);
        yield* write({
          id: EventId.make("background-compaction"),
          type: "turn-item.updated",
          threadId,
          occurredAt: at(2),
          payload: {
            ...itemBase(threadId, 2, null),
            type: "compaction",
            driver,
            status: "completed",
          },
        });
        yield* terminal(makeRun(threadId, 3, "completed"));
        yield* assertPrimary(threadId);

        yield* usage(4);
        yield* terminal(makeRun(threadId, 5, "failed"));
        yield* assertPrimary(threadId);

        const limited = makeRun(threadId, 6, "failed");
        yield* sink.write({
          events: [
            {
              id: EventId.make("compact-prompt"),
              type: "message.updated",
              threadId,
              occurredAt: at(6),
              payload: message(limited, "/compact"),
            },
            {
              id: EventId.make("compact-failed"),
              type: "turn-item.updated",
              threadId,
              occurredAt: at(7),
              payload: {
                ...itemBase(threadId, 7, limited.id),
                type: "compaction",
                driver,
                status: "failed",
              },
            },
            {
              id: EventId.make("compact-usage-limit"),
              type: "turn-item.updated",
              threadId,
              occurredAt: at(8),
              payload: {
                ...itemBase(threadId, 8, limited.id),
                type: "error",
                status: "failed",
                failure: {
                  class: "usage_limit",
                  code: "compaction_failed",
                  message: "Context compaction failed.",
                  retryable: null,
                },
              },
            },
          ],
        });
        yield* terminal(limited);
        yield* assertPrimary(threadId);

        const task = (second: number, status: "running" | "completed", delivery?: "delivered") =>
          write({
            id: EventId.make(`crew:${second}`),
            type: "subagent.updated",
            threadId,
            occurredAt: at(second),
            payload: {
              id: NodeId.make("rollover-task"),
              threadId,
              runId: limited.id,
              parentNodeId: NodeId.make("rollover-root"),
              origin: "app_owned",
              createdBy: "agent",
              driver,
              providerInstanceId,
              providerThreadId: null,
              childThreadId: null,
              nativeTaskRef: null,
              prompt: "Check the migration",
              title: null,
              model: null,
              status,
              result: null,
              startedAt: at(9),
              completedAt: status === "completed" ? at(11) : null,
              updatedAt: at(second),
              ...(delivery === undefined
                ? {}
                : { completionDelivery: { state: delivery, observedByRunId: null } }),
            },
          });
        yield* task(9, "running");
        yield* terminal(makeRun(threadId, 10, "completed"));
        yield* assertPrimary(threadId);
        yield* task(11, "completed");
        yield* terminal(makeRun(threadId, 12, "completed"));
        yield* assertPrimary(threadId);
        yield* task(13, "completed", "delivered");
        yield* terminal(makeRun(threadId, 14, "completed"));

        const rolled = yield* store.requireCaptain(captain.id);
        assert.notEqual(rolled.primaryThreadId, threadId);
        assert.deepEqual(rolled.earlierThreadEndReasons, ["threshold"]);
        assert.deepEqual(fixture.sends, []);
      }).pipe(Effect.provide(CaptainRolloverWorker.layer.pipe(Layer.provideMerge(fixture.base))));
    }),
);

it.effect("commits the failed prompt and reordered follow-ups before retrying the resend", () =>
  Effect.gen(function* () {
    const fixture = yield* makeFixture();
    yield* Effect.gen(function* () {
      const captains = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const commands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const sink = yield* EventSink.EventSinkV2;
      const captain = yield* captains.create(newCaptain("rollover-queue"));
      const threadId = captain.primaryThreadId;
      const failed = makeRun(threadId, 1, "failed");
      const queued = [
        { ...makeRun(threadId, 2, "queued"), queuePosition: 2 },
        { ...makeRun(threadId, 3, "queued"), queuePosition: 1 },
        makeRun(threadId, 4, "queued"),
        makeRun(threadId, 5, "queued"),
      ];
      const prompts = [
        message(failed, "Prompt 0"),
        message(queued[0]!, "Prompt 1"),
        message(queued[1]!, "Prompt 2"),
        message(queued[2]!, "/compact preserve the migration details"),
        {
          ...message(queued[3]!, "Compact the current conversation"),
          idleCompaction: "onReturn" as const,
        },
      ];
      for (const [index, run] of [failed, ...queued].entries()) {
        yield* sink.write({
          events: [
            {
              id: EventId.make(`prompt:${index}`),
              type: "message.updated",
              threadId,
              occurredAt: at(index),
              payload: prompts[index]!,
            },
            {
              id: EventId.make(`run:${index}`),
              type: "run.updated",
              threadId,
              occurredAt: at(index),
              payload: run,
            },
          ],
        });
      }
      yield* sink.write({
        events: [
          {
            id: EventId.make("overflow"),
            type: "turn-item.updated",
            threadId,
            occurredAt: at(4),
            payload: {
              ...itemBase(threadId, 4, failed.id),
              type: "error",
              status: "failed",
              failure: {
                class: "provider_error",
                code: "blocking_limit",
                message: "Blocked",
                retryable: null,
              },
            },
          },
        ],
      });
      fixture.failNext();
      fixture.rejectMissing("Prompt 2");
      const reaction = yield* commands
        .handleCaptainTurnEnd(threadId, failed)
        .pipe(Effect.forkScoped);
      yield* Deferred.await(fixture.firstSend);
      const reset = yield* store.requireCaptain(captain.id);
      assert.deepEqual(reset.earlierThreadEndReasons, ["context_overflow"]);
      const pending = yield* store.pendingRolloverResends(reset.primaryThreadId);
      assert.deepEqual(
        pending.map((entry) => entry.text),
        ["Prompt 0", "Prompt 2", "Prompt 1"],
      );
      assert.equal(pending[0]?.commandId, `captain-rollover:${failed.id}`);
      const old = yield* projections.getThreadRecords(threadId, ["runs"]);
      assert.deepEqual(
        old.runs.map((run) => run.status),
        ["failed", "cancelled", "cancelled", "cancelled", "cancelled"],
      );

      yield* TestClock.adjust("100 millis");
      yield* Fiber.join(reaction);
      assert.deepEqual(
        fixture.sends.map((entry) => entry.commandId),
        [pending[0]?.commandId, pending[2]?.commandId],
      );
      assert.deepEqual(yield* store.pendingRolloverResends(undefined), []);
    }).pipe(Effect.provide(CaptainRolloverWorker.layer.pipe(Layer.provideMerge(fixture.base))));
  }),
);

it.effect("recovers a durable resend after the rollover worker's immediate retries fail", () =>
  Effect.gen(function* () {
    const fixture = yield* makeFixture();
    yield* Effect.gen(function* () {
      const captains = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const captain = yield* captains.create(newCaptain("rollover-startup"));
      const run = makeRun(captain.primaryThreadId, 1, "failed");
      const reset = yield* captains.resetConversation(
        {
          captainId: captain.id,
          expectedThreadId: captain.primaryThreadId,
          reason: "context_overflow",
        },
        { run, failedMessage: message(run, "Recover this prompt") },
      );
      const [pending] = yield* store.pendingRolloverResends(reset.primaryThreadId);
      assert.equal(pending?.text, "Recover this prompt");
      assert.deepEqual(fixture.sends, []);

      fixture.failNext(4);
      const recovered = yield* Effect.gen(function* () {
        yield* Deferred.await(fixture.firstSend);
        yield* TestClock.adjust("700 millis");
        assert.deepEqual(fixture.sends, []);
        assert.deepEqual(yield* store.pendingRolloverResends(reset.primaryThreadId), [pending]);
        yield* TestClock.adjust("5 seconds");
        return yield* Deferred.await(fixture.nextSent);
      }).pipe(Effect.provide(CaptainRolloverWorker.layer));
      assert.deepEqual(recovered, pending);
    }).pipe(Effect.provide(fixture.base));
  }),
);

it.effect("withholds rollover resends until handoff recovery completes", () =>
  Effect.gen(function* () {
    const fixture = yield* makeFixture();
    yield* Effect.gen(function* () {
      const captains = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* captains.create(newCaptain("rollover-handoff-gate"));
      const run = makeRun(captain.primaryThreadId, 1, "failed");
      yield* sql`
        CREATE TRIGGER fail_rollover_handoff_insert BEFORE INSERT ON captain_documents
        BEGIN SELECT RAISE(ABORT, 'Cannot write notes yet.'); END
      `;
      const reset = yield* captains.resetConversation(
        {
          captainId: captain.id,
          expectedThreadId: captain.primaryThreadId,
          reason: "context_overflow",
        },
        { run, failedMessage: message(run, "Resume after handoff recovery") },
      );
      const [pending] = yield* store.pendingRolloverResends(reset.primaryThreadId);
      assert.equal(pending?.text, "Resume after handoff recovery");
      const [recovery] = (yield* store.snapshot({ captainId: captain.id })).handoffRecoveries;
      assert.include(recovery, { state: "failed", failureCode: "write_failed" });

      const recovered = yield* Effect.gen(function* () {
        yield* TestClock.adjust("5 seconds");
        assert.deepEqual(fixture.sends, []);
        assert.deepEqual(yield* store.pendingRolloverResends(reset.primaryThreadId), [pending]);
        yield* sql`DROP TRIGGER fail_rollover_handoff_insert`;
        yield* TestClock.adjust("5 seconds");
        return yield* Deferred.await(fixture.nextSent);
      }).pipe(Effect.provide(CaptainRolloverWorker.layer));
      assert.deepEqual(recovered, pending);
      const [resolved] = (yield* store.snapshot({ captainId: captain.id })).handoffRecoveries;
      assert.equal(resolved?.state, "recovered");
      assert.include(
        (yield* store.document(reset, "NOTES.md")).content,
        "## Handoff from the previous conversation",
      );
    }).pipe(Effect.provide(fixture.base));
  }),
);

it.effect("waits for a notes edit instead of polling a handoff that NOTES cannot hold", () =>
  Effect.gen(function* () {
    const fixture = yield* makeFixture();
    yield* Effect.gen(function* () {
      const captains = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const captain = yield* captains.create(newCaptain("rollover-full-notes"));
      const full = yield* captains.updateDocument({
        captainId: captain.id,
        name: "NOTES.md",
        content: "x".repeat(CAPTAIN_DOCUMENT_MAX_LENGTH),
        expectedRevision: 0,
      });
      const run = makeRun(captain.primaryThreadId, 1, "failed");
      const reset = yield* captains.resetConversation(
        {
          captainId: captain.id,
          expectedThreadId: captain.primaryThreadId,
          reason: "context_overflow",
        },
        { run, failedMessage: message(run, "Resume once notes have room") },
      );
      const [pending] = yield* store.pendingRolloverResends(reset.primaryThreadId);
      const before = (yield* store.snapshot({ captainId: captain.id })).handoffRecoveries?.[0];
      assert.include(before, { state: "failed", failureCode: "notes_full" });

      const recovered = yield* Effect.gen(function* () {
        const attempts = store
          .snapshot({ captainId: captain.id })
          .pipe(Effect.map((snapshot) => snapshot.handoffRecoveries?.[0]?.attempts));
        yield* TestClock.adjust("10 seconds");
        const settled = yield* attempts;
        yield* TestClock.adjust("30 seconds");
        assert.equal(yield* attempts, settled);
        assert.deepEqual(fixture.sends, []);
        yield* captains.updateDocument({
          captainId: captain.id,
          name: "NOTES.md",
          content: "Room again.",
          expectedRevision: full.revision,
        });
        return yield* Deferred.await(fixture.nextSent);
      }).pipe(Effect.provide(CaptainRolloverWorker.layer));
      assert.deepEqual(recovered, pending);
    }).pipe(Effect.provide(fixture.base));
  }),
);

it.effect("lets user messages bypass a full-NOTES handoff while autonomous work stays held", () =>
  Effect.gen(function* () {
    const fixture = yield* makeFixture(true, Sqlite.layerMemory, true);
    yield* Effect.gen(function* () {
      const captains = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sink = yield* EventSink.EventSinkV2;
      const captain = yield* captains.create(newCaptain("rollover-user-bypass"));
      yield* captains.updateDocument({
        captainId: captain.id,
        name: "NOTES.md",
        content: "x".repeat(CAPTAIN_DOCUMENT_MAX_LENGTH),
        expectedRevision: 0,
      });
      const reset = yield* captains.resetConversation({
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
        reason: "context_overflow",
      });
      const threadId = reset.primaryThreadId;
      assert.include((yield* store.snapshot({ captainId: captain.id })).handoffRecoveries?.[0], {
        state: "failed",
        failureCode: "notes_full",
      });

      const statusOf = (messageId: MessageId) =>
        projections
          .getThreadRecords(threadId, ["runs"])
          .pipe(
            Effect.map(
              (records) => records.runs.find((run) => run.userMessageId === messageId)?.status,
            ),
          );
      const runOf = (messageId: MessageId) =>
        projections
          .getThreadRecords(threadId, ["runs"])
          .pipe(
            Effect.map((records) => records.runs.find((run) => run.userMessageId === messageId)),
          );
      const autonomous = {
        type: "message.dispatch",
        commandId: CommandId.make("held-autonomous-send"),
        threadId,
        messageId: MessageId.make("held-autonomous-message"),
        text: "Continue autonomous recovery work.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "mcp",
      } as const;
      yield* orchestrator.dispatch(autonomous);
      assert.equal(yield* statusOf(autonomous.messageId), "queued");

      const retry = {
        type: "message.dispatch",
        commandId: CommandId.make("held-retry-send"),
        threadId,
        messageId: MessageId.make("held-retry-message"),
        retryOfRunId: RunId.make("run:held-retry-source"),
        text: "Retry the failed prompt.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      } as const;
      yield* orchestrator.dispatch(retry);
      assert.equal(yield* statusOf(retry.messageId), "queued");

      const user = {
        type: "message.dispatch",
        commandId: CommandId.make("user-bypass-send"),
        threadId,
        messageId: MessageId.make("user-bypass-message"),
        text: "Answer me while the handoff is stuck.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      } as const;
      yield* orchestrator.dispatch(user);
      assert.equal(yield* statusOf(user.messageId), "starting");
      assert.equal(yield* statusOf(autonomous.messageId), "queued");
      assert.equal(yield* statusOf(retry.messageId), "queued");
      const started = yield* runOf(user.messageId);
      assert.isDefined(started);
      const agentSteer = {
        ...autonomous,
        commandId: CommandId.make("held-agent-steer-send"),
        messageId: MessageId.make("held-agent-steer-message"),
        dispatchMode: { type: "steer_active", targetRunId: started!.id },
      } as const;
      yield* orchestrator.dispatch(agentSteer);
      assert.include(yield* runOf(agentSteer.messageId), { status: "queued" });
      assert.isUndefined((yield* runOf(agentSteer.messageId))?.steerWhenReadyRunId);

      const followUp = {
        type: "message.dispatch",
        commandId: CommandId.make("user-bypass-follow-up-send"),
        threadId,
        messageId: MessageId.make("user-bypass-follow-up-message"),
        text: "Continue after the first answer.",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      } as const;
      yield* orchestrator.dispatch(followUp);
      assert.equal(yield* statusOf(followUp.messageId), "queued");
      const followUpRun = yield* runOf(followUp.messageId);
      assert.isDefined(followUpRun);
      const laterFollowUp = {
        ...followUp,
        commandId: CommandId.make("user-bypass-later-follow-up-send"),
        messageId: MessageId.make("user-bypass-later-follow-up-message"),
        creationSource: "mobile",
      } as const;
      yield* orchestrator.dispatch(laterFollowUp);
      yield* sink.write({
        events: [
          {
            id: EventId.make("user-bypass-first-complete"),
            type: "run.updated",
            threadId,
            occurredAt: at(20),
            payload: { ...started!, status: "completed", startedAt: at(19), completedAt: at(20) },
          },
          {
            id: EventId.make("user-bypass-missing-queued-root"),
            type: "run.updated",
            threadId,
            occurredAt: at(20),
            payload: { ...followUpRun!, rootNodeId: null },
          },
        ],
      });
      yield* orchestrator.resumeCaptainQueue(threadId);
      assert.equal(yield* statusOf(followUp.messageId), "failed");
      yield* orchestrator.resumeCaptainQueue(threadId);
      assert.equal(yield* statusOf(laterFollowUp.messageId), "starting");
      assert.equal(yield* statusOf(autonomous.messageId), "queued");
      assert.equal(yield* statusOf(retry.messageId), "queued");
      assert.equal(yield* statusOf(agentSteer.messageId), "queued");
    }).pipe(Effect.provide(fixture.base));
  }),
);

it.effect("queues scheduled work while recovery is unresolved and releases it on abandonment", () =>
  Effect.gen(function* () {
    const fixture = yield* makeFixture(true, Sqlite.layerMemory, true);
    yield* Effect.gen(function* () {
      const captains = yield* CaptainService.CaptainService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* captains.create(newCaptain("rollover-abandon"));
      yield* sql`
        CREATE TRIGGER fail_abandoned_handoff BEFORE INSERT ON captain_documents
        BEGIN SELECT RAISE(ABORT, 'Cannot write notes.'); END
      `;
      const reset = yield* captains.resetConversation({
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
      });
      const threadId = reset.primaryThreadId;
      const send = {
        type: "message.dispatch",
        commandId: CommandId.make("held-scheduled-send"),
        threadId,
        messageId: MessageId.make("held-scheduled-message"),
        scheduledTaskId: ScheduledTaskId.make("held-scheduled-task"),
        text: "Preserve the scheduled task.",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "mcp",
      } as const;
      yield* orchestrator.dispatch(send);
      yield* orchestrator.resumeCaptainQueue(threadId);
      const [run] = (yield* projections.getThreadRecords(threadId, ["runs"])).runs;
      assert.equal(run?.status, "queued");
      const afterSequence = yield* sink.latestSequence({ threadId });
      const resolution = {
        captainId: captain.id,
        primaryThreadId: threadId,
        action: "abandon",
      } as const;
      const snapshots = yield* captains.subscribe({}).pipe(
        Stream.tap((snapshot) =>
          snapshot.handoffRecoveries?.[0]?.state === "failed"
            ? captains.resolveHandoff(resolution)
            : Effect.void,
        ),
        Stream.takeUntil((snapshot) => snapshot.handoffRecoveries?.[0]?.state === "abandoned"),
        Stream.runCollect,
      );
      assert.include(snapshots.at(-1)?.handoffRecoveries?.[0], {
        state: "abandoned",
        previousThreadId: captain.primaryThreadId,
        primaryThreadId: threadId,
      });
      assert.equal(
        (yield* captains.resolveHandoff({ ...resolution, action: "retry" })).state,
        "abandoned",
      );
      yield* sink.stream({ threadId, afterSequence, eventType: "run.updated" }).pipe(
        Stream.filter(
          ({ event }) => event.type === "run.updated" && event.payload.status === "starting",
        ),
        Stream.take(1),
        Stream.runDrain,
      );
      assert.isTrue((yield* orchestrator.dispatch(send)).replayed);
      const resumed = yield* projections.getThreadRecords(threadId, ["runs", "messages"]);
      assert.deepEqual(
        resumed.runs.map(({ id, status }) => [id, status]),
        [[run?.id, "starting"]],
      );
      assert.deepEqual(
        resumed.messages.map(({ id }) => id),
        [send.messageId],
      );
    }).pipe(Effect.provide(CaptainRolloverWorker.layer.pipe(Layer.provideMerge(fixture.base))));
  }),
);

it.effect("removes pending resends for all conversations when deleting a Captain", () =>
  Effect.gen(function* () {
    const fixture = yield* makeFixture();
    yield* Effect.gen(function* () {
      const captains = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const persistResend = (
        captain: { id: CaptainId; primaryThreadId: ThreadId },
        text: string,
      ) => {
        const run = makeRun(captain.primaryThreadId, 1, "failed");
        return captains.resetConversation(
          {
            captainId: captain.id,
            expectedThreadId: captain.primaryThreadId,
            reason: "context_overflow",
          },
          { run, failedMessage: message(run, text) },
        );
      };
      const removed = yield* captains.create(newCaptain("remove-resends"));
      const first = yield* persistResend(removed, "From the earlier conversation");
      yield* persistResend(first, "From the current conversation");
      const other = yield* captains.create(newCaptain("keep-resends"));
      yield* persistResend(other, "From the other Captain");
      assert.lengthOf(yield* store.pendingRolloverResends(undefined), 3);

      yield* captains.delete({ captainId: removed.id });
      const pending = yield* store.pendingRolloverResends(undefined);
      assert.deepEqual(
        pending.map((row) => row.text),
        ["From the other Captain"],
      );
    }).pipe(Effect.provide(fixture.base));
  }),
);

it.effect("moves an unread steer with queued follow-ups when the active turn overflows", () =>
  Effect.gen(function* () {
    const fixture = yield* makeFixture(true);
    yield* Effect.gen(function* () {
      const captains = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sink = yield* EventSink.EventSinkV2;
      const captain = yield* captains.create(newCaptain("rollover-steer"));
      const threadId = captain.primaryThreadId;
      const failed = makeRun(threadId, 1, "failed");
      const queued = makeRun(threadId, 2, "queued");
      const steer = { ...message(failed, "Unread steer"), id: MessageId.make("unread-steer") };
      const runEvent = (run: OrchestrationV2Run, second: number) =>
        ({
          id: EventId.make(`run:${run.id}:${second}`),
          type: "run.updated",
          threadId,
          occurredAt: at(second),
          payload: run,
        }) satisfies OrchestrationV2DomainEvent;
      const messageEvent = (prompt: OrchestrationV2ConversationMessage, second: number) =>
        ({
          id: EventId.make(`message:${prompt.id}`),
          type: "message.updated",
          threadId,
          occurredAt: at(second),
          payload: prompt,
        }) satisfies OrchestrationV2DomainEvent;
      yield* sink.write({
        events: [
          providerThreadEvent(threadId),
          runEvent({ ...failed, status: "running", completedAt: null }, 1),
          messageEvent(message(failed, "Overflowed prompt"), 1),
          runEvent(queued, 2),
          messageEvent(message(queued, "Queued follow-up"), 2),
          messageEvent(steer, 3),
          {
            id: EventId.make("steer-pending"),
            type: "turn-item.updated",
            threadId,
            occurredAt: at(3),
            payload: {
              ...itemBase(threadId, 3, failed.id),
              type: "user_message",
              status: "pending",
              messageId: steer.id,
              inputIntent: "steer",
              text: steer.text,
              attachments: [],
              createdBy: steer.createdBy,
              creationSource: steer.creationSource,
              startedAt: null,
              completedAt: null,
            },
          },
          {
            id: EventId.make("steer-overflow"),
            type: "turn-item.updated",
            threadId,
            occurredAt: at(4),
            payload: {
              ...itemBase(threadId, 4, failed.id),
              type: "error",
              status: "failed",
              failure: {
                class: "provider_error",
                code: "blocking_limit",
                message: "Blocked",
                retryable: null,
              },
            },
          },
        ],
      });
      fixture.failNext();
      yield* sink.write({ events: [runEvent(failed, 4)] });
      yield* Deferred.await(fixture.firstSend);

      const reset = yield* store.requireCaptain(captain.id);
      const pending = yield* store.pendingRolloverResends(reset.primaryThreadId);
      assert.deepEqual(
        pending.map((entry) => entry.text),
        ["Overflowed prompt", "Queued follow-up", "Unread steer"],
      );
      const old = yield* projections.getThreadRecords(threadId, ["runs"]);
      assert.deepEqual(
        old.runs.map((run) => run.status),
        ["failed", "cancelled", "cancelled"],
      );
    }).pipe(Effect.provide(CaptainRolloverWorker.layer.pipe(Layer.provideMerge(fixture.base))));
  }),
);

const makeRoutingLayer = Effect.fn("CaptainRolloverWorkerTest.routingLayer")(function* (
  database: TestDatabase,
) {
  const fixture = yield* makeFixture(true, database);
  const dependencies = Layer.mergeAll(
    fixture.base,
    ServerSettings.layerTest(),
    Layer.mock(ProviderRegistry.ProviderRegistry)({}),
    Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
    Layer.mock(GitVcsDriver.GitVcsDriver)({}),
    Layer.mock(SecretRequests.SecretRequests)({}),
    Layer.mock(RemoteDelegation.RemoteDelegation)({}),
    layerNoTaskFolders,
    NodeCrypto.layer,
  );
  const threads = ThreadManagement.layer.pipe(
    Layer.provide(
      Layer.mergeAll(fixture.replay, ServerSettings.layerTest(), CommandReceiptStore.layer).pipe(
        Layer.provide(database),
      ),
    ),
  );
  return OrchestratorMcp.layer.pipe(Layer.provide(threads), Layer.provideMerge(dependencies));
});

it.effect(
  "routes to the current Duet after rollover and shows each result only on an accepted user turn",
  () =>
    Effect.gen(function* () {
      const mcp = yield* makeRoutingLayer(Sqlite.layerMemory);
      yield* Effect.gen(function* () {
        const captains = yield* CaptainService.CaptainService;
        const store = yield* CaptainStore.CaptainStore;
        const service = yield* OrchestratorMcp.OrchestratorMcpService;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const sink = yield* EventSink.EventSinkV2;
        const sql = yield* SqlClient.SqlClient;
        const source = yield* captains.create(
          {
            ...newCaptain("chorus"),
            name: "Chorus",
            kind: "chorus",
            reportPolicy: "react",
          },
          true,
        );
        const listLocalRoutes = sql<{
          readonly messageId: MessageId;
          readonly runId: RunId;
          readonly threadId: ThreadId;
          readonly result: string | null;
        }>`
          SELECT message_id AS messageId, run_id AS runId, thread_id AS threadId, result
          FROM chorus_routes WHERE source_captain_id = ${source.id}
          ORDER BY sent_at, message_id
        `;
        const duet = yield* captains.create(newCaptain("routed-duet"));
        const destination = yield* captains.resetConversation({
          captainId: duet.id,
          expectedThreadId: duet.primaryThreadId,
        });
        assert.notEqual(destination.primaryThreadId, duet.primaryThreadId);

        const callerRun = {
          ...makeRun(source.primaryThreadId, 1, "running"),
          soloLoadBalancingWeights: { studio: 25, ubuntu: 100 },
        };
        yield* sink.write({
          events: [
            {
              id: EventId.make("chorus:active-run"),
              type: "run.updated",
              threadId: source.primaryThreadId,
              occurredAt: callerRun.requestedAt,
              payload: callerRun,
            },
          ],
        });
        const scope: McpInvocationContext.McpThreadInvocationScope = {
          environmentId: EnvironmentId.make("local"),
          requestNamespace: "chorus-test",
          thread: {
            threadId: source.primaryThreadId,
            providerSessionId: "chorus-test",
            providerInstanceId,
          },
          client: undefined,
          issuedAt: 0,
          capabilities: new Set(["orchestration"]),
          captain: true,
          chorus: true,
        };
        const request = {
          duetId: duet.id,
          message: "Fix the checkout test",
          clientRequestId: "route",
        };
        const errorCode = (effect: ReturnType<typeof service.sendToDuet>) =>
          effect.pipe(
            Effect.flip,
            Effect.map((error) => error.code),
          );
        assert.equal(
          yield* errorCode(
            service.sendToDuet(
              {
                ...scope,
                thread: { ...scope.thread, threadId: destination.primaryThreadId },
              },
              request,
            ),
          ),
          "capability_denied",
        );
        assert.equal(
          yield* errorCode(
            service.sendToDuet(
              {
                ...scope,
                thread: { ...scope.thread, subagent: true },
              },
              request,
            ),
          ),
          "capability_denied",
        );
        assert.equal(
          yield* errorCode(service.sendToDuet({ ...scope, thread: undefined }, request)),
          "thread_credential_required",
        );
        assert.equal(
          yield* errorCode(
            service.sendToDuet(
              {
                ...scope,
                thread: { ...scope.thread, providerInstanceId: ProviderInstanceId.make("stale") },
              },
              request,
            ),
          ),
          "parent_not_active",
        );
        assert.equal(
          yield* errorCode(
            service.sendToDuet(scope, { ...request, duetId: CaptainId.make("missing") }),
          ),
          "invalid_request",
        );
        assert.equal(
          yield* errorCode(service.sendToDuet(scope, { ...request, duetId: source.id })),
          "invalid_request",
        );
        assert.equal(
          yield* errorCode(
            service.sendToDuet(scope, {
              ...request,
              environmentId: EnvironmentId.make("linked"),
            }),
          ),
          "invalid_request",
        );
        const archived = yield* captains.create(newCaptain("archived-duet"));
        yield* captains.archive({ captainId: archived.id });
        assert.equal(
          yield* errorCode(service.sendToDuet(scope, { ...request, duetId: archived.id })),
          "invalid_request",
        );
        assert.deepEqual(yield* listLocalRoutes, []);

        const sent = yield* service.sendToDuet(scope, request);
        assert.equal(sent.threadId, destination.primaryThreadId);
        const [route] = yield* listLocalRoutes;
        assert.include(route, {
          runId: sent.runId,
          messageId: sent.messageId,
          threadId: sent.threadId,
          result: null,
        });
        const received = yield* projections.getThreadRecords(sent.threadId, ["runs", "messages"]);
        assert.deepEqual(
          received.runs.find((run) => run.id === sent.runId)?.soloLoadBalancingWeights,
          callerRun.soloLoadBalancingWeights,
        );
        const routedMessage = received.messages.find(({ id }) => id === sent.messageId)!;
        assert.equal(routedMessage.senderThreadId, source.primaryThreadId);
        assert.deepEqual(
          (yield* projections.getThreadRecords(duet.primaryThreadId, ["runs"])).runs,
          [],
        );

        const readContext = yield* makeReadCaptainTurnContext;
        const delivery = { providerThreadId: "chorus-test", usedTokens: null };
        const senderThread = yield* projections.getThread(source.primaryThreadId);
        const userTurn = { createdBy: "user" } as const;
        assert.include(
          (yield* readContext(received.thread, delivery, routedMessage)).text,
          "routed by Chorus",
        );
        assert.notInclude(
          (yield* readContext(received.thread, delivery, userTurn)).text,
          "routed by Chorus",
        );

        const completedRun = {
          ...received.runs.find(({ id }) => id === sent.runId)!,
          status: "completed" as const,
          completedAt: at(3),
        };
        const answer = "The checkout test now passes.\n\nImplementation details.";
        yield* sink.write({
          events: [
            {
              id: EventId.make("routed:assistant-answer"),
              type: "message.updated",
              threadId: sent.threadId,
              occurredAt: at(2),
              payload: {
                ...message(completedRun, answer),
                id: MessageId.make("routed:assistant-answer"),
                role: "assistant",
                createdBy: "agent",
                creationSource: "provider",
                createdAt: at(2),
              },
            },
            {
              id: EventId.make("routed:completed"),
              type: "run.updated",
              threadId: sent.threadId,
              occurredAt: at(3),
              payload: completedRun,
            },
          ],
        });
        assert.deepEqual(
          (yield* projections.getThreadRecords(source.primaryThreadId, ["runs"])).runs.map(
            ({ id }) => id,
          ),
          [callerRun.id],
        );
        const scheduled = yield* readContext(senderThread, delivery, { createdBy: "agent" });
        assert.notInclude(scheduled.text, "Routed since your last turn");
        yield* scheduled.delivered;

        assert.notInclude(
          (yield* readContext(senderThread, delivery, userTurn)).text,
          "Routed since your last turn",
        );
        yield* store.settleChorusRouteRun(sent.threadId, sent.runId);
        const nextTurn = yield* readContext(senderThread, delivery, userTurn);
        assert.include(nextTurn.text, "Routed since your last turn");
        assert.include(nextTurn.text, "The checkout test now passes.");
        assert.notInclude(nextTurn.text, "Implementation details.");
        assert.equal((yield* listLocalRoutes)[0]?.result, null);
        assert.include(
          (yield* readContext(senderThread, delivery, userTurn)).text,
          "The checkout test now passes.",
        );
        yield* nextTurn.delivered;

        assert.equal((yield* service.sendToDuet(scope, request)).runId, sent.runId);
        assert.deepEqual(yield* listLocalRoutes, []);
        assert.notInclude(
          (yield* readContext(senderThread, delivery, userTurn)).text,
          "Routed since your last turn",
        );

        const running = makeRun(sent.threadId, 10, "running");
        const updateRun = (run: OrchestrationV2Run) =>
          sink.write({
            events: [
              {
                id: EventId.make(`routed-rollover:${run.status}`),
                type: "run.updated",
                threadId: sent.threadId,
                occurredAt: at(10),
                payload: run,
              },
            ],
          });
        yield* updateRun(running);
        const queued = yield* service.sendToDuet(scope, {
          ...request,
          mode: "queue",
          clientRequestId: "pending-route",
        });
        assert.equal(queued.status, "queued");
        const settled = { ...running, status: "completed" as const, completedAt: at(11) };
        yield* updateRun(settled);
        const nextAttempt = yield* projections.getThreadRecords(sent.threadId, [
          "runs",
          "messages",
        ]);
        const failedRun = {
          ...nextAttempt.runs.find(({ id }) => id === queued.runId)!,
          status: "failed" as const,
          completedAt: at(12),
        };
        const failedMessage = nextAttempt.messages.find(({ id }) => id === queued.messageId)!;
        yield* updateRun(failedRun);
        const rolled = yield* captains.resetConversation(
          { captainId: destination.id, expectedThreadId: sent.threadId },
          { run: failedRun, failedMessage },
        );
        const [moved] = yield* listLocalRoutes;
        assert.isDefined(moved);
        assert.equal(moved.threadId, rolled.primaryThreadId);
        assert.equal(moved.messageId, `captain-rollover:${queued.runId}`);
        assert.notInclude(
          (yield* readContext(senderThread, delivery, userTurn)).text,
          "Routed since your last turn",
        );
        const replayed = yield* service.sendToDuet(scope, {
          ...request,
          mode: "queue",
          clientRequestId: "pending-route",
        });
        assert.equal(replayed.messageId, queued.messageId);
        assert.equal(replayed.runId, queued.runId);
        assert.equal(replayed.threadId, queued.threadId);
        assert.deepEqual(yield* listLocalRoutes, [moved]);
        const linkedSender = {
          environmentId: EnvironmentId.make("chorus-host"),
          threadId: ThreadId.make("captain:fleet:3"),
          title: "Fleet Chorus",
        };
        const linkedScope = {
          ...scope,
          thread: undefined,
          captain: false,
          chorus: false,
          requestNamespace: "peer-session",
          client: {
            sessionId: "peer-session",
            label: "Chorus host",
            access: "full-access",
            linked: true,
            senderCaptainKind: "chorus",
            senderThread: linkedSender,
          },
        } as const;
        const remoteRequest = {
          ...request,
          clientRequestId: "linked-route",
          soloLoadBalancingWeights: { studio: 0 },
          mode: "queue" as const,
        };
        assert.equal(
          yield* errorCode(
            service.sendToDuet(
              {
                ...linkedScope,
                client: { ...linkedScope.client, access: "read-only" },
              },
              remoteRequest,
            ),
          ),
          "capability_denied",
        );
        assert.equal(
          yield* errorCode(
            service.sendToDuet(
              {
                ...linkedScope,
                client: {
                  ...linkedScope.client,
                  narrowedTo: { runtimeMode: "approval-required", interactionMode: "plan" },
                },
              },
              remoteRequest,
            ),
          ),
          "interaction_mode_escalation_denied",
        );
        assert.equal(
          yield* errorCode(
            service.sendToDuet(
              {
                ...linkedScope,
                client: { ...linkedScope.client, access: "auto" },
              },
              remoteRequest,
            ),
          ),
          "capability_denied",
        );
        const remote = yield* service.sendToDuet(linkedScope, remoteRequest);
        assert.equal(remote.threadId, rolled.primaryThreadId);
        assert.deepEqual(remote.linkedSender, { ...linkedSender, captainKind: "chorus" });
        const remoteThread = yield* projections.getThreadRecords(remote.threadId, [
          "messages",
          "runs",
        ]);
        const remoteMessage = remoteThread.messages.find(({ id }) => id === remote.messageId)!;
        assert.deepEqual(remoteMessage.linkedSender, remote.linkedSender);
        assert.include(
          (yield* readContext(remoteThread.thread, delivery, remoteMessage)).text,
          "routed by Chorus Fleet Chorus",
        );
        const remoteRun = remoteThread.runs.find(({ id }) => id === remote.runId)!;
        assert.deepEqual(
          remoteRun.soloLoadBalancingWeights,
          remoteRequest.soloLoadBalancingWeights,
        );
        const failedRemote = { ...remoteRun, status: "failed" as const, completedAt: at(13) };
        yield* sink.write({
          events: [
            {
              id: EventId.make("linked-route:failed"),
              type: "run.updated",
              threadId: remote.threadId,
              occurredAt: at(13),
              payload: failedRemote,
            },
          ],
        });
        const rolledAgain = yield* captains.resetConversation(
          { captainId: destination.id, expectedThreadId: remote.threadId },
          { run: failedRemote, failedMessage: remoteMessage },
        );
        const remoteReplay = yield* service.sendToDuet(linkedScope, remoteRequest);
        assert.equal(remoteReplay.threadId, remote.threadId);
        assert.equal(remoteReplay.messageId, remote.messageId);
        assert.equal(remoteReplay.runId, remote.runId);
        if (rolledAgain.primaryThreadId === remote.threadId) {
          assert.fail("The linked Duet should have rolled over.");
        }
        assert.equal(
          yield* store.readIncomingChorusRoute({
            senderSessionId: "different-peer",
            messageId: remote.messageId,
          }),
          null,
        );
        assert.equal(
          (yield* store.readIncomingChorusRoute({
            senderSessionId: linkedScope.client.sessionId,
            messageId: remote.messageId,
          }))?.threadId,
          rolledAgain.primaryThreadId,
        );
        const routes = [EnvironmentId.make("same-id-a"), EnvironmentId.make("same-id-b")].map(
          (environmentId) => ({
            ...remote,
            environmentId,
            status: "queued" as const,
            duetName: "Remote Duet",
          }),
        );
        // Seed rows from before remote sends switched to durable delivery intents.
        const sentAt = DateTime.formatIso(yield* DateTime.now);
        yield* Effect.forEach(
          routes,
          (route) =>
            sql`INSERT INTO chorus_remote_routes ${sql.insert({
              environment_id: route.environmentId,
              message_id: route.messageId,
              source_captain_id: source.id,
              thread_id: route.threadId,
              duet_name: route.duetName,
              run_id: route.runId,
              status: route.status,
              last_seen_status: route.status,
              sent_at: sentAt,
            })}`,
        );
        yield* Effect.forEach(routes, (route) => store.updateRemoteChorusRoute(route, null));
        const offline = (yield* store.listChorusRouteUpdates(source.id, 6)).filter(
          (route) => route.remote === 1,
        );
        assert.sameMembers(
          offline.map(({ environmentId }) => environmentId),
          routes.map(({ environmentId }) => environmentId),
        );
        assert.isTrue(
          offline.every(({ status, terminal }) => status === "unknown" && terminal === 0),
        );
        const reachable = routes[0]!;
        yield* store.updateRemoteChorusRoute(reachable, {
          messageId: reachable.messageId,
          threadId: rolledAgain.primaryThreadId,
          runId: RunId.make("run:remote-after-rollover"),
          status: "completed",
          terminal: true,
          result: "Remote checkout test passes.",
        });
        const remoteUpdate = yield* readContext(senderThread, delivery, userTurn);
        assert.include(remoteUpdate.text, "Remote checkout test passes.");
        assert.include(remoteUpdate.text, 'environmentId: "same-id-a"');
        assert.include(remoteUpdate.text, 'environmentId: "same-id-b"');
        yield* remoteUpdate.delivered;
        assert.notInclude(
          (yield* readContext(senderThread, delivery, userTurn)).text,
          "Remote checkout test passes.",
        );
        assert.deepEqual(yield* store.pendingRemoteChorusRoutes(6), [
          {
            environmentId: routes[1]!.environmentId,
            messageId: remote.messageId,
          },
        ]);
      }).pipe(Effect.provide(mcp));
    }),
);

it.effect(
  "recovers one remote Chorus assignment after both databases reopen and the link is replaced",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "chorus-delivery-" });
      const database = (name: string) =>
        Sqlite.layerFromPath(path.join(directory, name)).pipe(Layer.provide(NodeServices.layer));
      const senderSql = database("sender.sqlite");
      const destinationSql = database("destination.sqlite");
      const sender = yield* makeRoutingLayer(senderSql);
      const destination = yield* makeRoutingLayer(destinationSql);
      const source = yield* CaptainService.CaptainService.pipe(
        Effect.flatMap((captains) =>
          captains.create(
            {
              ...newCaptain("durable-chorus"),
              kind: "chorus",
              reportPolicy: "react",
            },
            true,
          ),
        ),
        Effect.provide(sender),
      );
      const duet = yield* CaptainService.CaptainService.pipe(
        Effect.flatMap((captains) => captains.create(newCaptain("durable-duet"))),
        Effect.provide(destination, { local: true }),
      );
      const sourceEnvironmentId = EnvironmentId.make("chorus-home");
      const environmentId = EnvironmentId.make("duet-home");
      const scope = {
        environmentId: sourceEnvironmentId,
        thread: {
          threadId: source.primaryThreadId,
          providerSessionId: "sender",
          providerInstanceId,
        },
        requestNamespace: "sender-session",
        capabilities: new Set(["orchestration"] as const),
        client: undefined,
        issuedAt: 0,
        captain: true,
        chorus: true,
      } satisfies McpInvocationContext.McpInvocationScope;
      const remoteScope = (threadId: ThreadId, sessionId: string) =>
        ({
          ...scope,
          environmentId,
          thread: undefined,
          requestNamespace: sessionId,
          captain: false,
          chorus: false,
          client: {
            sessionId,
            label: "Chorus home",
            access: "full-access",
            linked: true,
            senderCaptainKind: "chorus",
            senderThread: { environmentId: sourceEnvironmentId, threadId, title: "Chorus" },
          },
        }) as const;
      const request = {
        message: "One logical assignment",
        mode: "queue",
        duetId: duet.id,
      } as const;
      const committed = yield* Deferred.make<{
        readonly requestId: string;
        readonly receipt: OrchestratorMcp.OrchestratorMcpDuetSendResult;
      }>();
      let linkSession: string | null = null;
      let lostAck = true;
      let deliveryCalls = 0;
      const forwarding = Layer.mock(PeerForwarding.PeerForwarding)({
        call: (caller, tool, _environment, params) =>
          Effect.gen(function* () {
            deliveryCalls++;
            const input = yield* decodeRouteDelivery(params);
            const receipt = yield* RemoteChorusRoutes.receive(
              remoteScope(
                caller.thread?.threadId ?? source.primaryThreadId,
                linkSession ?? "original-link",
              ),
              input,
            ).pipe(Effect.provide(destination, { local: true }));
            if (!lostAck) return receipt as Tool.Success<typeof tool>;
            if (!("messageId" in receipt)) return yield* Effect.die("Expected receiver acceptance");
            yield* Deferred.succeed(committed, { requestId: input.requestId, receipt });
            return yield* Effect.never;
          }).pipe(Effect.orDie),
      });
      const { requestId, receipt } = yield* Effect.gen(function* () {
        const store = yield* CaptainStore.CaptainStore;
        const send = yield* RemoteChorusRoutes.send(scope, source, environmentId, request).pipe(
          Effect.forkScoped,
        );
        const accepted = yield* Effect.raceFirst(
          Deferred.await(committed),
          Fiber.join(send).pipe(Effect.andThen(Effect.die("Delivery finished before acceptance"))),
        );
        const beforeAck = yield* store.readChorusDeliveryIntent(accepted.requestId);
        assert.equal(beforeAck.attempts, 1);
        assert.isNull(beforeAck.messageId);
        // The source's pre-acceptance receipt key must match the destination's message.
        const sql = yield* SqlClient.SqlClient;
        const [expected] = yield* sql<{ readonly id: string }>`
          SELECT expected_message_id AS id FROM chorus_delivery_intents
          WHERE request_id = ${accepted.requestId}
        `;
        assert.isTrue("messageId" in accepted.receipt);
        if ("messageId" in accepted.receipt) assert.equal(expected?.id, accepted.receipt.messageId);
        const concurrent = yield* RemoteChorusRoutes.send(scope, source, environmentId, request);
        assert.include(concurrent, {
          requestId: accepted.requestId,
          deliveryState: "confirmation_pending",
        });
        assert.equal(deliveryCalls, 1);
        yield* Fiber.interrupt(send);
        lostAck = false;
        return accepted;
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(sender, forwarding)));

      const restoredScope = { ...scope, environmentId: EnvironmentId.make("restored-chorus") };
      yield* Effect.gen(function* () {
        for (const retry of [
          { ...request, requestId },
          { ...request, clientRequestId: "new-key-after-restore" },
          request,
        ]) {
          const failure = yield* Effect.flip(
            RemoteChorusRoutes.send(restoredScope, source, environmentId, retry),
          );
          assert.equal(failure.code, "invalid_request");
        }
        assert.equal(deliveryCalls, 1);
      }).pipe(Effect.provide(Layer.mergeAll(sender, forwarding), { local: true }));

      const peer = Layer.mock(PeerMcpClient.PeerMcpClient)({
        call: (input) =>
          Effect.gen(function* () {
            if (linkSession === null) {
              return yield* new OrchestratorMcpFailure({
                code: "capability_denied",
                message: "The linked environment no longer accepts this link.",
              });
            }
            assert.equal(input.tool, "chorus_route_receipt_batch");
            const {
              routes: [request],
            } = yield* decodeReceiptBatch(input.arguments).pipe(Effect.orDie);
            const forwarded = input.sender;
            assert.isDefined(request);
            assert.isDefined(forwarded);
            const route = yield* Effect.gen(function* () {
              const store = yield* CaptainStore.CaptainStore;
              const crypto = yield* Digest.Digest;
              return yield* store.readIncomingChorusRoute({
                deliveryKey: yield* incomingRouteKey(crypto, forwarded!, request![0]),
              });
            }).pipe(Effect.provide(destination, { local: true }), Effect.orDie);
            return yield* decodeReceiptBatchResult({
              routes: [route === null ? false : packRouteReceipt(route)],
            }).pipe(Effect.orDie);
          }),
      });
      const links = Layer.mock(PeerLinks.PeerLinks)({
        disabled: undefined,
        names: () => Effect.succeed([]),
      });
      const reopened = Layer.mergeAll(sender, forwarding, peer, links);
      const rolledSource = yield* Effect.gen(function* () {
        const captains = yield* CaptainService.CaptainService;
        const store = yield* CaptainStore.CaptainStore;
        yield* RemoteChorusRoutes.refresh();
        const stillPending = yield* store.readChorusDeliveryIntent(requestId);
        assert.isNull(stillPending.messageId);
        assert.equal(stillPending.statusUnavailable, 1);
        const [update] = yield* store.listChorusRouteUpdates(source.id, 6);
        yield* store.markChorusRoutesDelivered([
          { requestId, revision: update!.revision!, threadId: source.primaryThreadId },
        ]);
        const rolled = yield* captains.resetConversation({
          captainId: source.id,
          expectedThreadId: source.primaryThreadId,
        });
        const readContext = yield* makeReadCaptainTurnContext;
        const thread = yield* (yield* ProjectionStore.ProjectionStoreV2).getThread(
          rolled.primaryThreadId,
        );
        const delivery = { providerThreadId: "rolled-chorus", usedTokens: null };
        const background = yield* readContext(thread, delivery, { createdBy: "agent" });
        assert.notInclude(background.text, requestId);
        yield* background.delivered;
        const userTurn = yield* readContext(thread, delivery, { createdBy: "user" });
        assert.include(userTurn.text, `duet_route_status(requestId: "${requestId}")`);
        yield* userTurn.delivered;
        assert.notInclude(
          (yield* readContext(thread, delivery, { createdBy: "user" })).text,
          requestId,
        );
        return rolled;
      }).pipe(Effect.provide(reopened, { local: true }));

      linkSession = "replacement-link";
      yield* TestClock.adjust("16 minutes");
      yield* Effect.gen(function* () {
        const store = yield* CaptainStore.CaptainStore;
        const retry = yield* RemoteChorusRoutes.send(
          {
            ...scope,
            thread: { ...scope.thread, threadId: rolledSource.primaryThreadId },
          },
          rolledSource,
          environmentId,
          { ...request, requestId },
        );
        assert.include(retry, { requestId, messageId: receipt.messageId, runId: receipt.runId });
        assert.equal(deliveryCalls, 2);
        const recovered = yield* store.readChorusDeliveryIntent(requestId);
        assert.equal(recovered.messageId, receipt.messageId);
        assert.equal(recovered.status, receipt.status);
        assert.isNotNull(recovered.lastConfirmedAt);
        const { routes } = yield* RemoteChorusRoutes.status(
          restoredScope,
          rolledSource.id,
          requestId,
          yield* PeerForwarding.PeerForwarding,
        );
        assert.include(routes[0], {
          requestId,
          messageId: receipt.messageId,
          runId: receipt.runId,
        });
        assert.equal(deliveryCalls, 2);
      }).pipe(Effect.provide(reopened, { local: true }));

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcp.OrchestratorMcpService;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const store = yield* CaptainStore.CaptainStore;
        const sql = yield* SqlClient.SqlClient;
        const replacement = remoteScope(rolledSource.primaryThreadId, linkSession!);
        const acceptedRun = (yield* projections.getThreadRecords(receipt.threadId, [
          "runs",
        ])).runs.find(({ id }) => id === receipt.runId)!;
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("durable-route:completed"),
              type: "run.updated",
              threadId: receipt.threadId,
              occurredAt: at(15),
              payload: { ...acceptedRun, status: "completed", completedAt: at(15) },
            },
          ],
        });
        yield* store.settleChorusRouteRun(receipt.threadId, receipt.runId);
        const rolledDuet = yield* (yield* CaptainService.CaptainService).resetConversation({
          captainId: duet.id,
          expectedThreadId: receipt.threadId,
        });
        assert.notEqual(rolledDuet.primaryThreadId, receipt.threadId);
        const replay = yield* service.sendToDuet(replacement, {
          ...request,
          remoteRequestId: requestId,
        });
        assert.equal(replay.messageId, receipt.messageId);
        assert.equal(replay.runId, receipt.runId);
        const recoveryAfterError = yield* RemoteChorusRoutes.receive(replacement, {
          ...request,
          requestId,
        }).pipe(
          Effect.provideService(OrchestratorMcp.OrchestratorMcpService, {
            ...service,
            sendToDuet: (...args) =>
              service.sendToDuet(...args).pipe(
                Effect.andThen(
                  Effect.fail(
                    new OrchestratorMcpFailure({
                      code: "thread_not_found",
                      message: "Thread projection disappeared after dispatch.",
                    }),
                  ),
                ),
              ),
          }),
        );
        assert.deepEqual(recoveryAfterError, { confirmationPending: true });
        const receipts = yield* sql<{ readonly commandId: string }>`
        SELECT command_id AS commandId FROM orchestration_command_receipts
        WHERE command_id LIKE 'command:mcp:chorus-delivery:duet-send:%' AND status = 'accepted'
      `;
        assert.lengthOf(receipts, 1);
        const executions = yield* sql`
        SELECT effect_id FROM orchestration_v2_effect_outbox
        WHERE command_id = ${receipts[0]!.commandId}
      `;
        assert.lengthOf(executions, 1);
        assert.isNull(
          yield* store.readIncomingChorusRoute({
            deliveryKey: yield* incomingRouteKey(
              yield* Digest.Digest,
              {
                ...replacement.client.senderThread,
                environmentId: EnvironmentId.make("other-source"),
              },
              requestId,
            ),
          }),
        );
      }).pipe(Effect.provide(destination, { local: true }));

      yield* Effect.gen(function* () {
        const store = yield* CaptainStore.CaptainStore;
        linkSession = null;
        yield* RemoteChorusRoutes.refresh();
        const offline = yield* store.readChorusDeliveryIntent(requestId);
        assert.equal(offline.status, receipt.status);
        assert.equal(offline.statusUnavailable, 1);
        linkSession = "replacement-link";
        yield* RemoteChorusRoutes.refresh();
        const rolledScope = {
          ...scope,
          requestNamespace: "new-sender-session",
          thread: { ...scope.thread, threadId: rolledSource.primaryThreadId },
        };
        const repeated = yield* RemoteChorusRoutes.send(rolledScope, rolledSource, environmentId, {
          ...request,
          requestId,
        });
        assert.include(repeated, {
          requestId,
          deliveryState: "terminal",
          status: "completed",
          messageId: receipt.messageId,
        });
        const updates = yield* store.listChorusRouteUpdates(source.id, 6);
        const terminal = updates.find((update) => update.requestId === requestId)!;
        assert.equal(terminal.terminal, 1);
        yield* store.markChorusRoutesDelivered([{ requestId, revision: terminal.revision! }]);
        assert.deepEqual(yield* store.listChorusRouteUpdates(source.id, 6), []);
        assert.equal(
          (yield* store.readChorusDeliveryIntent(requestId)).messageId,
          receipt.messageId,
        );
        const fresh = yield* RemoteChorusRoutes.send(
          rolledScope,
          rolledSource,
          environmentId,
          request,
        );
        assert.equal(deliveryCalls, 3);
        assert.equal(fresh.deliveryState, "accepted");
        assert.notEqual(fresh.requestId, requestId);
        if (!("messageId" in fresh)) return yield* Effect.die("Expected a fresh delivery receipt");
        assert.notEqual(fresh.messageId, receipt.messageId);

        const archived = yield* Effect.gen(function* () {
          const captains = yield* CaptainService.CaptainService;
          const target = yield* captains.create(newCaptain("archived-remote-duet"));
          yield* captains.archive({ captainId: target.id });
          return target;
        }).pipe(Effect.provide(destination, { local: true }));
        const refusal = yield* RemoteChorusRoutes.send(rolledScope, rolledSource, environmentId, {
          ...request,
          duetId: archived.id,
        }).pipe(Effect.flip);
        assert.equal(refusal.code, "invalid_request");
        assert.equal(refusal.message, `Duet ${archived.name} is archived.`);
        const [rejected] = (yield* store.listChorusRouteUpdates(source.id, 6)).filter(
          (update) => update.failureState === "rejected",
        );
        assert.isDefined(rejected?.requestId);
        const checked = yield* RemoteChorusRoutes.status(
          rolledScope,
          source.id,
          rejected!.requestId!,
          undefined,
        );
        assert.include(checked.routes[0], { deliveryState: "rejected" });
        assert.deepEqual(
          (yield* store.listChorusDeliveriesToCheck(32)).map((route) => route.requestId),
          [fresh.requestId],
        );
        const callsBeforeRestore = deliveryCalls;
        const deliberate = yield* RemoteChorusRoutes.send(
          { ...restoredScope, thread: rolledScope.thread },
          rolledSource,
          environmentId,
          { ...request, clientRequestId: "deliberate-after-restore" },
        );
        assert.equal(deliveryCalls, callsBeforeRestore + 1);
        assert.notEqual(deliberate.requestId, fresh.requestId);
      }).pipe(Effect.provide(reopened, { local: true }));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
