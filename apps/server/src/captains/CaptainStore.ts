import { LoadBalancingWeights } from "@t3tools/contracts/settings";
import {
  Captain,
  FleetExecutionCapabilities,
  FleetProjectId,
  type FleetEnvironmentCapabilities,
  type FleetProjectOwnershipInput,
  type FleetProjectOwnership,
  FleetProjectOwnershipTransfer,
  type FleetProjectRecord,
  fleetProjectIdForProject,
  CaptainDocument,
  CaptainDocumentName,
  type CaptainContinuityInput,
  type CaptainContinuityResult,
  CaptainError,
  CaptainHandoffFacts,
  type CaptainConversationEndReason,
  type CaptainHandoffRecovery,
  type CaptainHandoffRecoveryFailureCode,
  CaptainMemory,
  ChatAttachment,
  EnvironmentId,
  type OrchestrationV2RunStatus,
  CommandId,
  isCaptainThreadId,
  MessageId,
  ModelSelection,
  OrchestrationMessageContext,
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  OrchestrationV2LinkedSender,
  type OrchestratorMcpFailure,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  type ProviderThreadId,
  type RunId,
  type CaptainDeleteMemoryInput,
  CaptainId,
  type CaptainSnapshot,
  type CaptainSubscribeInput,
  type CaptainUpdateDocumentInput,
  type CaptainUpsertMemoryInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import type * as Statement from "effect/sql/Statement";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { markdownToPreview } from "@t3tools/shared/markdownPreview";
import { truncate } from "@t3tools/shared/String";
import * as AssignmentChanges from "./CaptainAssignmentChanges.ts";
import { formatCaptainHandoff, upsertCaptainHandoffSection } from "./captainHandoff.ts";

const CaptainRow = Schema.Struct({
  ...Captain.fields,
  avatar: Schema.fromJsonString(Captain.fields.avatar),
  earlierThreadIds: Schema.fromJsonString(Captain.fields.earlierThreadIds),
  earlierThreadEndReasons: Schema.fromJsonString(Captain.fields.earlierThreadEndReasons),
  scopedProjectIds: Schema.fromJsonString(Captain.fields.scopedProjectIds),
  coordinatorOnly: Schema.BooleanFromBit,
});
const RolloverResendJson = Schema.fromJsonString(
  Schema.Struct({
    projectId: ProjectId,
    commandId: CommandId,
    threadId: ThreadId,
    messageId: MessageId,
    text: Schema.String,
    attachments: Schema.Array(ChatAttachment),
    context: Schema.optionalKey(OrchestrationMessageContext),
    mode: Schema.Literal("queue"),
    modelSelection: Schema.optionalKey(ModelSelection),
    freshContext: Schema.optionalKey(Schema.Boolean),
    outputSchema: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    soloLoadBalancingWeights: Schema.optionalKey(LoadBalancingWeights),
    createdBy: OrchestrationV2Actor,
    creationSource: OrchestrationV2CreationSource,
    scheduledTaskId: Schema.optionalKey(ScheduledTaskId),
    senderThreadId: Schema.optionalKey(ThreadId),
    linkedSender: Schema.optionalKey(OrchestrationV2LinkedSender),
  }),
);
const encodeRolloverResend = Schema.encodeEffect(RolloverResendJson);
const decodeRolloverResend = Schema.decodeUnknownEffect(RolloverResendJson);
const encodeHandoffFacts = Schema.encodeEffect(Schema.fromJsonString(CaptainHandoffFacts));
const decodeHandoffFacts = Schema.decodeUnknownEffect(Schema.fromJsonString(CaptainHandoffFacts));

const MemoryRow = Schema.Struct({
  ...CaptainMemory.fields,
  essential: Schema.BooleanFromBit,
  userControlled: Schema.BooleanFromBit,
});
const encodeStringArray = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeCaptain: (input: unknown) => Effect.Effect<Captain, Schema.SchemaError> =
  Schema.decodeUnknownEffect(CaptainRow);
const encodeCaptain = Schema.encodeEffect(CaptainRow);
const decodeDocument = Schema.decodeUnknownEffect(CaptainDocument);
const decodeMemory = Schema.decodeUnknownEffect(MemoryRow);

const assistantExcerpt = (text: string | null) => {
  if (text === null) return undefined;
  const preview = markdownToPreview(text);
  return preview === "" ? undefined : truncate(preview, 177);
};

const captainWithExcerpt = (captain: Captain, excerpt: string | undefined): Captain =>
  excerpt === undefined ? captain : { ...captain, lastAssistantExcerpt: excerpt };

export type CaptainBriefingScope = "captain" | "crew";

export interface CaptainLatestCompaction {
  readonly itemId: string;
  readonly completedAt: string;
}

export interface CaptainBriefingDeliveryRecord {
  readonly deliveryKey: string;
  readonly attemptId: string | null;
  readonly runId: string | null;
  readonly threadId: ThreadId;
  readonly providerThreadId: string;
  readonly nativeThreadId: string;
  readonly scope: CaptainBriefingScope;
  readonly offeredAt: string;
  readonly mode: "full" | "compact_refresh" | "delta";
  readonly hasBaseline: boolean;
  readonly incomplete: boolean;
  readonly retryOpenLoops: boolean;
  readonly sectionHashes: Readonly<Record<string, string>>;
  readonly retrySections: ReadonlyArray<string>;
  readonly reportHashes: ReadonlyArray<string> | null;
  readonly compactionItemId: string | null;
  readonly model: string | null;
  readonly usedTokens: number | null;
}

export type CaptainPersistedBriefing =
  | {
      readonly kind: "durable";
      readonly deliveryKey: string;
      readonly attemptId: string | null;
      readonly runId: string | undefined;
      readonly offeredAt: string;
      readonly mode: "full" | "compact_refresh" | "delta";
      readonly hasBaseline: boolean;
      readonly incomplete: boolean;
      readonly retryOpenLoops: boolean;
      readonly hashes: ReadonlyMap<string, string>;
      readonly retrySections: ReadonlyArray<string>;
      readonly reports: ReadonlySet<string> | undefined;
      readonly compactionItemId: string | null;
      readonly model: string | null | undefined;
      readonly usedTokens: number | null;
    }
  | {
      readonly kind: "legacy";
      readonly offeredAt: string;
    };

const StringHashMapJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const StringArrayJson = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeStringHashMap = Schema.decodeSync(StringHashMapJson);
const decodeStringArray = Schema.decodeSync(StringArrayJson);

const parseStringHashMap = (json: string): ReadonlyMap<string, string> => {
  try {
    return new Map(Object.entries(decodeStringHashMap(json)));
  } catch {
    return new Map();
  }
};

const parseStringArray = (json: string): ReadonlyArray<string> => {
  try {
    return decodeStringArray(json);
  } catch {
    return [];
  }
};

const encodeStringHashMap = Schema.encodeEffect(StringHashMapJson);

const decodeFleetCapabilities = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FleetExecutionCapabilities),
);
const encodeFleetCapabilities = Schema.encodeEffect(
  Schema.fromJsonString(FleetExecutionCapabilities),
);
const encodeFleetTransfer = Schema.encodeEffect(
  Schema.fromJsonString(FleetProjectOwnershipTransfer),
);
const decodeFleetTransfer = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FleetProjectOwnershipTransfer),
);
const decodeCandidateIds = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(CaptainId)),
);

interface FleetProjectOwnershipDbRow {
  readonly project_id: string;
  readonly fleet_project_id: string;
  readonly authority_environment_id: string | null;
  readonly authority_project_id: string | null;
  readonly owner_environment_id: string | null;
  readonly owner_captain_id: string | null;
  readonly revision: number;
  readonly updated_at: string;
  readonly transfer_json: string | null;
}

interface FleetCapabilitiesRow {
  readonly environment_id: string;
  readonly label: string;
  readonly capabilities_json: string;
  readonly observed_at: string;
}

const ownershipFromRow = Effect.fn("CaptainStore.ownershipFromRow")(function* (
  row: FleetProjectOwnershipDbRow,
): Effect.fn.Return<FleetProjectOwnership, Schema.SchemaError> {
  return {
    projectId: ProjectId.make(row.project_id),
    fleetProjectId: FleetProjectId.make(row.fleet_project_id),
    replicaOf:
      row.authority_environment_id === null || row.authority_project_id === null
        ? null
        : {
            environmentId: EnvironmentId.make(row.authority_environment_id),
            projectId: ProjectId.make(row.authority_project_id),
          },
    owner:
      row.owner_environment_id === null || row.owner_captain_id === null
        ? null
        : {
            environmentId: EnvironmentId.make(row.owner_environment_id),
            captainId: row.owner_captain_id,
          },
    revision: row.revision,
    updatedAt: row.updated_at,
    transfer: row.transfer_json === null ? null : yield* decodeFleetTransfer(row.transfer_json),
  };
});

export const captainUnavailable = (cause: unknown) =>
  Effect.logWarning("Duet operation failed.", { cause }).pipe(
    Effect.andThen(
      new CaptainError({ code: "unavailable", message: "Could not access Duet state." }),
    ),
  );

const missing = () => new CaptainError({ code: "not_found", message: "Duet not found." });

const isActiveChorusUniqueViolation = (cause: unknown) =>
  SqlError.isSqlError(cause) &&
  cause.reason._tag === "UniqueViolation" &&
  cause.reason.constraint === "captains.kind";

const activeChorusConflict = () =>
  new CaptainError({
    code: "conflict",
    message: "An active Chorus already exists on this machine.",
  });

export interface CaptainHandoffJob {
  readonly captainId: CaptainId;
  readonly previousThreadId: ThreadId;
  readonly primaryThreadId: ThreadId;
  readonly reason: CaptainConversationEndReason;
  readonly status: "pending" | "written" | "failed" | "abandoned";
  readonly factsJson: string | null;
  readonly factsGeneratedAt: string | null;
  readonly failureCode: CaptainHandoffRecoveryFailureCode | null;
  readonly failureMessage: string | null;
  readonly attempts: number;
  readonly notesRevision: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly writtenAt: string | null;
}

export const isUnresolvedCaptainHandoff = (job: CaptainHandoffJob) =>
  job.status === "pending" || job.status === "failed";

export const captainHandoffRecovery = (row: CaptainHandoffJob): CaptainHandoffRecovery => ({
  captainId: row.captainId,
  previousThreadId: row.previousThreadId,
  primaryThreadId: row.primaryThreadId,
  reason: row.reason,
  state: row.status === "written" ? "recovered" : row.status,
  regenerationRequired: isUnresolvedCaptainHandoff(row) && row.factsJson === null,
  failureCode: row.failureCode,
  failureMessage: row.failureMessage,
  factsGeneratedAt: row.factsGeneratedAt,
  attempts: row.attempts,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export type ChorusRouteSource =
  | {
      readonly source: "local";
      readonly environmentId: EnvironmentId;
      readonly sourceCaptainId: CaptainId;
      readonly sourceThreadId: ThreadId;
    }
  | {
      readonly source: "linked";
      readonly sender: OrchestrationV2LinkedSender;
      readonly senderSessionId: string;
      readonly deliveryKey?: string;
    };

export class ChorusRouteDispatch extends Context.Service<
  ChorusRouteDispatch,
  ChorusRouteSource & {
    readonly commandId: CommandId;
    readonly messageId: MessageId;
    readonly duetId: CaptainId;
  }
>()("t3/captains/CaptainStore/ChorusRouteDispatch") {}

export const commitChorusRoute = Effect.fn("CaptainStore.commitChorusRoute")(function* (
  route: ChorusRouteDispatch["Service"],
  threadId: ThreadId,
  sentAt: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const inserted = yield* route.source === "linked"
    ? sql`
      INSERT INTO chorus_incoming_routes (
        receipt_message_id, sender_session_id, message_id, run_id, thread_id, delivery_key,
        source_environment_id, source_thread_id
      )
      SELECT m.message_id, ${route.senderSessionId}, m.message_id, r.run_id, r.thread_id,
        ${route.deliveryKey ?? null}, ${route.sender.environmentId}, ${route.sender.threadId}
      FROM orchestration_v2_projection_messages AS m
      JOIN orchestration_v2_projection_runs AS r ON r.run_id = m.run_id
      JOIN captains AS destination ON destination.id = ${route.duetId}
      WHERE m.message_id = ${route.messageId} AND r.thread_id = ${threadId}
        AND destination.kind = 'duet' AND destination.archived_at IS NULL
        AND destination.primary_thread_id = r.thread_id
      RETURNING message_id
    `
    : sql`
    INSERT INTO chorus_routes (
      message_id, run_id, environment_id, source_captain_id, source_thread_id, duet_id,
      thread_id, sent_at, last_seen_status
    )
    SELECT m.message_id, r.run_id, ${route.environmentId}, source.id, source.primary_thread_id,
      destination.id, r.thread_id, ${sentAt}, r.status
    FROM orchestration_v2_projection_messages AS m
    JOIN orchestration_v2_projection_runs AS r ON r.run_id = m.run_id
    JOIN captains AS source ON source.id = ${route.sourceCaptainId}
    JOIN captains AS destination ON destination.id = ${route.duetId}
    WHERE m.message_id = ${route.messageId} AND r.thread_id = ${threadId}
      AND source.kind = 'chorus' AND source.archived_at IS NULL
      AND source.primary_thread_id = ${route.sourceThreadId}
      AND destination.kind = 'duet' AND destination.archived_at IS NULL
      AND destination.primary_thread_id = r.thread_id
    RETURNING message_id
  `;
  if (inserted.length === 0) {
    return yield* new CaptainError({
      code: "conflict",
      message:
        "The Chorus or destination Duet changed before routing could finish. Retry the route.",
    });
  }
});

export interface RemoteChorusRouteUpdate {
  readonly messageId: MessageId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly status: OrchestrationV2RunStatus | "unknown";
  readonly terminal: boolean;
  readonly result: string | null;
}

const chorusConfirmationWindow = { minutes: 15 } as const;
const chorusTrackingWindow = { hours: 24 } as const;
const chorusSlowCheckInterval = { minutes: 1 } as const;
const chorusReceiptRetention = { days: 30 } as const;

type ChorusDeliveryFailureState = "blocked" | "rejected";

export interface ChorusDeliveryIntent {
  readonly requestId: string;
  readonly sourceEnvironmentId: EnvironmentId;
  readonly environmentId: EnvironmentId;
  readonly duetId: CaptainId;
  readonly fingerprint: string;
  readonly sentAt: string;
  readonly attempts: number;
  readonly trackingExpired: 0 | 1;
  readonly failureState: ChorusDeliveryFailureState | null;
  readonly failureCode: OrchestratorMcpFailure["code"] | null;
  readonly failureMessage: string | null;
  readonly messageId: MessageId | null;
  readonly threadId: ThreadId | null;
  readonly runId: RunId | null;
  readonly status: RemoteChorusRouteUpdate["status"] | null;
  readonly delivery: "started" | "queued" | "steered" | "restarted" | null;
  readonly terminal: 0 | 1;
  readonly statusUnavailable: 0 | 1;
  readonly lastConfirmedAt: string | null;
}

interface ChorusLocalRouteRow {
  readonly messageId: MessageId;
  readonly runId: RunId;
  readonly environmentId: EnvironmentId;
  readonly sourceCaptainId: CaptainId;
  readonly sourceThreadId: ThreadId;
  readonly duetId: CaptainId;
  readonly threadId: ThreadId;
  readonly sentAt: string;
  readonly lastSeenStatus: RemoteChorusRouteUpdate["status"];
  readonly result: string | null;
  readonly settledRunId: RunId | null;
}

export type ChorusRouteDeliveryReversal =
  | {
      readonly type: "intent";
      readonly requestId: string;
      readonly revision: number;
      readonly before?: {
        readonly reportedRevision: number;
        readonly reportedThreadId: ThreadId | null;
        readonly result: string | null;
      };
    }
  | {
      readonly type: "remote";
      readonly environmentId: EnvironmentId;
      readonly messageId: MessageId;
      readonly before?: {
        readonly lastSeenStatus: RemoteChorusRouteUpdate["status"];
        readonly delivered: 0 | 1;
        readonly result: string | null;
      };
    }
  | {
      readonly type: "local";
      readonly messageId: MessageId;
      readonly status: RemoteChorusRouteUpdate["status"];
      readonly terminal: boolean;
      readonly before?: ChorusLocalRouteRow;
    };

type CaptainChange =
  | { readonly captainId: CaptainId; readonly kind: "profile" | "content" }
  | { readonly kind: "fleet" };

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const invalidateAssignments = yield* AssignmentChanges.makeInvalidator(sql);
  const changes = yield* PubSub.unbounded<CaptainChange>();
  const resumedHandoffs = yield* PubSub.unbounded<ThreadId>();
  const notify = (captainId: CaptainId, kind: "profile" | "content" = "profile") =>
    PubSub.publish(changes, { captainId, kind }).pipe(Effect.asVoid);
  const transact = sql.withTransaction;
  const readTransaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    sql.withTransaction(effect).pipe(NodeSqliteClient.readOnly);
  const readOnReader =
    <Args extends ReadonlyArray<unknown>, A, E, R>(
      method: (...args: Args) => Effect.Effect<A, E, R>,
    ) =>
    (...args: Args): Effect.Effect<A, E, R> =>
      method(...args).pipe(NodeSqliteClient.readOnly);
  const chorusDeliveryFields = sql`
    intent.request_id AS requestId, intent.environment_id AS environmentId, intent.duet_id AS duetId,
    intent.source_environment_id AS sourceEnvironmentId,
    intent.fingerprint, intent.sent_at AS sentAt, intent.attempts,
    intent.tracking_expired AS trackingExpired, intent.failure_state AS failureState,
    intent.failure_code AS failureCode, intent.failure_message AS failureMessage,
    intent.message_id AS messageId, intent.thread_id AS threadId, intent.run_id AS runId,
    intent.status, intent.delivery, intent.terminal, intent.status_unavailable AS statusUnavailable,
    intent.last_confirmed_at AS lastConfirmedAt
  `;
  const profileLock = yield* Semaphore.make(1);
  const withProfileLock = profileLock.withPermits(1);

  const profiles = sql`SELECT id, name, role, instructions, avatar,
    primary_thread_id AS primaryThreadId, earlier_thread_ids AS earlierThreadIds,
    earlier_thread_end_reasons AS earlierThreadEndReasons,
    scoped_project_ids AS scopedProjectIds, report_policy AS reportPolicy,
    coordinator_only AS coordinatorOnly, kind,
    created_at AS createdAt, updated_at AS updatedAt, archived_at AS archivedAt
    FROM captains`;
  const documents = sql`SELECT captain_id AS captainId, name, content, revision,
    updated_at AS updatedAt FROM captain_documents`;
  const memories = sql`SELECT captain_id AS captainId, id, text, essential,
    user_controlled AS userControlled, created_at AS createdAt, updated_at AS updatedAt
    FROM captain_memories`;

  const findPrimary = Effect.fn("CaptainStore.findPrimary")(function* (threadId: ThreadId) {
    const [row] = yield* sql`
      ${profiles} WHERE primary_thread_id = ${threadId}
    `;
    return row === undefined ? undefined : yield* decodeCaptain(row);
  }, Effect.catch(captainUnavailable));

  const findByConversation = Effect.fn("CaptainStore.findByConversation")(function* (
    threadId: ThreadId,
  ) {
    if (!isCaptainThreadId(threadId)) return undefined;
    const encodedId = threadId.slice("captain:".length, threadId.lastIndexOf(":"));
    if (encodedId === "") return undefined;
    const captain = yield* find(CaptainId.make(encodedId));
    return captain !== undefined &&
      (captain.primaryThreadId === threadId || captain.earlierThreadIds.includes(threadId))
      ? captain
      : undefined;
  }, Effect.catch(captainUnavailable));

  const byThread = Effect.fn("CaptainStore.byThread")(function* (threadId: ThreadId) {
    const captain = yield* findPrimary(threadId);
    return captain?.archivedAt === null ? captain : undefined;
  });

  const find = Effect.fn("CaptainStore.find")(function* (id: CaptainId) {
    const [row] = yield* sql`${profiles} WHERE id = ${id}`;
    return row === undefined ? undefined : yield* decodeCaptain(row);
  }, Effect.catch(captainUnavailable));

  const requireCaptain = Effect.fn("CaptainStore.requireCaptain")(function* (id: CaptainId) {
    const captain = yield* find(id);
    if (captain === undefined) return yield* missing();
    return captain;
  });

  const findActiveChorus = Effect.fn("CaptainStore.findActiveChorus")(function* () {
    const [row] = yield* sql`
      ${profiles} WHERE kind = 'chorus' AND archived_at IS NULL LIMIT 1
    `;
    return row === undefined ? undefined : yield* decodeCaptain(row);
  }, Effect.catch(captainUnavailable));

  const findChorus = Effect.fn("CaptainStore.findChorus")(function* () {
    const [row] = yield* sql`
      ${profiles} WHERE kind = 'chorus'
      ORDER BY archived_at IS NOT NULL, archived_at DESC, created_at, id LIMIT 1
    `;
    return row === undefined ? undefined : yield* decodeCaptain(row);
  }, Effect.catch(captainUnavailable));

  const privateChorusConversationIds = Effect.fn("CaptainStore.privateChorusConversationIds")(
    function* (callerId: ThreadId | undefined) {
      const rows = yield* sql<{ readonly id: ThreadId }>`
        WITH private_choruses AS (
          SELECT primary_thread_id, earlier_thread_ids FROM captains
          WHERE kind = 'chorus' AND (archived_at IS NOT NULL OR primary_thread_id <> ${callerId ?? ""})
        )
        SELECT primary_thread_id AS id FROM private_choruses
        UNION ALL
        SELECT earlier.value AS id FROM private_choruses, json_each(earlier_thread_ids) AS earlier
      `;
      return new Set(rows.map(({ id }) => id));
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const activeDuetRoster = Effect.fn("CaptainStore.activeDuetRoster")(
    function* (limit: number) {
      const rows = yield* sql<{ readonly total: number }>`
        SELECT active.*, count(*) OVER () AS total
        FROM (${profiles} WHERE kind = 'duet' AND archived_at IS NULL) AS active
        ORDER BY createdAt, id LIMIT ${limit}
      `;
      const duets = yield* Effect.forEach(rows, (row) => decodeCaptain(row));
      return { duets, total: rows[0]?.total ?? 0 };
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const activeDuetCoverage = (project: ProjectId | Statement.Fragment) => sql`
    FROM captains
    WHERE kind = 'duet' AND archived_at IS NULL
      AND (json_array_length(scoped_project_ids) = 0 OR EXISTS (
        SELECT 1 FROM json_each(scoped_project_ids) WHERE value = ${project}
      ))
  `;

  const coveringDuetNames = Effect.fn("CaptainStore.coveringDuetNames")(
    function* (projectId: ProjectId) {
      const rows = yield* sql<{ readonly name: string }>`
        SELECT name ${activeDuetCoverage(projectId)} ORDER BY name, id LIMIT 3
      `;
      return rows.map(({ name }) => name);
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const repeatSoloProjects = Effect.fn("CaptainStore.repeatSoloProjects")(
    function* (captain: Captain) {
      const cutoff = DateTime.formatIso(
        DateTime.toUtc(DateTime.subtract(yield* DateTime.now, { days: 30 })),
      );
      const conversationIds = yield* encodeStringArray([
        captain.primaryThreadId,
        ...captain.earlierThreadIds,
      ]);
      return yield* sql<{
        readonly environmentId: EnvironmentId | null;
        readonly environmentLabel: string | null;
        readonly projectId: ProjectId;
        readonly count: number;
        readonly latestCompletedAt: string;
      }>`
        WITH recent AS (
          SELECT json_extract(task.payload_json, '$.remoteChild.environmentId') AS environmentId,
            max(json_extract(task.payload_json, '$.remoteChild.label')) AS environmentLabel,
            COALESCE(child.project_id, json_extract(task.payload_json, '$.remoteChild.projectId')) AS projectId,
            count(*) AS count, max(COALESCE(task.completed_at, task.updated_at)) AS latestCompletedAt
          FROM orchestration_v2_projection_subagents AS task
          LEFT JOIN orchestration_v2_projection_threads AS child
            ON child.thread_id = task.child_thread_id
          WHERE task.thread_id IN (SELECT value FROM json_each(${conversationIds}))
            AND task.origin = 'app_owned'
            AND task.status IN ('completed', 'failed', 'cancelled', 'interrupted')
            AND COALESCE(task.completed_at, task.updated_at) >= ${cutoff}
          GROUP BY environmentId, projectId
        )
        SELECT environmentId, environmentLabel, projectId, count, latestCompletedAt FROM recent
        WHERE projectId IS NOT NULL
          AND (
            environmentId IS NOT NULL OR COALESCE(
              (SELECT f.owner_captain_id IS NULL AND f.authority_environment_id IS NULL
                FROM fleet_project_ownership f WHERE f.project_id = recent.projectId),
              NOT EXISTS (
                SELECT 1 FROM captains c, json_each(c.scoped_project_ids) s
                WHERE c.kind = 'duet' AND c.archived_at IS NULL AND s.value = recent.projectId
              )
            )
          )
        ORDER BY latestCompletedAt DESC, environmentId, projectId LIMIT 5
      `;
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const terminalChorusRouteRun = sql`run.status IN ${sql.in([
    "completed",
    "failed",
    "cancelled",
    "interrupted",
    "rolled_back",
  ] satisfies ReadonlyArray<OrchestrationV2RunStatus>)}`;
  const listChorusRouteUpdates = Effect.fn("CaptainStore.listChorusRouteUpdates")(function* (
    sourceCaptainId: CaptainId,
    limit: number,
    sourceThreadId?: ThreadId,
  ) {
    return yield* sql<{
      readonly messageId: MessageId | null;
      readonly threadId: ThreadId | null;
      readonly duetName: string | null;
      readonly environmentId: EnvironmentId;
      readonly remote: 0 | 1;
      readonly runId: RunId | null;
      readonly status: RemoteChorusRouteUpdate["status"];
      readonly result: string | null;
      readonly terminal: 0 | 1;
      readonly sentAt: string;
      readonly requestId: string | null;
      readonly revision: number | null;
      readonly attempts: number;
      readonly trackingExpired: 0 | 1;
      readonly failureState: ChorusDeliveryFailureState | null;
      readonly lastConfirmedAt: string | null;
      readonly statusUnavailable: 0 | 1;
    }>`
      SELECT route.message_id AS messageId, route.thread_id AS threadId, duet.name AS duetName,
        route.environment_id AS environmentId, 0 AS remote,
        COALESCE(run.run_id, route.run_id) AS runId, COALESCE(run.status, 'unknown') AS status,
        CASE WHEN ${terminalChorusRouteRun}
          THEN COALESCE((
            SELECT substr(json_extract(answer.payload_json, '$.text'), 1, 1000)
            FROM orchestration_v2_projection_messages AS answer
            WHERE answer.run_id = run.run_id AND answer.role = 'assistant' AND answer.streaming = 0
            ORDER BY answer.created_at DESC, answer.message_id DESC LIMIT 1
          ), route.result)
        END AS result,
        COALESCE(${terminalChorusRouteRun}, 0)
          AS terminal, route.sent_at AS sentAt, NULL AS requestId, NULL AS revision,
        0 AS attempts, NULL AS lastConfirmedAt, 0 AS statusUnavailable,
        0 AS trackingExpired, NULL AS failureState
      FROM chorus_routes AS route
      LEFT JOIN orchestration_v2_projection_messages AS prompt ON prompt.message_id = route.message_id
      LEFT JOIN orchestration_v2_projection_runs AS run
        ON run.run_id = prompt.run_id AND run.thread_id = route.thread_id
      LEFT JOIN captains AS duet ON duet.id = route.duet_id
      WHERE route.source_captain_id = ${sourceCaptainId}
        AND CASE WHEN ${terminalChorusRouteRun}
          THEN route.settled_run_id = run.run_id
          ELSE COALESCE(run.status, 'unknown') <> route.last_seen_status
        END
      UNION ALL
      SELECT route.message_id, route.thread_id, route.duet_name, route.environment_id, 1,
        route.run_id, route.status, route.result, route.terminal, route.sent_at,
        NULL, NULL, 0, NULL, 0, 0, NULL
      FROM chorus_remote_routes AS route
      WHERE route.source_captain_id = ${sourceCaptainId}
        AND route.delivered = 0 AND (route.terminal = 1 OR route.status <> route.last_seen_status)
      UNION ALL
      SELECT intent.message_id, intent.thread_id, COALESCE(intent.duet_name, intent.duet_id),
        intent.environment_id, 1, intent.run_id, COALESCE(intent.status, 'unknown'),
        intent.result, intent.terminal, intent.sent_at, intent.request_id, intent.revision,
        intent.attempts, intent.last_confirmed_at, intent.status_unavailable,
        intent.tracking_expired, intent.failure_state
      FROM chorus_delivery_intents AS intent
      WHERE intent.source_captain_id = ${sourceCaptainId}
        AND (intent.revision > intent.reported_revision OR (
          ${sourceThreadId ?? null} IS NOT NULL AND intent.reported_thread_id IS NOT ${sourceThreadId ?? null}
          AND intent.settled_at IS NULL AND intent.message_id IS NULL
        ))
      ORDER BY sentAt, messageId, requestId
      LIMIT ${limit}
    `;
  }, Effect.catch(captainUnavailable));

  const readChorusDeliveryIntent = Effect.fn("CaptainStore.readChorusDeliveryIntent")(
    function* (requestId: string) {
      const [intent] = yield* sql<ChorusDeliveryIntent>`
        SELECT ${chorusDeliveryFields} FROM chorus_delivery_intents AS intent
        WHERE intent.request_id = ${requestId}
      `;
      if (intent === undefined) return yield* missing();
      return intent;
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const maintainChorusDeliveries = Effect.fn("CaptainStore.maintainChorusDeliveries")(
    function* () {
      const now = yield* DateTime.now;
      const settledBefore = DateTime.formatIso(DateTime.subtract(now, chorusReceiptRetention));
      yield* sql`
        UPDATE chorus_delivery_intents SET tracking_expired = 0, revision = revision + 1
        WHERE settled_at IS NULL AND tracking_expired = 1
      `;
      const removed = yield* sql`DELETE FROM chorus_delivery_intents
        WHERE settled_at <= ${settledBefore} RETURNING request_id`;
      if (removed.length > 0) yield* invalidateAssignments;
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const prepareChorusDelivery = Effect.fn("CaptainStore.prepareChorusDelivery")(
    function* (input: {
      readonly sourceCaptainId: CaptainId;
      readonly sourceThreadId: ThreadId;
      readonly sourceEnvironmentId: EnvironmentId;
      readonly environmentId: EnvironmentId;
      readonly duetId: CaptainId;
      readonly requestId: string;
      readonly expectedMessageId: MessageId;
      readonly retryRequestId: string | undefined;
      readonly clientRequestId: string | undefined;
      readonly retryKey: string | null;
      readonly fingerprint: string;
    }) {
      const source = yield* byThread(input.sourceThreadId);
      if (source?.id !== input.sourceCaptainId || source.kind !== "chorus") {
        return yield* new CaptainError({
          code: "conflict",
          message: "The Chorus conversation changed before the route could be saved.",
        });
      }
      const [existing] = yield* sql<ChorusDeliveryIntent>`
        SELECT ${chorusDeliveryFields}
        FROM chorus_delivery_intents AS intent
        WHERE intent.source_captain_id = ${input.sourceCaptainId}
          AND (intent.request_id = ${input.retryRequestId ?? input.clientRequestId ?? null}
            OR intent.retry_key = ${input.retryKey})
        ORDER BY intent.request_id = ${input.retryRequestId ?? input.clientRequestId ?? null} DESC
        LIMIT 1
      `;
      if (existing !== undefined) {
        if (existing.sourceEnvironmentId !== input.sourceEnvironmentId) {
          return yield* new CaptainError({
            code: "conflict",
            message:
              "This route belongs to a different sending environment. Check its receipt with duet_route_status.",
          });
        }
        if (existing.fingerprint !== input.fingerprint) {
          return yield* new CaptainError({
            code: "conflict",
            message: "This request ID already identifies a route with different arguments.",
          });
        }
        return existing;
      }
      if (input.retryRequestId !== undefined) {
        return yield* new CaptainError({
          code: "conflict",
          message: "Chorus route request ID not found.",
        });
      }
      const [matching] = yield* sql<ChorusDeliveryIntent>`
        SELECT ${chorusDeliveryFields} FROM chorus_delivery_intents AS intent
        WHERE intent.source_captain_id = ${input.sourceCaptainId}
          AND intent.fingerprint = ${input.fingerprint} AND intent.settled_at IS NULL
          AND (${input.retryKey} IS NULL OR intent.message_id IS NULL)
        ORDER BY intent.source_environment_id <> ${input.sourceEnvironmentId} DESC,
          intent.message_id IS NULL DESC, intent.sent_at DESC, intent.request_id
        LIMIT 1
      `;
      if (matching !== undefined) {
        // A restore gets a new receipt namespace. Resending here could dispatch the same work twice.
        if (matching.sourceEnvironmentId !== input.sourceEnvironmentId) {
          return yield* new CaptainError({
            code: "conflict",
            message: `An identical route from the previous environment is still open. Check requestId ${matching.requestId} with duet_route_status.`,
          });
        }
        if (input.retryKey !== null) {
          return yield* new CaptainError({
            code: "conflict",
            message: `An identical route is still unconfirmed. Use requestId ${matching.requestId} to check or retry it.`,
          });
        }
        return matching;
      }
      const sentAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO chorus_delivery_intents (
          request_id, source_captain_id, source_thread_id, source_environment_id, environment_id, duet_id,
          retry_key, fingerprint, sent_at, expected_message_id
        ) VALUES (${input.requestId}, ${input.sourceCaptainId}, ${input.sourceThreadId}, ${input.sourceEnvironmentId},
          ${input.environmentId}, ${input.duetId}, ${input.retryKey}, ${input.fingerprint}, ${sentAt},
          ${input.expectedMessageId})
      `;
      yield* invalidateAssignments;
      return yield* readChorusDeliveryIntent(input.requestId);
    },
    transact,
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const claimChorusDeliveryAttempt = Effect.fn("CaptainStore.claimChorusDeliveryAttempt")(
    function* (requestId: string, explicitRetry: boolean) {
      const now = yield* DateTime.now;
      const recent = DateTime.formatIso(DateTime.subtract(now, chorusConfirmationWindow));
      const [claim] = yield* sql<{ readonly attempts: number }>`
        UPDATE chorus_delivery_intents SET attempts = attempts + 1,
          attempt_lease_until = ${DateTime.formatIso(DateTime.add(now, { seconds: 10 }))},
          revision = revision + (attempts = 0)
        WHERE request_id = ${requestId} AND settled_at IS NULL AND message_id IS NULL
          AND tracking_expired = 0 AND attempt_lease_until <= ${DateTime.formatIso(now)}
          AND (attempts = 0 OR ${explicitRetry ? 1 : 0} = 1 OR sent_at > ${recent})
        RETURNING attempts
      `;
      if (claim?.attempts === 1) yield* invalidateAssignments;
      return claim?.attempts;
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const finishChorusDeliveryAttempt = Effect.fn("CaptainStore.finishChorusDeliveryAttempt")(
    function* (
      requestId: string,
      attempts: number,
      refusal?: {
        readonly state: ChorusDeliveryFailureState;
        readonly error: OrchestratorMcpFailure;
      },
    ) {
      const settledAt = refusal === undefined ? null : DateTime.formatIso(yield* DateTime.now);
      const finished = yield* sql`
        UPDATE chorus_delivery_intents SET attempt_lease_until = '',
          settled_at = ${settledAt}, failure_state = ${refusal?.state ?? null},
          failure_code = ${refusal?.error.code ?? null}, failure_message = ${refusal?.error.message ?? null},
          revision = revision + (${settledAt} IS NOT NULL)
        WHERE request_id = ${requestId} AND attempts = ${attempts}
          AND settled_at IS NULL AND message_id IS NULL
        RETURNING request_id
      `;
      if (refusal !== undefined && finished.length > 0) yield* invalidateAssignments;
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const findChorusDeliveryIntents = Effect.fn("CaptainStore.findChorusDeliveryIntents")(
    function* (sourceCaptainId: CaptainId, requestId?: string) {
      return yield* sql<ChorusDeliveryIntent>`
        SELECT ${chorusDeliveryFields} FROM chorus_delivery_intents AS intent
        WHERE intent.source_captain_id = ${sourceCaptainId}
          AND ${
            requestId === undefined
              ? sql`intent.settled_at IS NULL AND intent.message_id IS NULL`
              : sql`intent.request_id = ${requestId}`
          }
        ORDER BY intent.sent_at DESC, intent.request_id LIMIT 12
      `;
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const listChorusDeliveriesToCheck = Effect.fn("CaptainStore.listChorusDeliveriesToCheck")(
    function* (limit: number, skippedPeers: ReadonlyArray<EnvironmentId> = []) {
      const now = yield* DateTime.now;
      const confirmationFrequentBefore = DateTime.formatIso(
        DateTime.subtract(now, chorusConfirmationWindow),
      );
      const trackingFrequentBefore = DateTime.formatIso(
        DateTime.subtract(now, chorusTrackingWindow),
      );
      const slowCheckBefore = DateTime.formatIso(DateTime.subtract(now, chorusSlowCheckInterval));
      // A restored standby archives its Chorus but still needs to read receipts.
      return yield* sql<{
        readonly requestId: string;
        readonly environmentId: EnvironmentId;
        readonly sourceEnvironmentId: EnvironmentId;
        readonly sourceThreadId: ThreadId;
        readonly sourceName: string;
        readonly expectedMessageId: MessageId | null;
        readonly messageId: MessageId | null;
        readonly threadId: ThreadId | null;
        readonly runId: RunId | null;
        readonly status: RemoteChorusRouteUpdate["status"] | null;
        readonly terminal: 0 | 1;
        readonly result: string | null;
      }>`
        SELECT intent.request_id AS requestId, intent.environment_id AS environmentId,
          intent.source_environment_id AS sourceEnvironmentId,
          COALESCE(intent.source_thread_id, source.primary_thread_id) AS sourceThreadId,
          source.name AS sourceName, intent.expected_message_id AS expectedMessageId,
          intent.message_id AS messageId, intent.thread_id AS threadId, intent.run_id AS runId,
          intent.status, intent.terminal, intent.result
        FROM chorus_delivery_intents AS intent
        JOIN captains AS source ON source.id = intent.source_captain_id
        WHERE intent.settled_at IS NULL AND intent.tracking_expired = 0 AND intent.attempts > 0
          ${skippedPeers.length === 0 ? sql`` : sql`AND intent.environment_id NOT IN ${sql.in(skippedPeers)}`}
          AND ((intent.message_id IS NULL AND intent.sent_at > ${confirmationFrequentBefore})
            OR (intent.message_id IS NOT NULL AND intent.sent_at > ${trackingFrequentBefore})
            OR intent.checked_at <= ${slowCheckBefore})
        ORDER BY intent.checked_at, intent.sent_at LIMIT ${limit}
      `;
    },
    Effect.catch(captainUnavailable),
  );

  const checkChorusDelivery = Effect.fn("CaptainStore.checkChorusDelivery")(function* (
    requestId: string,
    update: RemoteChorusRouteUpdate | null,
    acceptance?: {
      readonly delivery: NonNullable<ChorusDeliveryIntent["delivery"]>;
      readonly duetName?: string;
    },
  ) {
    const now = yield* DateTime.now;
    const checkedAt = DateTime.formatIso(now);
    if (update !== null && update.status !== "unknown") {
      const [checked] = yield* sql`
      UPDATE chorus_delivery_intents SET
        checked_at = ${checkedAt}, last_confirmed_at = ${checkedAt}, status_unavailable = 0,
        revision = revision + (message_id IS NULL OR status IS NOT ${update.status}
          OR run_id IS NOT ${update.runId} OR terminal IS NOT ${update.terminal ? 1 : 0}
          OR status_unavailable = 1),
        message_id = ${update.messageId}, thread_id = ${update.threadId},
        run_id = ${update.runId}, status = ${update.status},
        terminal = ${update.terminal ? 1 : 0}, result = ${update.result},
        settled_at = ${update.terminal ? checkedAt : null},
        delivery = COALESCE(${acceptance?.delivery ?? null}, delivery),
        duet_name = COALESCE(${acceptance?.duetName ?? null}, duet_name)
      WHERE request_id = ${requestId} AND settled_at IS NULL
        AND (message_id IS NULL OR message_id = ${update.messageId})
        AND (${acceptance === undefined ? 1 : 0} = 1 OR message_id IS NULL)
      RETURNING request_id
    `;
      if (checked !== undefined) {
        yield* invalidateAssignments;
        return;
      }
      if (acceptance !== undefined) return;
    }
    const unavailable = yield* sql`
      UPDATE chorus_delivery_intents SET checked_at = ${checkedAt}, status_unavailable = 1,
        revision = revision + (status_unavailable = 0 AND message_id IS NOT NULL)
      WHERE request_id = ${requestId} AND settled_at IS NULL
      RETURNING request_id
    `;
    if (unavailable.length > 0) yield* invalidateAssignments;
  }, Effect.catch(captainUnavailable));

  const confirmChorusDeliveries = Effect.fn("CaptainStore.confirmChorusDeliveries")(function* (
    requestIds: ReadonlyArray<string>,
  ) {
    if (requestIds.length === 0) return;
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const confirmed = yield* sql`
      UPDATE chorus_delivery_intents SET checked_at = ${checkedAt}, last_confirmed_at = ${checkedAt},
        status_unavailable = 0,
        revision = revision + (status_unavailable = 1 AND message_id IS NOT NULL)
      WHERE request_id IN ${sql.in(requestIds)} AND settled_at IS NULL
      RETURNING request_id
    `;
    if (confirmed.length > 0) yield* invalidateAssignments;
  }, Effect.catch(captainUnavailable));

  const markChorusDeliveriesUnavailable = Effect.fn("CaptainStore.markChorusDeliveriesUnavailable")(
    function* (requestIds: ReadonlyArray<string>) {
      if (requestIds.length === 0) return;
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const unavailable = yield* sql`
        UPDATE chorus_delivery_intents SET checked_at = ${checkedAt}, status_unavailable = 1,
          revision = revision + (status_unavailable = 0 AND message_id IS NOT NULL)
        WHERE request_id IN ${sql.in(requestIds)} AND settled_at IS NULL
        RETURNING request_id
      `;
      if (unavailable.length > 0) yield* invalidateAssignments;
    },
    Effect.catch(captainUnavailable),
  );

  const pendingRemoteChorusRoutes = Effect.fn("CaptainStore.pendingRemoteChorusRoutes")(function* (
    limit: number,
  ) {
    const now = yield* DateTime.now;
    const before = DateTime.formatIso(DateTime.subtract(now, chorusTrackingWindow));
    const slowCheckBefore = DateTime.formatIso(DateTime.subtract(now, chorusSlowCheckInterval));
    return yield* sql<{
      readonly environmentId: EnvironmentId;
      readonly messageId: MessageId;
    }>`
      SELECT route.environment_id AS environmentId, route.message_id AS messageId
      FROM chorus_remote_routes AS route
      JOIN captains ON captains.id = route.source_captain_id AND captains.archived_at IS NULL
      WHERE route.terminal = 0
        AND (route.sent_at > ${before}
          OR route.checked_at <= ${slowCheckBefore})
      ORDER BY route.checked_at, route.sent_at LIMIT ${limit}
    `;
  }, Effect.catch(captainUnavailable));

  const selectIncomingChorusRoutes = Effect.fn("CaptainStore.selectIncomingChorusRoutes")(
    function* (
      identity:
        | { readonly senderSessionId: string; readonly messageId: MessageId }
        | { readonly deliveryKeys: ReadonlyArray<string> },
    ) {
      const matches =
        "deliveryKeys" in identity
          ? sql`route.delivery_key IN ${sql.in(identity.deliveryKeys)}`
          : sql`route.receipt_message_id = ${identity.messageId}
            AND route.sender_session_id = ${identity.senderSessionId}`;
      const rows = yield* sql<
        Omit<RemoteChorusRouteUpdate, "terminal"> & { terminal: 0 | 1; deliveryKey: string | null }
      >`
      SELECT route.delivery_key AS deliveryKey, route.receipt_message_id AS messageId,
        route.thread_id AS threadId,
        COALESCE(run.run_id, route.run_id) AS runId,
        CASE WHEN run.status IS NULL THEN 'queued'
          WHEN ${terminalChorusRouteRun} AND route.settled_run_id IS NULL THEN 'running'
          ELSE run.status END AS status,
        COALESCE(${terminalChorusRouteRun} AND route.settled_run_id = run.run_id, 0) AS terminal,
        CASE WHEN route.settled_run_id = run.run_id THEN (
          SELECT substr(json_extract(answer.payload_json, '$.text'), 1, 1000)
          FROM orchestration_v2_projection_messages AS answer
          WHERE answer.run_id = run.run_id AND answer.role = 'assistant' AND answer.streaming = 0
          ORDER BY answer.created_at DESC, answer.message_id DESC LIMIT 1
        ) END AS result
      FROM chorus_incoming_routes AS route
      LEFT JOIN orchestration_v2_projection_messages AS prompt ON prompt.message_id = route.message_id
      LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = prompt.run_id AND run.thread_id = route.thread_id
      WHERE ${matches}
    `;
      return rows.map(({ deliveryKey, ...row }) => ({
        deliveryKey,
        route: {
          ...row,
          terminal: row.terminal === 1,
          result: row.result?.slice(0, 1000).toWellFormed() ?? null,
        },
      }));
    },
    Effect.catch(captainUnavailable),
  );

  const readIncomingChorusRoute = Effect.fn("CaptainStore.readIncomingChorusRoute")(function* (
    identity:
      | { readonly senderSessionId: string; readonly messageId: MessageId }
      | { readonly deliveryKey: string },
  ) {
    const [row] = yield* selectIncomingChorusRoutes(
      "deliveryKey" in identity ? { deliveryKeys: [identity.deliveryKey] } : identity,
    );
    return row?.route ?? null;
  });

  const updateRemoteChorusRoute = Effect.fn("CaptainStore.updateRemoteChorusRoute")(function* (
    route: { readonly environmentId: EnvironmentId; readonly messageId: MessageId },
    update: RemoteChorusRouteUpdate | null,
  ) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const known = update?.status === "unknown" ? null : update;
    const updated = yield* sql`
      UPDATE chorus_remote_routes SET
        checked_at = ${checkedAt},
        thread_id = COALESCE(${known?.threadId ?? null}, thread_id),
        run_id = COALESCE(${known?.runId ?? null}, run_id),
        status = ${known?.status ?? "unknown"},
        terminal = ${known?.terminal === true ? 1 : 0},
        result = ${known?.result ?? null}
      WHERE environment_id = ${route.environmentId} AND message_id = ${route.messageId}
        AND terminal = 0
      RETURNING message_id
    `;
    if (updated.length > 0) yield* invalidateAssignments;
  }, Effect.catch(captainUnavailable));

  const settleChorusRouteRun = Effect.fn("CaptainStore.settleChorusRouteRun")(
    function* (threadId: ThreadId, runId: RunId) {
      for (const table of ["chorus_routes", "chorus_incoming_routes"]) {
        const name = sql(table);
        const settled = yield* sql`
        UPDATE ${name} SET settled_run_id = ${runId}, run_id = ${runId}
        WHERE thread_id = ${threadId} AND settled_run_id IS NOT ${runId}
          AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_messages AS prompt
            WHERE prompt.message_id = ${name}.message_id AND prompt.run_id = ${runId}
          )
        RETURNING message_id
      `;
        if (settled.length > 0) yield* invalidateAssignments;
      }
    },
    transact,
    Effect.catch(captainUnavailable),
  );

  const restoreChorusRouteSettlements = Effect.fn("CaptainStore.restoreChorusRouteSettlements")(
    function* () {
      for (const table of ["chorus_routes", "chorus_incoming_routes"]) {
        const restored = yield* sql`
          UPDATE ${sql(table)} AS route SET settled_run_id = run.run_id, run_id = run.run_id
          FROM orchestration_v2_projection_messages AS prompt
          JOIN orchestration_v2_projection_runs AS run ON run.run_id = prompt.run_id
          WHERE prompt.message_id = route.message_id AND run.thread_id = route.thread_id
            AND route.settled_run_id IS NOT run.run_id
            AND ${terminalChorusRouteRun}
          RETURNING message_id
        `;
        if (restored.length > 0) yield* invalidateAssignments;
      }
    },
    transact,
    Effect.catch(captainUnavailable),
  );

  const acceptedChorusRouteThread = Effect.fn("CaptainStore.acceptedChorusRouteThread")(function* (
    commandId: CommandId,
  ) {
    const [row] = yield* sql<{ readonly threadId: ThreadId }>`
        SELECT aggregate_id AS threadId
        FROM orchestration_command_receipts
        WHERE command_id = ${commandId} AND aggregate_kind = 'thread' AND status = 'accepted'
      `;
    return row?.threadId;
  }, Effect.catch(captainUnavailable));

  const markChorusRoutesDelivered = Effect.fn("CaptainStore.markChorusRoutesDelivered")(
    function* (
      updates: ReadonlyArray<
        | { readonly requestId: string; readonly revision: number; readonly threadId?: ThreadId }
        | {
            readonly messageId: MessageId;
            readonly remoteEnvironmentId?: EnvironmentId;
            readonly status: RemoteChorusRouteUpdate["status"];
            readonly terminal: boolean;
          }
      >,
    ) {
      const reversals: Array<ChorusRouteDeliveryReversal> = [];
      for (const update of updates) {
        if ("requestId" in update) {
          const [before] = yield* sql<{
            readonly reportedRevision: number;
            readonly reportedThreadId: ThreadId | null;
            readonly result: string | null;
          }>`
            SELECT reported_revision AS reportedRevision, reported_thread_id AS reportedThreadId,
              result
            FROM chorus_delivery_intents WHERE request_id = ${update.requestId}
          `;
          reversals.push({
            type: "intent",
            requestId: update.requestId,
            revision: update.revision,
            ...(before === undefined ? {} : { before }),
          });
          yield* sql`
            UPDATE chorus_delivery_intents
            SET reported_revision = MAX(reported_revision, ${update.revision}),
              reported_thread_id = CASE WHEN ${update.threadId ?? null} = (
                SELECT primary_thread_id FROM captains WHERE id = source_captain_id
              ) THEN ${update.threadId ?? null} ELSE reported_thread_id END,
              result = CASE WHEN terminal = 1 AND revision <= ${update.revision}
                THEN NULL ELSE result END
            WHERE request_id = ${update.requestId}
          `;
          continue;
        }
        const { messageId, remoteEnvironmentId, status, terminal } = update;
        if (remoteEnvironmentId !== undefined) {
          const routeKey = sql`environment_id = ${remoteEnvironmentId} AND message_id = ${messageId}`;
          const [before] = yield* sql<{
            readonly lastSeenStatus: RemoteChorusRouteUpdate["status"];
            readonly delivered: 0 | 1;
            readonly result: string | null;
          }>`
            SELECT last_seen_status AS lastSeenStatus, delivered, result
            FROM chorus_remote_routes WHERE ${routeKey}
          `;
          reversals.push({
            type: "remote",
            environmentId: remoteEnvironmentId,
            messageId,
            ...(before === undefined ? {} : { before }),
          });
          if (terminal) {
            yield* sql`UPDATE chorus_remote_routes SET delivered = 1, result = NULL WHERE ${routeKey}`;
          } else {
            yield* sql`UPDATE chorus_remote_routes SET last_seen_status = ${status} WHERE ${routeKey}`;
          }
        } else {
          const [before] = yield* sql<ChorusLocalRouteRow>`
            SELECT message_id AS messageId, run_id AS runId, environment_id AS environmentId,
              source_captain_id AS sourceCaptainId, source_thread_id AS sourceThreadId,
              duet_id AS duetId, thread_id AS threadId, sent_at AS sentAt,
              last_seen_status AS lastSeenStatus, result, settled_run_id AS settledRunId
            FROM chorus_routes WHERE message_id = ${messageId}
          `;
          reversals.push({
            type: "local",
            messageId,
            status,
            terminal,
            ...(before === undefined ? {} : { before }),
          });
          if (terminal) {
            yield* sql`DELETE FROM chorus_routes WHERE message_id = ${messageId}`;
            if (before !== undefined) yield* invalidateAssignments;
          } else {
            yield* sql`UPDATE chorus_routes SET last_seen_status = ${status} WHERE message_id = ${messageId}`;
          }
        }
      }
      return reversals;
    },
    transact,
    Effect.catch(captainUnavailable),
  );

  const revokeChorusRoutesDelivered = Effect.fn("CaptainStore.revokeChorusRoutesDelivered")(
    function* (reversals: ReadonlyArray<ChorusRouteDeliveryReversal>) {
      for (const reversal of [...reversals].reverse()) {
        if (reversal.before === undefined) continue;
        if (reversal.type === "intent") {
          const { before } = reversal;
          yield* sql`
            UPDATE chorus_delivery_intents
            SET reported_revision = ${before.reportedRevision},
              reported_thread_id = ${before.reportedThreadId},
              result = CASE WHEN result IS NULL THEN ${before.result} ELSE result END
            WHERE request_id = ${reversal.requestId}
              AND reported_revision <= ${reversal.revision}
          `;
          continue;
        }
        if (reversal.type === "remote") {
          const { before } = reversal;
          yield* sql`
            UPDATE chorus_remote_routes
            SET last_seen_status = ${before.lastSeenStatus}, delivered = ${before.delivered},
              result = CASE WHEN result IS NULL THEN ${before.result} ELSE result END
            WHERE environment_id = ${reversal.environmentId} AND message_id = ${reversal.messageId}
          `;
          continue;
        }
        const { before } = reversal;
        if (!reversal.terminal) {
          yield* sql`
            UPDATE chorus_routes SET last_seen_status = ${before.lastSeenStatus}
            WHERE message_id = ${reversal.messageId} AND last_seen_status = ${reversal.status}
          `;
          continue;
        }
        yield* sql`
          INSERT INTO chorus_routes (
            message_id, run_id, environment_id, source_captain_id, source_thread_id, duet_id,
            thread_id, sent_at, last_seen_status, result, settled_run_id
          ) VALUES (
            ${before.messageId}, ${before.runId}, ${before.environmentId}, ${before.sourceCaptainId},
            ${before.sourceThreadId}, ${before.duetId}, ${before.threadId}, ${before.sentAt},
            ${before.lastSeenStatus}, ${before.result}, ${before.settledRunId}
          )
          ON CONFLICT(message_id) DO NOTHING
        `;
        yield* invalidateAssignments;
      }
    },
    transact,
    Effect.catch(captainUnavailable),
  );

  const requireOwner = Effect.fn("CaptainStore.requireOwner")(function* (
    id: CaptainId,
    threadId: ThreadId | undefined,
  ) {
    const captain = threadId === undefined ? yield* requireCaptain(id) : yield* byThread(threadId);
    if (captain?.id !== id) return yield* missing();
    return captain;
  });

  const save = Effect.fn("CaptainStore.save")(
    function* (captain: Captain) {
      const row = yield* encodeCaptain({
        ...captain,
        earlierThreadEndReasons: captain.earlierThreadEndReasons ?? [],
      });
      yield* sql`
      INSERT INTO captains (
        id, name, role, instructions, avatar, primary_thread_id, earlier_thread_ids,
        earlier_thread_end_reasons, scoped_project_ids, report_policy, coordinator_only, kind,
        created_at, updated_at, archived_at
      ) VALUES (
        ${captain.id}, ${captain.name}, ${captain.role}, ${captain.instructions},
        ${row.avatar}, ${captain.primaryThreadId},
        ${row.earlierThreadIds}, ${row.earlierThreadEndReasons}, ${row.scopedProjectIds},
        ${captain.reportPolicy}, ${row.coordinatorOnly}, ${captain.kind},
        ${captain.createdAt}, ${captain.updatedAt}, ${captain.archivedAt}
      ) ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, role = excluded.role, instructions = excluded.instructions,
        avatar = excluded.avatar, primary_thread_id = excluded.primary_thread_id,
        earlier_thread_ids = excluded.earlier_thread_ids,
        earlier_thread_end_reasons = excluded.earlier_thread_end_reasons,
        scoped_project_ids = excluded.scoped_project_ids,
        report_policy = excluded.report_policy, coordinator_only = excluded.coordinator_only,
        kind = excluded.kind,
        updated_at = excluded.updated_at, archived_at = excluded.archived_at
    `;
      return captain;
    },
    Effect.catch((cause) =>
      isActiveChorusUniqueViolation(cause)
        ? Effect.fail(activeChorusConflict())
        : captainUnavailable(cause),
    ),
  );

  const latestCompletedCompaction = Effect.fn("CaptainStore.latestCompletedCompaction")(function* (
    threadId: ThreadId,
    providerThreadId: ProviderThreadId,
    nativeThreadId?: string,
  ) {
    const [row] = yield* sql<{ readonly itemId: string; readonly completedAt: string }>`
        SELECT
          item.turn_item_id AS itemId,
          COALESCE(json_extract(item.payload_json, '$.completedAt'), item.updated_at) AS completedAt
        FROM orchestration_v2_projection_turn_items AS item
        LEFT JOIN orchestration_v2_projection_provider_turns AS provider_turn
          ON provider_turn.provider_turn_id = item.provider_turn_id
        LEFT JOIN orchestration_v2_projection_run_attempts AS attempt
          ON attempt.attempt_id = provider_turn.run_attempt_id
        WHERE item.thread_id = ${threadId} AND item.type = 'compaction' AND item.status = 'completed'
          AND item.provider_thread_id = ${providerThreadId}
          AND (
            ${nativeThreadId ?? null} IS NULL
            OR COALESCE(
              json_extract(provider_turn.payload_json, '$.nativeThreadRef.nativeId'),
              json_extract(attempt.payload_json, '$.nativeThreadId')
            ) = ${nativeThreadId ?? null}
          )
        ORDER BY completedAt DESC, item.turn_item_id DESC LIMIT 1
      `;
    return row;
  }, Effect.catch(captainUnavailable));

  const latestCompletedCompactionAt = Effect.fn("CaptainStore.latestCompletedCompactionAt")(
    function* (threadId: ThreadId, providerThreadId: ProviderThreadId, nativeThreadId?: string) {
      const latest = yield* latestCompletedCompaction(threadId, providerThreadId, nativeThreadId);
      return latest?.completedAt;
    },
  );

  const latestDeliveredNativeTurnAt = Effect.fn("CaptainStore.latestDeliveredNativeTurnAt")(
    function* (
      threadId: ThreadId,
      providerThreadId: ProviderThreadId,
      nativeThreadId: string,
      options?: {
        readonly scope?: CaptainBriefingScope;
        readonly excludeAttemptId?: string;
        readonly onlyWithoutDurableDelivery?: boolean;
      },
    ) {
      const scope = options?.scope ?? "captain";
      const excludeAttemptId = options?.excludeAttemptId ?? null;
      const onlyWithoutDurableDelivery = options?.onlyWithoutDurableDelivery === true ? 1 : 0;
      const [row] = yield* sql<{ readonly offeredAt: string }>`
        SELECT COALESCE(
          json_extract(attempt.payload_json, '$.startedAt'),
          provider_turn.started_at,
          run.requested_at,
          ''
        ) AS offeredAt
        FROM orchestration_v2_projection_run_attempts AS attempt
        LEFT JOIN orchestration_v2_projection_provider_turns AS provider_turn
          ON provider_turn.provider_turn_id = attempt.provider_turn_id
        LEFT JOIN orchestration_v2_projection_runs AS run
          ON run.run_id = attempt.run_id
        LEFT JOIN orchestration_v2_projection_messages AS message
          ON message.message_id = json_extract(run.payload_json, '$.userMessageId')
        WHERE attempt.thread_id = ${threadId}
          AND attempt.provider_thread_id = ${providerThreadId}
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_threads
            WHERE thread_id = ${threadId} AND deleted_at IS NOT NULL
          )
          AND attempt.status IN ('completed', 'interrupted', 'failed', 'cancelled', 'running')
          AND (${excludeAttemptId} IS NULL OR attempt.attempt_id <> ${excludeAttemptId})
          AND COALESCE(
            json_extract(provider_turn.payload_json, '$.nativeThreadRef.nativeId'),
            json_extract(attempt.payload_json, '$.nativeThreadId'),
            (
              SELECT json_extract(pt.payload_json, '$.nativeThreadRef.nativeId')
              FROM orchestration_v2_projection_provider_turns AS pt
              WHERE pt.run_attempt_id = attempt.attempt_id
                AND json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
              ORDER BY pt.ordinal DESC
              LIMIT 1
            )
          ) = ${nativeThreadId}
          AND COALESCE(json_extract(provider_turn.payload_json, '$.promptDropped'), 0) = 0
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_provider_turns AS pt
            WHERE pt.run_attempt_id = attempt.attempt_id
              AND COALESCE(json_extract(pt.payload_json, '$.promptDropped'), 0) = 1
          )
          AND NOT EXISTS (
            SELECT 1 FROM captain_briefing_deliveries AS d
            WHERE d.attempt_id = attempt.attempt_id
              AND d.scope = ${scope}
              AND (${onlyWithoutDurableDelivery} = 1 OR d.status = 'revoked')
          )
          AND (
            json_extract(attempt.payload_json, '$.captainContextDiagnostics.transportOutcome') = 'delivered'
            OR (
              json_extract(attempt.payload_json, '$.captainContextDiagnostics') IS NULL
              AND (
                attempt.provider_turn_id IS NOT NULL
                OR EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_provider_turns AS pt
                  WHERE pt.run_attempt_id = attempt.attempt_id
                    AND COALESCE(json_extract(pt.payload_json, '$.promptDropped'), 0) = 0
                )
              )
              AND COALESCE(TRIM(json_extract(message.payload_json, '$.text')), '') NOT LIKE '/%'
            )
          )
        ORDER BY offeredAt DESC, COALESCE(run.ordinal, 0) DESC, attempt.attempt_ordinal DESC, attempt.attempt_id DESC
        LIMIT 1
      `;
      return row?.offeredAt;
    },
    Effect.catch(captainUnavailable),
  );

  const latestBriefingDelivery = Effect.fn("CaptainStore.latestBriefingDelivery")(
    function* (input: {
      readonly threadId: ThreadId;
      readonly providerThreadId: ProviderThreadId;
      readonly nativeThreadId: string;
      readonly scope: CaptainBriefingScope;
      readonly excludeAttemptId?: string;
    }) {
      const excludeAttemptId = input.excludeAttemptId ?? null;
      const validDurableWhere = sql`
        d.thread_id = ${input.threadId}
        AND d.provider_thread_id = ${input.providerThreadId}
        AND d.scope = ${input.scope}
        AND d.status = 'delivered'
        AND (${excludeAttemptId} IS NULL OR d.attempt_id IS NULL OR d.attempt_id <> ${excludeAttemptId})
        AND COALESCE(
          NULLIF(d.native_thread_id, ''),
          json_extract(provider_turn.payload_json, '$.nativeThreadRef.nativeId'),
          json_extract(attempt.payload_json, '$.nativeThreadId'),
          CASE
            WHEN d.attempt_id IS NULL THEN NULL
            ELSE (
              SELECT json_extract(pt.payload_json, '$.nativeThreadRef.nativeId')
              FROM orchestration_v2_projection_provider_turns AS pt
              WHERE pt.run_attempt_id = d.attempt_id
                AND json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
              ORDER BY pt.ordinal DESC
              LIMIT 1
            )
          END
        ) = ${input.nativeThreadId}
        AND COALESCE(json_extract(provider_turn.payload_json, '$.promptDropped'), 0) = 0
        AND (
          d.attempt_id IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_provider_turns AS pt
            WHERE pt.run_attempt_id = d.attempt_id
              AND COALESCE(json_extract(pt.payload_json, '$.promptDropped'), 0) = 1
          )
        )
        AND (
          attempt.attempt_id IS NULL
          OR (
            attempt.status IN ('completed', 'interrupted', 'failed', 'cancelled', 'running')
            AND COALESCE(
              json_extract(attempt.payload_json, '$.captainContextDiagnostics.transportOutcome'),
              'delivered'
            ) = 'delivered'
          )
        )
      `;
      const [row] = yield* sql<{
        readonly deliveryKey: string;
        readonly attemptId: string | null;
        readonly runId: string | null;
        readonly offeredAt: string;
        readonly mode: "full" | "compact_refresh" | "delta";
        readonly hasBaseline: number;
        readonly incomplete: number;
        readonly retryOpenLoops: number;
        readonly sectionHashesJson: string;
        readonly retrySectionsJson: string;
        readonly reportHashesJson: string | null;
        readonly compactionItemId: string | null;
        readonly model: string | null;
        readonly usedTokens: number | null;
      }>`
        SELECT
          d.delivery_key AS deliveryKey,
          d.attempt_id AS attemptId,
          d.run_id AS runId,
          d.offered_at AS offeredAt,
          d.mode,
          d.has_baseline AS hasBaseline,
          d.incomplete,
          d.retry_open_loops AS retryOpenLoops,
          d.section_hashes_json AS sectionHashesJson,
          d.retry_sections_json AS retrySectionsJson,
          d.report_hashes_json AS reportHashesJson,
          d.compaction_item_id AS compactionItemId,
          d.model,
          d.used_tokens AS usedTokens
        FROM captain_briefing_deliveries AS d
        LEFT JOIN orchestration_v2_projection_run_attempts AS attempt
          ON attempt.attempt_id = d.attempt_id
        LEFT JOIN orchestration_v2_projection_provider_turns AS provider_turn
          ON provider_turn.provider_turn_id = attempt.provider_turn_id
        WHERE ${validDurableWhere}
        ORDER BY d.offered_at DESC, d.seq DESC
        LIMIT 1
      `;
      if (row !== undefined) {
        let hasBaseline = row.hasBaseline === 1;
        // If an overlapping delta landed before an earlier full baseline was revoked or dropped,
        // verify a valid full delivery (or legacy delivered turn) still backs this session.
        if (hasBaseline && row.mode !== "full") {
          const [fullBaseline] = yield* sql`
            SELECT 1
            FROM captain_briefing_deliveries AS d
            LEFT JOIN orchestration_v2_projection_run_attempts AS attempt
              ON attempt.attempt_id = d.attempt_id
            LEFT JOIN orchestration_v2_projection_provider_turns AS provider_turn
              ON provider_turn.provider_turn_id = attempt.provider_turn_id
            WHERE ${validDurableWhere}
              AND d.mode = 'full'
              AND d.has_baseline = 1
            LIMIT 1
          `;
          if (fullBaseline === undefined) {
            const legacy = yield* latestDeliveredNativeTurnAt(
              input.threadId,
              input.providerThreadId,
              input.nativeThreadId,
              {
                scope: input.scope,
                onlyWithoutDurableDelivery: true,
                ...(input.excludeAttemptId === undefined
                  ? {}
                  : { excludeAttemptId: input.excludeAttemptId }),
              },
            );
            hasBaseline = legacy !== undefined;
          }
        }
        return {
          kind: "durable",
          deliveryKey: row.deliveryKey,
          attemptId: row.attemptId,
          runId: row.runId ?? undefined,
          offeredAt: row.offeredAt,
          mode: row.mode,
          hasBaseline,
          incomplete: row.incomplete === 1,
          retryOpenLoops: row.retryOpenLoops === 1,
          hashes: parseStringHashMap(row.sectionHashesJson),
          retrySections: parseStringArray(row.retrySectionsJson),
          reports:
            row.reportHashesJson === null
              ? undefined
              : new Set(parseStringArray(row.reportHashesJson)),
          compactionItemId: row.compactionItemId,
          model: row.model ?? undefined,
          usedTokens: row.usedTokens,
        } satisfies CaptainPersistedBriefing;
      }
      const legacyOfferedAt = yield* latestDeliveredNativeTurnAt(
        input.threadId,
        input.providerThreadId,
        input.nativeThreadId,
        {
          scope: input.scope,
          ...(input.excludeAttemptId === undefined
            ? {}
            : { excludeAttemptId: input.excludeAttemptId }),
        },
      );
      return legacyOfferedAt === undefined
        ? undefined
        : ({ kind: "legacy", offeredAt: legacyOfferedAt } satisfies CaptainPersistedBriefing);
    },
    Effect.catch(captainUnavailable),
  );

  const recordBriefingDelivery = Effect.fn("CaptainStore.recordBriefingDelivery")(function* (
    record: CaptainBriefingDeliveryRecord,
  ) {
    const sectionHashesJson = yield* encodeStringHashMap(record.sectionHashes);
    const retrySectionsJson = yield* encodeStringArray(record.retrySections);
    const reportHashesJson =
      record.reportHashes === null ? null : yield* encodeStringArray(record.reportHashes);
    yield* sql`
        INSERT INTO captain_briefing_deliveries (
          delivery_key,
          attempt_id,
          run_id,
          thread_id,
          provider_thread_id,
          native_thread_id,
          scope,
          offered_at,
          status,
          mode,
          has_baseline,
          incomplete,
          retry_open_loops,
          section_hashes_json,
          retry_sections_json,
          report_hashes_json,
          compaction_item_id,
          model,
          used_tokens
        ) SELECT
          ${record.deliveryKey},
          ${record.attemptId},
          ${record.runId},
          ${record.threadId},
          ${record.providerThreadId},
          ${record.nativeThreadId},
          ${record.scope},
          ${record.offeredAt},
          'delivered',
          ${record.mode},
          ${record.hasBaseline ? 1 : 0},
          ${record.incomplete ? 1 : 0},
          ${record.retryOpenLoops ? 1 : 0},
          ${sectionHashesJson},
          ${retrySectionsJson},
          ${reportHashesJson},
          ${record.compactionItemId},
          ${record.model},
          ${record.usedTokens}
        WHERE NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads
          WHERE thread_id = ${record.threadId} AND deleted_at IS NOT NULL
        )
        ON CONFLICT(delivery_key) DO UPDATE SET
          attempt_id = excluded.attempt_id,
          run_id = excluded.run_id,
          native_thread_id = excluded.native_thread_id,
          offered_at = excluded.offered_at,
          status = 'delivered',
          mode = excluded.mode,
          has_baseline = excluded.has_baseline,
          incomplete = excluded.incomplete,
          retry_open_loops = excluded.retry_open_loops,
          section_hashes_json = excluded.section_hashes_json,
          retry_sections_json = excluded.retry_sections_json,
          report_hashes_json = excluded.report_hashes_json,
          compaction_item_id = excluded.compaction_item_id,
          model = excluded.model,
          used_tokens = excluded.used_tokens
      `;
  }, Effect.catch(captainUnavailable));

  const revokeBriefingDelivery = Effect.fn("CaptainStore.revokeBriefingDelivery")(
    function* (input: { readonly deliveryKey: string }) {
      yield* sql`
        UPDATE captain_briefing_deliveries
        SET status = 'revoked'
        WHERE delivery_key = ${input.deliveryKey}
      `;
    },
    Effect.catch(captainUnavailable),
  );

  const saveRolloverResend = Effect.fn("CaptainStore.saveRolloverResend")(function* (
    runId: RunId,
    sourceMessageId: MessageId,
    send: typeof RolloverResendJson.Type,
  ) {
    const payload = yield* encodeRolloverResend(send);
    yield* sql`
        INSERT INTO captain_rollover_resends (command_id, source_run_id, thread_id, payload_json)
        VALUES (${send.commandId}, ${runId}, ${send.threadId}, ${payload})
      `;
    yield* sql`
        UPDATE chorus_routes
        SET message_id = ${send.messageId}, thread_id = ${send.threadId},
            last_seen_status = 'unknown', result = NULL, settled_run_id = NULL
        WHERE message_id = ${sourceMessageId}
      `;
    yield* sql`
        UPDATE chorus_incoming_routes
        SET message_id = ${send.messageId}, thread_id = ${send.threadId}, settled_run_id = NULL
        WHERE message_id = ${sourceMessageId}
      `;
    yield* invalidateAssignments;
  }, Effect.catch(captainUnavailable));

  const pendingRolloverResends = Effect.fn("CaptainStore.pendingRolloverResends")(function* (
    threadId: ThreadId | undefined,
  ) {
    const rows = yield* sql<{ readonly payload: string }>`
        SELECT payload_json AS payload FROM captain_rollover_resends
        ${threadId === undefined ? sql`` : sql`WHERE thread_id = ${threadId}`}
        ORDER BY id
      `;
    return yield* Effect.forEach(rows, (row) => decodeRolloverResend(row.payload));
  }, Effect.catch(captainUnavailable));

  const clearRolloverResend = Effect.fn("CaptainStore.clearRolloverResend")(function* (
    commandId: CommandId,
  ) {
    yield* sql`DELETE FROM captain_rollover_resends WHERE command_id = ${commandId}`;
  }, Effect.catch(captainUnavailable));

  const remove = Effect.fn("CaptainStore.remove")(
    function* (id: CaptainId) {
      yield* transact(
        Effect.gen(function* () {
          const conversations = sql`
            SELECT primary_thread_id FROM captains WHERE id = ${id}
            UNION ALL
            SELECT earlier.value FROM captains, json_each(captains.earlier_thread_ids) AS earlier
            WHERE captains.id = ${id}
          `;
          const enabledRoutines = yield* sql`
            SELECT 1 FROM scheduled_tasks
            WHERE enabled = 1 AND thread_id IN (${conversations})
            LIMIT 1
          `;
          if (enabledRoutines.length > 0) {
            return yield* new CaptainError({
              code: "invalid_request",
              message: "Pause or rebind this Duet's routines before deleting it.",
            });
          }
          yield* sql`
            DELETE FROM captain_rollover_resends WHERE thread_id IN (${conversations})
          `;
          yield* sql`
            DELETE FROM captain_briefing_deliveries WHERE thread_id IN (${conversations})
          `;
          yield* sql`DELETE FROM captain_handoffs WHERE captain_id = ${id}`;
          yield* sql`DELETE FROM captains WHERE id = ${id}`;
          yield* sql.afterCommit(notify(id));
        }),
      );
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const document = Effect.fn("CaptainStore.document")(function* (
    captain: Captain,
    name: CaptainDocumentName,
  ) {
    const [row] = yield* sql`${documents} WHERE captain_id = ${captain.id} AND name = ${name}`;
    return row === undefined
      ? { captainId: captain.id, name, content: "", revision: 0, updatedAt: captain.createdAt }
      : yield* decodeDocument(row);
  }, Effect.catch(captainUnavailable));

  const listMemories = Effect.fn("CaptainStore.listMemories")(function* (
    captainId: CaptainId | undefined,
    options: { readonly essential?: boolean; readonly query?: string; readonly limit: number },
  ) {
    const terms = (options.query ?? "")
      .split(/\s+/u)
      .filter((term) => term.length > 0)
      .map((term) => term.replace(/^[\p{Ps}\p{Pi}"']+|[\p{Pe}\p{Pf}"'.,!?;:]+$/gu, "") || term);
    const termsJson = yield* encodeStringArray(terms);
    const matchingTerms = sql`FROM search_terms WHERE instr(lower(captain_memories.text), value) > 0`;
    const rows = yield* sql`
      WITH search_terms AS (SELECT DISTINCT lower(value) AS value FROM json_each(${termsJson}))
      ${memories} WHERE 1 = 1
        ${captainId === undefined ? sql`` : sql`AND captain_id = ${captainId}`}
        AND (${options.essential ? 1 : 0} = 0 OR essential = 1)
        ${terms.length === 0 ? sql`` : sql`AND EXISTS (SELECT 1 ${matchingTerms})`}
      ORDER BY ${terms.length === 0 ? sql`` : sql`(SELECT count(*) ${matchingTerms}) DESC,`}
        essential DESC, updated_at DESC, id LIMIT ${options.limit}
    `;
    return yield* Effect.forEach(rows, (row) => decodeMemory(row));
  }, Effect.catch(captainUnavailable));

  const handoffRows = sql`
    SELECT captain_id AS captainId, previous_thread_id AS previousThreadId,
      primary_thread_id AS primaryThreadId, reset_reason AS reason, status,
      facts_json AS factsJson, facts_generated_at AS factsGeneratedAt,
      failure_code AS failureCode, failure_message AS failureMessage, attempts,
      notes_revision AS notesRevision, created_at AS createdAt, updated_at AS updatedAt,
      written_at AS writtenAt
    FROM captain_handoffs
  `;

  const listHandoffRecoveries = Effect.fn("CaptainStore.listHandoffRecoveries")(
    function* (captainId: CaptainId | undefined) {
      const rows = yield* sql<CaptainHandoffJob>`
        ${handoffRows}
        WHERE primary_thread_id IN (
          SELECT primary_thread_id FROM captains ${captainId === undefined ? sql`` : sql`WHERE id = ${captainId}`}
        )
        ORDER BY updated_at, captain_id
      `;
      return rows.map(captainHandoffRecovery);
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const readCaptainHandoff = Effect.fn("CaptainStore.readCaptainHandoff")(
    (primaryThreadId: ThreadId) =>
      sql<CaptainHandoffJob>`
        ${handoffRows} WHERE primary_thread_id = ${primaryThreadId}
      `.pipe(Effect.map((rows) => rows.at(0))),
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const hasUnresolvedCaptainHandoff = Effect.fn("CaptainStore.hasUnresolvedCaptainHandoff")(
    (threadId: ThreadId) =>
      sql`
        SELECT 1 FROM captain_handoffs
        WHERE primary_thread_id = ${threadId} AND status IN ('pending', 'failed')
      `.pipe(Effect.map((rows) => rows.length > 0)),
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const pendingCaptainHandoffs = Effect.fn("CaptainStore.pendingCaptainHandoffs")(
    () => sql<{ readonly primaryThreadId: ThreadId }>`
      SELECT primary_thread_id AS primaryThreadId FROM captain_handoffs
      WHERE status IN ('pending', 'failed') ORDER BY updated_at, captain_id
    `,
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const queuedThreadsWithResolvedHandoffs = Effect.fn(
    "CaptainStore.queuedThreadsWithResolvedHandoffs",
  )(
    () => sql<{ readonly threadId: ThreadId }>`
      SELECT DISTINCT run.thread_id AS threadId
      FROM orchestration_v2_projection_runs AS run
      JOIN captain_handoffs AS handoff ON handoff.primary_thread_id = run.thread_id
      WHERE run.status = 'queued' AND handoff.status IN ('written', 'abandoned')
        AND json_extract(run.payload_json, '$.queueHeld') IS NOT 1
    `,
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const abandonCaptainHandoff = Effect.fn("CaptainStore.abandonCaptainHandoff")(
    function* (job: CaptainHandoffJob) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE captain_handoffs SET status = 'abandoned', updated_at = ${now}
        WHERE primary_thread_id = ${job.primaryThreadId} AND status IN ('pending', 'failed')
      `;
      yield* notify(job.captainId, "profile");
      yield* PubSub.publish(resumedHandoffs, job.primaryThreadId);
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const saveHandoffIntent = Effect.fn("CaptainStore.saveHandoffIntent")(
    function* (input: {
      readonly captainId: CaptainId;
      readonly previousThreadId: ThreadId;
      readonly primaryThreadId: ThreadId;
      readonly reason: CaptainConversationEndReason;
      readonly facts: CaptainHandoffFacts | null;
    }) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const factsJson = input.facts === null ? null : yield* encodeHandoffFacts(input.facts);
      const preparationFailed = input.facts === null;
      yield* sql`
        INSERT INTO captain_handoffs (
          captain_id, previous_thread_id, primary_thread_id, reset_reason, status,
          facts_json, facts_generated_at, failure_code, failure_message, attempts,
          created_at, updated_at
        ) VALUES (
          ${input.captainId}, ${input.previousThreadId}, ${input.primaryThreadId},
          ${input.reason}, 'pending', ${factsJson},
          ${input.facts?.generatedAt ?? null},
          ${preparationFailed ? "preparation_failed" : null},
          ${preparationFailed ? "The handoff facts could not be read." : null},
          0, ${now}, ${now}
        )
      `;
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const writeCaptainHandoffPresentation = Effect.fn("CaptainStore.writeCaptainHandoffPresentation")(
    function* (input: { readonly job: CaptainHandoffJob; readonly facts: CaptainHandoffFacts }) {
      const { job, facts } = input;
      const factsJson = yield* encodeHandoffFacts(facts);
      const now = DateTime.formatIso(yield* DateTime.now);
      const outcome = yield* transact(
        Effect.gen(function* () {
          const captain = yield* requireCaptain(job.captainId);
          const notes = yield* document(captain, "NOTES.md");
          const next = upsertCaptainHandoffSection(notes.content, formatCaptainHandoff(facts));
          let revision = notes.revision;
          if (next.included && next.content !== notes.content) {
            revision = notes.revision + 1;
            const written = yield* sql`
              INSERT INTO captain_documents (captain_id, name, content, revision, updated_at)
              VALUES (${captain.id}, 'NOTES.md', ${next.content}, ${revision}, ${now})
              ON CONFLICT(captain_id, name) DO UPDATE SET
                content = excluded.content, revision = excluded.revision, updated_at = excluded.updated_at
              WHERE captain_documents.revision = ${notes.revision}
              RETURNING revision
            `;
            if (written.length === 0) {
              return yield* new CaptainError({
                code: "conflict",
                message: "NOTES.md changed while recovering the handoff.",
              });
            }
          }
          yield* sql`
            UPDATE captain_handoffs SET
              status = ${next.included ? "written" : "failed"},
              facts_json = ${factsJson}, facts_generated_at = ${facts.generatedAt},
              failure_code = ${next.included ? null : "notes_full"},
              failure_message = ${next.included ? null : "NOTES.md has no room for the handoff."},
              attempts = attempts + 1, notes_revision = ${next.included ? revision : null},
              written_at = ${next.included ? now : null}, updated_at = ${now}
            WHERE captain_id = ${job.captainId} AND primary_thread_id = ${job.primaryThreadId}
              AND status IN ('pending', 'failed')
          `;
          return next.included;
        }),
      );
      yield* notify(job.captainId, "profile");
      if (outcome) yield* PubSub.publish(resumedHandoffs, job.primaryThreadId);
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const failCaptainHandoff = Effect.fn("CaptainStore.failCaptainHandoff")(
    function* (input: {
      readonly job: CaptainHandoffJob;
      readonly failureCode: Exclude<CaptainHandoffRecoveryFailureCode, "notes_full">;
      readonly facts?: CaptainHandoffFacts;
    }) {
      const failureMessage =
        input.failureCode === "preparation_failed"
          ? "The handoff facts could not be read."
          : "The handoff could not be written.";
      const now = DateTime.formatIso(yield* DateTime.now);
      const factsJson = input.facts === undefined ? null : yield* encodeHandoffFacts(input.facts);
      yield* sql`
        UPDATE captain_handoffs SET
          status = 'failed', failure_code = ${input.failureCode}, failure_message = ${failureMessage},
          facts_json = COALESCE(${factsJson}, facts_json),
          facts_generated_at = COALESCE(${input.facts?.generatedAt ?? null}, facts_generated_at),
          attempts = attempts + 1, updated_at = ${now}
        WHERE captain_id = ${input.job.captainId} AND primary_thread_id = ${input.job.primaryThreadId}
          AND status IN ('pending', 'failed')
      `;
      yield* notify(input.job.captainId, "profile");
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const decodeCaptainHandoffFacts = (factsJson: string) => decodeHandoffFacts(factsJson);

  const updateDocument = Effect.fn("CaptainStore.updateDocument")(
    function* (input: CaptainUpdateDocumentInput, ownerThreadId?: ThreadId) {
      const updated = yield* transact(
        Effect.gen(function* () {
          const captain = yield* requireOwner(input.captainId, ownerThreadId);
          const current = yield* document(captain, input.name);
          if (current.revision !== input.expectedRevision) {
            return yield* new CaptainError({
              code: "conflict",
              message: "This document changed. Load the latest revision before saving.",
            });
          }
          const updated = {
            ...current,
            content: input.content,
            revision: current.revision + 1,
            updatedAt: DateTime.formatIso(yield* DateTime.now),
          };
          yield* sql`
        INSERT INTO captain_documents (captain_id, name, content, revision, updated_at)
        VALUES (${updated.captainId}, ${updated.name}, ${updated.content},
          ${updated.revision}, ${updated.updatedAt})
        ON CONFLICT(captain_id, name) DO UPDATE SET
          content = excluded.content, revision = excluded.revision, updated_at = excluded.updated_at
      `;
          return updated;
        }),
      );
      yield* notify(input.captainId, "content");
      return updated;
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const upsertMemory = Effect.fn("CaptainStore.upsertMemory")(
    function* (input: CaptainUpsertMemoryInput, ownerThreadId?: ThreadId) {
      const updated = yield* transact(
        Effect.gen(function* () {
          yield* requireOwner(input.captainId, ownerThreadId);
          const [existing] = yield* sql`
        ${memories} WHERE captain_id = ${input.captainId} AND id = ${input.id}
      `;
          const previous = existing === undefined ? undefined : yield* decodeMemory(existing);
          if (ownerThreadId !== undefined && previous?.userControlled) {
            return yield* new CaptainError({
              code: "locked",
              message: "This memory is user-controlled.",
            });
          }
          const now = DateTime.formatIso(yield* DateTime.now);
          const updated = {
            ...input,
            userControlled: ownerThreadId === undefined,
            createdAt: previous?.createdAt ?? now,
            updatedAt: now,
          };
          yield* sql`
        INSERT INTO captain_memories (captain_id, id, text, essential, user_controlled, created_at, updated_at)
        VALUES (${updated.captainId}, ${updated.id}, ${updated.text}, ${Number(updated.essential)},
          ${Number(updated.userControlled)}, ${updated.createdAt}, ${updated.updatedAt})
        ON CONFLICT(captain_id, id) DO UPDATE SET text = excluded.text, essential = excluded.essential,
          user_controlled = excluded.user_controlled, updated_at = excluded.updated_at
      `;
          return updated;
        }),
      );
      yield* notify(input.captainId, "content");
      return updated;
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const deleteMemory = Effect.fn("CaptainStore.deleteMemory")(
    function* (input: CaptainDeleteMemoryInput, ownerThreadId?: ThreadId) {
      yield* transact(
        Effect.gen(function* () {
          yield* requireOwner(input.captainId, ownerThreadId);
          const [row] = yield* sql<{ userControlled: number }>`
        SELECT user_controlled AS userControlled FROM captain_memories
        WHERE captain_id = ${input.captainId} AND id = ${input.id}
      `;
          if (ownerThreadId !== undefined && row?.userControlled === 1) {
            return yield* new CaptainError({
              code: "locked",
              message: "This memory is user-controlled.",
            });
          }
          yield* sql`DELETE FROM captain_memories WHERE captain_id = ${input.captainId} AND id = ${input.id}`;
        }),
      );
      yield* notify(input.captainId, "content");
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const fleetProjectRows = sql`
    FROM fleet_project_ownership f
    JOIN projection_projects p ON p.project_id = f.project_id AND p.deleted_at IS NULL
    LEFT JOIN fleet_project_ownership_receipts r
      ON r.project_id = f.project_id AND r.revision = f.revision
  `;

  const reconcileFleetProjects = Effect.fn("CaptainStore.reconcileFleetProjects")(
    function* (environmentId: EnvironmentId) {
      const missing = yield* sql<{ readonly project_id: ProjectId; readonly owner: string | null }>`
        WITH scopes AS (
          SELECT DISTINCT c.id, s.value AS project_id
          FROM captains c, json_each(c.scoped_project_ids) s
          WHERE c.kind = 'duet' AND c.archived_at IS NULL
        )
        SELECT p.project_id, CASE WHEN count(s.id) = 1 THEN min(s.id) END AS owner
        FROM projection_projects p
        LEFT JOIN scopes s ON s.project_id = p.project_id
        WHERE p.deleted_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM fleet_project_ownership f WHERE f.project_id = p.project_id
        )
        GROUP BY p.project_id
      `;
      // Revision 0 was never decided, so a scope added after the first reconcile still infers its owner.
      const inferred = yield* sql<{ readonly project_id: ProjectId; readonly owner: string }>`
        SELECT f.project_id, min(c.id) AS owner
        FROM fleet_project_ownership f
        JOIN captains c ON c.kind = 'duet' AND c.archived_at IS NULL AND EXISTS (
          SELECT 1 FROM json_each(c.scoped_project_ids) s WHERE s.value = f.project_id
        )
        WHERE f.revision = 0 AND f.owner_captain_id IS NULL AND f.authority_environment_id IS NULL
        GROUP BY f.project_id
        HAVING count(DISTINCT c.id) = 1
      `;
      if (missing.length === 0 && inferred.length === 0) return;
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* Effect.forEach(
        inferred,
        ({ project_id, owner }) => sql`
        UPDATE fleet_project_ownership
        SET owner_environment_id = ${environmentId}, owner_captain_id = ${owner},
          revision = 1, updated_at = ${now}
        WHERE project_id = ${project_id} AND revision = 0 AND owner_captain_id IS NULL
          AND authority_environment_id IS NULL
        `,
        { concurrency: 1, discard: true },
      );
      yield* Effect.forEach(
        missing,
        ({ project_id, owner }) => sql`
        INSERT INTO fleet_project_ownership (
          project_id, fleet_project_id, owner_environment_id, owner_captain_id, revision, updated_at
        ) VALUES (
          ${project_id}, ${fleetProjectIdForProject(environmentId, project_id)},
          ${owner === null ? null : environmentId}, ${owner}, ${owner === null ? 0 : 1}, ${now}
        )
        ON CONFLICT(project_id) DO NOTHING
        `,
        { concurrency: 1, discard: true },
      );
    },
    transact,
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const listFleetProjects = Effect.fn("CaptainStore.listFleetProjects")(
    function* (environmentId: EnvironmentId, projectId?: ProjectId) {
      const rows = yield* sql<
        FleetProjectOwnershipDbRow & {
          readonly title: string;
          readonly workspace_root: string;
          readonly active_local_owner: 0 | 1;
          readonly candidate_ids: string;
        }
      >`
        SELECT f.*, r.transfer_json, p.title, p.workspace_root,
          EXISTS (
            SELECT 1 FROM captains c
            WHERE c.id = f.owner_captain_id AND c.kind = 'duet' AND c.archived_at IS NULL
          ) AS active_local_owner,
          CASE WHEN f.revision = 0 THEN (
            SELECT json_group_array(id) FROM (
              SELECT c.id FROM captains c
              WHERE c.kind = 'duet' AND c.archived_at IS NULL AND EXISTS (
                SELECT 1 FROM json_each(c.scoped_project_ids) s WHERE s.value = f.project_id
              ) ORDER BY c.id
            )
          ) ELSE '[]' END AS candidate_ids
        ${fleetProjectRows}
        ${projectId === undefined ? sql`` : sql`WHERE f.project_id = ${projectId}`}
        ORDER BY f.project_id
      `;
      const records: FleetProjectRecord[] = [];
      for (const row of rows) {
        const ownership = yield* ownershipFromRow(row);
        const candidateCaptainIds = yield* decodeCandidateIds(row.candidate_ids);
        records.push({
          ...ownership,
          title: row.title,
          workspaceRoot: row.workspace_root,
          repositoryKey: null,
          scopePath: null,
          candidateCaptainIds,
          ownerStatus:
            ownership.replicaOf !== null
              ? "replica"
              : ownership.owner === null
                ? candidateCaptainIds.length > 1
                  ? "conflict"
                  : "unassigned"
                : ownership.owner.environmentId !== environmentId
                  ? "remote"
                  : row.active_local_owner
                    ? "active"
                    : "unavailable",
        });
      }
      return records;
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const changeFleetProjectOwnership = Effect.fn("CaptainStore.changeFleetProjectOwnership")(
    function* (environmentId: EnvironmentId, input: FleetProjectOwnershipInput) {
      const [row] = yield* sql<FleetProjectOwnershipDbRow>`
        SELECT f.*, r.transfer_json ${fleetProjectRows} WHERE f.project_id = ${input.projectId}
    `;
      if (row === undefined) {
        return yield* new CaptainError({ code: "not_found", message: "Fleet project not found." });
      }
      if (row.revision !== input.expectedRevision) {
        return yield* new CaptainError({
          code: "conflict",
          message: "Fleet project ownership changed before the transfer.",
        });
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      const previous = yield* ownershipFromRow(row);
      const revision = row.revision + 1;
      const replicaOf = input._tag === "replica" ? input.replicaOf : previous.replicaOf;
      const owner = input._tag === "assign" ? input.owner : previous.owner;
      if (input._tag === "assign" && replicaOf !== null) {
        return yield* new CaptainError({
          code: "conflict",
          message:
            "Change ownership on the fleet project's authority environment, not on a replica.",
        });
      }
      if (input._tag === "replica" && owner !== null) {
        return yield* new CaptainError({
          code: "conflict",
          message: "Unassign this project before linking it as a replica.",
        });
      }
      if (replicaOf?.environmentId === environmentId) {
        return yield* new CaptainError({
          code: "invalid_request",
          message: "A fleet replica must be on a different environment from its authority.",
        });
      }
      if (owner?.environmentId === environmentId) {
        const captain = yield* find(CaptainId.make(owner.captainId));
        if (captain?.kind !== "duet" || captain.archivedAt !== null) {
          return yield* new CaptainError({
            code: "invalid_request",
            message: "Select an active Duet as the owner.",
          });
        }
      }
      const fleetProjectId =
        replicaOf === null
          ? fleetProjectIdForProject(environmentId, input.projectId)
          : fleetProjectIdForProject(replicaOf.environmentId, replicaOf.projectId);
      const transfer =
        input._tag === "assign"
          ? {
              from: previous.owner,
              to: owner,
              reviewer: owner ?? previous.owner,
              revision,
              transferredAt: now,
            }
          : null;
      yield* sql`
        UPDATE fleet_project_ownership
        SET fleet_project_id = ${fleetProjectId},
          authority_environment_id = ${replicaOf?.environmentId ?? null},
          authority_project_id = ${replicaOf?.projectId ?? null},
          owner_environment_id = ${owner?.environmentId ?? null},
          owner_captain_id = ${owner?.captainId ?? null},
          revision = ${revision}, updated_at = ${now}
        WHERE project_id = ${input.projectId}
      `;
      if (transfer !== null) {
        const receipt = yield* encodeFleetTransfer(transfer);
        yield* sql`
          INSERT INTO fleet_project_ownership_receipts (project_id, revision, transfer_json)
          VALUES (${input.projectId}, ${revision}, ${receipt})
        `;
      }
      return {
        ...previous,
        fleetProjectId,
        replicaOf,
        owner,
        revision,
        updatedAt: now,
        transfer,
      } satisfies FleetProjectOwnership;
    },
    transact,
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
    Effect.tap(() => PubSub.publish(changes, { kind: "fleet" })),
  );

  const hasCompetingProjectCoverage = Effect.fn("CaptainStore.hasCompetingProjectCoverage")(
    function* (projectId: ProjectId, except?: CaptainId) {
      const [competitor] = yield* sql<{ readonly id: CaptainId }>`
        SELECT c.id FROM captains c
        WHERE c.kind = 'duet' AND c.archived_at IS NULL AND c.id != ${except ?? ""}
          AND (
            EXISTS (SELECT 1 FROM json_each(c.scoped_project_ids) WHERE value = ${projectId})
            OR EXISTS (
              SELECT 1 FROM orchestration_v2_projection_threads t
              WHERE t.thread_id = c.primary_thread_id AND t.project_id = ${projectId}
                AND t.deleted_at IS NULL
            )
          )
        LIMIT 1
      `;
      return competitor !== undefined;
    },
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const checkProjectProvision = Effect.fn("CaptainStore.checkProjectProvision")(
    function* (input: {
      readonly environmentId: EnvironmentId;
      readonly captainId: CaptainId;
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly workspaceRoot: string;
      readonly expectedRevision?: number;
    }) {
      const captain = yield* findPrimary(input.threadId);
      if (
        captain?.id !== input.captainId ||
        captain.kind !== "duet" ||
        captain.archivedAt !== null
      ) {
        return yield* new CaptainError({
          code: "locked",
          message: "Only the active Duet conversation can provision its project.",
        });
      }
      const [registered] = yield* sql<{ readonly workspace_root: string }>`
        SELECT workspace_root FROM projection_projects
        WHERE project_id = ${input.projectId} AND deleted_at IS NULL AND archived_at IS NULL
      `;
      if (registered?.workspace_root !== input.workspaceRoot) {
        return yield* new CaptainError({
          code: "conflict",
          message: "The project workspace changed or is no longer active.",
        });
      }
      const competitor = yield* hasCompetingProjectCoverage(input.projectId, input.captainId);
      const [project] = yield* listFleetProjects(input.environmentId, input.projectId);
      if (
        competitor ||
        project?.replicaOf != null ||
        (project?.owner != null &&
          (project.owner.environmentId !== input.environmentId ||
            project.owner.captainId !== captain.id)) ||
        (input.expectedRevision !== undefined &&
          (project?.revision ?? 0) !== input.expectedRevision)
      ) {
        return yield* new CaptainError({
          code: "conflict",
          message:
            "Project ownership or Duet coverage prevents this grant. Review Fleet ownership before retrying.",
        });
      }
      return { captain, project };
    },
    transact,
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const grantProvisionedProject = Effect.fn("CaptainStore.grantProvisionedProject")(
    function* (input: Parameters<typeof checkProjectProvision>[0]) {
      yield* reconcileFleetProjects(input.environmentId);
      const { captain, project } = yield* checkProjectProvision(input);
      if (project === undefined) return yield* missing();
      if (!captain.scopedProjectIds.includes(input.projectId)) {
        yield* save({
          ...captain,
          scopedProjectIds: [...captain.scopedProjectIds, input.projectId],
          updatedAt: DateTime.formatIso(yield* DateTime.now),
        });
      }
      return project.owner === null
        ? yield* changeFleetProjectOwnership(input.environmentId, {
            _tag: "assign",
            projectId: input.projectId,
            expectedRevision: project.revision,
            owner: { captainId: captain.id, environmentId: input.environmentId },
          })
        : project;
    },
    transact,
    Effect.catchTags({ SqlError: captainUnavailable }),
  );

  const recordFleetEnvironmentCapabilities = Effect.fn(
    "CaptainStore.recordFleetEnvironmentCapabilities",
  )(
    function* (report: FleetEnvironmentCapabilities) {
      const capabilitiesJson = yield* encodeFleetCapabilities(report.capabilities);
      yield* sql`
      INSERT INTO fleet_environment_capabilities (environment_id, label, capabilities_json, observed_at)
      VALUES (${report.environmentId}, ${report.label}, ${capabilitiesJson}, ${report.capabilities.observedAt})
      ON CONFLICT(environment_id) DO UPDATE SET
        label = excluded.label,
        capabilities_json = excluded.capabilities_json,
        observed_at = excluded.observed_at
    `;
      yield* PubSub.publish(changes, { kind: "fleet" });
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const listFleetEnvironmentCapabilities = Effect.fn(
    "CaptainStore.listFleetEnvironmentCapabilities",
  )(
    function* () {
      const rows = yield* sql<FleetCapabilitiesRow>`
      SELECT environment_id, label, capabilities_json, observed_at
      FROM fleet_environment_capabilities ORDER BY label, environment_id
    `;
      return yield* Effect.forEach(rows, (row) =>
        decodeFleetCapabilities(row.capabilities_json).pipe(
          Effect.map(
            (capabilities) =>
              ({
                environmentId: EnvironmentId.make(row.environment_id),
                label: row.label,
                capabilities,
              }) satisfies FleetEnvironmentCapabilities,
          ),
        ),
      );
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const snapshot = Effect.fn("CaptainStore.snapshot")(
    function* ({ captainId }: CaptainSubscribeInput) {
      if (captainId === undefined) {
        return yield* readTransaction(
          Effect.gen(function* () {
            const decodedCaptains = yield* Effect.forEach(
              yield* sql`${profiles} ORDER BY created_at, id`,
              (row) => decodeCaptain(row),
            );
            const excerpts = yield* sql<{
              readonly captainId: CaptainId;
              readonly text: string | null;
            }>`
              SELECT c.id AS captainId,
                (
                  SELECT json_extract(m.payload_json, '$.text')
                  FROM orchestration_v2_projection_messages AS m
                  WHERE m.thread_id = c.primary_thread_id
                    AND m.role = 'assistant'
                    AND m.streaming = 0
                    AND json_valid(m.payload_json)
                    AND trim(COALESCE(json_extract(m.payload_json, '$.text'), '')) <> ''
                  ORDER BY m.created_at DESC, m.message_id DESC
                  LIMIT 1
                ) AS text
              FROM captains AS c
            `;
            const excerptByCaptain = new Map(
              excerpts.map((row) => [row.captainId, assistantExcerpt(row.text)]),
            );
            const captains = decodedCaptains.map((captain) =>
              captainWithExcerpt(captain, excerptByCaptain.get(captain.id)),
            );
            return {
              captains,
              documents: [],
              memories: [],
              handoffRecoveries: yield* listHandoffRecoveries(undefined),
              fleetProjects: [],
              fleetEnvironments: [],
            } satisfies CaptainSnapshot;
          }),
        );
      }
      return yield* readTransaction(
        Effect.gen(function* () {
          const captain = yield* find(captainId);
          if (captain === undefined) {
            return {
              captains: [],
              documents: [],
              memories: [],
              handoffRecoveries: [],
              fleetProjects: [],
              fleetEnvironments: [],
            };
          }
          const [excerptRow] = yield* sql<{
            readonly text: string | null;
          }>`
            SELECT json_extract(m.payload_json, '$.text') AS text
            FROM orchestration_v2_projection_messages AS m
            WHERE m.thread_id = ${captain.primaryThreadId}
              AND m.role = 'assistant'
              AND m.streaming = 0
              AND json_valid(m.payload_json)
              AND trim(COALESCE(json_extract(m.payload_json, '$.text'), '')) <> ''
            ORDER BY m.created_at DESC, m.message_id DESC
            LIMIT 1
          `;
          const excerpt = assistantExcerpt(excerptRow?.text ?? null);
          const snapshotCaptain = captainWithExcerpt(captain, excerpt);
          const storedDocuments = yield* Effect.forEach(
            yield* sql`${documents} WHERE captain_id = ${captainId}`,
            (row) => decodeDocument(row),
          );
          const byName = new Map(storedDocuments.map((doc) => [doc.name, doc]));
          return {
            captains: [snapshotCaptain],
            documents: CaptainDocumentName.literals.map(
              (name) =>
                byName.get(name) ?? {
                  captainId,
                  name,
                  content: "",
                  revision: 0,
                  updatedAt: captain.createdAt,
                },
            ),
            memories: yield* listMemories(captainId, { limit: -1 }),
            handoffRecoveries: yield* listHandoffRecoveries(captainId),
            fleetProjects: [],
            fleetEnvironments: [],
          } satisfies CaptainSnapshot;
        }),
      );
    },
    Effect.catchTags({ SqlError: captainUnavailable, SchemaError: captainUnavailable }),
  );

  const continuity = Effect.fn("CaptainStore.continuity")(function* ({
    captainId,
  }: CaptainContinuityInput): Effect.fn.Return<CaptainContinuityResult, CaptainError> {
    return yield* readTransaction(
      Effect.gen(function* () {
        const [captain] = yield* sql`SELECT id FROM captains WHERE id = ${captainId}`;
        if (captain === undefined) return { summary: null };
        const stored = yield* sql<{ name: CaptainDocumentName; hasContent: number }>`
            SELECT name, trim(content, char(9, 10, 13, 32)) <> '' AS hasContent
            FROM captain_documents WHERE captain_id = ${captainId}
          `;
        const [counts] = yield* sql<{ memoryCount: number; essentialMemoryCount: number }>`
            SELECT count(*) AS memoryCount,
                   count(CASE WHEN essential = 1 THEN 1 END) AS essentialMemoryCount
            FROM captain_memories WHERE captain_id = ${captainId}
          `;
        return {
          summary: {
            captainId,
            documents: CaptainDocumentName.literals.map((name) => ({
              name,
              hasContent: stored.some(
                (document) => document.name === name && document.hasContent === 1,
              ),
            })),
            memoryCount: counts?.memoryCount ?? 0,
            essentialMemoryCount: counts?.essentialMemoryCount ?? 0,
          },
        };
      }),
    ).pipe(Effect.catchTags({ SqlError: captainUnavailable }));
  });

  const subscribeChorusThreadChanges = Effect.gen(function* () {
    const subscription = yield* PubSub.subscribe(changes);
    const chorusThread = findActiveChorus().pipe(
      Effect.map((captain) => captain?.primaryThreadId ?? null),
    );
    return Stream.concat(
      Stream.fromEffect(chorusThread),
      Stream.fromSubscription(subscription).pipe(
        Stream.filter(({ kind }) => kind === "profile"),
        Stream.buffer({ capacity: 1, strategy: "sliding" }),
        Stream.mapEffect(() => chorusThread),
      ),
    ).pipe(
      Stream.changes,
      Stream.drop(1),
      Stream.catch((error) =>
        Stream.fromEffect(Effect.logWarning("Could not read the Chorus thread.", { error })),
      ),
    );
  });

  const subscribeSnapshot = <A, E>(captainId: CaptainId | undefined, read: Effect.Effect<A, E>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(read),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((change) =>
              captainId === undefined
                ? change.kind !== "content"
                : change.kind !== "fleet" && change.captainId === captainId,
            ),
            // Coalesce a burst of matching changes into one snapshot.
            Stream.buffer({ capacity: 1, strategy: "sliding" }),
            Stream.mapEffect(() => read),
          ),
        );
      }),
    );

  const subscribeProfileChanges = PubSub.subscribe(changes).pipe(
    Effect.map((subscription) =>
      Stream.fromSubscription(subscription).pipe(Stream.filter(({ kind }) => kind === "profile")),
    ),
  );

  const sharedSnapshotStreams = yield* RcMap.make({
    lookup: (captainId: CaptainId | undefined) => {
      return subscribeSnapshot(
        captainId,
        snapshot(captainId === undefined ? {} : { captainId }),
      ).pipe(Stream.share({ capacity: 1, strategy: "sliding", replay: 1 }));
    },
  });
  const sharedContinuityStreams = yield* RcMap.make({
    lookup: (captainId: CaptainId) =>
      subscribeSnapshot(captainId, continuity({ captainId })).pipe(
        Stream.share({ capacity: 1, strategy: "sliding", replay: 1 }),
      ),
  });

  return {
    byThread: readOnReader(byThread),
    findPrimary: readOnReader(findPrimary),
    findByConversation: readOnReader(findByConversation),
    find: readOnReader(find),
    requireCaptain: readOnReader(requireCaptain),
    findActiveChorus: readOnReader(findActiveChorus),
    findChorus: readOnReader(findChorus),
    privateChorusConversationIds: readOnReader(privateChorusConversationIds),
    activeDuetRoster: readOnReader(activeDuetRoster),
    coveringDuetNames: readOnReader(coveringDuetNames),
    repeatSoloProjects: readOnReader(repeatSoloProjects),
    withProfileLock,
    readChorusDeliveryIntent: readOnReader(readChorusDeliveryIntent),
    prepareChorusDelivery,
    maintainChorusDeliveries,
    claimChorusDeliveryAttempt,
    finishChorusDeliveryAttempt,
    findChorusDeliveryIntents: readOnReader(findChorusDeliveryIntents),
    listChorusDeliveriesToCheck: readOnReader(listChorusDeliveriesToCheck),
    checkChorusDelivery,
    confirmChorusDeliveries,
    markChorusDeliveriesUnavailable,
    pendingRemoteChorusRoutes: readOnReader(pendingRemoteChorusRoutes),
    readIncomingChorusRoute: readOnReader(readIncomingChorusRoute),
    readIncomingChorusRoutes: (deliveryKeys: ReadonlyArray<string>) =>
      selectIncomingChorusRoutes({ deliveryKeys }).pipe(NodeSqliteClient.readOnly),
    updateRemoteChorusRoute,
    listChorusRouteUpdates: readOnReader(listChorusRouteUpdates),
    settleChorusRouteRun,
    restoreChorusRouteSettlements,
    acceptedChorusRouteThread: readOnReader(acceptedChorusRouteThread),
    markChorusRoutesDelivered,
    revokeChorusRoutesDelivered,
    save,
    latestCompletedCompaction: readOnReader(latestCompletedCompaction),
    latestCompletedCompactionAt: readOnReader(latestCompletedCompactionAt),
    latestDeliveredNativeTurnAt: readOnReader(latestDeliveredNativeTurnAt),
    latestBriefingDelivery: readOnReader(latestBriefingDelivery),
    recordBriefingDelivery,
    revokeBriefingDelivery,
    saveHandoffIntent,
    readCaptainHandoff: readOnReader(readCaptainHandoff),
    hasUnresolvedCaptainHandoff: readOnReader(hasUnresolvedCaptainHandoff),
    pendingCaptainHandoffs: readOnReader(pendingCaptainHandoffs),
    queuedThreadsWithResolvedHandoffs: readOnReader(queuedThreadsWithResolvedHandoffs),
    subscribeResumedHandoffs: PubSub.subscribe(resumedHandoffs),
    abandonCaptainHandoff,
    writeCaptainHandoffPresentation,
    failCaptainHandoff,
    decodeCaptainHandoffFacts,
    saveRolloverResend,
    pendingRolloverResends: readOnReader(pendingRolloverResends),
    clearRolloverResend,
    remove,
    document: readOnReader(document),
    listMemories: readOnReader(listMemories),
    updateDocument,
    upsertMemory,
    deleteMemory,
    reconcileFleetProjects,
    listFleetProjects: readOnReader(listFleetProjects),
    changeFleetProjectOwnership,
    hasCompetingProjectCoverage: readOnReader(hasCompetingProjectCoverage),
    checkProjectProvision,
    grantProvisionedProject,
    recordFleetEnvironmentCapabilities,
    listFleetEnvironmentCapabilities: readOnReader(listFleetEnvironmentCapabilities),
    snapshot,
    subscribe: (input: CaptainSubscribeInput) =>
      Stream.unwrap(RcMap.get(sharedSnapshotStreams, input.captainId)),
    subscribeContinuity: (input: CaptainContinuityInput) =>
      Stream.unwrap(RcMap.get(sharedContinuityStreams, input.captainId)),
    subscribeProfileChanges,
    notifyFleet: PubSub.publish(changes, { kind: "fleet" }).pipe(Effect.asVoid),
    subscribeChorusThreadChanges,
    notify,
  };
});

export class CaptainStore extends Context.Service<CaptainStore, Effect.Success<typeof make>>()(
  "t3/captains/CaptainStore",
) {}

export const layer = Layer.effect(CaptainStore, make);
