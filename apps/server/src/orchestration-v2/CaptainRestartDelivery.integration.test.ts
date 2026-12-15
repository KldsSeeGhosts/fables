import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CaptainId,
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type ModelSelection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as CaptainStore from "../captains/CaptainStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { resolveCaptainAuthorityMessage } from "./ProviderTurnStartService.ts";
import { makeCapturingCodexAdapter, type CapturedTurn } from "./testkit/CapturingCodexAdapter.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const makeServerLayer = (
  dbPath: string,
  capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>,
  options: {
    readonly holdTurn?: Effect.Effect<void>;
    readonly failNextStartTurn?: Ref.Ref<boolean>;
    readonly scenario: string;
    readonly recoverOnStartup?: boolean;
  },
) => {
  const baseAdapter = makeCapturingCodexAdapter(capturedTurns, {
    response: "Acknowledged.",
    modelSelection,
    ...(options.holdTurn === undefined ? {} : { holdTurn: options.holdTurn }),
  });
  const adapter =
    options.failNextStartTurn === undefined
      ? baseAdapter
      : {
          ...baseAdapter,
          openSession: (sessionInput: Parameters<typeof baseAdapter.openSession>[0]) =>
            baseAdapter.openSession(sessionInput).pipe(
              Effect.map((session) => ({
                ...session,
                startTurn: (turnInput: Parameters<typeof session.startTurn>[0]) =>
                  Effect.gen(function* () {
                    const shouldFail = yield* Ref.getAndSet(options.failNextStartTurn!, false);
                    if (shouldFail) {
                      return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                        driver: ProviderDriverKind.make("codex"),
                        detail: "simulated transient startTurn failure",
                      });
                    }
                    return yield* session.startTurn(turnInput);
                  }),
              })),
            ),
        };
  const registry = ProviderAdapterRegistry.layerFromAdapters([adapter]);
  const databaseLayer = SqlitePersistence.layerFromPath(dbPath).pipe(
    Layer.provide(NodeServices.layer),
  );
  const replay = ProviderReplayHarness.layerWithRegistry({ name: options.scenario }, registry, {
    databaseLayer,
    runEffectWorker: true,
    withCaptainStore: true,
    ...(options.recoverOnStartup === undefined
      ? {}
      : { recoverOnStartup: options.recoverOnStartup }),
    settings: ProviderReplayHarness.enabledInstanceSettings({
      driver: ProviderDriverKind.make("codex"),
      modelSelection,
    }),
  });
  return Layer.mergeAll(
    replay,
    CaptainStore.layer.pipe(Layer.provide(databaseLayer)),
    databaseLayer,
  );
};

const awaitRunTerminal = (threadId: ThreadId, expectedOrdinal: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const settled = yield* orchestrator.streamDomainEventsFrom(0).pipe(
      Stream.filterMap((event) =>
        event.type === "run.updated" &&
        event.threadId === threadId &&
        event.payload.ordinal === expectedOrdinal &&
        (event.payload.status === "completed" ||
          event.payload.status === "failed" ||
          event.payload.status === "interrupted" ||
          event.payload.status === "cancelled")
          ? Result.succeed(event.payload)
          : Result.failVoid,
      ),
      Stream.runHead,
    );
    return yield* Option.match(settled, {
      onNone: () =>
        Effect.die(new Error(`Event stream ended before run #${expectedOrdinal} on ${threadId}`)),
      onSome: Effect.succeed,
    });
  });

const makeSubagentPayload = (input: {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly childThreadId?: ThreadId | null;
  readonly status: "running" | "completed";
  readonly title: string;
  readonly result: string | null;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}) =>
  JSON.stringify({
    id: input.id,
    threadId: input.threadId,
    runId: null,
    parentNodeId: `node-${input.id}`,
    origin: "app_owned",
    createdBy: "agent",
    driver: "codex",
    providerInstanceId: "codex",
    providerThreadId: null,
    childThreadId: input.childThreadId ?? null,
    nativeTaskRef: null,
    prompt: input.title,
    title: input.title,
    model: "gpt-5.4",
    status: input.status,
    result: input.result,
    startedAt: input.updatedAt,
    completedAt: input.completedAt,
    updatedAt: input.updatedAt,
  });

const makePendingRequestPayload = (input: {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
}) =>
  JSON.stringify({
    id: input.id,
    nodeId: `node-${input.id}`,
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status: "pending",
    responseCapability: { type: "message" },
    title: input.title,
    detail: null,
    createdAt: input.createdAt,
    resolvedAt: null,
  });

describe("Captain cold-restart delivery integration (ProviderTurnStartService + SQLite reopen)", () => {
  it.live(
    "preserves delivered section hashes, open loops without compaction, and in-flight reports across real cold SQLite reopen",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-captain-cold-reopen-" });
        const dbPath = path.join(tempDir, "state.sqlite");
        const threadId = ThreadId.make("captain:duet-cold-reopen:0");
        const captainId = CaptainId.make("duet-cold-reopen");
        const projectId = ProjectId.make("project-cold-reopen");

        const boot1Turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const turn1Captured = yield* Deferred.make<void>();
        const holdTurn1 = yield* Deferred.make<void>();

        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const store = yield* CaptainStore.CaptainStore;
          const sql = yield* SqlClient.SqlClient;
          const createdAt = DateTime.formatIso(yield* DateTime.now);

          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("cold-reopen-create"),
            threadId,
            projectId,
            title: "Maria",
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* store.save({
            id: captainId,
            primaryThreadId: threadId,
            name: "Maria",
            role: "Coordinator",
            instructions: "Coordinate release checks carefully.",
            avatar: { preset: "compass", color: "violet" },
            scopedProjectIds: [],
            earlierThreadIds: [],
            kind: "duet",
            coordinatorOnly: true,
            reportPolicy: "context",
            createdAt,
            updatedAt: createdAt,
            archivedAt: null,
          });
          yield* store.updateDocument({
            captainId,
            name: "NOTES.md",
            content: "Initial note: staging freeze active.",
            expectedRevision: 0,
          });

          // Pre-turn report already completed before Turn 1 starts.
          const preTurnAt = DateTime.formatIso(
            DateTime.subtract(yield* DateTime.now, { minutes: 5 }),
          );
          yield* sql`
            INSERT INTO orchestration_v2_projection_subagents (
              subagent_id, thread_id, parent_node_id, provider, origin, status,
              completed_at, updated_at, payload_json
            ) VALUES (
              'solo-pre-turn', ${threadId}, 'node-solo-pre-turn', 'codex', 'app_owned', 'completed',
              ${preTurnAt}, ${preTurnAt},
              ${makeSubagentPayload({
                id: "solo-pre-turn",
                threadId,
                status: "completed",
                title: "Pre-turn audit",
                result: "Pre-turn audit already seen.",
                completedAt: preTurnAt,
                updatedAt: preTurnAt,
              })}
            )
          `;

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("cold-reopen-msg-1"),
            threadId,
            messageId: MessageId.make("cold-reopen-msg-1"),
            text: "Start release prep.",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
          });

          const turn1Fiber = yield* Effect.forkChild(awaitRunTerminal(threadId, 1));
          yield* Deferred.await(turn1Captured);
          const captured1 = (yield* Ref.get(boot1Turns)).at(0);
          assert.isDefined(captured1);
          assert.include(captured1.text, "Duet profile:");
          assert.include(captured1.text, "Initial note: staging freeze active.");
          assert.include(captured1.text, "Pre-turn audit already seen.");

          // A delayed report can have the same completion time as one already offered.
          const inflightAt = preTurnAt;
          yield* sql`
            INSERT INTO orchestration_v2_projection_subagents (
              subagent_id, thread_id, parent_node_id, provider, origin, status,
              completed_at, updated_at, payload_json
            ) VALUES (
              'solo-inflight', ${threadId}, 'node-solo-inflight', 'codex', 'app_owned', 'completed',
              ${inflightAt}, ${inflightAt},
              ${makeSubagentPayload({
                id: "solo-inflight",
                threadId,
                status: "completed",
                title: "In-flight migration check",
                result: "Migration check failed: missing index on orders.",
                completedAt: inflightAt,
                updatedAt: inflightAt,
              })}
            )
          `;
          const childThreadId = ThreadId.make("solo-child-1");
          // Active delegated task and pending request on its child thread open across restart (NO compaction!).
          yield* sql`
            INSERT INTO orchestration_v2_projection_subagents (
              subagent_id, thread_id, parent_node_id, child_thread_id, provider, origin, status,
              updated_at, payload_json
            ) VALUES (
              'solo-active-1', ${threadId}, 'node-solo-active-1', ${childThreadId}, 'codex', 'app_owned', 'running',
              ${inflightAt},
              ${makeSubagentPayload({
                id: "solo-active-1",
                threadId,
                childThreadId,
                status: "running",
                title: "Verify checkout fix",
                result: null,
                completedAt: null,
                updatedAt: inflightAt,
              })}
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_runtime_requests (
              runtime_request_id, thread_id, node_id, provider_turn_id, kind, status,
              created_at, resolved_at, payload_json
            ) VALUES (
              'req-pending-1', ${childThreadId}, 'node-req-pending-1', NULL, 'command', 'pending',
              ${inflightAt}, NULL,
              ${makePendingRequestPayload({
                id: "req-pending-1",
                title: "Approve staging schema change",
                createdAt: inflightAt,
              })}
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_turn_items (
              turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
              ordinal, type, status, updated_at, payload_json
            ) VALUES (
              'item-req-pending-1', ${childThreadId}, 'run-pending', 'node-req-pending-1',
              'pt-req', NULL, 999, 'approval_request', 'pending', ${inflightAt},
              ${JSON.stringify({
                id: "item-req-pending-1",
                threadId: childThreadId,
                runId: "run-pending",
                nodeId: "node-req-pending-1",
                providerThreadId: "pt-req",
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 999,
                status: "pending",
                title: "Approve staging schema change",
                startedAt: inflightAt,
                completedAt: null,
                updatedAt: inflightAt,
                type: "approval_request",
                requestId: "req-pending-1",
                requestKind: "command",
                prompt: "Approve staging schema change",
                command: "pnpm db:migrate",
              })}
            )
          `;

          yield* Deferred.succeed(holdTurn1, undefined);
          const run1 = yield* Fiber.join(turn1Fiber);
          assert.equal(run1.status, "completed");

          // Edit NOTES.md before server restarts so cold restart must detect changed NOTES.md.
          yield* store.updateDocument({
            captainId,
            name: "NOTES.md",
            content: "Updated note: freeze lifted for hotfix only.",
            expectedRevision: 1,
          });
        }).pipe(
          Effect.provide(
            makeServerLayer(dbPath, boot1Turns, {
              holdTurn: Deferred.succeed(turn1Captured, undefined).pipe(
                Effect.andThen(Deferred.await(holdTurn1)),
              ),
              scenario: "cold-reopen-boot-1",
            }),
          ),
        );

        // Cold SQLite reopen with fresh ProviderTurnStartService and empty in-memory ledger.
        const boot2Turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const store = yield* CaptainStore.CaptainStore;

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("cold-reopen-msg-2"),
            threadId,
            messageId: MessageId.make("cold-reopen-msg-2"),
            text: "What is our status after restart?",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
          });

          const run2 = yield* awaitRunTerminal(threadId, 2);
          assert.equal(run2.status, "completed");
          const captured2 = (yield* Ref.get(boot2Turns)).at(0);
          assert.isDefined(captured2);

          // Compact refresh, NOT full profile replay.
          assert.include(captured2.text, "Session continued.");
          assert.notInclude(captured2.text, "Duet profile:");
          assert.include(captured2.text, "Read-only:");
          assert.include(captured2.text, "captain_document_read");
          // Durable delivered hashes detect changed NOTES.md across cold restart.
          assert.include(captured2.text, "Updated: NOTES.md.");
          // Open loops (active tasks + pending requests) preserved even WITHOUT compaction.
          assert.include(captured2.text, "Verify checkout fix");
          assert.include(captured2.text, "[solo-active-1]");
          assert.include(captured2.text, "Approve staging schema change");
          // In-flight report that completed while Turn 1 was running is NOT suppressed.
          assert.include(captured2.text, "Migration check failed: missing index on orders.");
          // Pre-turn report already delivered in Turn 1 is NOT replayed.
          assert.notInclude(captured2.text, "Pre-turn audit already seen.");
          // Compact size preserved with the full work rules (excluding user message).
          assert.isBelow(Buffer.byteLength(captured2.text, "utf8"), 2_000);

          // Now remove NOTES.md before a third cold restart!
          yield* store.updateDocument({
            captainId,
            name: "NOTES.md",
            content: "",
            expectedRevision: 2,
          });
        }).pipe(
          Effect.provide(
            makeServerLayer(dbPath, boot2Turns, {
              scenario: "cold-reopen-boot-2",
              recoverOnStartup: true,
            }),
          ),
        );

        // Second cold SQLite reopen verifies removed NOTES.md notice.
        const boot3Turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("cold-reopen-msg-3"),
            threadId,
            messageId: MessageId.make("cold-reopen-msg-3"),
            text: "Any note changes?",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
          });

          const run3 = yield* awaitRunTerminal(threadId, 3);
          assert.equal(run3.status, "completed");
          const captured3 = (yield* Ref.get(boot3Turns)).at(0);
          assert.isDefined(captured3);

          assert.include(captured3.text, "NOTES.md removed. Disregard its previous contents.");
          // Already-delivered in-flight report from Boot 2 is not replayed.
          assert.notInclude(captured3.text, "Migration check failed: missing index on orders.");
          assert.include(captured3.text, "Verify checkout fix");
          assert.include(captured3.text, "Approve staging schema change");
        }).pipe(
          Effect.provide(
            makeServerLayer(dbPath, boot3Turns, {
              scenario: "cold-reopen-boot-3",
              recoverOnStartup: true,
            }),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "handles overlapping/revoked baselines, prompt-dropped attempts, equal timestamps, legacy rows, and stale continuation authority",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "captain-edge-cases-" });
        const dbPath = path.join(tempDir, "state.sqlite");
        const edgeTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const storeLayer = makeServerLayer(dbPath, edgeTurns, {
          scenario: "captain-edge-cases",
        });

        const captainId = CaptainId.make("duet-edge");
        const threadId = ThreadId.make("captain:duet-edge:0");
        const providerThreadId = ProviderThreadId.make("pt-edge");
        const nativeThreadId = "native-edge-1";

        yield* Effect.gen(function* () {
          const store = yield* CaptainStore.CaptainStore;
          const sql = yield* SqlClient.SqlClient;
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* store.save({
            id: captainId,
            primaryThreadId: threadId,
            name: "Edge Duet",
            role: "Verification",
            instructions: "Verify edge cases carefully.",
            avatar: { preset: "compass", color: "violet" },
            scopedProjectIds: [],
            earlierThreadIds: [],
            kind: "duet",
            coordinatorOnly: true,
            reportPolicy: "context",
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
          });
          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, payload_json
            ) VALUES (
              ${threadId}, 'proj-edge', 'Edge Duet', 'codex', 'approval-required', 'default',
              '2026-11-24T11:00:00.000Z', '2026-11-24T11:00:00.000Z', '{}'
            )
          `;

          // 1. Overlapping delta cannot authorize skipping full briefing when Turn 1 full baseline was revoked.
          yield* store.recordBriefingDelivery({
            deliveryKey: "attempt:att-full-revoked:native-edge-1:captain",
            attemptId: "att-full-revoked",
            runId: "run-1",
            threadId,
            providerThreadId,
            nativeThreadId,
            scope: "captain",
            offeredAt: "2026-11-24T12:00:00.000Z",
            mode: "full",
            hasBaseline: true,
            incomplete: false,
            retryOpenLoops: false,
            sectionHashes: { core: "h1" },
            retrySections: [],
            reportHashes: [],
            compactionItemId: null,
            model: "gpt-5.4",
            usedTokens: 1_000,
          });
          yield* store.recordBriefingDelivery({
            deliveryKey: "attempt:att-overlap-delta:native-edge-1:captain",
            attemptId: "att-overlap-delta",
            runId: "run-2",
            threadId,
            providerThreadId,
            nativeThreadId,
            scope: "captain",
            offeredAt: "2026-11-24T12:00:00.000Z",
            mode: "delta",
            hasBaseline: true,
            incomplete: false,
            retryOpenLoops: false,
            sectionHashes: { core: "h1" },
            retrySections: [],
            reportHashes: [],
            compactionItemId: null,
            model: "gpt-5.4",
            usedTokens: 1_100,
          });
          const latest = yield* store.latestBriefingDelivery({
            threadId,
            providerThreadId,
            nativeThreadId,
            scope: "captain",
          });
          assert.equal(latest?.kind === "durable" && latest.runId, "run-2");
          yield* store.revokeBriefingDelivery({
            deliveryKey: "attempt:att-full-revoked:native-edge-1:captain",
          });
          const afterRevokedFull = yield* store.latestBriefingDelivery({
            threadId,
            providerThreadId,
            nativeThreadId,
            scope: "captain",
          });
          assert.isDefined(afterRevokedFull);
          assert.equal(afterRevokedFull.kind, "durable");
          if (afterRevokedFull.kind === "durable") {
            assert.isFalse(afterRevokedFull.hasBaseline);
          }

          // 2. Prompt-dropped durable attempt is excluded even if revoke never ran before crash.
          yield* sql`
            INSERT INTO orchestration_v2_projection_runs (
              run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
            ) VALUES (
              'run-dropped', ${threadId}, 3, 'codex', ${providerThreadId}, 'completed',
              '2026-11-24T12:01:00.000Z', '2026-11-24T12:01:02.000Z', '{}'
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_run_attempts (
              attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
              provider_thread_id, provider_turn_id, status, payload_json
            ) VALUES (
              'att-dropped', ${threadId}, 'run-dropped', 1, 'node-dropped', 'codex',
              ${providerThreadId}, 'turn-dropped', 'completed',
              ${JSON.stringify({
                nativeThreadId: "native-dropped",
                startedAt: "2026-11-24T12:01:00.000Z",
                captainContextDiagnostics: { transportOutcome: "delivered", mode: "full" },
              })}
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_provider_turns (
              provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id, ordinal, status, started_at, payload_json
            ) VALUES (
              'turn-dropped', ${threadId}, ${providerThreadId}, 'node-dropped', 'att-dropped', 1, 'completed',
              '2026-11-24T12:01:00.000Z',
              ${JSON.stringify({
                nativeThreadRef: { nativeId: "native-dropped" },
                promptDropped: true,
              })}
            )
          `;
          yield* store.recordBriefingDelivery({
            deliveryKey: "attempt:att-dropped:native-dropped:captain",
            attemptId: "att-dropped",
            runId: "run-dropped",
            threadId,
            providerThreadId,
            nativeThreadId: "native-dropped",
            scope: "captain",
            offeredAt: "2026-11-24T12:01:00.000Z",
            mode: "full",
            hasBaseline: true,
            incomplete: false,
            retryOpenLoops: false,
            sectionHashes: { core: "h1" },
            retrySections: [],
            reportHashes: [],
            compactionItemId: null,
            model: "gpt-5.4",
            usedTokens: 1_000,
          });
          assert.isUndefined(
            yield* store.latestBriefingDelivery({
              threadId,
              providerThreadId,
              nativeThreadId: "native-dropped",
              scope: "captain",
            }),
          );

          // 3. Legacy session without diagnostics resolves its offer-time boundary (startedAt, not completedAt).
          const legacyNative = "native-legacy-eq";
          const equalTs = "2026-11-24T12:05:00.000Z";
          yield* sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, role, streaming, created_at, updated_at, payload_json
            ) VALUES (
              'msg-leg', ${threadId}, 'user', 0, ${equalTs}, ${equalTs}, ${JSON.stringify({ text: "Resume work" })}
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_runs (
              run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
            ) VALUES (
              'run-leg', ${threadId}, 4, 'codex', ${providerThreadId}, 'completed',
              ${equalTs}, '2026-11-24T12:05:10.000Z', ${JSON.stringify({ userMessageId: "msg-leg" })}
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_run_attempts (
              attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
              provider_thread_id, provider_turn_id, status, payload_json
            ) VALUES (
              'att-leg', ${threadId}, 'run-leg', 1, 'node-leg', 'codex',
              ${providerThreadId}, 'turn-leg', 'completed',
              ${JSON.stringify({
                nativeThreadId: legacyNative,
                startedAt: equalTs,
                completedAt: "2026-11-24T12:05:10.000Z",
              })}
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_provider_turns (
              provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id, ordinal, status, started_at, completed_at, payload_json
            ) VALUES (
              'turn-leg', ${threadId}, ${providerThreadId}, 'node-leg', 'att-leg', 2, 'completed',
              ${equalTs}, '2026-11-24T12:05:10.000Z',
              ${JSON.stringify({ nativeThreadRef: { nativeId: legacyNative } })}
            )
          `;
          const legacyResolved = yield* store.latestBriefingDelivery({
            threadId,
            providerThreadId,
            nativeThreadId: legacyNative,
            scope: "captain",
          });
          assert.deepEqual(legacyResolved, { kind: "legacy", offeredAt: equalTs });
          yield* sql`UPDATE orchestration_v2_projection_run_attempts SET status = 'interrupted'
            WHERE attempt_id = 'att-leg'`;
          const lookup = (native: string) =>
            store.latestBriefingDelivery({
              threadId,
              providerThreadId,
              nativeThreadId: native,
              scope: "captain",
            });
          assert.deepEqual(yield* lookup(legacyNative), legacyResolved);
          assert.isUndefined(yield* lookup("unrelated-native-session"));
          // A retry can switch native sessions without changing the original attempt id.
          yield* sql`UPDATE captain_briefing_deliveries SET attempt_id = 'att-leg'
            WHERE attempt_id = 'att-overlap-delta'`;
          assert.isUndefined(yield* lookup(legacyNative));
          yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = ${now}
            WHERE thread_id = ${threadId}`;
          assert.isUndefined(yield* lookup(legacyNative));
          assert.isUndefined(yield* lookup(nativeThreadId));
          assert.isEmpty(yield* sql`SELECT 1 FROM captain_briefing_deliveries`);
        }).pipe(Effect.provide(storeLayer));

        // 4. Stale continuation authorization fails closed when parent run or originating message is missing or cyclic.
        const userMessage = {
          id: MessageId.make("msg-continuation"),
          createdBy: "user",
          creationSource: "web",
        } as Parameters<typeof resolveCaptainAuthorityMessage>[0]["message"];
        const brokenMissingParent = resolveCaptainAuthorityMessage({
          run: {
            id: RunId.make("run-cont"),
            userMessageId: userMessage.id,
            restartContinuationOfRunId: RunId.make("run-missing"),
          },
          message: userMessage,
          runs: [],
          messages: [userMessage],
        });
        assert.equal(brokenMissingParent.createdBy, "system");
        assert.equal(brokenMissingParent.creationSource, "server");

        const cyclicRunA = {
          id: RunId.make("run-cyc-a"),
          userMessageId: userMessage.id,
          manualContinuationOfRunId: RunId.make("run-cyc-b"),
        };
        const cyclicRunB = {
          id: RunId.make("run-cyc-b"),
          userMessageId: userMessage.id,
          manualContinuationOfRunId: RunId.make("run-cyc-a"),
        };
        const brokenCycle = resolveCaptainAuthorityMessage({
          run: cyclicRunA,
          message: userMessage,
          runs: [cyclicRunA, cyclicRunB],
          messages: [userMessage],
        });
        assert.equal(brokenCycle.createdBy, "system");
        assert.equal(brokenCycle.creationSource, "server");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "does not commit durable baseline on failed/undelivered startTurn and delivers full baseline on retry across cold reopen",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "captain-failed-turn-" });
        const dbPath = path.join(tempDir, "state.sqlite");
        const threadId = ThreadId.make("captain:duet-retry:0");
        const captainId = CaptainId.make("duet-retry");
        const projectId = ProjectId.make("project-retry");

        // Boot 1: Turn 1 fails inside startTurn before provider acceptance -> must NOT persist baseline.
        const boot1Turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const failFirst = yield* Ref.make(true);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const store = yield* CaptainStore.CaptainStore;
          const createdAt = DateTime.formatIso(yield* DateTime.now);
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("retry-create"),
            threadId,
            projectId,
            title: "Retry Duet",
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* store.save({
            id: captainId,
            primaryThreadId: threadId,
            name: "Retry Duet",
            role: "Coordinator",
            instructions: "Must receive full briefing after failed Turn 1.",
            avatar: { preset: "compass", color: "violet" },
            scopedProjectIds: [],
            earlierThreadIds: [],
            kind: "duet",
            coordinatorOnly: true,
            reportPolicy: "context",
            createdAt,
            updatedAt: createdAt,
            archivedAt: null,
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("retry-msg-1"),
            threadId,
            messageId: MessageId.make("retry-msg-1"),
            text: "First attempt (will fail before acceptance).",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
          });
          const run1 = yield* awaitRunTerminal(threadId, 1);
          assert.equal(run1.status, "failed");
          assert.equal((yield* Ref.get(boot1Turns)).length, 0);
        }).pipe(
          Effect.provide(
            makeServerLayer(dbPath, boot1Turns, {
              failNextStartTurn: failFirst,
              scenario: "failed-turn-boot-1",
            }),
          ),
        );

        // Boot 2: Cold SQLite reopen -> retry must deliver FULL briefing (not compact refresh!).
        const boot2Turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("retry-msg-2"),
            threadId,
            messageId: MessageId.make("retry-msg-2"),
            text: "Second attempt after restart.",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
          });
          const run2 = yield* awaitRunTerminal(threadId, 2);
          assert.equal(run2.status, "completed");
          const captured2 = (yield* Ref.get(boot2Turns)).at(0);
          assert.isDefined(captured2);
          assert.include(captured2.text, "Duet profile: Retry Duet");
          assert.include(captured2.text, "Must receive full briefing after failed Turn 1.");
        }).pipe(
          Effect.provide(
            makeServerLayer(dbPath, boot2Turns, {
              scenario: "failed-turn-boot-2",
              recoverOnStartup: true,
            }),
          ),
        );

        // Cold SQLite reopen after Turn 2 succeeded uses compact refresh instead of full replay.
        const boot3Turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("retry-msg-3"),
            threadId,
            messageId: MessageId.make("retry-msg-3"),
            text: "Third turn after valid baseline.",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
          });
          const run3 = yield* awaitRunTerminal(threadId, 3);
          assert.equal(run3.status, "completed");
          const captured3 = (yield* Ref.get(boot3Turns)).at(0);
          assert.isDefined(captured3);
          assert.include(captured3.text, "Session continued.");
          assert.notInclude(captured3.text, "Duet profile: Retry Duet");
        }).pipe(
          Effect.provide(
            makeServerLayer(dbPath, boot3Turns, {
              scenario: "failed-turn-boot-3",
              recoverOnStartup: true,
            }),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
