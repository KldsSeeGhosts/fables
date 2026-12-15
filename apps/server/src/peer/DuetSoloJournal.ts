import {
  AssignmentRestartLineage,
  CaptainId,
  CommandId,
  EnvironmentId,
  NodeId,
  OrchestrationV2LinkedSender,
  OrchestratorMcpFailure,
  ProjectId,
  RunId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Digest from "effect/crypto/Digest";
import * as SqlClient from "effect/sql/SqlClient";

import * as AssignmentChanges from "../captains/CaptainAssignmentChanges.ts";
import { ThreadLaunchResult, launchJson } from "../captains/scratchLineageProtocol.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import {
  DuetSoloAcceptance,
  DuetSoloReceiptInput,
  soloCommandId,
  soloDenied,
  soloFingerprint,
  soloLineageJson,
  soloPayloadChanged,
  soloSender,
  soloUnavailable,
} from "./duetSoloProtocol.ts";

const Intent = Schema.Struct({
  sender: OrchestrationV2LinkedSender,
  environmentId: EnvironmentId,
  sourceProjectId: ProjectId,
  parentRunId: RunId,
  parentNodeId: NodeId,
  task: Schema.String,
  title: Schema.optional(Schema.String),
  launchTitle: Schema.String,
  completionWake: Schema.Literals(["always", "settled_only"]),
  lookup: DuetSoloReceiptInput,
  lineage: Schema.optionalKey(AssignmentRestartLineage),
  automaticPlacement: Schema.optionalKey(Schema.Literal(true)),
});
const intentJson = Schema.fromJsonString(Intent);
export type SoloIntent = typeof Intent.Type;
type Launch = typeof ThreadLaunchResult.Type;
type Outgoing = {
  readonly commandId: CommandId;
  readonly fingerprint: string;
  readonly intentJson: string;
  readonly receiptJson: string | null;
  readonly status: "pending" | "recorded" | "refused";
};
const decodeIntent = Schema.decodeEffect(intentJson);
const encodeIntent = Schema.encodeEffect(intentJson);
const decodeLaunch = Schema.decodeEffect(launchJson);
const encodeLaunch = Schema.encodeEffect(launchJson);
const encodeLineage = Schema.encodeEffect(soloLineageJson);
const storageFailure = () => soloUnavailable;
const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const invalidateAssignments = yield* AssignmentChanges.makeInvalidator(sql);
  const crypto = yield* Digest.Digest;
  const locks = yield* RcMap.make({ lookup: (_: string) => Semaphore.make(1) });
  const withLock = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
    Effect.scoped(RcMap.get(locks, key).pipe(Effect.flatMap((lock) => lock.withPermit(effect))));

  // Count work where it executes. Source-side remote task projections would count it twice.
  const leases = new Map<string, number>();
  const placementLoad = Effect.gen(function* () {
    const [row] = yield* sql<{ active: number }>`
      SELECT count(DISTINCT run.thread_id) AS active
      FROM orchestration_v2_projection_runs run
      WHERE run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
        AND (json_extract(run.payload_json, '$.delegatedTaskId') IS NOT NULL
          OR EXISTS (SELECT 1 FROM orchestration_v2_projection_subagents task
            WHERE task.child_thread_id = run.thread_id AND task.origin = 'app_owned')
          OR EXISTS (SELECT 1 FROM duet_solo_launch_receipts receipt
            WHERE receipt.command_id = run.thread_id))
    `;
    const now = yield* Clock.currentTimeMillis;
    for (const [key, expiry] of leases) if (expiry <= now) leases.delete(key);
    return (row?.active ?? 0) + leases.size;
  }).pipe(Effect.mapError(storageFailure));

  const claimPlacement = Effect.fn("DuetSoloJournal.claimPlacement")(function* (
    sender: Pick<OrchestrationV2LinkedSender, "environmentId" | "threadId">,
    token: string,
    expected: number | null,
  ) {
    const key = `${encodeURIComponent(sender.environmentId)}:${encodeURIComponent(sender.threadId)}:${token}`;
    return yield* withLock(
      "placement",
      Effect.gen(function* () {
        if (expected === null) {
          leases.delete(key);
          return { accepted: false, load: 0 };
        }
        const load = yield* placementLoad;
        if (leases.has(key)) return { accepted: true, load };
        if (load > expected) return { accepted: false, load };
        // Outlive the sender's 30s launch timeout, but recover from a disconnected sender.
        leases.set(key, (yield* Clock.currentTimeMillis) + 35_000);
        return { accepted: true, load: load + 1 };
      }),
    );
  });

  const outgoing = sql`
    SELECT command_id AS commandId, fingerprint,
      intent_json AS intentJson, receipt_json AS receiptJson, status
    FROM duet_solo_launch_intents
  `;

  const findIntent = Effect.fn("DuetSoloJournal.findIntent")(function* (
    captainId: CaptainId,
    key: string,
  ) {
    const [row] = yield* sql<Outgoing>`${outgoing}
      WHERE captain_id = ${captainId} AND retry_key = ${key}
    `;
    return row;
  }, Effect.mapError(storageFailure));

  const saveIntent = Effect.fn("DuetSoloJournal.saveIntent")(
    function* (
      captainId: CaptainId,
      key: string,
      commandId: CommandId,
      fingerprint: string,
      intent: SoloIntent,
      requireFleetOwner = false,
    ) {
      const json = yield* encodeIntent(intent);
      const [inserted] = yield* sql`
      INSERT INTO duet_solo_launch_intents (
        command_id, captain_id, retry_key, fingerprint, intent_json, checked_at
      )
      SELECT ${commandId}, id, ${key}, ${fingerprint}, ${json}, ${yield* nowIso}
      FROM captains
      WHERE id = ${captainId} AND kind = 'duet' AND archived_at IS NULL
        AND primary_thread_id = ${intent.sender.threadId}
        AND EXISTS (SELECT 1 FROM json_each(scoped_project_ids) WHERE value = ${intent.sourceProjectId})
        AND (${requireFleetOwner ? 1 : 0} = 0 OR EXISTS (
          SELECT 1 FROM fleet_project_ownership
          WHERE project_id = ${intent.sourceProjectId} AND owner_captain_id = captains.id
            AND owner_environment_id = ${intent.sender.environmentId}
            AND authority_environment_id IS NULL
        ))
      RETURNING command_id
    `;
      if (inserted === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "parent_not_active",
          message: "The Duet conversation changed before the Solo launch.",
        });
      yield* invalidateAssignments;
    },
    Effect.catchTags({ SqlError: storageFailure, SchemaError: storageFailure }),
  );

  const pending = sql<{ readonly commandId: CommandId }>`
    SELECT command_id AS commandId FROM duet_solo_launch_intents
    WHERE status = 'pending' ORDER BY checked_at, rowid LIMIT 16
  `.pipe(Effect.mapError(storageFailure));

  const updateIntent = Effect.fn("DuetSoloJournal.updateIntent")(function* (
    commandId: CommandId,
    update: { readonly receipt?: Launch; readonly status?: "recorded" | "refused" } = {},
  ) {
    const json = update.receipt === undefined ? null : yield* encodeLaunch(update.receipt);
    const updated = yield* sql`
      UPDATE duet_solo_launch_intents
      SET receipt_json = COALESCE(receipt_json, ${json}),
        status = COALESCE(${update.status ?? null}, status), checked_at = ${yield* nowIso}
      WHERE command_id = ${commandId} AND status = 'pending'
      RETURNING command_id
    `;
    if (updated.length > 0) yield* invalidateAssignments;
  }, Effect.mapError(storageFailure));

  const getIntent = Effect.fn("DuetSoloJournal.getIntent")(
    function* (commandId: CommandId) {
      const [row] = yield* sql<Outgoing>`${outgoing} WHERE command_id = ${commandId}`;
      if (row === undefined) return yield* soloUnavailable;
      return {
        ...row,
        intent: yield* decodeIntent(row.intentJson),
        receipt: row.receiptJson === null ? null : yield* decodeLaunch(row.receiptJson),
      };
    },
    Effect.catchTags({ SqlError: storageFailure, SchemaError: storageFailure }),
  );

  const readReceipt = Effect.fn("DuetSoloJournal.readReceipt")(
    function* (
      scope: McpInvocationScope,
      { clientRequestId, receiptId, fingerprint }: typeof DuetSoloReceiptInput.Type,
    ) {
      const sender = soloSender(scope);
      if (sender === undefined) return yield* soloDenied;
      const commandId = yield* soloCommandId(crypto, sender, clientRequestId);
      const [row] = yield* sql<{ readonly launchJson: string }>`
      SELECT launch_json AS launchJson FROM duet_solo_launch_receipts
      WHERE command_id = ${commandId} AND source_environment_id = ${sender.environmentId}
        AND source_thread_id = ${sender.threadId} AND receipt_id = ${receiptId}
        AND fingerprint = ${fingerprint} AND launch_json IS NOT NULL
    `;
      return { receipt: row === undefined ? null : yield* decodeLaunch(row.launchJson) };
    },
    Effect.catchTags({ SqlError: storageFailure, SchemaError: storageFailure }),
  );

  const receive = Effect.fn("DuetSoloJournal.receive")(
    function* <R>(
      scope: McpInvocationScope,
      clientRequestId: string,
      receiptId: string | undefined,
      args: Readonly<Record<string, unknown>> & {
        readonly lineage?: typeof AssignmentRestartLineage.Type;
      },
      launch: (
        commandId: CommandId,
        sender: OrchestrationV2LinkedSender,
        accepted: Launch | null,
      ) => Effect.Effect<Launch, OrchestratorMcpFailure, R | DuetSoloAcceptance>,
    ) {
      const sender = soloSender(scope);
      if (sender === undefined) return yield* soloDenied;
      const commandId = yield* soloCommandId(crypto, sender, clientRequestId);
      const fingerprint = yield* soloFingerprint(crypto, args);
      return yield* withLock(
        commandId,
        Effect.gen(function* () {
          const lineage = args.lineage === undefined ? null : yield* encodeLineage(args.lineage);
          yield* sql`
          INSERT INTO duet_solo_launch_receipts (
            command_id, source_environment_id, source_thread_id, fingerprint, receipt_id, lineage_json
          ) VALUES (
            ${commandId}, ${sender.environmentId}, ${sender.threadId}, ${fingerprint}, ${receiptId ?? null}, ${lineage}
          ) ON CONFLICT(command_id) DO NOTHING
        `;
          const [row] = yield* sql<{
            readonly fingerprint: string;
            readonly receiptId: string | null;
            readonly launchJson: string | null;
          }>`
          SELECT fingerprint, receipt_id AS receiptId, launch_json AS launchJson
          FROM duet_solo_launch_receipts WHERE command_id = ${commandId}
            AND source_environment_id = ${sender.environmentId}
            AND source_thread_id = ${sender.threadId}
        `;
          if (row === undefined) return yield* soloDenied;
          if (row.fingerprint !== fingerprint || row.receiptId !== (receiptId ?? null))
            return yield* soloPayloadChanged;
          const accepted = row.launchJson === null ? null : yield* decodeLaunch(row.launchJson);
          return yield* launch(commandId, sender, accepted).pipe(
            Effect.provideService(DuetSoloAcceptance, { commandId }),
          );
        }),
      );
    },
    Effect.catchTags({ SqlError: storageFailure, SchemaError: storageFailure }),
  );

  return {
    placementLoad,
    claimPlacement,
    withLock,
    findIntent,
    saveIntent,
    pending,
    getIntent,
    updateIntent,
    readReceipt,
    receive,
  };
});

export class DuetSoloJournal extends Context.Service<
  DuetSoloJournal,
  Effect.Success<typeof make>
>()("t3/peer/DuetSoloJournal") {}
export const layer = Layer.effect(DuetSoloJournal, make);
