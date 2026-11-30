import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CaptainId,
  EnvironmentId,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
  type CaptainAssignmentRecordInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import { makeCaptainAssignments } from "./captainAssignments.ts";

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
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
