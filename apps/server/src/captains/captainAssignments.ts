import {
  AssignmentIntegration,
  AssignmentReviewer,
  CaptainAssignmentExecution,
  CaptainAssignmentResultRecord,
  CaptainAssignmentSummary,
  CaptainError,
  type CaptainAssignmentExecutionInput,
  type CaptainAssignmentRecordInput,
  type CaptainAssignmentsInput,
  type CaptainAssignmentsPage,
  type CaptainId,
  type EnvironmentId,
  type LinkedAssignmentResult,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as AssignmentChanges from "./CaptainAssignmentChanges.ts";
import { captainUnavailable } from "./CaptainStore.ts";

const decodeAssignment = Schema.decodeUnknownEffect(CaptainAssignmentSummary);
const decodeExecution = Schema.decodeUnknownEffect(CaptainAssignmentExecution);
const decodeRecord = Schema.decodeUnknownEffect(CaptainAssignmentResultRecord);
const decodeAttemptRows = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        environmentId: Schema.String,
        threadId: Schema.NullOr(Schema.String),
        runId: Schema.NullOr(Schema.String),
        previous: Schema.NullOr(Schema.Unknown),
        delivery: Schema.String,
        status: Schema.NullOr(Schema.String),
        blocked: Schema.Number,
        linkedResult: Schema.NullOr(Schema.Unknown),
      }),
    ),
  ),
);
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const resultSchema = Schema.fromJsonString(CaptainAssignmentResultRecord.fields.result);
const integrationSchema = Schema.fromJsonString(CaptainAssignmentResultRecord.fields.integration);
const reviewerJsonSchema = Schema.fromJsonString(AssignmentReviewer);
const encodeResult = Schema.encodeEffect(resultSchema);
const decodeResult = Schema.decodeUnknownEffect(resultSchema);
const encodeIntegration = Schema.encodeEffect(integrationSchema);
const decodeIntegrationAttempt = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AssignmentIntegration),
);
const decodeIntegration = Schema.decodeUnknownEffect(integrationSchema);
const encodeReviewer = Schema.encodeEffect(reviewerJsonSchema);
const decodeReviewer = Schema.decodeUnknownEffect(reviewerJsonSchema);
const pageSize = 50;

interface ResultRow {
  readonly resultJson: string;
  readonly integrationJson: string | null;
  readonly review: string | null;
  readonly reviewerJson: string | null;
  readonly revision: number;
  readonly updatedAt: string;
}

const conflict = () =>
  new CaptainError({ code: "conflict", message: "The assignment result changed. Read it again." });
const runNotFound = () =>
  new CaptainError({ code: "not_found", message: "Assignment execution not found." });

// Both sides are schema-decoded, so their keys share one order.
function alreadyApplied(
  current: CaptainAssignmentResultRecord,
  change: CaptainAssignmentRecordInput["change"],
) {
  switch (change.kind) {
    case "produce":
      return JSON.stringify(current.result) === JSON.stringify(change.result);
    case "review":
      return (
        current.review === change.decision &&
        JSON.stringify(current.reviewer) === JSON.stringify(change.reviewer ?? null)
      );
    case "integrate":
      return JSON.stringify(current.integration) === JSON.stringify(change.integration);
  }
}

function sameIntegration(
  left: typeof AssignmentIntegration.Type,
  right: typeof AssignmentIntegration.Type,
) {
  return (
    left.outcome === right.outcome &&
    left.commit === right.commit &&
    left.targetBranch === right.targetBranch &&
    left.baseCommit === right.baseCommit &&
    Equal.equals(left.receipt ?? null, right.receipt ?? null)
  );
}

function executionState(status: string | null): CaptainAssignmentSummary["execution"] {
  switch (status) {
    case "preparing":
    case "queued":
    case "starting":
    case "idle":
    case "pending":
      return "queued";
    case "running":
      return "running";
    case "waiting":
    case "blocked":
      return "blocked";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
    case "rolled_back":
      return "cancelled";
    default:
      return "unknown";
  }
}

// Sender handoff preview: the message's plain first line, bounded to 80 code points. Markdown
// emphasis markers come off, but identifiers stay intact (`foo__bar` keeps its underscores).
function senderPreviewLine(text: string): string {
  const firstLine = text.split(/[\r\n\u2028\u2029\u0085]/u)[0] ?? "";
  const plain = firstLine
    .replace(/^[\t #>+\-*]+/u, "")
    .replace(/`/gu, "")
    .replace(/\*\*/gu, "")
    .replace(/(^|[\s.,;:!?(["'])__([^_]+)__(?=$|[\s.,;:!?)\]"'])/gu, "$1$2")
    .replace(/^__+/u, "")
    .replace(/__+$/u, "")
    .trim();
  return [...plain].slice(0, 80).join("").trimEnd();
}

function senderHandoffTitle(recipientTitle: string, text: string | null): string {
  if (text === null) return recipientTitle;
  const preview = senderPreviewLine(text);
  if (preview === "") return recipientTitle;
  const recipient = [...recipientTitle].slice(0, 64).join("");
  return `To ${recipient} · ${preview}`;
}

export const makeCaptainAssignments = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const invalidate = yield* AssignmentChanges.makeInvalidator(sql);

  const getRecord = Effect.fnUntraced(function* (input: CaptainAssignmentExecutionInput) {
    const [row] = yield* sql<ResultRow>`
      SELECT result_json AS resultJson, integration_json AS integrationJson, review,
        reviewer_json AS reviewerJson, revision, updated_at AS updatedAt
      FROM captain_assignment_results
      WHERE thread_id = ${input.threadId} AND run_id = ${input.runId}
    `;
    if (row === undefined) return null;
    const history = yield* sql<{ integrationJson: string }>`
      SELECT integration_json AS integrationJson FROM captain_assignment_integrations
      WHERE run_id = ${input.runId} ORDER BY revision
    `;
    return yield* decodeRecord({
      ...(history.length === 0
        ? {}
        : {
            integrationAttempts: yield* Effect.forEach(history, ({ integrationJson }) =>
              decodeIntegrationAttempt(integrationJson),
            ),
          }),
      result: yield* decodeResult(row.resultJson),
      review: row.review,
      reviewer: row.reviewerJson === null ? null : yield* decodeReviewer(row.reviewerJson),
      integration:
        row.integrationJson === null ? null : yield* decodeIntegration(row.integrationJson),
      revision: row.revision,
      updatedAt: row.updatedAt,
    });
  });

  const linkedResult = Effect.fn("CaptainService.linkedAssignmentResult")(
    function* (
      input: CaptainAssignmentExecutionInput & {
        readonly environmentId: EnvironmentId;
        readonly projectId: ProjectId;
        readonly branch: string | null;
      },
    ) {
      const record = yield* getRecord(input);
      if (record === null) return undefined;
      const tests: LinkedAssignmentResult["tests"][number][] = [];
      let remaining = 8192;
      for (const test of record.result.tests) {
        if (test.command.length > remaining) continue;
        tests.push(test);
        remaining -= test.command.length;
      }
      const branch = input.branch ?? record.result.source?.branch;
      return {
        runId: input.runId,
        environmentId: input.environmentId,
        projectId: input.projectId,
        repositoryKey: record.result.source?.repositoryKey ?? null,
        branch: branch != null && branch.length <= 512 ? branch : null,
        evidence: record.result.evidence.map(({ kind, id }) => ({ kind, id })),
        tests,
        testsOmitted: record.result.tests.length - tests.length,
        push: record.result.push,
        review: record.review,
        reviewer: record.reviewer,
      } satisfies LinkedAssignmentResult;
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const query = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
    { cursor }: CaptainAssignmentsInput,
    captainId: CaptainId | undefined,
    includeAttention: boolean,
  ) {
    const now = yield* DateTime.now;
    const freshSince = DateTime.formatIso(DateTime.subtract(now, { minutes: 2 }));
    const rows = yield* sql<{
      readonly open: 0 | 1;
      readonly actionable: 0 | 1;
      readonly extra: 0 | 1;
      readonly linkedResultJson: string | null;
      readonly resultPreview: string | null;
      readonly assignmentId: ThreadId | null;
      readonly attemptsJson: string;
      readonly id: string;
      readonly title: string;
      readonly updatedAt: string;
      readonly terminalAt: string | null;
      readonly sortAt: string;
      readonly kind: string;
      readonly status: string | null;
      readonly changesRequested: 0 | 1;
      readonly available: 0 | 1;
      readonly destinationProjection: 0 | 1;
      readonly requestId: string | null;
      readonly requestKind: string | null;
      readonly requestCreatedAt: string | null;
      readonly requestBlocking: 0 | 1 | null;
    }>`
      WITH conversations AS (
        SELECT id AS captain_id, primary_thread_id AS thread_id FROM captains
        UNION ALL
        SELECT captain.id, earlier.value FROM captains captain, json_each(captain.earlier_thread_ids) earlier
      ), assignments (
        id, captain_id, source_thread_id, environment_id, thread_id, run_id, title, kind, status,
        available, updated_at, owner_environment_id, receipt_key, destination_projection, linked_result_json, solo_lineage_json, solo_ordinal, terminal_at, task_id
      ) AS (
        SELECT CASE WHEN solo.command_id IS NOT NULL THEN 'solo:' || solo.command_id
          ELSE 'task:' || task.subagent_id END,
          conversation.captain_id, task.thread_id,
          COALESCE(json_extract(task.payload_json, '$.remoteChild.environmentId'), ${environmentId}),
          COALESCE(task.child_thread_id, json_extract(task.payload_json, '$.remoteChild.threadId')),
          COALESCE(
            (SELECT worker.run_id FROM orchestration_v2_projection_runs worker
              WHERE worker.thread_id = task.child_thread_id
                AND json_valid(worker.payload_json)
                AND json_extract(worker.payload_json, '$.delegatedTaskId') = task.subagent_id
              ORDER BY worker.ordinal DESC LIMIT 1),
            json_extract(task.payload_json, '$.remoteChild.runId')
          ),
          COALESCE(json_extract(task.payload_json, '$.title'), 'Delegated task'),
          'destination_accepted',
          CASE WHEN task.child_thread_id IS NULL AND task.status = 'failed'
            AND json_extract(task.payload_json, '$.remoteChild.stoppedThere') IS NOT 1
            THEN 'unknown' ELSE task.status END,
          CASE WHEN task.child_thread_id IS NOT NULL OR task.status IN ('completed', 'cancelled', 'interrupted')
            OR json_extract(task.payload_json, '$.remoteChild.stoppedThere') = 1 THEN 1
            ELSE task.status <> 'failed' AND task.updated_at >= ${freshSince} END, task.updated_at,
          COALESCE(json_extract(solo.intent_json, '$.sender.environmentId'), ${environmentId}),
          CASE WHEN solo.command_id IS NOT NULL THEN 'solo:' || json_extract(solo.receipt_json, '$.threadId') END, 0, json_extract(task.payload_json, '$.remoteChild.assignmentResult'), json_extract(solo.intent_json, '$.lineage'), solo.rowid,
          COALESCE(task.completed_at, task.started_at), task.subagent_id
        FROM conversations conversation
        JOIN orchestration_v2_projection_subagents task ON task.thread_id = conversation.thread_id
        LEFT JOIN duet_solo_launch_intents solo
          ON json_valid(solo.receipt_json) AND json_valid(solo.intent_json)
          AND json_extract(solo.receipt_json, '$.threadId') = json_extract(task.payload_json, '$.remoteChild.threadId')
          AND solo.captain_id = conversation.captain_id
          AND json_extract(solo.intent_json, '$.environmentId') = json_extract(task.payload_json, '$.remoteChild.environmentId')
          AND json_extract(solo.receipt_json, '$.runId') IS json_extract(task.payload_json, '$.remoteChild.runId')
        WHERE task.origin = 'app_owned'
        UNION ALL
        SELECT 'solo:' || solo.command_id, solo.captain_id, json_extract(solo.intent_json, '$.sender.threadId'),
          json_extract(solo.intent_json, '$.environmentId'), json_extract(solo.receipt_json, '$.threadId'),
          json_extract(solo.receipt_json, '$.runId'), json_extract(solo.intent_json, '$.launchTitle'),
          CASE WHEN solo.status = 'refused' THEN 'rejected'
            WHEN solo.receipt_json IS NOT NULL THEN 'destination_accepted' ELSE 'source_queued' END,
          CASE WHEN solo.status = 'refused' THEN 'failed' ELSE json_extract(solo.receipt_json, '$.status') END,
          solo.status = 'refused' OR solo.receipt_json IS NOT NULL, solo.checked_at,
          json_extract(solo.intent_json, '$.sender.environmentId'),
          'solo:' || COALESCE(json_extract(solo.receipt_json, '$.threadId'), solo.command_id), 0, NULL, json_extract(solo.intent_json, '$.lineage'), solo.rowid, solo.checked_at, NULL
        FROM duet_solo_launch_intents solo
        WHERE solo.status <> 'recorded' AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_subagents task
          WHERE task.thread_id = json_extract(solo.intent_json, '$.sender.threadId')
            AND json_extract(task.payload_json, '$.remoteChild.threadId') = json_extract(solo.receipt_json, '$.threadId')
            AND json_extract(task.payload_json, '$.remoteChild.environmentId') = json_extract(solo.intent_json, '$.environmentId')
            AND json_extract(task.payload_json, '$.remoteChild.runId') IS json_extract(solo.receipt_json, '$.runId')
        )
        UNION ALL
        SELECT 'scratch:' || scratch.request_id, scratch.source_captain_id, scratch.source_thread_id,
          scratch.destination_environment_id, json_extract(scratch.receipt_json, '$.launch.threadId'),
          json_extract(scratch.receipt_json, '$.launch.runId'),
          COALESCE(json_extract(scratch.receipt_json, '$.state.title'), 'Scratch'),
          CASE WHEN scratch.refused = 1 THEN 'rejected'
            WHEN scratch.receipt_json IS NOT NULL THEN 'destination_accepted' ELSE 'source_queued' END,
          CASE WHEN scratch.refused = 1 THEN 'failed'
            WHEN json_extract(scratch.receipt_json, '$.state.pendingRequestKind') IS NOT NULL THEN 'waiting'
            ELSE json_extract(scratch.receipt_json, '$.state.status') END,
          scratch.refused = 1 OR (scratch.status_available = 1 AND scratch.confirmed_at >= ${freshSince}),
          COALESCE(scratch.confirmed_at, scratch.first_attempt_at, captain.created_at),
          scratch.source_environment_id,
          'scratch:' || COALESCE(json_extract(scratch.receipt_json, '$.launch.threadId'), scratch.expected_thread_id), 0, NULL, NULL, NULL,
          CASE WHEN json_extract(scratch.receipt_json, '$.state.status') IN ('completed', 'failed', 'cancelled', 'interrupted', 'rolled_back')
            THEN COALESCE(
              json_extract(scratch.receipt_json, '$.state.latestRunCompletedAt'),
              json_extract(scratch.receipt_json, '$.acceptedAt')
            )
          END, NULL
        FROM captain_scratch_launches scratch
        JOIN captains captain ON captain.id = scratch.source_captain_id
        UNION ALL
        SELECT 'route:' || route.request_id, route.source_captain_id, route.source_thread_id,
          route.environment_id, route.thread_id, route.run_id, COALESCE(route.duet_name, route.duet_id),
          CASE WHEN route.failure_state = 'rejected' THEN 'rejected'
            WHEN route.message_id IS NOT NULL THEN 'destination_accepted' ELSE 'source_queued' END,
          CASE route.failure_state WHEN 'rejected' THEN 'failed' WHEN 'blocked' THEN 'blocked' ELSE route.status END,
          route.failure_state IS NOT NULL OR route.attempts = 0 OR (
            route.status_unavailable = 0 AND route.message_id IS NOT NULL
          ), COALESCE(route.settled_at, route.last_confirmed_at, route.sent_at),
          route.source_environment_id, 'route:' || COALESCE(route.message_id, route.expected_message_id), 0, NULL, NULL, NULL,
          COALESCE(route.settled_at, route.sent_at), NULL
        FROM chorus_delivery_intents route
        UNION ALL
        SELECT 'local-route:' || route.message_id, route.source_captain_id, route.source_thread_id,
          route.environment_id, route.thread_id, COALESCE(prompt.run_id, route.run_id),
          COALESCE(duet.name, route.duet_id), 'destination_accepted', NULL, 1, route.sent_at,
          ${environmentId}, NULL, 0, NULL, NULL, NULL, route.sent_at, NULL
        FROM chorus_routes route
        LEFT JOIN orchestration_v2_projection_messages prompt ON prompt.message_id = route.message_id
        LEFT JOIN captains duet ON duet.id = route.duet_id
        UNION ALL
        SELECT 'legacy-route:' || route.environment_id || ':' || route.message_id, route.source_captain_id, NULL,
          route.environment_id, route.thread_id, route.run_id, route.duet_name, 'destination_accepted',
          route.status, route.terminal = 1 OR route.checked_at >= ${freshSince}, route.sent_at,
          ${environmentId}, 'route:' || route.message_id, 0, NULL, NULL, NULL,
          CASE WHEN route.terminal = 1 THEN COALESCE(route.checked_at, route.sent_at) END, NULL
        FROM chorus_remote_routes route
        UNION ALL
        SELECT 'peer:' || peer.id, conversation.captain_id, peer.source_thread_id,
          peer.recipient_environment_id, peer.recipient_thread_id, prompt.run_id,
          -- Sender title is the recipient name here. The handoff's plain first line joins it in
          -- TypeScript per paged row (senderHandoffTitle), so same-recipient handoffs stay
          -- distinguishable without carrying message text through this query. The recipient
          -- projection below keeps this title and never carries the sender's first line.
          COALESCE(duet.name, json_extract(peer.message_json, '$.recipientName'), peer.recipient_captain_id),
          CASE WHEN peer.status = 'failed' THEN 'rejected'
            WHEN peer.status = 'sent' THEN 'source_queued' ELSE 'destination_accepted' END,
          -- A remote run is only live on its own machine. Once accepted there, the sender's
          -- Task is done; no local run will ever join this row.
          CASE WHEN peer.status = 'failed' THEN 'failed'
            WHEN prompt.run_id IS NOT NULL AND peer.recipient_environment_id = ${environmentId} THEN NULL
            WHEN peer.recipient_environment_id <> ${environmentId}
              AND peer.status IN ('delivered', 'read') THEN 'completed'
            ELSE 'queued' END,
          1, peer.created_at, peer.source_environment_id, 'peer:' || peer.id, 0, NULL, NULL, NULL, peer.created_at, NULL
        FROM captain_peer_messages peer
        JOIN conversations conversation ON conversation.thread_id = peer.source_thread_id
        LEFT JOIN orchestration_v2_projection_messages prompt
          ON prompt.message_id = 'captain-peer-handoff-message:' || peer.id
        LEFT JOIN captains duet ON duet.id = peer.recipient_captain_id
          AND peer.recipient_environment_id = ${environmentId}
        WHERE peer.source_environment_id = ${environmentId}
          AND json_extract(peer.message_json, '$.intent') = 'handoff'
          AND peer.status NOT IN ('pending_approval', 'dismissed')
        UNION ALL
        SELECT 'incoming-peer:' || peer.id,
          substr(peer.source_thread_id, 9, length(rtrim(peer.source_thread_id, '0123456789')) - 9),
          peer.source_thread_id, ${environmentId},
          peer.recipient_thread_id, prompt.run_id, duet.name,
          CASE WHEN peer.status = 'failed' THEN 'rejected' ELSE 'destination_accepted' END,
          CASE WHEN peer.status = 'failed' THEN 'failed' ELSE NULL END, 1,
          peer.created_at, peer.source_environment_id, 'peer:' || peer.id, 1, NULL, NULL, NULL, peer.created_at, NULL
        FROM captain_peer_messages peer
        JOIN conversations conversation ON conversation.thread_id = peer.recipient_thread_id
        JOIN captains duet ON duet.id = conversation.captain_id
        LEFT JOIN orchestration_v2_projection_messages prompt
          ON prompt.message_id = 'captain-peer-handoff-message:' || peer.id
        WHERE peer.recipient_environment_id = ${environmentId}
          AND peer.source_environment_id <> ${environmentId}
          AND json_extract(peer.message_json, '$.intent') = 'handoff'
          AND peer.status NOT IN ('pending_approval', 'dismissed')
        UNION ALL
        SELECT 'incoming-route:' || route.message_id,
          substr(route.source_thread_id, 9, length(rtrim(route.source_thread_id, '0123456789')) - 9),
          route.source_thread_id, ${environmentId}, route.thread_id,
          COALESCE(route.settled_run_id, route.run_id), duet.name, 'destination_accepted', NULL, 1, run.requested_at,
          route.source_environment_id, 'route:' || route.message_id, 1, NULL, NULL, NULL, NULL, NULL
        FROM chorus_incoming_routes route
        JOIN orchestration_v2_projection_runs run ON run.run_id = COALESCE(route.settled_run_id, route.run_id)
        JOIN conversations conversation ON conversation.thread_id = route.thread_id
        JOIN captains duet ON duet.id = conversation.captain_id
        WHERE route.source_thread_id GLOB 'captain:*:[0-9]*' AND route.source_environment_id IS NOT NULL
        UNION ALL
        SELECT 'incoming-solo:' || solo.command_id,
          substr(solo.source_thread_id, 9, length(rtrim(solo.source_thread_id, '0123456789')) - 9),
          solo.source_thread_id, ${environmentId}, execution.thread_id,
          COALESCE(
            (SELECT latest.run_id FROM orchestration_v2_projection_runs latest
              WHERE latest.thread_id = execution.thread_id ORDER BY latest.ordinal DESC LIMIT 1),
            json_extract(solo.launch_json, '$.runId')
          ), execution.title, 'destination_accepted',
          NULL, 1, execution.created_at, solo.source_environment_id, 'solo:' || execution.thread_id, 1, NULL, solo.lineage_json, solo.rowid, execution.created_at, NULL
        FROM duet_solo_launch_receipts solo
        JOIN orchestration_v2_projection_threads execution ON execution.thread_id = json_extract(solo.launch_json, '$.threadId')
        WHERE solo.source_thread_id GLOB 'captain:*:[0-9]*'
        UNION ALL
        SELECT 'incoming-scratch:' || scratch.command_id,
          substr(scratch.source_thread_id, 9, length(rtrim(scratch.source_thread_id, '0123456789')) - 9),
          scratch.source_thread_id, ${environmentId}, json_extract(scratch.launch_json, '$.threadId'),
          COALESCE(
            (SELECT latest.run_id FROM orchestration_v2_projection_runs latest
              WHERE latest.thread_id = json_extract(scratch.launch_json, '$.threadId')
              ORDER BY latest.ordinal DESC LIMIT 1),
            json_extract(scratch.launch_json, '$.runId')
          ), scratch.title, 'destination_accepted',
          NULL, 1, scratch.accepted_at, scratch.source_environment_id,
          'scratch:' || json_extract(scratch.launch_json, '$.threadId'), 1, NULL, NULL, NULL, scratch.accepted_at, NULL
        FROM captain_scratch_launch_receipts scratch
        WHERE scratch.source_thread_id GLOB 'captain:*:[0-9]*'
      ), facts AS (
        SELECT assignments.id, task_id, captain_id AS captainId, source_thread_id AS sourceThreadId,
          owner_environment_id AS ownerEnvironmentId, receipt_key AS receiptKey,
          destination_projection AS destinationProjection,
          environment_id AS environmentId, assignments.thread_id AS threadId,
          assignments.run_id AS runId, substr(assignments.title, 1, 256) AS title, assignments.kind,
          CASE WHEN run.status = 'queued' AND json_extract(run.payload_json, '$.queueHeld') = 1
            THEN 'blocked' ELSE COALESCE(run.status, assignments.status) END AS status, available,
          linked_result_json AS linkedResultJson,
          CASE WHEN solo_ordinal IS NOT NULL
            THEN COALESCE(json_extract(solo_lineage_json, '$.assignmentId'), substr(receipt_key, 6))
          END AS assignmentId,
          json_extract(solo_lineage_json, '$.previous') AS previousAttempt,
          solo_ordinal AS attemptOrdinal,
          max(assignments.updated_at, COALESCE(run.completed_at, ''), COALESCE(record.updated_at, '')) AS updatedAt,
          CASE WHEN COALESCE(run.status, assignments.status) IN ('completed', 'failed', 'cancelled', 'interrupted', 'rolled_back')
            THEN COALESCE(NULLIF(run.completed_at, ''), NULLIF(run.requested_at, ''), assignments.terminal_at)
          END AS terminalAt,
          CASE WHEN json_extract(record.integration_json, '$.outcome') = 'conflicted' THEN 'integration_conflicted'
            WHEN json_extract(record.integration_json, '$.outcome') = 'failed' THEN 'integration_failed'
            WHEN record.integration_json IS NOT NULL THEN 'integrated'
            WHEN COALESCE(record.review, json_extract(linked_result_json, '$.review'))
              IN ('approved', 'discarded') THEN 'reviewed'
            WHEN record.run_id IS NOT NULL OR linked_result_json IS NOT NULL THEN 'result_produced' ELSE 'none' END AS settlement,
          (record.integration_json IS NULL AND
            COALESCE(record.review, json_extract(linked_result_json, '$.review')) IS 'changes_requested'
          ) AS changesRequested,
          request.runtime_request_id AS requestId, request.kind AS requestKind,
          request.created_at AS requestCreatedAt,
          json_extract(request.payload_json, '$.responseCapability.type') IS NOT 'message' AS requestBlocking
        FROM assignments
        LEFT JOIN orchestration_v2_projection_runs run
          ON assignments.environment_id = ${environmentId}
          AND run.run_id = assignments.run_id AND run.thread_id = assignments.thread_id
        LEFT JOIN captain_assignment_results record ON record.run_id = run.run_id
        LEFT JOIN orchestration_v2_projection_runtime_requests request ON request.runtime_request_id = (
          SELECT pending.runtime_request_id FROM orchestration_v2_projection_runtime_requests pending
          JOIN orchestration_v2_projection_nodes node ON node.node_id = pending.node_id
          WHERE pending.thread_id = run.thread_id AND pending.status = 'pending' AND node.run_id = run.run_id
            AND pending.kind NOT IN ('auth_refresh', 'dynamic_tool_call')
          ORDER BY pending.created_at, pending.runtime_request_id LIMIT 1
        )
      ), ranked AS (
        SELECT *, (requestId IS NOT NULL OR settlement = 'result_produced' OR
          (settlement = 'none' AND kind <> 'rejected' AND
            COALESCE(status, '') NOT IN ('completed', 'failed', 'cancelled', 'interrupted', 'rolled_back', 'deleted'))
        ) AS open,
          (requestId IS NOT NULL OR (settlement = 'result_produced' AND changesRequested = 0))
            AS actionable FROM facts
      ), grouped AS (
        SELECT *,
          CASE WHEN open = 1 THEN updatedAt ELSE COALESCE(terminalAt, updatedAt) END AS sortAt,
          row_number() OVER (assignment ORDER BY attemptOrdinal DESC) AS attemptRank
        FROM ranked
        WINDOW assignment AS (
          PARTITION BY ownerEnvironmentId, captainId, destinationProjection, COALESCE(assignmentId, id)
        )
      ), first_page AS (
        SELECT * FROM grouped
        WHERE attemptRank = 1 AND ${
          captainId === undefined
            ? sql`1 = 1`
            : sql`captainId = ${captainId} AND ownerEnvironmentId = ${environmentId}`
        }
        AND (${
          cursor === undefined
            ? sql`1 = 1`
            : sql`open < ${Number(cursor.open)} OR
              (open = ${Number(cursor.open)} AND (sortAt < ${cursor.updatedAt} OR
                (sortAt = ${cursor.updatedAt} AND id > ${cursor.id})))`
        })
        ORDER BY open DESC, sortAt DESC, id LIMIT ${pageSize + 1}
      )
      ${
        includeAttention
          ? sql`, attention_page AS (
              SELECT * FROM grouped
              WHERE attemptRank = 1 AND EXISTS (SELECT 1 FROM first_page LIMIT 1 OFFSET ${pageSize})
                AND open = 1
                AND id NOT IN (
                  SELECT id FROM first_page ORDER BY open DESC, sortAt DESC, id LIMIT ${pageSize}
                )
              ORDER BY actionable DESC, updatedAt DESC, id LIMIT ${pageSize + 1}
            ), limited AS (
              SELECT *, 0 AS extra, 0 AS attentionOrder FROM first_page
              UNION ALL SELECT *, 1 AS extra, actionable AS attentionOrder FROM attention_page
            )`
          : sql`, limited AS (
              SELECT *, 0 AS extra FROM first_page
            )`
      }
      , needed_attempts AS (
        SELECT DISTINCT ownerEnvironmentId, captainId, destinationProjection, assignmentId AS groupKey
        FROM limited
        WHERE assignmentId IS NOT NULL
      ), attempt_rows AS (
        SELECT grouped.ownerEnvironmentId, grouped.captainId, grouped.destinationProjection,
          COALESCE(grouped.assignmentId, grouped.id) AS groupKey,
          row_number() OVER (assignment ORDER BY attemptOrdinal DESC) AS latestAttemptRank,
          json_group_array(json_object(
            'id', grouped.id, 'environmentId', grouped.environmentId, 'threadId', grouped.threadId,
            'runId', grouped.runId, 'delivery', grouped.kind, 'status', grouped.status,
            'blocked', grouped.requestId IS NOT NULL AND grouped.requestBlocking = 1,
            'previous', json(grouped.previousAttempt), 'linkedResult', json(grouped.linkedResultJson)
          )) OVER (assignment ORDER BY attemptOrdinal ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
            AS attemptsJson
        FROM grouped
        JOIN needed_attempts AS needed
          ON needed.ownerEnvironmentId = grouped.ownerEnvironmentId
          AND needed.captainId = grouped.captainId
          AND needed.destinationProjection = grouped.destinationProjection
          AND needed.groupKey = COALESCE(grouped.assignmentId, grouped.id)
        WINDOW assignment AS (
          PARTITION BY grouped.ownerEnvironmentId, grouped.captainId, grouped.destinationProjection,
            COALESCE(grouped.assignmentId, grouped.id)
        )
      ), attempt_lists AS (
        SELECT ownerEnvironmentId, captainId, destinationProjection, groupKey, attemptsJson
        FROM attempt_rows
        WHERE latestAttemptRank = 1
      )
      SELECT limited.*, COALESCE(attempt_lists.attemptsJson, '[]') AS attemptsJson,
        json_extract(task.payload_json, '$.runId') AS sourceRunId,
        CASE WHEN limited.status IN ('completed', 'failed', 'cancelled', 'interrupted')
          THEN COALESCE(
            NULLIF(
              NULLIF(trim(substr(json_extract(task.payload_json, '$.result'), 1, 320), char(9,10,13,32)), ''),
              'Child task completed without an assistant result.'
            ),
            CASE WHEN limited.environmentId = ${environmentId} AND limited.status = 'completed'
              AND task.child_thread_id = limited.threadId THEN (
              SELECT substr(trim(json_extract(item.payload_json, '$.text')), 1, 320)
              FROM orchestration_v2_projection_turn_items item
              WHERE item.thread_id = limited.threadId AND item.run_id = limited.runId
                AND item.type = 'assistant_message' AND item.status = 'completed'
                AND item.parent_item_id IS NULL AND json_valid(item.payload_json)
                AND COALESCE(json_extract(item.payload_json, '$.streaming'), 0) = 0
                AND json_extract(item.payload_json, '$.delivery') IS NULL
                AND COALESCE(json_extract(item.payload_json, '$.phase'), 'final_answer') = 'final_answer'
                AND trim(json_extract(item.payload_json, '$.text'), char(9,10,13,32)) <> ''
              ORDER BY item.ordinal DESC LIMIT 1
            ) END
          ) END AS resultPreview
      FROM limited
      LEFT JOIN orchestration_v2_projection_subagents task
        ON task.subagent_id = limited.task_id AND task.thread_id = limited.sourceThreadId
      LEFT JOIN attempt_lists
        ON attempt_lists.ownerEnvironmentId = limited.ownerEnvironmentId
        AND attempt_lists.captainId = limited.captainId
        AND attempt_lists.destinationProjection = limited.destinationProjection
        AND attempt_lists.groupKey = COALESCE(limited.assignmentId, limited.id)
      ${
        includeAttention
          ? sql`ORDER BY extra, attentionOrder DESC, open DESC, sortAt DESC, id`
          : sql`ORDER BY open DESC, sortAt DESC, id`
      }
    `;
    const first = rows.filter(({ extra }) => extra === 0);
    const extra = rows.filter(({ extra }) => extra === 1);
    const visibleRows = [...first.slice(0, pageSize), ...extra.slice(0, pageSize)];
    // Sender-only preview texts for this page alone. They exist only to title each sender row
    // and never reach the returned page.
    const senderPeerIds = visibleRows.flatMap(({ id, destinationProjection }) =>
      destinationProjection === 0 && id.startsWith("peer:") ? [id.slice("peer:".length)] : [],
    );
    const previewByPeerId = new Map<string, string>();
    if (senderPeerIds.length > 0) {
      const previewRows = yield* sql<{ readonly id: string; readonly text: string | null }>`
        SELECT id, json_extract(message_json, '$.text') AS text FROM captain_peer_messages
        WHERE id IN ${sql.in(senderPeerIds)} AND source_environment_id = ${environmentId}
      `;
      for (const { id, text } of previewRows) {
        if (text !== null) previewByPeerId.set(id, text);
      }
    }
    const assignments = yield* Effect.forEach(
      visibleRows,
      Effect.fnUntraced(function* ({
        assignmentId,
        attemptsJson,
        changesRequested,
        linkedResultJson,
        resultPreview,
        terminalAt,
        ...row
      }) {
        const peerId =
          row.destinationProjection === 0 && row.id.startsWith("peer:")
            ? row.id.slice("peer:".length)
            : null;
        return yield* decodeAssignment({
          ...row,
          ...(resultPreview ? { resultPreview } : {}),
          ...(terminalAt === null ? {} : { terminalAt }),
          title: senderHandoffTitle(
            row.title,
            peerId === null ? null : (previewByPeerId.get(peerId) ?? null),
          ),
          ...(changesRequested === 1 ? { changesRequested: true } : {}),
          ...(assignmentId === null
            ? {}
            : {
                assignmentId,
                attempts: (yield* decodeAttemptRows(attemptsJson)).map(
                  ({ status, blocked, linkedResult, ...attempt }) => ({
                    ...attempt,
                    execution: blocked === 1 ? "blocked" : executionState(status),
                    ...(linkedResult === null ? {} : { linkedResult }),
                  }),
                ),
              }),
          ...(linkedResultJson === null
            ? {}
            : { linkedResult: yield* decodeJson(linkedResultJson) }),
          delivery: row.kind,
          execution:
            row.requestId !== null && row.requestBlocking === 1
              ? "blocked"
              : executionState(row.status),
          statusAvailable: row.available === 1,
          destinationProjection: row.destinationProjection === 1,
          pendingRequest:
            row.requestId === null
              ? null
              : { id: row.requestId, kind: row.requestKind, createdAt: row.requestCreatedAt },
        });
      }),
    );
    const last = first[pageSize - 1];
    return {
      assignments,
      nextCursor:
        first.length <= pageSize || last === undefined
          ? null
          : { open: last.open === 1, updatedAt: last.sortAt, id: last.id },
      ...(extra[pageSize]?.actionable === 1 ? { attentionTruncated: true as const } : {}),
    } satisfies CaptainAssignmentsPage;
  });

  const page = Effect.fn("CaptainService.assignmentsPage")(
    (environmentId: EnvironmentId, input: CaptainAssignmentsInput, captainId?: CaptainId) =>
      query(environmentId, input, captainId, false).pipe(NodeSqliteClient.readOnly),
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  // The first page is shared by every Duet, so open work on later pages rides along with it,
  // requests and results awaiting review first, bounded by the page size.
  const livePage = Effect.fn("CaptainService.liveAssignments")(
    (environmentId: EnvironmentId) =>
      query(environmentId, {}, undefined, true).pipe(NodeSqliteClient.readOnly),
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const ownsLocalAssignment = Effect.fn("CaptainService.ownsLocalAssignment")(
    function* (captainId: CaptainId, { threadId, runId }: CaptainAssignmentExecutionInput) {
      const [row] = yield* sql`
        SELECT 1
        FROM orchestration_v2_projection_runs run
        JOIN orchestration_v2_projection_threads child ON child.thread_id = run.thread_id
        JOIN orchestration_v2_projection_subagents task
          ON task.child_thread_id = run.thread_id
          AND task.subagent_id = json_extract(run.payload_json, '$.delegatedTaskId')
        JOIN captains captain ON captain.id = ${captainId}
        WHERE run.thread_id = ${threadId} AND run.run_id = ${runId}
          AND child.deleted_at IS NULL AND task.origin = 'app_owned'
          AND (task.thread_id = captain.primary_thread_id OR task.thread_id IN (
            SELECT value FROM json_each(captain.earlier_thread_ids)
          ))
      `;
      return row !== undefined;
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const execution = Effect.fn("CaptainService.assignmentExecution")(
    function* (input: CaptainAssignmentExecutionInput) {
      const [row] = yield* sql<{
        readonly attemptId: string | null;
        readonly attemptProvider: string | null;
        readonly attemptStatus: string | null;
        readonly attemptStartedAt: string | null;
        readonly attemptCompletedAt: string | null;
        readonly workspace: string | null;
        readonly permissions: string | null;
        readonly status: string;
      }>`
      SELECT thread.project_id AS projectId, run.provider AS providerInstanceId,
        run.status, run.requested_at AS requestedAt, run.completed_at AS completedAt,
        json_extract(run.payload_json, '$.startedAt') AS startedAt,
        attempt.attempt_id AS attemptId, attempt.provider AS attemptProvider,
        attempt.status AS attemptStatus, json_extract(attempt.payload_json, '$.startedAt') AS attemptStartedAt,
        json_extract(attempt.payload_json, '$.completedAt') AS attemptCompletedAt,
        json_extract(attempt.payload_json, '$.assignmentStart.permissions') AS permissions,
        json_extract(attempt.payload_json, '$.assignmentStart.workspace') AS workspace
      FROM orchestration_v2_projection_runs run
      JOIN orchestration_v2_projection_threads thread ON thread.thread_id = run.thread_id
      LEFT JOIN orchestration_v2_projection_run_attempts attempt ON attempt.attempt_id = (
        SELECT a.attempt_id FROM orchestration_v2_projection_run_attempts a
        WHERE a.run_id = run.run_id AND ${input.attemptId === undefined ? sql`1 = 1` : sql`a.attempt_id = ${input.attemptId}`}
        ORDER BY a.attempt_ordinal DESC LIMIT 1
      )
      WHERE run.thread_id = ${input.threadId} AND run.run_id = ${input.runId}
    `;
      if (row === undefined || (input.attemptId !== undefined && row.attemptId === null))
        return yield* runNotFound();
      return yield* decodeExecution({
        ...row,
        state: executionState(row.status),
        attempt:
          row.attemptId === null
            ? null
            : {
                id: row.attemptId,
                providerInstanceId: row.attemptProvider,
                status: row.attemptStatus,
                startedAt: row.attemptStartedAt,
                completedAt: row.attemptCompletedAt,
                permissions: row.permissions === null ? null : yield* decodeJson(row.permissions),
                workspace: row.workspace === null ? null : yield* decodeJson(row.workspace),
              },
        record: yield* getRecord(input),
      });
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const record = Effect.fn("CaptainService.recordAssignmentResult")(
    function* (input: CaptainAssignmentRecordInput) {
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const current = yield* getRecord(input);
          const now = DateTime.formatIso(yield* DateTime.now);
          const { change, threadId, runId, expectedRevision } = input;
          // A retry after a lost reply finds its own change already stored.
          if (current !== null && alreadyApplied(current, change)) return current;
          if (change.kind === "produce") {
            if (current !== null || expectedRevision !== 0) return yield* conflict();
            const json = yield* encodeResult(change.result);
            const [inserted] = yield* sql`
          INSERT INTO captain_assignment_results (thread_id, run_id, result_json, revision, updated_at)
          SELECT thread_id, run_id, ${json}, 1, ${now}
          FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId} AND run_id = ${runId}
          ON CONFLICT DO NOTHING RETURNING run_id
        `;
            if (inserted === undefined) return yield* runNotFound();
          } else {
            if (current === null) return yield* conflict();
            let integration =
              current.integration === null ? null : yield* encodeIntegration(current.integration);
            if (change.kind === "integrate") {
              const next = change.integration;
              const receipt = next.receipt;
              const prior =
                receipt === undefined
                  ? undefined
                  : current.integrationAttempts?.find(
                      (attempt) => attempt.receipt?.id === receipt.id,
                    );
              if (
                prior !== undefined &&
                sameIntegration(prior, next) &&
                (next.deploymentReceipt === undefined ||
                  prior.deploymentReceipt === next.deploymentReceipt)
              )
                return current;
              if (current.revision !== expectedRevision) return yield* conflict();
              integration = yield* encodeIntegration(next);
              if (current.integration?.commit != null) {
                if (
                  !sameIntegration(current.integration, next) ||
                  current.integration.deploymentReceipt !== undefined ||
                  next.deploymentReceipt === undefined
                )
                  return yield* conflict();
                yield* sql`
                  UPDATE captain_assignment_integrations SET integration_json = ${integration}
                  WHERE run_id = ${runId} AND revision = (
                    SELECT max(revision) FROM captain_assignment_integrations WHERE run_id = ${runId}
                  )
                `;
              } else {
                if (prior !== undefined || current.review === "discarded") return yield* conflict();
                if (receipt === undefined)
                  return yield* new CaptainError({
                    code: "invalid_request",
                    message: "An integration attempt requires a receipt.",
                  });
                const branch = next.targetBranch?.replace(/^refs\/heads\//u, "");
                const claimedBase = next.commit === null ? null : next.baseCommit;
                if (
                  next.commit !== null &&
                  (branch == null ||
                    branch === "" ||
                    branch.startsWith("refs/") ||
                    claimedBase == null)
                )
                  return yield* new CaptainError({
                    code: "invalid_request",
                    message: "A landing requires its target branch and base commit.",
                  });
                const [execution] = yield* sql<{ projectId: string }>`
                  SELECT project_id AS projectId FROM orchestration_v2_projection_threads
                  WHERE thread_id = ${threadId}
                `;
                if (execution === undefined) return yield* runNotFound();
                const repository = current.result.source?.repositoryKey ?? null;
                // SQLite claims a branch base for the whole repository in the same transaction as the receipt.
                const [attempt] = yield* sql`
                  INSERT INTO captain_assignment_integrations
                    (run_id, revision, receipt_id, integration_json, project_id, repository_key, target_branch, claimed_base)
                  VALUES (${runId}, ${expectedRevision + 1}, ${receipt.id}, ${integration},
                    ${execution.projectId}, ${repository}, ${branch ?? null}, ${claimedBase ?? null})
                  ON CONFLICT DO NOTHING RETURNING run_id
                `;
                if (attempt === undefined)
                  return yield* new CaptainError({
                    code: "conflict",
                    message:
                      "This target branch base already has a landing. Check the current branch and retry.",
                  });
              }
            } else if (
              current.revision !== expectedRevision ||
              current.review === "discarded" ||
              (current.integration?.commit != null && current.review === "approved")
            )
              return yield* conflict();
            const review = change.kind === "review" ? change.decision : current.review;
            const reviewer =
              change.kind === "review" ? (change.reviewer ?? null) : current.reviewer;
            const reviewerJson = reviewer === null ? null : yield* encodeReviewer(reviewer);
            const [updated] = yield* sql`
          UPDATE captain_assignment_results SET review = ${review}, reviewer_json = ${reviewerJson},
            integration_json = ${integration}, revision = revision + 1, updated_at = ${now}
          WHERE thread_id = ${threadId} AND run_id = ${runId} AND revision = ${expectedRevision}
          RETURNING run_id
        `;
            if (updated === undefined) return yield* conflict();
          }
          const result = yield* getRecord(input);
          if (result === null) return yield* runNotFound();
          return result;
        }).pipe(Effect.tap(() => invalidate)),
      );
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  return {
    page,
    livePage,
    execution,
    record,
    ownsLocalAssignment,
    linkedResult,
  };
});
