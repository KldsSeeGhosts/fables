import {
  CAPTAIN_PEER_CONTACTS_TOOL,
  CAPTAIN_PEER_DELIVER_TOOL,
  CAPTAIN_PEER_DISMISS_TOOL,
  CAPTAIN_PEER_RECEIPT_TOOL,
  CaptainError,
  CaptainPeerDirectory,
  CaptainPeerMessage,
  CaptainPeerReceipt,
  CaptainPeerReceiptResult,
  CaptainPeerStatus,
  CommandId,
  MessageId,
  type Captain,
  type CaptainId,
  type CaptainPeerContact,
  type CaptainPeerDismiss,
  type CaptainPeerMailbox,
  type CaptainPeerReceive,
  type CaptainPeerSend,
  type EnvironmentId,
  OrchestrationV2RunStatus,
  type OrchestrationV2LinkedSender,
  RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as AssignmentChanges from "./CaptainAssignmentChanges.ts";
import * as CaptainStore from "./CaptainStore.ts";

type LinkedSender = {
  readonly sessionId: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly sender: OrchestrationV2LinkedSender;
};
type Source = OrchestrationV2LinkedSender & { readonly environmentLabel: string };
type Actor =
  | { readonly kind: "user" }
  | {
      readonly kind: "captain";
      readonly limits: PeerMcpClient.PeerCallLimits;
    };

export class CaptainPeerMessages extends Context.Service<
  CaptainPeerMessages,
  {
    readonly directory: (
      environmentId?: EnvironmentId,
    ) => Effect.Effect<typeof CaptainPeerDirectory.Type, CaptainError>;
    readonly contact: (
      captainId: CaptainId,
      environmentId?: EnvironmentId,
    ) => Effect.Effect<CaptainPeerContact, CaptainError>;
    readonly send: (
      input: CaptainPeerSend,
      actor: Actor,
    ) => Effect.Effect<CaptainPeerReceipt, CaptainError>;
    readonly receive: (
      input: CaptainPeerReceive,
      source: LinkedSender,
    ) => Effect.Effect<CaptainPeerReceipt, CaptainError>;
    readonly linkedReceipt: (
      id: string,
      source: LinkedSender,
    ) => Effect.Effect<CaptainPeerReceipt | null, CaptainError>;
    readonly mailbox: (
      threadId: ThreadId,
    ) => Effect.Effect<typeof CaptainPeerMailbox.Type, CaptainError>;
    readonly read: (
      threadId: ThreadId,
      id: string,
    ) => Effect.Effect<CaptainPeerReceipt, CaptainError>;
    readonly dismiss: (
      threadId: ThreadId,
      id: string,
    ) => Effect.Effect<CaptainPeerReceipt, CaptainError>;
    readonly dismissLinked: (
      input: CaptainPeerDismiss,
      source: LinkedSender,
    ) => Effect.Effect<CaptainPeerReceipt | null, CaptainError>;
    readonly refresh: (
      threadId: ThreadId,
      id: string,
    ) => Effect.Effect<CaptainPeerReceipt, CaptainError>;
  }
>()("t3/captains/CaptainPeerMessages") {}

const decodeMessage = Schema.decodeUnknownEffect(Schema.fromJsonString(CaptainPeerMessage));
const encodeMessage = Schema.encodeEffect(Schema.fromJsonString(CaptainPeerMessage));
const decodeStatus = Schema.decodeUnknownEffect(CaptainPeerStatus);
const decodeRunStatus = Schema.decodeUnknownEffect(OrchestrationV2RunStatus);
const isCaptainError = Schema.is(CaptainError);
const userLimits = { runtimeMode: "full-access", interactionMode: "default" } as const;
const unavailable = () =>
  new CaptainError({ code: "unavailable", message: "Captain peer messaging is unavailable." });
const missing = () =>
  new CaptainError({ code: "not_found", message: "This captain or conversation is unavailable." });
const changed = () =>
  new CaptainError({
    code: "conflict",
    message: "The recipient's conversation changed. Choose the captain again before sending.",
  });
const retiredNote = () =>
  new CaptainError({
    code: "invalid_request",
    message: "Duet notes were retired; update Fables or send a handoff",
  });
const handoffStarted = () =>
  new CaptainError({
    code: "conflict",
    message: "This handoff already started, so it was not cleared.",
  });
const recipientUnavailable = () =>
  new CaptainError({
    code: "unavailable",
    message:
      "The recipient environment could not clear this handoff. Try again when it is reachable.",
  });
const recipientUnconfirmed = () =>
  new CaptainError({
    code: "unavailable",
    message: "The recipient environment has not confirmed this handoff. Try again.",
  });
const cancelUnavailable = () =>
  new CaptainError({
    code: "unavailable",
    message: "The queued handoff could not be cancelled. Try again.",
  });
export function validateCaptainPeerRoute(input: {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly sourceThreadId: ThreadId;
  readonly recipient: CaptainPeerContact;
}): CaptainError | undefined {
  if (
    input.sourceEnvironmentId === input.recipient.environmentId &&
    input.sourceThreadId === input.recipient.threadId
  ) {
    return new CaptainError({ code: "invalid_request", message: "Choose another conversation." });
  }
  return undefined;
}

const canTransitionStatus = (
  current: CaptainPeerReceipt["status"],
  next: CaptainPeerReceipt["status"],
) =>
  current === next ||
  (current === "sent" && (next === "delivered" || next === "read" || next === "failed")) ||
  (current === "delivered" && next === "read");

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const invalidateAssignments = yield* AssignmentChanges.makeInvalidator(sql);
  const store = yield* CaptainStore.CaptainStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const peer = yield* PeerMcpClient.PeerMcpClient;
  const environmentId = yield* environment.getEnvironmentId;
  const locks = yield* RcMap.make({ lookup: (_: string) => Semaphore.make(1) });
  const withMessageLock = <A, E, R>(id: string, effect: Effect.Effect<A, E, R>) =>
    Effect.scoped(RcMap.get(locks, id).pipe(Effect.flatMap((lock) => lock.withPermit(effect))));
  const contactOf = (captain: Captain, environmentLabel: string) => ({
    id: captain.id,
    name: captain.name,
    kind: captain.kind,
    avatar: captain.avatar,
    threadId: captain.primaryThreadId,
    environmentId,
    environmentLabel,
  });

  const directory = Effect.fn("CaptainPeerMessages.directory")(function* (target?: EnvironmentId) {
    if (target !== undefined && target !== environmentId) {
      return yield* peer
        .call({
          environmentId: target,
          tool: CAPTAIN_PEER_CONTACTS_TOOL,
          arguments: {},
          limits: userLimits,
          success: CaptainPeerDirectory,
        })
        .pipe(Effect.timeout("8 seconds"), Effect.mapError(unavailable));
    }
    const { label } = yield* environment.getDescriptor;
    const { captains } = yield* store.snapshot({});
    return {
      captains: captains
        .filter(({ archivedAt }) => archivedAt === null)
        .map((captain) => contactOf(captain, label)),
    };
  });

  const contact = Effect.fn("CaptainPeerMessages.contact")(function* (
    captainId: CaptainId,
    target?: EnvironmentId,
  ) {
    if (target === undefined || target === environmentId) {
      const captain = yield* store.requireCaptain(captainId);
      if (captain.archivedAt !== null) return yield* missing();
      return contactOf(captain, (yield* environment.getDescriptor).label);
    }
    const result = yield* directory(target);
    const recipient = result.captains.find(
      (entry) => entry.id === captainId && entry.environmentId === target,
    );
    return recipient ?? (yield* missing());
  });

  const sourceThread = Effect.fn("CaptainPeerMessages.sourceThread")(function* (id: ThreadId) {
    const shell = yield* threads.getThreadShell(id).pipe(Effect.mapError(unavailable));
    if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
      return yield* missing();
    }
    return shell;
  });
  const primary = Effect.fn("CaptainPeerMessages.primary")(function* (id: ThreadId) {
    const shell = yield* sourceThread(id);
    const captain = yield* store.byThread(shell.id);
    if (shell.linkOrigin != null || captain === undefined) return yield* missing();
    return { shell, captain };
  });
  const authorizedSource = Effect.fn("CaptainPeerMessages.authorizedSource")(function* (
    id: ThreadId,
  ) {
    const { shell, captain } = yield* primary(id);
    const { label } = yield* environment.getDescriptor;
    return {
      environmentId,
      environmentLabel: label,
      threadId: shell.id,
      title: shell.title,
      kind: captain.kind,
    };
  });

  const readMessage = Effect.fn("CaptainPeerMessages.readMessage")(function* (row: {
    readonly message_json: string;
    readonly status: string;
  }) {
    return {
      ...(yield* decodeMessage(row.message_json)),
      status: yield* decodeStatus(row.status),
    };
  }, Effect.mapError(unavailable));

  const find = Effect.fn("CaptainPeerMessages.find")(
    function* (id: string) {
      const [row] = yield* sql<{
        readonly message_json: string;
        readonly status: string;
        readonly link_session_id: string | null;
      }>`SELECT message_json, status, link_session_id FROM captain_peer_messages WHERE id = ${id}`.pipe(
        Effect.mapError(unavailable),
      );
      if (row === undefined) return undefined;
      return { message: yield* readMessage(row), linkSessionId: row.link_session_id };
    },
    (effect) => effect.pipe(NodeSqliteClient.readOnly),
  );

  const validateReplay = (
    previous: CaptainPeerMessage,
    input: CaptainPeerReceive,
    source: OrchestrationV2LinkedSender,
    target: EnvironmentId,
  ) =>
    previous.sourceEnvironmentId === source.environmentId &&
    previous.sourceThreadId === source.threadId &&
    previous.recipientEnvironmentId === target &&
    previous.recipientCaptainId === input.captainId &&
    previous.recipientThreadId === input.recipientThreadId &&
    previous.intent === "handoff" &&
    input.intent === "handoff" &&
    previous.text === input.text
      ? Effect.succeed({ id: previous.id, status: previous.status })
      : Effect.fail(
          new CaptainError({
            code: "conflict",
            message: "This message id already refers to another send.",
          }),
        );

  const record = Effect.fn("CaptainPeerMessages.record")(function* (
    input: CaptainPeerReceive,
    source: Source,
    recipient: CaptainPeerContact,
    status: CaptainPeerReceipt["status"],
    linkSessionId: string | null,
  ) {
    const recorded = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const existing = yield* find(input.id);
          if (existing !== undefined) {
            if (existing.linkSessionId !== linkSessionId) return yield* missing();
            return {
              receipt: yield* validateReplay(
                existing.message,
                input,
                source,
                recipient.environmentId,
              ),
              created: false,
            };
          }
          const rejection = validateCaptainPeerRoute({
            sourceEnvironmentId: source.environmentId,
            sourceThreadId: source.threadId,
            recipient,
          });
          if (rejection !== undefined) return yield* rejection;
          if (input.recipientThreadId !== recipient.threadId) return yield* changed();

          const now = yield* DateTime.now;
          const cutoff = DateTime.formatIso(DateTime.subtract(now, { minutes: 1 }));
          const [rate] = yield* sql<{ readonly total: number; readonly per_thread: number | null }>`
        SELECT COUNT(*) AS total, SUM(source_thread_id = ${source.threadId}) AS per_thread
        FROM captain_peer_messages
        WHERE (source_environment_id = ${source.environmentId} OR link_session_id = ${linkSessionId})
          AND created_at > ${cutoff}
      `;
          if ((rate?.total ?? 0) >= 30 || (rate?.per_thread ?? 0) >= 6) {
            return yield* new CaptainError({
              code: "locked",
              message: "Too many captain messages were sent in the last minute. Try again later.",
            });
          }
          const message: CaptainPeerMessage = {
            id: input.id,
            status,
            origin: "peer-mail",
            sourceEnvironmentId: source.environmentId,
            sourceEnvironmentLabel: source.environmentLabel,
            sourceThreadId: source.threadId,
            sourceTitle: source.title,
            recipientEnvironmentId: recipient.environmentId,
            recipientThreadId: recipient.threadId,
            recipientCaptainId: recipient.id,
            recipientName: recipient.name,
            intent: "handoff",
            text: input.text,
            createdAt: DateTime.formatIso(now),
          };
          yield* sql`INSERT INTO captain_peer_messages
        (id, source_environment_id, source_thread_id, recipient_environment_id, recipient_thread_id, recipient_captain_id, link_session_id, status, created_at, message_json)
        VALUES (${message.id}, ${message.sourceEnvironmentId}, ${message.sourceThreadId},
          ${message.recipientEnvironmentId}, ${message.recipientThreadId}, ${message.recipientCaptainId}, ${linkSessionId},
          ${status}, ${message.createdAt}, ${yield* encodeMessage(message)})`;
          return { receipt: { id: message.id, status }, created: true };
        }),
      )
      .pipe(Effect.mapError((error) => (isCaptainError(error) ? error : unavailable())));
    if (recorded.created) yield* invalidateAssignments;
    return recorded;
  });

  const setStatus = Effect.fn("CaptainPeerMessages.setStatus")(function* (
    id: string,
    status: CaptainPeerReceipt["status"],
  ) {
    const existing = yield* find(id);
    if (existing === undefined) return yield* missing();
    const current = existing.message.status;
    if (!canTransitionStatus(current, status)) return { id, status: current };
    if (current !== status) {
      yield* sql`UPDATE captain_peer_messages SET status = ${status}
        WHERE id = ${id} AND status = ${current}`.pipe(Effect.mapError(unavailable));
      yield* invalidateAssignments;
    }
    const row = yield* find(id);
    if (row === undefined) return yield* missing();
    return { id, status: row.message.status };
  });

  const handoffRun = Effect.fn("CaptainPeerMessages.handoffRun")(
    function* (message: CaptainPeerMessage) {
      const promptMessageId = `captain-peer-handoff-message:${message.id}`;
      const [prompt] = yield* sql<{
        readonly run_id: string | null;
        readonly run_status: string | null;
      }>`
        SELECT prompt.run_id, run.status AS run_status
        FROM orchestration_v2_projection_messages prompt
        LEFT JOIN orchestration_v2_projection_runs run
          ON run.thread_id = prompt.thread_id AND run.run_id = prompt.run_id
        WHERE prompt.thread_id = ${message.recipientThreadId}
          AND prompt.message_id = ${promptMessageId}
        LIMIT 1
      `;
      const promptRun =
        prompt?.run_id != null && prompt.run_status != null
          ? {
              runId: RunId.make(prompt.run_id),
              status: yield* decodeRunStatus(prompt.run_status),
            }
          : undefined;
      // Older or partially projected rows can lose the prompt join before they lose the run. The
      // run payload still names its deterministic prompt, and a live run wins over the cancelled
      // queued row left behind when a message was steered into an active turn.
      const [run] = yield* sql<{
        readonly run_id: string;
        readonly status: string;
      }>`
        SELECT run_id, status FROM orchestration_v2_projection_runs
        WHERE thread_id = ${message.recipientThreadId}
          AND json_extract(payload_json, '$.userMessageId') = ${promptMessageId}
        ORDER BY CASE
          WHEN status IN ('preparing', 'starting', 'running', 'waiting') THEN 0
          WHEN status = 'queued' THEN 1
          ELSE 2 END, ordinal DESC
        LIMIT 1
      `;
      return run !== undefined
        ? { runId: RunId.make(run.run_id), status: yield* decodeRunStatus(run.status) }
        : promptRun;
    },
    (effect) => effect.pipe(NodeSqliteClient.readOnly, Effect.mapError(unavailable)),
  );

  const cancelQueuedHandoff = Effect.fn("CaptainPeerMessages.cancelQueuedHandoff")(function* (
    message: CaptainPeerMessage,
  ) {
    const run = yield* handoffRun(message);
    if (run === undefined || ThreadManagement.isTerminalRunStatus(run.status)) return;
    if (run.status !== "queued") return yield* handoffStarted();
    yield* threads
      .dispatch({
        type: "queued-run.cancel",
        commandId: CommandId.make(`captain-peer-dismiss:${message.id}`),
        threadId: message.recipientThreadId,
        runId: run.runId,
      })
      .pipe(
        Effect.mapError((error) =>
          error._tag === "OrchestratorDispatchError" &&
          typeof error.cause === "string" &&
          error.cause.includes("is not queued")
            ? handoffStarted()
            : cancelUnavailable(),
        ),
      );
  });

  const markDismissed = Effect.fn("CaptainPeerMessages.markDismissed")(function* (id: string) {
    yield* sql`UPDATE captain_peer_messages SET status = 'dismissed'
      WHERE id = ${id} AND status <> 'dismissed'`.pipe(Effect.mapError(unavailable));
    yield* invalidateAssignments;
    return { id, status: "dismissed" as const };
  });

  const wakeHandoff = Effect.fn("CaptainPeerMessages.wakeHandoff")(function* (
    message: CaptainPeerMessage,
  ) {
    const shell = yield* sourceThread(message.recipientThreadId);
    const recipient = yield* store.byThread(shell.id);
    if (recipient?.id !== message.recipientCaptainId) return yield* changed();
    const sourceEnvironment = message.sourceEnvironmentLabel ?? message.sourceEnvironmentId;
    const text = `Work handoff from ${message.sourceTitle} on ${sourceEnvironment} (source thread ${message.sourceThreadId}).\n\n${message.text}`;
    yield* threads
      .sendToThread({
        projectId: shell.projectId,
        commandId: CommandId.make(`captain-peer-handoff:${message.id}`),
        threadId: message.recipientThreadId,
        messageId: MessageId.make(`captain-peer-handoff-message:${message.id}`),
        ...(message.sourceEnvironmentId === environmentId
          ? { senderThreadId: message.sourceThreadId }
          : {}),
        ...(message.sourceEnvironmentId === environmentId
          ? {}
          : {
              linkedSender: {
                environmentId: message.sourceEnvironmentId,
                threadId: message.sourceThreadId,
                title: message.sourceTitle,
              },
            }),
        text,
        attachments: [],
        mode: "queue",
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(
        // The dispatch has already committed when the projection cannot return the run.
        Effect.catchTags({ ThreadManagementDurableRunProjectionError: () => Effect.void }),
      );
  });

  const completeLocalDelivery = Effect.fn("CaptainPeerMessages.completeLocalDelivery")(function* (
    id: string,
  ) {
    const row = yield* find(id);
    if (row === undefined) return yield* missing();
    const { message } = row;
    if (message.status !== "sent") return { id, status: message.status };
    const wake = yield* Effect.result(wakeHandoff(message));
    if (wake._tag === "Failure") {
      yield* Effect.logWarning("Could not dispatch captain peer handoff.", {
        messageId: id,
        failure: wake.failure._tag,
      });
    }
    return yield* setStatus(id, wake._tag === "Success" ? "delivered" : "failed");
  });

  const prepare = Effect.fn("CaptainPeerMessages.prepare")(function* (
    input: CaptainPeerSend,
    target: EnvironmentId,
    status: CaptainPeerReceipt["status"],
  ) {
    const remoteRecipient =
      target === environmentId ? undefined : yield* contact(input.captainId, target);
    return yield* store.withProfileLock(
      Effect.gen(function* () {
        const sender = yield* authorizedSource(input.sourceThreadId);
        const recipient = remoteRecipient ?? (yield* contact(input.captainId));
        if (target === environmentId) yield* sourceThread(recipient.threadId);
        return {
          sender,
          ...(yield* record({ ...input, intent: "handoff" }, sender, recipient, status, null)),
        };
      }),
    );
  });

  const deliverRemote = Effect.fn("CaptainPeerMessages.deliverRemote")(function* (
    message: CaptainPeerMessage,
    sender: Source & { readonly kind: Captain["kind"] },
    limits: PeerMcpClient.PeerCallLimits,
  ) {
    const response = yield* peer
      .call({
        environmentId: message.recipientEnvironmentId,
        tool: CAPTAIN_PEER_DELIVER_TOOL,
        arguments: {
          id: message.id,
          captainId: message.recipientCaptainId,
          recipientThreadId: message.recipientThreadId,
          intent: "handoff",
          text: message.text,
        },
        sender,
        senderCaptainKind: sender.kind,
        limits,
        success: CaptainPeerReceipt,
      })
      .pipe(Effect.timeout("8 seconds"), Effect.result);
    if (
      response._tag === "Success" &&
      response.success.id === message.id &&
      (response.success.status === "delivered" ||
        response.success.status === "read" ||
        response.success.status === "failed")
    ) {
      return yield* setStatus(message.id, response.success.status);
    }
    if (response._tag === "Failure" && PeerMcpClient.PeerCallRefusal.is(response.failure)) {
      return yield* setStatus(message.id, "failed");
    }
    const row = yield* find(message.id);
    return row === undefined ? yield* missing() : { id: message.id, status: row.message.status };
  });

  const dismissRemote = Effect.fn("CaptainPeerMessages.dismissRemote")(function* (
    message: CaptainPeerMessage,
    sender: Source & { readonly kind: Captain["kind"] },
  ) {
    const response = yield* peer
      .call({
        environmentId: message.recipientEnvironmentId,
        tool: CAPTAIN_PEER_DISMISS_TOOL,
        arguments: {
          id: message.id,
          captainId: message.recipientCaptainId,
          recipientThreadId: message.recipientThreadId,
        },
        sender,
        senderCaptainKind: sender.kind,
        limits: userLimits,
        success: CaptainPeerReceiptResult,
      })
      .pipe(Effect.timeout("8 seconds"), Effect.result);
    if (response._tag === "Failure") {
      const failure = response.failure;
      if (PeerMcpClient.PeerCallRefusal.is(failure) && failure.reason === "tool_error") {
        return yield* new CaptainError({
          code: failure.code === "orchestration_error" ? "unavailable" : "conflict",
          message: failure.message,
        });
      }
      return yield* recipientUnavailable();
    }
    const { receipt } = response.success;
    // A missing receipt can be a delivery that has not been recorded yet. Leaving the sender row
    // visible prevents that later delivery from starting hidden work.
    if (receipt === null) return yield* recipientUnconfirmed();
    return receipt.id === message.id && receipt.status === "dismissed"
      ? receipt
      : yield* recipientUnavailable();
  });

  const send = Effect.fn("CaptainPeerMessages.send")(
    function* (input: CaptainPeerSend, actor: Actor) {
      const source = yield* authorizedSource(input.sourceThreadId);
      const target = input.environmentId ?? environmentId;
      const previous = yield* find(input.id);
      if (previous !== undefined) {
        if (previous.linkSessionId !== null) return yield* missing();
        const receipt = yield* validateReplay(
          previous.message,
          { ...input, intent: "handoff" },
          source,
          target,
        );
        return target === environmentId &&
          previous.message.intent === "handoff" &&
          receipt.status === "sent"
          ? yield* completeLocalDelivery(input.id)
          : receipt;
      }

      const local = target === environmentId;
      const prepared = yield* prepare(input, target, "sent");
      if (!prepared.created) return prepared.receipt;
      if (local) {
        return yield* completeLocalDelivery(input.id);
      }
      const row = yield* find(input.id);
      if (row === undefined) return yield* missing();
      return yield* deliverRemote(
        row.message,
        prepared.sender,
        actor.kind === "user" ? userLimits : actor.limits,
      );
    },
    (effect, input) => withMessageLock(input.id, effect),
  );

  const receive = Effect.fn("CaptainPeerMessages.receive")(
    function* (input: CaptainPeerReceive, source: LinkedSender) {
      if (input.intent === "note") return yield* retiredNote();
      const { sender, sessionId, environmentLabel } = source;
      if (sender.environmentId === environmentId || sender.environmentId !== source.environmentId)
        return yield* missing();
      const prepared = yield* store.withProfileLock(
        Effect.gen(function* () {
          const existing = yield* find(input.id);
          if (existing !== undefined) {
            if (existing.linkSessionId !== sessionId) return yield* missing();
            return {
              receipt: yield* validateReplay(existing.message, input, sender, environmentId),
              created: false,
            };
          }
          const recipient = yield* contact(input.captainId);
          yield* sourceThread(recipient.threadId);
          return yield* record(
            input,
            { ...sender, environmentLabel },
            recipient,
            "sent",
            sessionId,
          );
        }),
      );
      return prepared.receipt.status === "sent"
        ? yield* completeLocalDelivery(input.id)
        : prepared.receipt;
    },
    (effect, input) => withMessageLock(input.id, effect),
  );

  const linkedReceipt = Effect.fn("CaptainPeerMessages.linkedReceipt")(function* (
    id: string,
    source: LinkedSender,
  ) {
    const { sender, sessionId } = source;
    if (sender.environmentId !== source.environmentId) return null;
    const row = yield* find(id);
    return row?.linkSessionId === sessionId &&
      row.message.sourceEnvironmentId === sender.environmentId &&
      row.message.sourceThreadId === sender.threadId &&
      row.message.recipientEnvironmentId === environmentId
      ? { id, status: row.message.status }
      : null;
  });

  const mailbox = Effect.fn("CaptainPeerMessages.mailbox")(
    function* (threadId: ThreadId) {
      const { captain } = yield* primary(threadId);
      const rows = yield* sql<{ readonly message_json: string; readonly status: string }>`
      SELECT message_json, status FROM captain_peer_messages
      WHERE (source_thread_id = ${threadId} AND source_environment_id = ${environmentId})
      OR (recipient_captain_id = ${captain.id} AND recipient_environment_id = ${environmentId}
        AND status IN ('delivered', 'read'))
      ORDER BY created_at DESC, id DESC LIMIT 50
    `.pipe(Effect.mapError(unavailable));
      return { messages: yield* Effect.forEach(rows, readMessage) };
    },
    (effect) => effect.pipe(NodeSqliteClient.readOnly),
  );

  const read = Effect.fn("CaptainPeerMessages.read")(function* (threadId: ThreadId, id: string) {
    return yield* store.withProfileLock(
      Effect.gen(function* () {
        const { captain } = yield* primary(threadId);
        const row = yield* find(id);
        if (
          row?.message.recipientEnvironmentId !== environmentId ||
          row.message.recipientCaptainId !== captain.id ||
          (row.message.status !== "delivered" && row.message.status !== "read")
        )
          return yield* missing();
        const wasDelivered = row.message.status === "delivered";
        yield* sql`UPDATE captain_peer_messages SET status = 'read'
          WHERE id = ${id} AND status IN ('delivered', 'read')`.pipe(Effect.mapError(unavailable));
        if (wasDelivered) yield* invalidateAssignments;
        return { id, status: "read" as const };
      }),
    );
  });

  const dismiss = Effect.fn("CaptainPeerMessages.dismiss")(
    function* (threadId: ThreadId, id: string) {
      const sender = yield* authorizedSource(threadId);
      const row = yield* find(id);
      if (
        row?.message.sourceEnvironmentId !== environmentId ||
        row.message.sourceThreadId !== threadId ||
        row.message.intent !== "handoff"
      )
        return yield* missing();
      const { message } = row;
      if (message.status === "dismissed") return { id, status: message.status };
      if (message.recipientEnvironmentId === environmentId) {
        yield* cancelQueuedHandoff(message);
      } else if (message.status === "delivered" || message.status === "read") {
        // Acceptance means the recipient may hold a real queued run. Clear that copy first; if it
        // cannot be reached, keeping this row visible is safer than hiding live work.
        yield* dismissRemote(message, sender);
      } else if (message.status === "sent") {
        // A lost delivery reply can still mean the recipient holds its queued run. Until that
        // environment confirms the clear, keeping this row visible is safer than hiding live work.
        yield* dismissRemote(message, sender);
      }
      return yield* markDismissed(id);
    },
    (effect, _threadId, id) => withMessageLock(id, effect),
  );

  const dismissLinked = Effect.fn("CaptainPeerMessages.dismissLinked")(
    function* (input: CaptainPeerDismiss, source: LinkedSender) {
      const { sender, sessionId } = source;
      if (sender.environmentId !== source.environmentId) return null;
      const row = yield* find(input.id);
      if (
        row?.linkSessionId !== sessionId ||
        row.message.sourceEnvironmentId !== sender.environmentId ||
        row.message.sourceThreadId !== sender.threadId ||
        row.message.recipientEnvironmentId !== environmentId ||
        row.message.recipientCaptainId !== input.captainId ||
        row.message.recipientThreadId !== input.recipientThreadId ||
        row.message.intent !== "handoff"
      )
        return null;
      if (row.message.status === "dismissed") return { id: input.id, status: row.message.status };
      yield* cancelQueuedHandoff(row.message);
      return yield* markDismissed(input.id);
    },
    (effect, input) => withMessageLock(input.id, effect),
  );

  const refresh = Effect.fn("CaptainPeerMessages.refresh")(
    function* (threadId: ThreadId, id: string) {
      const sender = yield* authorizedSource(threadId);
      const row = yield* find(id);
      if (
        row?.message.sourceEnvironmentId !== environmentId ||
        row.message.sourceThreadId !== threadId
      )
        return yield* missing();
      const { message } = row;
      if (message.recipientEnvironmentId === environmentId && message.status === "sent") {
        return yield* completeLocalDelivery(id);
      }
      if (
        message.recipientEnvironmentId === environmentId ||
        message.status === "read" ||
        message.status === "failed" ||
        message.status === "dismissed" ||
        message.status === "pending_approval"
      )
        return { id, status: message.status };
      const { receipt } = yield* peer
        .call({
          environmentId: message.recipientEnvironmentId,
          tool: CAPTAIN_PEER_RECEIPT_TOOL,
          arguments: { id },
          sender,
          senderCaptainKind: sender.kind,
          limits: userLimits,
          success: CaptainPeerReceiptResult,
        })
        .pipe(Effect.timeout("8 seconds"), Effect.mapError(unavailable));
      if (
        message.status === "sent" &&
        message.intent === "handoff" &&
        (receipt === null || (receipt.id === id && receipt.status === "sent"))
      ) {
        // The recipient has no completed delivery for this handoff, so deliver it now.
        // Receive is idempotent per message id, so a retry cannot wake twice.
        return yield* deliverRemote(message, sender, userLimits);
      }
      return receipt === null ||
        receipt.id !== id ||
        (receipt.status !== "delivered" && receipt.status !== "read" && receipt.status !== "failed")
        ? { id, status: message.status }
        : yield* setStatus(id, receipt.status);
    },
    (effect, _threadId, id) => withMessageLock(id, effect),
  );

  return CaptainPeerMessages.of({
    directory,
    contact,
    send,
    receive,
    linkedReceipt,
    mailbox,
    read,
    dismiss,
    dismissLinked,
    refresh,
  });
});

export const layer = Layer.effect(CaptainPeerMessages, make);
