import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CaptainAssignmentSummary,
  CaptainId,
  EnvironmentId,
  ProjectId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type CaptainAssignmentRecordInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as AssignmentChanges from "./CaptainAssignmentChanges.ts";
import { makeCaptainAssignments } from "./captainAssignments.ts";

const { changesRequested: _changesRequested, ...legacyAssignmentFields } =
  CaptainAssignmentSummary.fields;
const decodeLegacyPage = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      ...legacyAssignmentFields,
      settlement: Schema.Literals(["none", "result_produced", "reviewed", "integrated"]),
    }),
  ),
);

const home = EnvironmentId.make("home");
const worker = EnvironmentId.make("worker");
const threadId = ThreadId.make("worker-thread");
const runId = RunId.make("worker-run");
const attemptId = RunAttemptId.make("attempt-1");
const at = "2026-10-01T08:00:00.000Z";
const baseCommit = "a".repeat(40);
const patch =
  "diff --git a/task.txt b/task.txt\n--- a/task.txt\n+++ b/task.txt\n@@ -1 +1 @@\n-old\n+new\n";
const produce = {
  threadId,
  runId,
  expectedRevision: 0,
  change: {
    kind: "produce",
    result: {
      source: {
        environmentId: worker,
        projectId: ProjectId.make("project"),
        repositoryKey: null,
        branch: "solo/task-1",
        baseCommit,
      },
      verification: [
        { requirement: "base revision", outcome: "verified", detail: baseCommit },
        { requirement: "provider instance", outcome: "verified", detail: "codex" },
      ],
      evidence: [
        { kind: "diff", id: "checkpoint-1", content: patch },
        { kind: "artifact", id: "removed.html" },
      ],
      tests: [{ command: "VP_TEST=1 vp test run src/task.test.ts", outcome: "passed" }],
      limitations: ["Windows was not tested."],
      push: "failed",
    },
  },
} satisfies CaptainAssignmentRecordInput;

const seedCaptain = Effect.fnUntraced(function* (id: string, thread: string, kind = "duet") {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO captains (id, name, role, instructions, avatar, primary_thread_id, kind,
      earlier_thread_ids, scoped_project_ids, report_policy, created_at, updated_at)
    VALUES (${id}, ${id}, 'Lead', '', '{}', ${thread}, ${kind}, '[]', '[]', 'context', ${at}, ${at})
  `;
});

const seedExecution = Effect.fnUntraced(function* (
  path: string,
  status = "completed",
  id = threadId,
  run = runId,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider,
      runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${id}, 'project', 'Worker', 'codex', 'full-access', 'default', ${at}, ${at}, '{}')
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status,
      requested_at, completed_at, payload_json)
    VALUES (${run}, ${id}, 1, 'codex', ${status}, ${at}, ${at},
      json_object('startedAt', ${at}, 'delegatedTaskId', 'task-1'))
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_run_attempts (attempt_id, thread_id, run_id,
      attempt_ordinal, root_node_id, provider, provider_thread_id, status, payload_json)
    VALUES (${id === threadId ? attemptId : `${id}-attempt`}, ${id}, ${run}, 1, 'root-node', 'codex', 'native', 'completed',
      json_object('startedAt', ${at}, 'completedAt', ${at}, 'assignmentStart', json_object(
        'workspace', json_object('path', ${path}, 'baseCommit', ${baseCommit}),
        'permissions', json_object('runtimeMode', 'approval-required', 'interactionMode', 'default'))))
  `;
});

const seedTask = Effect.fnUntraced(function* (parent: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id,
      provider, child_thread_id, origin, status, started_at, updated_at, payload_json)
    VALUES ('task-1', ${parent}, 'root', 'codex', ${threadId}, 'app_owned', 'completed', ${at},
      ${at}, '{"title":"Review the patch"}')
  `;
});

const peerHandoffMessageId = (id: string) => `captain-peer-handoff-message:${id}`;

const seedPeerHandoff = Effect.fnUntraced(function* (input: {
  readonly id: string;
  readonly status: string;
  readonly intent?: "note" | "handoff";
  readonly sourceEnvironment?: EnvironmentId;
  readonly recipientEnvironment?: EnvironmentId;
  readonly linkSessionId?: string;
  readonly text?: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const sourceEnvironment = input.sourceEnvironment ?? home;
  const recipientEnvironment = input.recipientEnvironment ?? home;
  const message = {
    id: input.id,
    status: input.status,
    origin: "peer-mail",
    sourceEnvironmentId: sourceEnvironment,
    sourceEnvironmentLabel: "Home",
    sourceThreadId: "captain:duet:1",
    sourceTitle: "duet",
    recipientEnvironmentId: recipientEnvironment,
    recipientThreadId: "captain:release:1",
    recipientCaptainId: "release",
    recipientName: "Release",
    intent: input.intent ?? "handoff",
    text: input.text ?? "Ship the rollout.",
    createdAt: at,
  };
  yield* sql`
    INSERT INTO captain_peer_messages
      (id, source_environment_id, source_thread_id, recipient_environment_id, recipient_thread_id,
        recipient_captain_id, link_session_id, status, created_at, message_json)
    VALUES (${input.id}, ${sourceEnvironment}, ${message.sourceThreadId}, ${recipientEnvironment},
      ${message.recipientThreadId}, ${message.recipientCaptainId}, ${input.linkSessionId ?? null},
      ${input.status}, ${at}, ${JSON.stringify(message)})
  `;
});

const seedPeerRun = Effect.fnUntraced(function* (
  thread: string,
  run: string,
  status: string,
  ordinal = 1,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status,
      requested_at, completed_at, payload_json)
    VALUES (${run}, ${thread}, ${ordinal}, 'codex', ${status}, ${at}, ${at}, '{}')
  `;
});

const seedPeerProjectionMessage = Effect.fnUntraced(function* (
  messageId: string,
  thread: string,
  run: string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, run_id, role,
      streaming, created_at, updated_at, payload_json)
    VALUES (${messageId}, ${thread}, ${run}, 'user', 0, ${at}, ${at}, '{}')
  `;
});

it.effect("previews only the delegated run's final answer and prefers the saved Solo result", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedExecution("/checkout");
    yield* seedTask("captain:duet:1");
    const assignments = yield* makeCaptainAssignments;
    const preview = assignments
      .livePage(home)
      .pipe(Effect.map((page) => page.assignments[0]?.resultPreview));
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
      VALUES ('other', ${threadId}, 'other-run', 3, 'assistant_message', 'completed', ${at}, '{"text":"Other run"}'),
        ('progress', ${threadId}, ${runId}, 2, 'assistant_message', 'completed', ${at}, '{"text":"Checking","phase":"commentary"}')
    `;
    assert.isUndefined(yield* preview);
    yield* sql`UPDATE orchestration_v2_projection_subagents SET payload_json =
      json_object('result', 'Child task completed without an assistant result.') WHERE subagent_id = 'task-1'`;
    assert.isUndefined(yield* preview);
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
      VALUES ('answer', ${threadId}, ${runId}, 1, 'assistant_message', 'completed', ${at}, '{"text":"Fixed login."}')
    `;
    assert.equal(yield* preview, "Fixed login.");
    yield* sql`UPDATE orchestration_v2_projection_subagents SET payload_json =
      json_object('result', ${"🌙".repeat(400)}) WHERE subagent_id = 'task-1'`;
    assert.equal(yield* preview, "🌙".repeat(320));
  }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, AssignmentChanges.layer))),
);

it.effect("invalidates assignment results only after the outer transaction commits", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedExecution("/checkout");
    yield* seedTask("captain:duet:1");
    const assignments = yield* makeCaptainAssignments;
    const subscribe = yield* AssignmentChanges.makeSubscription;
    const changes = yield* subscribe;
    const changed = yield* Deferred.make<void>();
    yield* changes.pipe(
      Stream.runForEach(() => Deferred.succeed(changed, undefined)),
      Effect.forkChild,
    );
    yield* sql
      .withTransaction(
        assignments.record(produce).pipe(
          Effect.andThen(TestClock.adjust("1 millis")),
          Effect.andThen(Deferred.isDone(changed)),
          Effect.tap((notified) => Effect.sync(() => assert.isFalse(notified))),
          Effect.andThen(Effect.fail("rollback")),
        ),
      )
      .pipe(Effect.flip);
    assert.isNull((yield* assignments.execution({ threadId, runId })).record);
    const retry = yield* sql.withTransaction(assignments.record(produce));
    yield* Deferred.await(changed);
    assert.equal(retry.revision, 1);
    assert.equal((yield* assignments.page(home, {})).assignments[0]?.settlement, "result_produced");
  }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, AssignmentChanges.layer))),
);

it.effect(
  "keeps the same delivery, owner and attempt after rollover and reopening both databases",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fables-assignment-" });
      const source = Sqlite.layerFromPath(path.join(directory, "source.sqlite"));
      const destination = Sqlite.layerFromPath(path.join(directory, "destination.sqlite"));
      const first = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const assignments = yield* makeCaptainAssignments;
        yield* seedCaptain("chorus", "captain:chorus:1", "chorus");
        yield* sql`
        INSERT INTO chorus_delivery_intents (request_id, source_captain_id, source_environment_id,
          source_thread_id, environment_id, duet_id, fingerprint, sent_at, expected_message_id)
        VALUES ('request', 'chorus', ${home}, 'captain:chorus:1', ${worker}, 'fourth', 'hash', ${at},
          'accepted-message')
      `;
        const queued = yield* assignments.page(home, {});
        assert.strictEqual(queued.assignments[0]?.delivery, "source_queued");
        assert.strictEqual(queued.assignments[0]?.receiptKey, "route:accepted-message");
        yield* sql`
        UPDATE chorus_delivery_intents SET message_id = 'accepted-message', thread_id = ${threadId},
          run_id = ${runId}, status = 'completed', last_confirmed_at = ${at} WHERE request_id = 'request'
      `;
        yield* sql`
        UPDATE captains SET primary_thread_id = 'captain:chorus:2',
          earlier_thread_ids = '["captain:chorus:1"]' WHERE id = 'chorus'
      `;
        return yield* assignments.page(home, {});
      }).pipe(Effect.provide(source));
      assert.strictEqual(first.assignments[0]?.delivery, "destination_accepted");
      assert.strictEqual(first.assignments[0]?.sourceThreadId, "captain:chorus:1");
      assert.strictEqual(first.assignments[0]?.id, "route:request");
      const initialAttempt = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedCaptain("fourth", threadId);
        yield* seedExecution(directory);
        yield* sql`
        INSERT INTO chorus_incoming_routes (receipt_message_id, sender_session_id, message_id,
          run_id, thread_id, settled_run_id, source_environment_id, source_thread_id)
        VALUES ('accepted-message', 'link', 'accepted-message', ${runId}, ${threadId}, ${runId},
          ${home}, 'captain:chorus:1')
      `;
        const assignments = yield* makeCaptainAssignments;
        yield* assignments.record(produce);
        return yield* assignments.execution({ threadId, runId, attemptId });
      }).pipe(Effect.provide(destination));
      const second = yield* makeCaptainAssignments.pipe(
        Effect.flatMap((assignments) => assignments.page(home, {})),
        Effect.provide(source),
      );
      const reopened = yield* makeCaptainAssignments.pipe(
        Effect.flatMap((assignments) => assignments.execution({ threadId, runId, attemptId })),
        Effect.provide(destination),
      );
      assert.deepStrictEqual(second, first);
      assert.deepStrictEqual(reopened, initialAttempt);
      assert.deepInclude(reopened.attempt, {
        permissions: { runtimeMode: "approval-required", interactionMode: "default" },
        workspace: { path: directory, baseCommit },
      });
      const workerPage = yield* makeCaptainAssignments.pipe(
        Effect.flatMap((assignments) => assignments.page(worker, {})),
        Effect.provide(destination),
      );
      assert.deepInclude(workerPage.assignments[0]!, {
        receiptKey: first.assignments[0]!.receiptKey,
        ownerEnvironmentId: home,
        captainId: CaptainId.make("chorus"),
        sourceThreadId: ThreadId.make("captain:chorus:1"),
        destinationProjection: true,
        settlement: "result_produced",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps terminal assignment time stable across refreshes and genuine reruns", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const assignments = yield* makeCaptainAssignments;
    yield* seedCaptain("duet", "captain:duet:stable");
    yield* seedExecution("task-workspace");
    yield* seedTask("captain:duet:stable");
    const terminalAt = "2026-12-02T06:30:00.000Z";
    const refreshedAt = "2026-12-13T15:00:00.000Z";
    yield* sql`
      UPDATE orchestration_v2_projection_runs SET completed_at = ${terminalAt}
      WHERE run_id = ${runId}
    `;
    yield* sql`
      UPDATE orchestration_v2_projection_subagents SET completed_at = ${terminalAt},
        updated_at = ${refreshedAt}
      WHERE subagent_id = 'task-1'
    `;
    const local = (yield* assignments.page(home, {})).assignments.find(
      (assignment) => assignment.id === "task:task-1",
    );
    assert.strictEqual(local?.updatedAt, refreshedAt);
    assert.strictEqual(local?.terminalAt, terminalAt);

    yield* sql`
      UPDATE orchestration_v2_projection_runs SET completed_at = NULL WHERE run_id = ${runId}
    `;
    yield* sql`
      UPDATE orchestration_v2_projection_subagents SET completed_at = NULL WHERE subagent_id = 'task-1'
    `;
    assert.strictEqual(
      (yield* assignments.page(home, {})).assignments.find(
        (assignment) => assignment.id === "task:task-1",
      )?.terminalAt,
      at,
    );

    yield* seedCaptain("chorus", "captain:chorus:stable", "chorus");
    const scratchThreadId = "scratch-thread-stable";
    const scratchRunId = "scratch-run-stable";
    const acceptedAt = "2026-12-02T05:00:00.000Z";
    const rerunAt = "2026-12-13T08:30:00.000Z";
    const receipt = (status: string, latestRunCompletedAt?: string) =>
      JSON.stringify({
        acceptedAt,
        launch: { threadId: scratchThreadId, runId: scratchRunId },
        state: {
          title: "Refresh stable scratch",
          status,
          archived: false,
          pendingRequestKind: null,
          ...(latestRunCompletedAt === undefined ? {} : { latestRunCompletedAt }),
        },
      });
    yield* sql`
      INSERT INTO captain_scratch_launches (request_id, source_environment_id, source_captain_id,
        source_thread_id, source_kind, source_title, destination_environment_id, destination_label,
        retry_key, fingerprint, attempts, receipt_json, first_attempt_at, checked_at, confirmed_at,
        status_available, expected_thread_id)
      VALUES ('scratch-stable', ${home}, 'chorus', 'captain:chorus:stable', 'chorus', 'Chorus',
        ${worker}, 'Worker', 'scratch-retry', 'scratch-fingerprint', 1, ${receipt("completed")},
        ${acceptedAt}, ${refreshedAt}, ${refreshedAt}, 1, ${scratchThreadId})
    `;
    const scratchPage = () =>
      assignments
        .page(home, {})
        .pipe(
          Effect.map((page) =>
            page.assignments.find((assignment) => assignment.id === "scratch:scratch-stable"),
          ),
        );
    const legacy = yield* scratchPage();
    assert.strictEqual(legacy?.execution, "completed");
    assert.strictEqual(legacy?.updatedAt, refreshedAt);
    assert.strictEqual(legacy?.terminalAt, acceptedAt);

    yield* sql`
      UPDATE captain_scratch_launches SET receipt_json = ${receipt("completed", terminalAt)}
      WHERE request_id = 'scratch-stable'
    `;
    assert.strictEqual((yield* scratchPage())?.terminalAt, terminalAt);

    yield* sql`
      UPDATE captain_scratch_launches SET receipt_json = ${receipt("running", terminalAt)}
      WHERE request_id = 'scratch-stable'
    `;
    assert.strictEqual((yield* scratchPage())?.execution, "running");
    yield* sql`
      UPDATE captain_scratch_launches SET receipt_json = ${receipt("completed", rerunAt)}
      WHERE request_id = 'scratch-stable'
    `;
    assert.strictEqual((yield* scratchPage())?.terminalAt, rerunAt);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("follows genuine reruns in incoming Scratch and Solo assignments", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const assignments = yield* makeCaptainAssignments;
    const scratchThread = "incoming-scratch-thread";
    const scratchInitialRun = "incoming-scratch-initial";
    const scratchRerun = "incoming-scratch-rerun";
    const soloThread = "incoming-solo-thread";
    const soloInitialRun = "incoming-solo-initial";
    const soloRerun = "incoming-solo-rerun";
    yield* seedExecution("scratch-workspace", "completed", scratchThread, scratchInitialRun);
    yield* seedExecution("solo-workspace", "completed", soloThread, soloInitialRun);
    yield* sql`
      INSERT INTO captain_scratch_launch_receipts (
        command_id, source_environment_id, source_thread_id, source_kind, fingerprint,
        accepted_at, launch_json, title
      ) VALUES (
        'incoming-scratch-command', ${home}, 'captain:chorus:1', 'chorus', 'fingerprint',
        ${at}, ${JSON.stringify({ threadId: scratchThread, runId: scratchInitialRun })}, 'Scratch'
      )
    `;
    yield* sql`
      INSERT INTO duet_solo_launch_receipts (
        command_id, source_environment_id, source_thread_id, fingerprint, launch_json, lineage_json
      ) VALUES (
        'incoming-solo-command', ${home}, 'captain:duet:1', 'fingerprint',
        ${JSON.stringify({ threadId: soloThread, runId: soloInitialRun })}, '{}'
      )
    `;
    const page = () => assignments.page(worker, {});
    assert.strictEqual(
      (yield* page()).assignments.find(
        ({ id }) => id === "incoming-scratch:incoming-scratch-command",
      )?.execution,
      "completed",
    );

    const rerunRequestedAt = "2026-12-13T08:00:00.000Z";
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status,
        requested_at, completed_at, payload_json)
      VALUES
        (${scratchRerun}, ${scratchThread}, 2, 'codex', 'running', ${rerunRequestedAt}, NULL, '{}'),
        (${soloRerun}, ${soloThread}, 2, 'codex', 'running', ${rerunRequestedAt}, NULL, '{}')
    `;
    const running = yield* page();
    for (const id of [
      "incoming-scratch:incoming-scratch-command",
      "incoming-solo:incoming-solo-command",
    ]) {
      const assignment = running.assignments.find((row) => row.id === id);
      assert.strictEqual(assignment?.execution, "running");
      assert.isUndefined(assignment?.terminalAt);
    }

    const rerunCompletedAt = "2026-12-13T08:30:00.000Z";
    yield* sql`
      UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = ${rerunCompletedAt}
      WHERE run_id IN (${scratchRerun}, ${soloRerun})
    `;
    const finished = yield* page();
    for (const id of [
      "incoming-scratch:incoming-scratch-command",
      "incoming-solo:incoming-solo-command",
    ]) {
      const assignment = finished.assignments.find((row) => row.id === id);
      assert.strictEqual(assignment?.execution, "completed");
      assert.strictEqual(assignment?.terminalAt, rerunCompletedAt);
    }
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "does not let refreshed old terminal work push newer completions off the first page",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const assignments = yield* makeCaptainAssignments;
      yield* seedCaptain("chorus", "captain:chorus:paged", "chorus");
      const acceptedAt = "2026-12-02T05:00:00.000Z";
      const staleTerminalAt = "2026-12-02T06:30:00.000Z";
      const staleRefreshAt = "2026-12-13T15:00:00.000Z";
      const recentTerminalAt = "2026-12-13T13:30:00.000Z";
      const receipt = (requestId: string, terminalAt: string) =>
        JSON.stringify({
          acceptedAt,
          launch: { threadId: `scratch-thread-${requestId}`, runId: `scratch-run-${requestId}` },
          state: {
            title: `Scratch ${requestId}`,
            status: "completed",
            archived: false,
            pendingRequestKind: null,
            latestRunCompletedAt: terminalAt,
          },
        });
      const insertScratch = (requestId: string, terminalAt: string, confirmedAt: string) => sql`
      INSERT INTO captain_scratch_launches (request_id, source_environment_id, source_captain_id,
        source_thread_id, source_kind, source_title, destination_environment_id, destination_label,
        retry_key, fingerprint, attempts, receipt_json, first_attempt_at, checked_at, confirmed_at,
        status_available, expected_thread_id)
      VALUES (${requestId}, ${home}, 'chorus', 'captain:chorus:paged', 'chorus', 'Chorus',
        ${worker}, 'Worker', ${`retry-${requestId}`}, ${`fingerprint-${requestId}`}, 1,
        ${receipt(requestId, terminalAt)}, ${acceptedAt}, ${confirmedAt}, ${confirmedAt}, 1,
        ${`scratch-thread-${requestId}`})
    `;
      yield* Effect.forEach(
        Array.from({ length: 50 }, (_, index) => `stale-${index}`),
        (requestId) => insertScratch(requestId, staleTerminalAt, staleRefreshAt),
        { discard: true },
      );
      yield* insertScratch("true-recent", recentTerminalAt, recentTerminalAt);

      const page = yield* assignments.page(home, {});
      assert.strictEqual(page.assignments.length, 50);
      assert.strictEqual(page.assignments[0]?.id, "scratch:true-recent");
      assert.isNotNull(page.nextCursor);
      const second = yield* assignments.page(home, { cursor: page.nextCursor! });
      assert.strictEqual(second.assignments.length, 1);
      assert.isNull(second.nextCursor);
      assert.strictEqual(
        new Set([...page.assignments, ...second.assignments].map((assignment) => assignment.id))
          .size,
        51,
      );
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "keeps a failed-push patch after cleanup and records review and integration separately",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({
        prefix: "fables-assignment-worktree-",
      });
      yield* seedCaptain("duet", "captain:duet:1");
      yield* seedExecution(directory);
      yield* seedTask("captain:duet:1");
      const assignments = yield* makeCaptainAssignments;
      yield* assignments.record(produce);
      yield* fs.remove(directory, { recursive: true });
      const details = yield* assignments.execution({ threadId, runId });
      assert.deepStrictEqual(details.record?.result, produce.change.result);
      assert.isUndefined(details.record?.result.evidence[1]?.content);
      assert.isNull(details.record?.integration);
      const summary = assignments.page(home, {}).pipe(Effect.map((page) => page.assignments[0]));
      assert.strictEqual((yield* summary)?.settlement, "result_produced");
      yield* assignments.record({
        threadId,
        runId,
        expectedRevision: 1,
        change: {
          kind: "review",
          decision: "approved",
          reviewer: { kind: "captain", id: "duet", environmentId: home },
        },
      });
      assert.strictEqual((yield* summary)?.settlement, "reviewed");
      yield* assignments.record({
        threadId,
        runId,
        expectedRevision: 2,
        change: {
          kind: "integrate",
          integration: {
            outcome: "landed",
            commit: "b".repeat(40),
            targetBranch: "main",
            baseCommit,
            receipt: {
              id: "integrate-12",
              outcome: "landed",
              targetBranch: "main",
              baseCommit,
              detail: null,
              actor: { kind: "captain", id: "duet", environmentId: home },
              createdAt: at,
            },
            deploymentReceipt: "deploy-12",
          },
        },
      });
      assert.strictEqual((yield* summary)?.settlement, "integrated");
      const settled = yield* assignments.execution({ threadId, runId });
      assert.deepInclude(settled.record, {
        reviewer: { kind: "captain", id: "duet", environmentId: home },
      });
      assert.strictEqual(settled.record?.integration?.receipt?.id, "integrate-12");
      assert.strictEqual(settled.record?.integration?.targetBranch, "main");
      assert.strictEqual(settled.record?.result.source?.branch, "solo/task-1");
      assert.strictEqual(settled.record?.result.tests[0]?.outcome, "passed");
    }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

it.effect("keeps a result with requested changes open until a later approval", () =>
  Effect.gen(function* () {
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedExecution("/checkout");
    yield* seedTask("captain:duet:1");
    const assignments = yield* makeCaptainAssignments;
    yield* assignments.record(produce);
    const review = (
      expectedRevision: number,
      decision: "approved" | "changes_requested" | "reopened",
    ) =>
      assignments.record({
        threadId,
        runId,
        expectedRevision,
        change: { kind: "review", decision },
      });
    const summary = assignments.page(home, {}).pipe(Effect.map((page) => page.assignments[0]));
    yield* review(1, "changes_requested");
    const changed = yield* summary;
    assert.deepInclude(changed, { settlement: "result_produced", changesRequested: true });
    const { changesRequested: _, ...other } = changed!;
    const approved = { ...other, id: "other", settlement: "reviewed" as const };
    assert.deepStrictEqual(
      decodeLegacyPage([changed, approved]).map(({ id, settlement }) => ({ id, settlement })),
      [
        { id: "task:task-1", settlement: "result_produced" },
        { id: "other", settlement: "reviewed" },
      ],
    );
    const [cursor] = (yield* assignments.page(home, {})).assignments;
    assert.isDefined(cursor);
    // An open row sorts before every closed one, so a later page cannot hold it.
    const after = yield* assignments.page(home, {
      cursor: { open: true, updatedAt: cursor!.updatedAt, id: cursor!.id },
    });
    assert.lengthOf(after.assignments, 0);
    yield* review(2, "approved");
    assert.deepInclude(yield* summary, { settlement: "reviewed" });
    assert.isUndefined((yield* summary)?.changesRequested);
    yield* review(3, "reopened");
    assert.deepInclude(yield* summary, { settlement: "result_produced" });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("records a conflicted integration without calling it integrated", () =>
  Effect.gen(function* () {
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedExecution("/checkout");
    yield* seedTask("captain:duet:1");
    const assignments = yield* makeCaptainAssignments;
    yield* assignments.record(produce);
    const change = {
      threadId,
      runId,
      expectedRevision: 1,
      change: {
        kind: "integrate",
        integration: {
          outcome: "conflicted",
          commit: null,
          targetBranch: "main",
          baseCommit,
          receipt: {
            id: "integrate-conflict-1",
            outcome: "conflicted",
            targetBranch: "main",
            baseCommit,
            detail: "main advanced; rebase required",
            actor: null,
            createdAt: at,
          },
        },
      },
    } satisfies CaptainAssignmentRecordInput;
    for (const invalid of [
      { deploymentReceipt: "deploy-conflict" },
      { receipt: { ...change.change.integration.receipt, outcome: "landed" as const } },
    ]) {
      const result = yield* assignments
        .record({
          ...change,
          change: {
            ...change.change,
            integration: { ...change.change.integration, ...invalid },
          },
        })
        .pipe(Effect.result);
      assert.strictEqual(result._tag, "Failure");
    }
    const first = yield* assignments.record(change);
    assert.deepStrictEqual(yield* assignments.record(change), first);
    const details = yield* assignments.execution({ threadId, runId });
    assert.strictEqual(details.record?.integration?.outcome, "conflicted");
    assert.strictEqual(
      details.record?.integration?.receipt?.detail,
      "main advanced; rebase required",
    );
    const page = yield* assignments.page(home, {});
    assert.strictEqual(page.assignments[0]?.settlement, "integration_conflicted");

    const failed = yield* assignments.record({
      ...change,
      expectedRevision: first.revision,
      change: {
        kind: "integrate",
        integration: {
          ...change.change.integration,
          outcome: "failed",
          receipt: { ...change.change.integration.receipt, id: "push-failed", outcome: "failed" },
        },
      },
    });
    const reviewed = yield* assignments.record({
      threadId,
      runId,
      expectedRevision: failed.revision,
      change: { kind: "review", decision: "approved" },
    });
    const landedInput = {
      ...change,
      expectedRevision: reviewed.revision,
      change: {
        kind: "integrate",
        integration: {
          ...change.change.integration,
          outcome: "landed",
          commit: "b".repeat(40),
          receipt: { ...change.change.integration.receipt, id: "retry-landed", outcome: "landed" },
        },
      },
    } satisfies CaptainAssignmentRecordInput;
    const landed = yield* assignments.record(landedInput);
    assert.deepStrictEqual(yield* assignments.record(change), landed);
    assert.deepStrictEqual(
      (yield* assignments.execution({ threadId, runId })).record?.integrationAttempts?.map(
        ({ receipt }) => receipt?.id,
      ),
      ["integrate-conflict-1", "push-failed", "retry-landed"],
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("allows only one Solo to claim the same target branch base", () =>
  Effect.gen(function* () {
    const otherThread = ThreadId.make("second-worker");
    const otherRun = RunId.make("second-run");
    yield* seedExecution("/checkout");
    yield* seedExecution("/other-checkout", "completed", otherThread, otherRun);
    const assignments = yield* makeCaptainAssignments;
    yield* assignments.record(produce);
    yield* assignments.record({
      ...produce,
      threadId: otherThread,
      runId: otherRun,
      change: {
        ...produce.change,
        result: {
          ...produce.change.result,
          source: { ...produce.change.result.source, repositoryKey: "github.com/acme/project" },
        },
      },
    });
    const land = (threadId: ThreadId, runId: RunId, branch: string, base: string, commit: string) =>
      assignments.record({
        threadId,
        runId,
        expectedRevision: 1,
        change: {
          kind: "integrate",
          integration: {
            outcome: "landed",
            commit,
            targetBranch: branch,
            baseCommit: base,
            receipt: { id: commit, outcome: "landed", createdAt: at, detail: null, actor: null },
          },
        },
      });
    const firstCommit = "b".repeat(40);
    const secondCommit = "c".repeat(40);
    const [first, second] = yield* Effect.all(
      [
        land(threadId, runId, "main", baseCommit, firstCommit),
        land(otherThread, otherRun, "refs/heads/main", baseCommit, secondCommit),
      ],
      { concurrency: "unbounded", mode: "result" },
    );
    assert.deepStrictEqual([first._tag, second._tag].sort(), ["Failure", "Success"]);
    const retry =
      first._tag === "Success"
        ? land(otherThread, otherRun, "main", firstCommit, secondCommit)
        : land(threadId, runId, "main", secondCommit, firstCommit);
    assert.strictEqual((yield* retry).integration?.outcome, "landed");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("admits one result and one concurrent review without duplicate summary rows", () =>
  Effect.gen(function* () {
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedExecution("/checkout");
    yield* seedTask("captain:duet:1");
    const assignments = yield* makeCaptainAssignments;
    const sql = yield* SqlClient.SqlClient;
    const followUp = RunId.make("user-follow-up");
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status,
        requested_at, completed_at, payload_json)
      VALUES (${followUp}, ${threadId}, 2, 'codex', 'completed', ${at}, ${at}, '{}')
    `;
    yield* sql`
      UPDATE captains SET primary_thread_id = 'captain:duet:2',
        earlier_thread_ids = '["captain:duet:1"]' WHERE id = 'duet'
    `;
    const duet = CaptainId.make("duet");
    assert.isTrue(yield* assignments.ownsLocalAssignment(duet, { threadId, runId }));
    assert.isFalse(yield* assignments.ownsLocalAssignment(duet, { threadId, runId: followUp }));
    assert.isFalse(
      yield* assignments.ownsLocalAssignment(CaptainId.make("other"), { threadId, runId }),
    );
    const other = {
      ...produce,
      change: { ...produce.change, result: { ...produce.change.result, push: "succeeded" } },
    } satisfies CaptainAssignmentRecordInput;
    const results = yield* Effect.all([assignments.record(produce), assignments.record(other)], {
      concurrency: "unbounded",
      mode: "result",
    });
    assert.deepStrictEqual(results.map((result) => result._tag).sort(), ["Failure", "Success"]);
    const winner = results[0]?._tag === "Success" ? produce : other;
    assert.strictEqual((yield* assignments.record(winner)).revision, 1);
    const review = (decision: "approved" | "changes_requested") =>
      assignments.record({
        threadId,
        runId,
        expectedRevision: 1,
        change: { kind: "review", decision },
      });
    const reviews = yield* Effect.all([review("approved"), review("changes_requested")], {
      concurrency: "unbounded",
      mode: "result",
    });
    assert.deepStrictEqual(reviews.map((result) => result._tag).sort(), ["Failure", "Success"]);
    const decision = reviews[0]?._tag === "Success" ? "approved" : "changes_requested";
    assert.strictEqual((yield* review(decision)).revision, 2);
    assert.strictEqual((yield* assignments.execution({ threadId, runId })).record?.revision, 2);
    assert.lengthOf((yield* assignments.page(home, {})).assignments, 1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps displaced open work and results awaiting review in the live page", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedExecution("/checkout");
    yield* seedTask("captain:duet:1");
    const assignments = yield* makeCaptainAssignments;
    yield* assignments.record(produce);
    yield* sql`
      WITH RECURSIVE counter(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM counter WHERE i < 60)
      INSERT INTO orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id,
        provider, origin, status, started_at, updated_at, payload_json)
      SELECT 'remote-' || i, 'captain:duet:1', 'root', 'remote', 'app_owned', 'running', ${at},
        '2099-01-01T00:00:00.000Z', json_object('remoteChild', json_object('environmentId', ${worker},
          'threadId', 'child-' || i, 'runId', 'run-' || i)) FROM counter
    `;
    const first = yield* assignments.page(home, {});
    assert.notInclude(
      first.assignments.map(({ id }) => id),
      "task:task-1",
    );
    const live = yield* assignments.livePage(home);
    assert.lengthOf(live.assignments, 61);
    assert.deepInclude(
      live.assignments.find(({ id }) => id === "task:task-1"),
      { settlement: "result_produced" },
    );
    assert.lengthOf(new Set(live.assignments.map(({ id }) => id)), 61);
    assert.deepStrictEqual(live.nextCursor, first.nextCursor);
    assert.notProperty(live, "attentionTruncated");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("reports request creation times independently of assignment updates", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const parent = "captain:duet:1";
    const older = "2026-10-01T09:00:00.000Z";
    const newer = "2026-10-01T10:00:00.000Z";
    const updatedAt = "2026-10-01T12:00:00.000Z";
    yield* seedCaptain("duet", parent);
    yield* seedExecution("/older", "running");
    yield* seedExecution("/newer", "running", ThreadId.make("newer"), RunId.make("newer-run"));
    yield* seedTask(parent);
    yield* sql`
      UPDATE orchestration_v2_projection_subagents SET updated_at = ${updatedAt}
      WHERE subagent_id = 'task-1'
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id,
        provider, child_thread_id, origin, status, started_at, updated_at, payload_json)
      VALUES ('task-2', ${parent}, 'root', 'codex', 'newer', 'app_owned', 'running',
        ${at}, ${newer}, '{"title":"Newer"}')
    `;
    yield* sql`
      UPDATE orchestration_v2_projection_runs SET payload_json = '{"delegatedTaskId":"task-2"}'
      WHERE run_id = 'newer-run'
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_nodes (node_id, thread_id, run_id, root_node_id,
        kind, status, payload_json)
      SELECT run_id, thread_id, run_id, run_id, 'run', 'running', '{}'
      FROM orchestration_v2_projection_runs
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runtime_requests (runtime_request_id, thread_id,
        node_id, kind, status, created_at, payload_json)
      VALUES ('oldest', ${threadId}, ${runId}, 'command', 'pending', ${older}, '{}'),
        ('newer', 'newer', 'newer-run', 'user_input', 'pending', ${newer}, '{}'),
        ('latest', ${threadId}, ${runId}, 'command', 'pending', ${newer}, '{}')
    `;
    const assignments = yield* makeCaptainAssignments;
    const live = yield* assignments.livePage(home);
    assert.deepStrictEqual(
      live.assignments.map(({ pendingRequest, updatedAt }) => ({ pendingRequest, updatedAt })),
      [
        {
          pendingRequest: {
            id: RuntimeRequestId.make("oldest"),
            kind: "command",
            createdAt: older,
          },
          updatedAt,
        },
        {
          pendingRequest: {
            id: RuntimeRequestId.make("newer"),
            kind: "user_input",
            createdAt: newer,
          },
          updatedAt: newer,
        },
      ],
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("appends up to 50 displaced pending requests and flags the ones it leaves out", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedCaptain("duet", "captain:duet:1");
    yield* sql`
      WITH RECURSIVE counter(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM counter WHERE i < 102)
      INSERT INTO orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id,
        provider, child_thread_id, origin, status, started_at, updated_at, payload_json)
      SELECT printf('task-%03d', i), 'captain:duet:1', 'root', 'codex', 'worker-' || i,
        'app_owned', 'running', ${at}, ${at}, '{"title":"Review the patch"}' FROM counter
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, status, requested_at, payload_json
      ) SELECT 'run:' || child_thread_id, child_thread_id, 1, 'codex', 'running', ${at},
        json_object('delegatedTaskId', subagent_id) FROM orchestration_v2_projection_subagents
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_nodes (
        node_id, thread_id, run_id, root_node_id, kind, status, payload_json
      ) SELECT 'node:' || thread_id, thread_id, run_id, 'node:' || thread_id, 'run', 'running', '{}'
        FROM orchestration_v2_projection_runs
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runtime_requests (
        runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json
      ) SELECT replace(thread_id, 'worker-', 'request-'), thread_id, node_id,
        'command', 'pending', ${at}, '{}' FROM orchestration_v2_projection_nodes
        WHERE thread_id = 'worker-1' OR CAST(substr(thread_id, 8) AS INTEGER) > 50
    `;
    const assignments = yield* makeCaptainAssignments;
    const first = yield* assignments.page(home, {});
    const live = yield* assignments.livePage(home);
    assert.lengthOf(live.assignments, 100);
    assert.deepStrictEqual(live.assignments.slice(0, 50), first.assignments);
    assert.deepStrictEqual(live.nextCursor, first.nextCursor);
    assert.deepStrictEqual(
      live.assignments.slice(50).map(({ pendingRequest }) => pendingRequest?.id),
      Array.from({ length: 50 }, (_, index) => RuntimeRequestId.make(`request-${index + 51}`)),
    );
    assert.lengthOf(new Set(live.assignments.map(({ id }) => id)), 100);
    assert.strictEqual(live.attentionTruncated, true);
    assert.notProperty(first, "attentionTruncated");
    assert.deepStrictEqual(yield* assignments.livePage(home), live);
    yield* sql`
      DELETE FROM orchestration_v2_projection_runtime_requests
      WHERE runtime_request_id IN ('request-101', 'request-102')
    `;
    yield* sql`
      UPDATE orchestration_v2_projection_subagents
      SET updated_at = '2026-10-01T07:00:00.000Z'
      WHERE subagent_id BETWEEN 'task-051' AND 'task-100'
    `;
    const allAttentionFits = yield* assignments.livePage(home);
    assert.lengthOf(allAttentionFits.assignments, 100);
    assert.notProperty(allAttentionFits, "attentionTruncated");
    assert.lengthOf(
      allAttentionFits.assignments.filter(({ pendingRequest }) => pendingRequest !== null),
      51,
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("pages active remote-only work under the fourth Duet's earlier conversation", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const id of ["first", "second", "third", "fourth"]) {
      yield* seedCaptain(id, `captain:${id}:2`);
    }
    yield* sql`
      UPDATE captains SET earlier_thread_ids = '["captain:fourth:1"]' WHERE id = 'fourth'
    `;
    yield* sql`
      WITH RECURSIVE counter(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM counter WHERE i < 53)
      INSERT INTO orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id,
        provider, origin, status, started_at, updated_at, payload_json)
      SELECT 'remote-' || i, 'captain:fourth:1', 'root', 'remote', 'app_owned', 'waiting', ${at},
        ${at}, json_object('remoteChild', json_object('environmentId', ${worker},
          'threadId', 'child-' || i, 'runId', 'run-' || i)) FROM counter
    `;
    const assignments = yield* makeCaptainAssignments;
    const first = yield* assignments.page(home, {});
    assert.lengthOf(first.assignments, 50);
    assert.isNotNull(first.nextCursor);
    const second = yield* assignments.page(home, { cursor: first.nextCursor! });
    const all = [...first.assignments, ...second.assignments];
    assert.lengthOf(new Set(all.map(({ id }) => id)), 53);
    assert.isTrue(
      all.every(
        (item) =>
          item.captainId === "fourth" &&
          item.sourceThreadId === "captain:fourth:1" &&
          item.environmentId === worker &&
          item.delivery === "destination_accepted" &&
          item.execution === "blocked",
      ),
    );
    assert.isNull(second.nextCursor);
    yield* sql`
      INSERT INTO orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id,
        provider, origin, status, started_at, updated_at, payload_json)
      VALUES ('first-task', 'captain:first:2', 'root', 'remote', 'app_owned', 'completed',
        ${at}, ${at}, '{}')
    `;
    const firstDuet = yield* assignments.page(home, {}, CaptainId.make("first"));
    assert.deepStrictEqual(
      firstDuet.assignments.map(({ id }) => id),
      ["task:first-task"],
    );
    assert.isNull(firstDuet.nextCursor);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps every Solo attempt when its group falls after the first page", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedCaptain("duet", "captain:duet:1");
    yield* sql`
      WITH RECURSIVE counter(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM counter WHERE i < 50)
      INSERT INTO chorus_routes (
        message_id, run_id, environment_id, source_captain_id, source_thread_id,
        duet_id, thread_id, sent_at, last_seen_status
      )
      SELECT printf('message-%03d', i), 'route-run-' || i, ${worker}, 'duet', 'captain:duet:1',
        'destination', 'route-thread-' || i, ${at}, 'queued' FROM counter
    `;
    for (const [commandId, status] of [
      ["older", "failed"],
      ["newer", "running"],
    ]) {
      yield* sql`
        INSERT INTO duet_solo_launch_intents (
          command_id, captain_id, retry_key, fingerprint, intent_json, receipt_json, checked_at
        ) VALUES (${commandId}, 'duet', ${commandId}, 'fingerprint',
          json_object('sender', json_object('threadId', 'captain:duet:1', 'environmentId', ${home}),
            'environmentId', ${worker}, 'launchTitle', 'Solo',
            'lineage', json_object('assignmentId', 'assignment')),
          json_object('threadId', ${commandId}, 'runId', 'run-' || ${commandId}, 'status', ${status}),
          ${at})
      `;
    }
    const assignments = yield* makeCaptainAssignments;
    const first = yield* assignments.page(home, {});
    assert.deepEqual(first.nextCursor, {
      open: true,
      updatedAt: at,
      id: "local-route:message-050",
    });
    const second = yield* assignments.page(home, { cursor: first.nextCursor! });
    assert.deepEqual(
      second.assignments.map(({ id }) => id),
      ["solo:newer"],
    );
    assert.deepEqual(
      second.assignments[0]?.attempts?.map(({ id, execution }) => ({ id, execution })),
      [
        { id: "solo:older", execution: "failed" },
        { id: "solo:newer", execution: "running" },
      ],
    );
    assert.isNull(second.nextCursor);
    const live = yield* assignments.livePage(home);
    assert.deepEqual(live.assignments.at(-1), second.assignments[0]);
    const empty = yield* assignments.page(home, {
      cursor: { open: true, updatedAt: at, id: "solo:newer" },
    });
    assert.deepEqual(empty, { assignments: [], nextCursor: null });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "tracks a sent handoff through the recipient run's queued, working and finished states",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedCaptain("duet", "captain:duet:1");
      yield* seedCaptain("release", "captain:release:1");
      yield* sql`UPDATE captains SET name = 'Release' WHERE id = 'release'`;
      yield* seedPeerHandoff({ id: "handoff-1", status: "sent" });
      const assignments = yield* makeCaptainAssignments;
      const card = assignments
        .page(home, {}, CaptainId.make("duet"))
        .pipe(Effect.map((page) => page.assignments[0]));

      // Sent: the recipient's queue has not accepted the message yet.
      assert.deepInclude(yield* card, {
        id: "peer:handoff-1",
        captainId: CaptainId.make("duet"),
        ownerEnvironmentId: home,
        receiptKey: "peer:handoff-1",
        destinationProjection: false,
        sourceThreadId: ThreadId.make("captain:duet:1"),
        title: "To Release · Ship the rollout.",
        delivery: "source_queued",
        execution: "queued",
        runId: null,
      });

      // Delivered: the queued run owns the handoff message on the recipient thread.
      yield* seedPeerRun("captain:release:1", "release-run", "queued");
      yield* seedPeerProjectionMessage(
        peerHandoffMessageId("handoff-1"),
        "captain:release:1",
        "release-run",
      );
      yield* sql`UPDATE captain_peer_messages SET status = 'delivered' WHERE id = 'handoff-1'`;
      assert.deepInclude(yield* card, {
        delivery: "destination_accepted",
        execution: "queued",
        runId: RunId.make("release-run"),
      });

      // Started.
      yield* sql`UPDATE orchestration_v2_projection_runs
      SET status = 'running' WHERE run_id = 'release-run'`;
      assert.deepInclude(yield* card, { execution: "running" });

      // Send now cancels the queued run and steers the message into the active run, so the card
      // follows the message to the run that carries it instead of reading the cancelled run.
      yield* seedPeerRun("captain:release:1", "active-run", "running", 2);
      yield* sql`UPDATE orchestration_v2_projection_messages
      SET run_id = 'active-run' WHERE message_id = ${peerHandoffMessageId("handoff-1")}`;
      yield* sql`UPDATE orchestration_v2_projection_runs
      SET status = 'cancelled' WHERE run_id = 'release-run'`;
      assert.deepInclude(yield* card, {
        runId: RunId.make("active-run"),
        execution: "running",
      });

      // Finished.
      yield* sql`UPDATE orchestration_v2_projection_runs
      SET status = 'completed' WHERE run_id = 'active-run'`;
      assert.deepInclude(yield* card, { execution: "completed" });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("titles sender handoffs by recipient and a bounded plain first line", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedCaptain("release", "captain:release:1");
    yield* sql`UPDATE captains SET name = 'Release' WHERE id = 'release'`;
    const longTopic = `Plan the ${"x".repeat(200)}`;
    yield* seedPeerHandoff({
      id: "titled-long",
      status: "sent",
      text: `# **${longTopic}** trailing words here\nSECRET second line stays out`,
    });
    yield* seedPeerHandoff({
      id: "titled-blank",
      status: "sent",
      text: "\nShip it eventually",
    });
    yield* seedPeerHandoff({
      id: "titled-second",
      status: "delivered",
      text: "Review the docs\nwith details",
    });
    yield* seedPeerHandoff({
      id: "titled-cr",
      status: "sent",
      text: "Review docs\rSECRET second line",
    });
    yield* seedPeerHandoff({
      id: "titled-u2028",
      status: "sent",
      text: "Review docs\u2028SECRET second line",
    });
    yield* seedPeerHandoff({
      id: "titled-crlf",
      status: "sent",
      text: "Review docs\r\nSECRET second line",
    });
    yield* seedPeerHandoff({
      id: "titled-ident",
      status: "sent",
      text: "foo__bar deploy",
    });
    yield* seedPeerHandoff({
      id: "titled-emoji",
      status: "sent",
      text: "🚀".repeat(90),
    });
    yield* seedPeerHandoff({
      id: "titled-remote",
      status: "sent",
      sourceEnvironment: worker,
      recipientEnvironment: home,
      text: "Remote topic\nSECRET second line",
    });
    const assignments = yield* makeCaptainAssignments;
    const page = yield* assignments.page(home, {}, CaptainId.make("duet"));
    const byId = new Map(page.assignments.map((assignment) => [assignment.id, assignment]));
    // Distinct receipts to the same recipient keep distinct, topic-bearing titles.
    assert.equal(byId.size, 8);
    const longTitle = byId.get("peer:titled-long")?.title ?? "";
    assert.equal(longTitle, `To Release · ${longTopic.slice(0, 80)}`);
    assert.isFalse(longTitle.includes("SECRET"));
    assert.isFalse(longTitle.includes("\n"));
    assert.equal(byId.get("peer:titled-second")?.title, "To Release · Review the docs");
    // CR, CRLF and the Unicode line separator end the first line just like LF does.
    for (const id of ["titled-cr", "titled-u2028", "titled-crlf"]) {
      const title = byId.get(`peer:${id}`)?.title ?? "";
      assert.equal(title, "To Release · Review docs", id);
      assert.isFalse(title.includes("SECRET"), id);
    }
    // Identifiers keep their underscores, and clipping counts code points, not UTF-16 units.
    assert.equal(byId.get("peer:titled-ident")?.title, "To Release · foo__bar deploy");
    assert.equal(byId.get("peer:titled-emoji")?.title, `To Release · ${"🚀".repeat(80)}`);
    // No usable first line keeps the legacy recipient-name title.
    assert.equal(byId.get("peer:titled-blank")?.title, "Release");
    // The recipient projection keeps its own title and never carries the sender's first line.
    const homePage = yield* assignments.page(home, {});
    const incoming = homePage.assignments.find(({ id }) => id === "incoming-peer:titled-remote");
    assert.equal(incoming?.title, "Release");
    assert.isFalse((incoming?.title ?? "").includes("Remote topic"));
    assert.isFalse(JSON.stringify(incoming ?? {}).includes("SECRET"));
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("stops a handoff whose queued run the recipient removed", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedPeerHandoff({ id: "handoff-2", status: "delivered" });
    yield* seedPeerRun("captain:release:1", "removed-run", "queued");
    yield* seedPeerProjectionMessage(
      peerHandoffMessageId("handoff-2"),
      "captain:release:1",
      "removed-run",
    );
    const assignments = yield* makeCaptainAssignments;
    assert.deepInclude((yield* assignments.page(home, {})).assignments[0], {
      id: "peer:handoff-2",
      delivery: "destination_accepted",
      execution: "queued",
    });
    yield* sql`UPDATE orchestration_v2_projection_runs
      SET status = 'cancelled' WHERE run_id = 'removed-run'`;
    assert.deepInclude((yield* assignments.page(home, {})).assignments[0], {
      execution: "cancelled",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("marks a handoff whose delivery failed as rejected", () =>
  Effect.gen(function* () {
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedPeerHandoff({ id: "handoff-3", status: "failed" });
    const assignments = yield* makeCaptainAssignments;
    assert.deepInclude((yield* assignments.page(home, {})).assignments[0], {
      id: "peer:handoff-3",
      delivery: "rejected",
      execution: "failed",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("leaves notes, staged approvals and dismissed handoffs out of tasks", () =>
  Effect.gen(function* () {
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedPeerHandoff({ id: "handoff-4", status: "pending_approval" });
    yield* seedPeerHandoff({ id: "handoff-5", status: "dismissed" });
    yield* seedPeerHandoff({ id: "note-1", status: "delivered", intent: "note" });
    const assignments = yield* makeCaptainAssignments;
    assert.deepStrictEqual((yield* assignments.page(home, {})).assignments, []);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("same-machine handoff produces one card owned by the sender Duet", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedCaptain("release", "captain:release:1");
    yield* sql`UPDATE captains SET name = 'Release' WHERE id = 'release'`;
    yield* seedPeerHandoff({ id: "local-handoff", status: "delivered" });
    const assignments = yield* makeCaptainAssignments;

    // The sender sees the handoff in their own Tasks list.
    const senderPage = yield* assignments.page(home, {}, CaptainId.make("duet"));
    assert.lengthOf(senderPage.assignments, 1);
    assert.deepInclude(senderPage.assignments[0], {
      id: "peer:local-handoff",
      captainId: CaptainId.make("duet"),
      ownerEnvironmentId: home,
      destinationProjection: false,
    });

    // The recipient does NOT see it in their Tasks list (only in Queued).
    const recipientPage = yield* assignments.page(home, {}, CaptainId.make("release"));
    assert.deepStrictEqual(recipientPage.assignments, []);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("cross-environment handoff shows incoming-peer with the sender's captain id", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedCaptain("release", "captain:release:1");
    yield* sql`UPDATE captains SET name = 'Release' WHERE id = 'release'`;
    yield* seedPeerHandoff({
      id: "remote-handoff",
      status: "delivered",
      sourceEnvironment: home,
      recipientEnvironment: worker,
    });
    const assignments = yield* makeCaptainAssignments;

    // The recipient's machine shows the incoming handoff, owned by the sender's Duet.
    // Query without a captain filter to see all rows for this environment.
    const recipientPage = yield* assignments.page(worker, {});
    assert.lengthOf(recipientPage.assignments, 1);
    assert.deepInclude(recipientPage.assignments[0], {
      id: "incoming-peer:remote-handoff",
      captainId: CaptainId.make("duet"),
      ownerEnvironmentId: home,
      sourceThreadId: ThreadId.make("captain:duet:1"),
      destinationProjection: true,
      receiptKey: "peer:remote-handoff",
      // The recipient projection keeps its legacy title; the sender's first line stays on the
      // sender projection only.
      title: "Release",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("settles a delivered cross-machine handoff on the sender's machine", () =>
  Effect.gen(function* () {
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedPeerHandoff({
      id: "remote-sent",
      status: "sent",
      sourceEnvironment: home,
      recipientEnvironment: worker,
    });
    yield* seedPeerHandoff({
      id: "remote-delivered",
      status: "delivered",
      sourceEnvironment: home,
      recipientEnvironment: worker,
    });
    yield* seedPeerHandoff({
      id: "remote-read",
      status: "read",
      sourceEnvironment: home,
      recipientEnvironment: worker,
    });
    const assignments = yield* makeCaptainAssignments;
    const page = yield* assignments.page(home, {}, CaptainId.make("duet"));
    const byId = new Map(page.assignments.map((assignment) => [assignment.id, assignment]));
    // Not yet accepted: still queued on the sender's machine.
    assert.deepInclude(byId.get("peer:remote-sent"), {
      delivery: "source_queued",
      execution: "queued",
    });
    // Accepted by the recipient: the sender's Task is done, no local run will ever join it.
    assert.deepInclude(byId.get("peer:remote-delivered"), {
      delivery: "destination_accepted",
      execution: "completed",
      title: "To Release · Ship the rollout.",
    });
    assert.deepInclude(byId.get("peer:remote-read"), {
      delivery: "destination_accepted",
      execution: "completed",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("projects a recipient handoff failed before its run as rejected and failed", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedCaptain("duet", "captain:duet:1");
    yield* seedCaptain("release", "captain:release:1");
    yield* sql`UPDATE captains SET name = 'Release' WHERE id = 'release'`;
    yield* seedPeerHandoff({
      id: "remote-failed",
      status: "failed",
      sourceEnvironment: home,
      recipientEnvironment: worker,
    });
    const assignments = yield* makeCaptainAssignments;
    const recipientPage = yield* assignments.page(worker, {});
    assert.deepInclude(recipientPage.assignments[0], {
      id: "incoming-peer:remote-failed",
      delivery: "rejected",
      execution: "failed",
    });
    const senderPage = yield* assignments.page(home, {}, CaptainId.make("duet"));
    assert.deepInclude(senderPage.assignments[0], {
      id: "peer:remote-failed",
      delivery: "rejected",
      execution: "failed",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
