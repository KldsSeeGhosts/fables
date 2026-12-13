import {
  CaptainError,
  type CaptainId,
  type EnvironmentId,
  OrchestratorMcpFailure,
  ThreadId,
  type Captain,
  type CaptainKind,
  type CaptainScratchLineageInput,
  type CaptainScratchLineageSnapshot,
  type OrchestrationV2LinkedSender,
  type RunId,
} from "@t3tools/contracts";
import { stableStringify } from "@t3tools/shared/relaySigning";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { unavailable } from "../mcp/threadAccess.ts";
import * as CaptainStore from "./CaptainStore.ts";
import * as AssignmentChanges from "./CaptainAssignmentChanges.ts";
import { hashRouteIdentity } from "./chorusRouteProtocol.ts";
import {
  commandForScratch,
  launchJson,
  launchTool,
  receiptTool,
  ScratchDeliveryResult,
  ScratchLaunchDispatch,
  ScratchReceipt,
  ScratchReceiptResult,
} from "./scratchLineageProtocol.ts";

interface Outgoing {
  readonly requestId: string;
  readonly sourceEnvironmentId: EnvironmentId;
  readonly sourceCaptainId: CaptainId;
  readonly sourceThreadId: ThreadId;
  readonly sourceKind: CaptainKind;
  readonly sourceTitle: string;
  readonly destinationEnvironmentId: EnvironmentId;
  readonly destinationLabel: string;
  readonly fingerprint: string;
  readonly attempts: number;
  readonly receiptJson: string | null;
  readonly confirmedAt: string | null;
  readonly statusAvailable: number;
}

type PeerOrigin = OrchestrationV2LinkedSender & { readonly kind: CaptainKind };

const timestamp = Effect.map(DateTime.now, DateTime.formatIso);
const receiptJson = Schema.fromJsonString(ScratchReceipt);
const encodeReceipt = Schema.encodeEffect(receiptJson);
const decodeReceipt = Schema.decodeEffect(receiptJson);
const decodeLaunch = Schema.decodeEffect(launchJson);

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const peerOrigin = (scope: McpInvocationContext.McpInvocationScope): PeerOrigin | undefined => {
  const { client } = scope;
  if (
    client?.linked !== true ||
    client.senderThread === undefined ||
    client.senderCaptainKind === undefined ||
    client.senderThread.environmentId === scope.environmentId
  )
    return undefined;
  return { ...client.senderThread, kind: client.senderCaptainKind };
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const invalidateAssignments = yield* AssignmentChanges.makeInvalidator(sql);
  const crypto = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const peer = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const changes = yield* PubSub.sliding<ThreadId>(64);
  const locks = yield* RcMap.make({
    lookup: (_: string) => Semaphore.make(1),
  });
  const watching = new Map<ThreadId, number>();
  const underLock = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
    Effect.scoped(RcMap.get(locks, key).pipe(Effect.flatMap((lock) => lock.withPermit(effect))));

  const outgoing = sql`
    SELECT request_id AS requestId, source_environment_id AS sourceEnvironmentId,
      source_captain_id AS sourceCaptainId, source_thread_id AS sourceThreadId,
      source_kind AS sourceKind, source_title AS sourceTitle,
      destination_environment_id AS destinationEnvironmentId,
      destination_label AS destinationLabel, fingerprint, attempts, receipt_json AS receiptJson,
      confirmed_at AS confirmedAt, status_available AS statusAvailable
    FROM captain_scratch_launches
  `;

  const prepare = Effect.fn("ScratchLineage.prepare")(function* (input: {
    readonly scope: McpInvocationContext.McpInvocationScope;
    readonly captain: Captain;
    readonly destinationEnvironmentId: EnvironmentId;
    readonly destinationLabel: string;
    readonly fingerprint: string;
    readonly retryKey: string;
    readonly requestId: string;
  }) {
    const { scope, captain, destinationEnvironmentId, destinationLabel, fingerprint, retryKey } =
      input;
    const expectedThreadId = yield* commandForScratch(crypto, scope.environmentId, input.requestId);
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const [existing] = yield* sql<Outgoing>`${outgoing}
        WHERE source_captain_id = ${captain.id} AND retry_key = ${retryKey}
        LIMIT 1
      `;
          if (existing !== undefined) {
            if (existing.fingerprint !== fingerprint)
              return yield* invalid(
                "A Scratch launch retry must use the original destination and arguments.",
              );
            return existing;
          }
          const [inserted] = yield* sql`
        INSERT INTO captain_scratch_launches (
          request_id, source_environment_id, source_captain_id, source_thread_id,
          source_kind, source_title, destination_environment_id, destination_label,
          retry_key, fingerprint, expected_thread_id
        )
        SELECT ${input.requestId}, ${scope.environmentId}, id, primary_thread_id, kind, name,
          ${destinationEnvironmentId}, ${destinationLabel}, ${retryKey}, ${fingerprint},
          ${expectedThreadId}
        FROM captains
        WHERE id = ${captain.id} AND primary_thread_id = ${captain.primaryThreadId}
          AND archived_at IS NULL
        RETURNING request_id
      `;
          if (inserted === undefined)
            return yield* denied("The initiating conversation changed before the Scratch launch.");
          yield* invalidateAssignments;
          const [row] = yield* sql<Outgoing>`${outgoing} WHERE request_id = ${input.requestId}`;
          if (row === undefined) return yield* unavailable();
          return row;
        }),
      )
      .pipe(Effect.catchTags({ SqlError: unavailable }));
  });

  const recordCheck = Effect.fn("ScratchLineage.recordCheck")(function* (
    row: Outgoing,
    receipt: ScratchReceipt | null,
    label: string,
    checkedAt: string,
  ) {
    const json = receipt === null ? null : yield* encodeReceipt(receipt);
    const updated = yield* sql`
      UPDATE captain_scratch_launches
      SET receipt_json = COALESCE(${json}, receipt_json),
        destination_label = CASE WHEN ${json} IS NULL THEN destination_label ELSE ${label} END,
        confirmed_at = CASE WHEN ${json} IS NULL THEN confirmed_at ELSE ${checkedAt} END,
        status_available = ${receipt === null ? 0 : 1}, checked_at = ${checkedAt}
      WHERE request_id = ${row.requestId} AND refused = 0
        AND (checked_at IS NULL OR checked_at <= ${checkedAt})
      RETURNING receipt_json
    `;
    if (updated.length > 0) yield* invalidateAssignments;
    if (updated[0]?.receipt_json != null) yield* PubSub.publish(changes, row.sourceThreadId);
  });

  const peerArguments = (row: Outgoing) => ({
    environmentId: row.destinationEnvironmentId,
    sender: {
      environmentId: row.sourceEnvironmentId,
      threadId: row.sourceThreadId,
      title: row.sourceTitle,
    },
    senderCaptainKind: row.sourceKind,
  });

  const checkedReceipt = Effect.fn("ScratchLineage.checkedReceipt")(function* (
    row: Outgoing,
    receipt: ScratchReceipt | null,
  ) {
    if (receipt === null) return null;
    const commandId = yield* commandForScratch(crypto, row.sourceEnvironmentId, row.requestId);
    return receipt.launch.threadId === ThreadId.make(commandId) ? receipt : null;
  });

  const checkPeer = Effect.fn("ScratchLineage.checkPeer")(function* (row: Outgoing) {
    const checkedAt = yield* timestamp;
    const receipt =
      links.disabled === undefined
        ? yield* peer
            .call({
              ...peerArguments(row),
              tool: receiptTool,
              arguments: { requestId: row.requestId },
              limits: { runtimeMode: "approval-required", interactionMode: "default" },
              success: ScratchReceiptResult,
            })
            .pipe(
              Effect.flatMap(({ receipt }) => checkedReceipt(row, receipt)),
              Effect.timeout("5 seconds"),
              Effect.orElseSucceed(() => null),
            )
        : null;
    const link =
      receipt === null
        ? Option.none()
        : yield* links.get(row.destinationEnvironmentId).pipe(Effect.orElseSucceed(Option.none));
    yield* recordCheck(
      row,
      receipt,
      Option.isSome(link) ? link.value.label : row.destinationLabel,
      checkedAt,
    );
    return receipt;
  });

  const send = Effect.fn("ScratchLineage.send")(function* (input: {
    readonly scope: McpInvocationContext.McpInvocationScope;
    readonly captain: Captain;
    readonly activeRunId: RunId | null;
    readonly environmentId: EnvironmentId;
    readonly args: Record<string, unknown>;
    readonly limits: PeerMcpClient.PeerCallLimits;
  }) {
    const { clientRequestId, scratch: _scratch, attachments: _attachments, ...args } = input.args;
    const fingerprint = yield* hashRouteIdentity(crypto, [
      input.environmentId,
      stableStringify(args),
    ]);
    const retryKey = yield* hashRouteIdentity(
      crypto,
      typeof clientRequestId === "string"
        ? ["explicit", clientRequestId]
        : [
            "turn",
            input.captain.primaryThreadId,
            input.activeRunId ?? input.scope.requestNamespace,
            fingerprint,
          ],
    );
    const link = yield* links.get(input.environmentId).pipe(Effect.mapError(unavailable));
    const label = Option.isSome(link) ? link.value.label : input.environmentId;
    const row = yield* prepare({
      scope: input.scope,
      captain: input.captain,
      destinationEnvironmentId: input.environmentId,
      destinationLabel: label,
      fingerprint,
      retryKey,
      requestId: yield* random.uuidV4(),
    });
    const launchResult = (receipt: ScratchReceipt) => ({
      ...receipt.launch,
      link: formatThreadLink(
        { environmentId: row.destinationEnvironmentId, threadId: receipt.launch.threadId },
        receipt.state.title,
      ),
    });
    return yield* underLock(
      `out:${row.requestId}`,
      Effect.gen(function* () {
        const [current = row] =
          yield* sql<Outgoing>`${outgoing} WHERE request_id = ${row.requestId}`;
        if (current.receiptJson !== null)
          return launchResult(yield* decodeReceipt(current.receiptJson));
        if (current.attempts > 0) {
          const recovered = yield* checkPeer(current);
          if (recovered !== null) return launchResult(recovered);
        }
        if (current.sourceThreadId !== input.captain.primaryThreadId)
          return yield* denied(
            "This Scratch launch began in an earlier conversation. Its receipt is still unconfirmed.",
          );
        const attemptedAt = yield* timestamp;
        const [attempt] = yield* sql<{ readonly attempts: number }>`
        UPDATE captain_scratch_launches
        SET attempts = CASE WHEN refused = 1 THEN 1 ELSE attempts + 1 END, refused = 0,
          first_attempt_at = CASE WHEN refused = 1 THEN ${attemptedAt} ELSE COALESCE(first_attempt_at, ${attemptedAt}) END,
          checked_at = ${attemptedAt}
        WHERE request_id = ${current.requestId}
          AND EXISTS (
            SELECT 1 FROM captains WHERE id = ${current.sourceCaptainId}
              AND primary_thread_id = ${current.sourceThreadId} AND archived_at IS NULL
          )
        RETURNING attempts
      `;
        if (attempt === undefined)
          return yield* denied("The initiating conversation changed before the Scratch launch.");
        yield* invalidateAssignments;
        const delivery = yield* peer
          .call({
            ...peerArguments(current),
            tool: launchTool,
            arguments: { ...args, requestId: current.requestId },
            limits: input.limits,
            success: ScratchDeliveryResult,
          })
          .pipe(Effect.timeout("30 seconds"), Effect.result);
        const response = delivery._tag === "Success" ? delivery.success : null;
        const accepted =
          response !== null && "receipt" in response
            ? yield* checkedReceipt(current, response.receipt)
            : null;
        if (accepted !== null) {
          yield* recordCheck(current, accepted, label, yield* timestamp);
          return launchResult(accepted);
        }
        const failure = delivery._tag === "Failure" ? delivery.failure : undefined;
        const peerRefusal = PeerMcpClient.PeerCallRefusal.is(failure) ? failure : undefined;
        const unsupported = peerRefusal?.reason === "unsupported_tool";
        const refused =
          unsupported ||
          peerRefusal?.reason === "before_tool" ||
          peerRefusal?.code === "capability_denied" ||
          peerRefusal?.code === "runtime_mode_escalation_denied" ||
          peerRefusal?.code === "interaction_mode_escalation_denied";
        const rejected =
          response !== null && "rejected" in response ? response.rejected : undefined;
        if (attempt.attempts === 1 && (refused || rejected !== undefined)) {
          yield* sql`
          UPDATE captain_scratch_launches SET refused = 1
          WHERE request_id = ${current.requestId} AND receipt_json IS NULL
        `;
          yield* invalidateAssignments;
          if (unsupported)
            return yield* denied(
              "Upgrade the linked machine to launch Scratch threads with Lineage.",
            );
          if (rejected !== undefined) return yield* new OrchestratorMcpFailure(rejected);
          if (failure?._tag === "OrchestratorMcpFailure") return yield* failure;
        }
        const recovered = yield* checkPeer(current);
        if (recovered !== null) return launchResult(recovered);
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message:
            "The linked machine has not confirmed the Scratch launch. Retry with the original arguments and clientRequestId to check the same launch.",
        });
      }),
    ).pipe(Effect.catchTags({ SqlError: unavailable, SchemaError: unavailable }));
  });

  const findReceipt = Effect.fn("ScratchLineage.findReceipt")(function* (
    origin: PeerOrigin,
    commandId: ScratchLaunchDispatch["Service"]["commandId"],
    threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadShell">,
  ) {
    const [row] = yield* sql<{
      readonly sourceEnvironmentId: string;
      readonly sourceThreadId: string;
      readonly sourceKind: string;
      readonly fingerprint: string;
      readonly acceptedAt: string;
      readonly launchJson: string;
      readonly title: string;
    }>`
      SELECT source_environment_id AS sourceEnvironmentId, source_thread_id AS sourceThreadId,
        source_kind AS sourceKind, fingerprint, accepted_at AS acceptedAt, launch_json AS launchJson,
        title
      FROM captain_scratch_launch_receipts WHERE command_id = ${commandId}
    `.pipe(Effect.mapError(unavailable));
    if (row === undefined) return null;
    if (
      row.sourceEnvironmentId !== origin.environmentId ||
      row.sourceThreadId !== origin.threadId ||
      row.sourceKind !== origin.kind
    )
      return yield* denied("The Scratch launch belongs to another conversation.");
    const launch = yield* decodeLaunch(row.launchJson).pipe(Effect.mapError(unavailable));
    const shell = yield* threads.getThreadShell(launch.threadId).pipe(Effect.mapError(unavailable));
    return {
      fingerprint: row.fingerprint,
      receipt: {
        acceptedAt: row.acceptedAt,
        launch,
        state: {
          title: shell?.title ?? row.title,
          status: shell === null || shell.deletedAt !== null ? ("deleted" as const) : shell.status,
          archived: shell != null && shell.archivedAt !== null,
          pendingRequestKind: shell?.pendingRuntimeRequest?.kind ?? null,
          ...(shell?.latestRunCompletedAt == null
            ? {}
            : { latestRunCompletedAt: DateTime.formatIso(shell.latestRunCompletedAt) }),
        },
      } satisfies ScratchReceipt,
    };
  });

  const readReceipt = Effect.fn("ScratchLineage.readReceipt")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    requestId: string,
    threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadShell">,
  ) {
    const origin = peerOrigin(scope);
    if (origin === undefined)
      return yield* denied("This receipt requires an authenticated linked Captain.");
    const commandId = yield* commandForScratch(crypto, origin.environmentId, requestId);
    const stored = yield* findReceipt(origin, commandId, threads);
    return { receipt: stored?.receipt ?? null };
  });

  const receive = Effect.fn("ScratchLineage.receive")(function* <R>(
    scope: McpInvocationContext.McpInvocationScope,
    requestId: string,
    args: Readonly<Record<string, unknown>>,
    threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadShell">,
    launch: (
      commandId: ScratchLaunchDispatch["Service"]["commandId"],
    ) => Effect.Effect<unknown, OrchestratorMcpFailure, R | ScratchLaunchDispatch>,
  ) {
    const origin = peerOrigin(scope);
    if (origin === undefined)
      return yield* denied("This launch requires an authenticated linked Captain.");
    const commandId = yield* commandForScratch(crypto, origin.environmentId, requestId);
    const fingerprint = yield* hashRouteIdentity(crypto, [stableStringify(args)]);
    return yield* underLock(
      `in:${commandId}`,
      Effect.gen(function* () {
        const existing = yield* findReceipt(origin, commandId, threads);
        if (existing !== null) {
          if (existing.fingerprint !== fingerprint)
            return yield* invalid("A Scratch launch retry must use the original arguments.");
          return { receipt: existing.receipt };
        }
        const attempt = yield* launch(commandId).pipe(
          Effect.provideService(ScratchLaunchDispatch, {
            commandId,
            fingerprint,
            sourceEnvironmentId: origin.environmentId,
            sourceThreadId: origin.threadId,
            sourceKind: origin.kind,
          }),
          Effect.result,
        );
        const accepted = yield* findReceipt(origin, commandId, threads);
        if (accepted !== null) return { receipt: accepted.receipt };
        if (attempt._tag === "Failure")
          return { rejected: { code: attempt.failure.code, message: attempt.failure.message } };
        return yield* unavailable();
      }),
    );
  });

  const snapshot = Effect.fn("ScratchLineage.snapshot")(function* (
    input: CaptainScratchLineageInput,
  ) {
    const rows = yield* sql<Outgoing>`${outgoing}
      WHERE source_captain_id = ${input.captainId} AND source_thread_id = ${input.conversationThreadId}
        AND receipt_json IS NOT NULL
      ORDER BY rowid DESC
    `;
    const freshSince = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { seconds: 15 }));
    const entries = yield* Effect.forEach(rows, (row) => {
      if (row.receiptJson === null || row.confirmedAt === null)
        return Effect.die("Missing Scratch receipt.");
      const lastConfirmedAt = row.confirmedAt;
      return decodeReceipt(row.receiptJson).pipe(
        Effect.map((receipt) => ({
          origin: {
            environmentId: row.sourceEnvironmentId,
            captainId: row.sourceCaptainId,
            kind: row.sourceKind,
            threadId: row.sourceThreadId,
          },
          destination: {
            environmentId: row.destinationEnvironmentId,
            label: row.destinationLabel,
            threadId: receipt.launch.threadId,
            projectId: receipt.launch.projectId,
            link: formatThreadLink(
              {
                environmentId: row.destinationEnvironmentId,
                threadId: receipt.launch.threadId,
              },
              receipt.state.title,
            ),
          },
          state: receipt.state,
          acceptedAt: receipt.acceptedAt,
          lastConfirmedAt,
          statusAvailable: row.statusAvailable === 1 && lastConfirmedAt >= freshSince,
        })),
      );
    });
    return { entries } satisfies CaptainScratchLineageSnapshot;
  }, Effect.catch(CaptainStore.captainUnavailable));

  const subscribe = (
    input: CaptainScratchLineageInput,
    store: CaptainStore.CaptainStore["Service"],
  ) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const captain = yield* store.findByConversation(input.conversationThreadId);
        if (captain?.id !== input.captainId)
          return yield* new CaptainError({
            code: "not_found",
            message: "Captain conversation not found.",
          });
        const threadId = input.conversationThreadId;
        const subscription = yield* PubSub.subscribe(changes);
        yield* Effect.acquireRelease(
          Effect.sync(() => watching.set(threadId, (watching.get(threadId) ?? 0) + 1)),
          () =>
            Effect.sync(() => {
              const count = watching.get(threadId) ?? 0;
              if (count <= 1) watching.delete(threadId);
              else watching.set(threadId, count - 1);
            }),
        );
        return Stream.concat(
          Stream.fromEffect(snapshot(input)),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((changed) => changed === threadId),
            Stream.buffer({ capacity: 1, strategy: "sliding" }),
            Stream.mapEffect(() => snapshot(input)),
          ),
        );
      }),
    );

  const refresh = Effect.fn("ScratchLineage.refresh")(
    function* () {
      const now = yield* DateTime.now;
      const since = DateTime.formatIso(DateTime.subtract(now, { minutes: 15 }));
      const slowCheckBefore = DateTime.formatIso(DateTime.subtract(now, { minutes: 1 }));
      const threads = Array.from(watching.keys());
      const rows = yield* sql<Outgoing>`${outgoing}
      WHERE attempts > 0 AND refused = 0
        AND ((receipt_json IS NULL AND (first_attempt_at >= ${since}
            OR checked_at IS NULL OR checked_at <= ${slowCheckBefore}))
          OR ${threads.length === 0 ? sql`0` : sql.in("source_thread_id", threads)})
      ORDER BY checked_at LIMIT 16
    `;
      yield* Effect.forEach(
        rows,
        (row) =>
          underLock(`out:${row.requestId}`, checkPeer(row)).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not update Scratch Lineage.", { error }),
            ),
          ),
        { concurrency: 8, discard: true },
      );
    },
    Effect.catch((error) => Effect.logWarning("Could not refresh Scratch Lineage.", { error })),
  );

  return { send, receive, readReceipt, subscribe, refresh };
});

export class ScratchLineage extends Context.Service<ScratchLineage, Effect.Success<typeof make>>()(
  "t3/captains/ScratchLineage",
) {}

export const layer = Layer.effect(ScratchLineage, make);

export const refreshLayer = Layer.effectDiscard(
  ScratchLineage.pipe(
    Effect.flatMap((lineage) => lineage.refresh()),
    Effect.repeat(Schedule.spaced("5 seconds")),
    Effect.forkScoped,
  ),
);
