import {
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
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { captainUnavailable } from "./CaptainStore.ts";

const decodeAssignment = Schema.decodeUnknownEffect(CaptainAssignmentSummary);
const decodeExecution = Schema.decodeUnknownEffect(CaptainAssignmentExecution);
const decodeRecord = Schema.decodeUnknownEffect(CaptainAssignmentResultRecord);
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const resultSchema = Schema.fromJsonString(CaptainAssignmentResultRecord.fields.result);
const integrationSchema = Schema.fromJsonString(CaptainAssignmentResultRecord.fields.integration);
const encodeResult = Schema.encodeEffect(resultSchema);
const decodeResult = Schema.decodeUnknownEffect(resultSchema);
const encodeIntegration = Schema.encodeEffect(integrationSchema);
const decodeIntegration = Schema.decodeUnknownEffect(integrationSchema);
const pageSize = 50;

interface ResultRow {
  readonly resultJson: string;
  readonly integrationJson: string | null;
  readonly review: string | null;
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
      return current.review === change.decision;
    case "integrate":
      return JSON.stringify(current.integration) === JSON.stringify(change.integration);
  }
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

export const makeCaptainAssignments = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const getRecord = Effect.fnUntraced(function* (input: CaptainAssignmentExecutionInput) {
    const [row] = yield* sql<ResultRow>`
      SELECT result_json AS resultJson, integration_json AS integrationJson, review, revision,
        updated_at AS updatedAt
      FROM captain_assignment_results
      WHERE thread_id = ${input.threadId} AND run_id = ${input.runId}
    `;
    if (row === undefined) return null;
    return yield* decodeRecord({
      result: yield* decodeResult(row.resultJson),
      review: row.review,
      integration:
        row.integrationJson === null ? null : yield* decodeIntegration(row.integrationJson),
      revision: row.revision,
      updatedAt: row.updatedAt,
    });
  });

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
      readonly id: string;
      readonly updatedAt: string;
      readonly kind: string;
      readonly status: string | null;
      readonly changesRequested: 0 | 1;
      readonly available: 0 | 1;
      readonly destinationProjection: 0 | 1;
      readonly requestId: string | null;
      readonly requestKind: string | null;
      readonly requestBlocking: 0 | 1 | null;
    }>`
      WITH conversations AS (
        SELECT id AS captain_id, primary_thread_id AS thread_id FROM captains
        UNION ALL
        SELECT captain.id, earlier.value FROM captains captain, json_each(captain.earlier_thread_ids) earlier
      ), assignments (
        id, captain_id, source_thread_id, environment_id, thread_id, run_id, title, kind, status,
        available, updated_at, owner_environment_id, receipt_key, destination_projection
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
          CASE WHEN solo.command_id IS NOT NULL THEN 'solo:' || solo.command_id END, 0
        FROM conversations conversation
        JOIN orchestration_v2_projection_subagents task ON task.thread_id = conversation.thread_id
        LEFT JOIN duet_solo_launch_intents solo
          ON solo.command_id = json_extract(task.payload_json, '$.remoteChild.threadId')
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
          'solo:' || solo.command_id, 0
        FROM duet_solo_launch_intents solo
        WHERE solo.status <> 'recorded' AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_subagents task
          WHERE task.thread_id = json_extract(solo.intent_json, '$.sender.threadId')
            AND json_extract(task.payload_json, '$.remoteChild.threadId') = solo.command_id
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
          'scratch:' || COALESCE(json_extract(scratch.receipt_json, '$.launch.threadId'), scratch.expected_thread_id), 0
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
          route.source_environment_id, 'route:' || COALESCE(route.message_id, route.expected_message_id), 0
        FROM chorus_delivery_intents route
        UNION ALL
        SELECT 'local-route:' || route.message_id, route.source_captain_id, route.source_thread_id,
          route.environment_id, route.thread_id, COALESCE(prompt.run_id, route.run_id),
          COALESCE(duet.name, route.duet_id), 'destination_accepted', NULL, 1, route.sent_at,
          ${environmentId}, NULL, 0
        FROM chorus_routes route
        LEFT JOIN orchestration_v2_projection_messages prompt ON prompt.message_id = route.message_id
        LEFT JOIN captains duet ON duet.id = route.duet_id
        UNION ALL
        SELECT 'legacy-route:' || route.environment_id || ':' || route.message_id, route.source_captain_id, NULL,
          route.environment_id, route.thread_id, route.run_id, route.duet_name, 'destination_accepted',
          route.status, route.terminal = 1 OR route.checked_at >= ${freshSince}, route.sent_at,
          ${environmentId}, 'route:' || route.message_id, 0
        FROM chorus_remote_routes route
        UNION ALL
        SELECT 'incoming-route:' || route.message_id,
          substr(route.source_thread_id, 9, length(rtrim(route.source_thread_id, '0123456789')) - 9),
          route.source_thread_id, ${environmentId}, route.thread_id,
          COALESCE(route.settled_run_id, route.run_id), duet.name, 'destination_accepted', NULL, 1, run.requested_at,
          route.source_environment_id, 'route:' || route.message_id, 1
        FROM chorus_incoming_routes route
        JOIN orchestration_v2_projection_runs run ON run.run_id = COALESCE(route.settled_run_id, route.run_id)
        JOIN conversations conversation ON conversation.thread_id = route.thread_id
        JOIN captains duet ON duet.id = conversation.captain_id
        WHERE route.source_thread_id GLOB 'captain:*:[0-9]*' AND route.source_environment_id IS NOT NULL
        UNION ALL
        SELECT 'incoming-solo:' || solo.command_id,
          substr(solo.source_thread_id, 9, length(rtrim(solo.source_thread_id, '0123456789')) - 9),
          solo.source_thread_id, ${environmentId}, execution.thread_id,
          json_extract(solo.launch_json, '$.runId'), execution.title, 'destination_accepted',
          NULL, 1, execution.created_at, solo.source_environment_id, 'solo:' || solo.command_id, 1
        FROM duet_solo_launch_receipts solo
        JOIN orchestration_v2_projection_threads execution ON execution.thread_id = json_extract(solo.launch_json, '$.threadId')
        WHERE solo.source_thread_id GLOB 'captain:*:[0-9]*'
        UNION ALL
        SELECT 'incoming-scratch:' || scratch.command_id,
          substr(scratch.source_thread_id, 9, length(rtrim(scratch.source_thread_id, '0123456789')) - 9),
          scratch.source_thread_id, ${environmentId}, json_extract(scratch.launch_json, '$.threadId'),
          json_extract(scratch.launch_json, '$.runId'), scratch.title, 'destination_accepted',
          NULL, 1, scratch.accepted_at, scratch.source_environment_id,
          'scratch:' || json_extract(scratch.launch_json, '$.threadId'), 1
        FROM captain_scratch_launch_receipts scratch
        WHERE scratch.source_thread_id GLOB 'captain:*:[0-9]*'
      ), facts AS (
        SELECT assignments.id, captain_id AS captainId, source_thread_id AS sourceThreadId,
          owner_environment_id AS ownerEnvironmentId, receipt_key AS receiptKey,
          destination_projection AS destinationProjection,
          environment_id AS environmentId, assignments.thread_id AS threadId,
          assignments.run_id AS runId, substr(assignments.title, 1, 256) AS title, assignments.kind,
          CASE WHEN run.status = 'queued' AND json_extract(run.payload_json, '$.queueHeld') = 1
            THEN 'blocked' ELSE COALESCE(run.status, assignments.status) END AS status, available,
          max(assignments.updated_at, COALESCE(run.completed_at, ''), COALESCE(record.updated_at, '')) AS updatedAt,
          CASE WHEN record.integration_json IS NOT NULL THEN 'integrated'
            WHEN record.review = 'approved' THEN 'reviewed'
            WHEN record.run_id IS NOT NULL THEN 'result_produced' ELSE 'none' END AS settlement,
          (record.integration_json IS NULL AND record.review IS 'changes_requested') AS changesRequested,
          request.runtime_request_id AS requestId, request.kind AS requestKind,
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
      ), first_page AS (
        SELECT * FROM ranked
        WHERE ${
          captainId === undefined
            ? sql`1 = 1`
            : sql`captainId = ${captainId} AND ownerEnvironmentId = ${environmentId}`
        }
        AND (${
          cursor === undefined
            ? sql`1 = 1`
            : sql`open < ${Number(cursor.open)} OR
              (open = ${Number(cursor.open)} AND (updatedAt < ${cursor.updatedAt} OR
                (updatedAt = ${cursor.updatedAt} AND id > ${cursor.id})))`
        })
        ORDER BY open DESC, updatedAt DESC, id LIMIT ${pageSize + 1}
      )
      ${
        includeAttention
          ? sql`, attention_page AS (
              SELECT * FROM ranked
              WHERE EXISTS (SELECT 1 FROM first_page LIMIT 1 OFFSET ${pageSize})
                AND open = 1
                AND id NOT IN (
                  SELECT id FROM first_page ORDER BY open DESC, updatedAt DESC, id LIMIT ${pageSize}
                )
              ORDER BY actionable DESC, updatedAt DESC, id LIMIT ${pageSize + 1}
            )
            SELECT *, 0 AS extra, 0 AS attentionOrder FROM first_page
            UNION ALL SELECT *, 1 AS extra, actionable AS attentionOrder FROM attention_page
            ORDER BY extra, attentionOrder DESC, open DESC, updatedAt DESC, id`
          : sql`SELECT *, 0 AS extra FROM first_page ORDER BY open DESC, updatedAt DESC, id`
      }
    `;
    const first = rows.filter(({ extra }) => extra === 0);
    const extra = rows.filter(({ extra }) => extra === 1);
    const visibleRows = [...first.slice(0, pageSize), ...extra.slice(0, pageSize)];
    const assignments = yield* Effect.forEach(visibleRows, ({ changesRequested, ...row }) =>
      decodeAssignment({
        ...row,
        ...(changesRequested === 1 ? { changesRequested: true } : {}),
        delivery: row.kind,
        execution:
          row.requestId !== null && row.requestBlocking === 1
            ? "blocked"
            : executionState(row.status),
        statusAvailable: row.available === 1,
        destinationProjection: row.destinationProjection === 1,
        pendingRequest:
          row.requestId === null ? null : { id: row.requestId, kind: row.requestKind },
      }),
    );
    const last = first[pageSize - 1];
    return {
      assignments,
      nextCursor:
        first.length <= pageSize || last === undefined
          ? null
          : { open: last.open === 1, updatedAt: last.updatedAt, id: last.id },
      ...(extra[pageSize]?.actionable === 1 ? { attentionTruncated: true as const } : {}),
    } satisfies CaptainAssignmentsPage;
  });

  const page = Effect.fn("CaptainService.assignmentsPage")(
    (environmentId: EnvironmentId, input: CaptainAssignmentsInput, captainId?: CaptainId) =>
      query(environmentId, input, captainId, false),
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  // The first page is shared by every Duet, so open work on later pages rides along with it,
  // requests and results awaiting review first, bounded by the page size.
  const livePage = Effect.fn("CaptainService.liveAssignments")(
    (environmentId: EnvironmentId) => query(environmentId, {}, undefined, true),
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
            if (current === null || current.revision !== expectedRevision) return yield* conflict();
            if (current.integration !== null) {
              if (
                change.kind !== "integrate" ||
                change.integration.commit !== current.integration.commit ||
                current.integration.deploymentReceipt !== undefined ||
                change.integration.deploymentReceipt === undefined
              )
                return yield* conflict();
            }
            const integration =
              change.kind === "integrate" ? yield* encodeIntegration(change.integration) : null;
            const review = change.kind === "review" ? change.decision : current.review;
            const [updated] = yield* sql`
          UPDATE captain_assignment_results SET review = ${review}, integration_json = ${integration},
            revision = revision + 1, updated_at = ${now}
          WHERE thread_id = ${threadId} AND run_id = ${runId} AND revision = ${expectedRevision}
          RETURNING run_id
        `;
            if (updated === undefined) return yield* conflict();
          }
          const result = yield* getRecord(input);
          if (result === null) return yield* runNotFound();
          return result;
        }),
      );
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  return { page, livePage, execution, record, ownsLocalAssignment };
});
