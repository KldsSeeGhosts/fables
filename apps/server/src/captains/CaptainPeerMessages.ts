import {
  CAPTAIN_PEER_CONTACTS_TOOL,
  CAPTAIN_PEER_DELIVER_TOOL,
  CAPTAIN_PEER_RECEIPT_TOOL,
  CaptainError,
  CaptainPeerDirectory,
  CaptainPeerMessage,
  CaptainPeerReceipt,
  CaptainPeerReceiptResult,
  CaptainPeerStatus,
  type Captain,
  type CaptainId,
  type CaptainPeerContact,
  type CaptainPeerMailbox,
  type CaptainPeerReceive,
  type CaptainPeerSend,
  type EnvironmentId,
  type OrchestrationV2LinkedSender,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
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
    readonly refresh: (
      threadId: ThreadId,
      id: string,
    ) => Effect.Effect<CaptainPeerReceipt, CaptainError>;
  }
>()("t3/captains/CaptainPeerMessages") {}

const decodeMessage = Schema.decodeUnknownEffect(Schema.fromJsonString(CaptainPeerMessage));
const encodeMessage = Schema.encodeEffect(Schema.fromJsonString(CaptainPeerMessage));
const decodeStatus = Schema.decodeUnknownEffect(CaptainPeerStatus);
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

export function validateCaptainPeerRoute(input: {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly sourceThreadId: ThreadId;
  readonly recipient: CaptainPeerContact;
  readonly intent: CaptainPeerSend["intent"];
}): CaptainError | undefined {
  if (
    input.sourceEnvironmentId === input.recipient.environmentId &&
    input.sourceThreadId === input.recipient.threadId
  ) {
    return new CaptainError({ code: "invalid_request", message: "Choose another conversation." });
  }
  if (input.intent === "handoff" && input.recipient.kind !== "chorus") {
    return new CaptainError({
      code: "invalid_request",
      message: "Only Chorus can receive a work handoff. A direct Duet message is a note.",
    });
  }
  return undefined;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* CaptainStore.CaptainStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const peer = yield* PeerMcpClient.PeerMcpClient;
  const environmentId = yield* environment.getEnvironmentId;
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

  const find = Effect.fn("CaptainPeerMessages.find")(function* (id: string) {
    const [row] = yield* sql<{
      readonly message_json: string;
      readonly status: string;
      readonly link_session_id: string | null;
    }>`SELECT message_json, status, link_session_id FROM captain_peer_messages WHERE id = ${id}`.pipe(
      Effect.mapError(unavailable),
    );
    if (row === undefined) return undefined;
    return { message: yield* readMessage(row), linkSessionId: row.link_session_id };
  });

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
    previous.intent === input.intent &&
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
    return yield* sql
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
            intent: input.intent,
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
            intent: input.intent,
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
  });

  const setStatus = Effect.fn("CaptainPeerMessages.setStatus")(function* (
    id: string,
    status: CaptainPeerReceipt["status"],
  ) {
    yield* sql`UPDATE captain_peer_messages SET status = ${status}
      WHERE id = ${id} AND (status = 'sent' OR (status = 'delivered' AND ${status} = 'read'))`.pipe(
      Effect.mapError(unavailable),
    );
    const row = yield* find(id);
    if (row === undefined) return yield* missing();
    return { id, status: row.message.status };
  });

  const send = Effect.fn("CaptainPeerMessages.send")(function* (
    input: CaptainPeerSend,
    actor: Actor,
  ) {
    const source = yield* authorizedSource(input.sourceThreadId);
    const target = input.environmentId ?? environmentId;
    const previous = yield* find(input.id);
    if (previous !== undefined) {
      if (previous.linkSessionId !== null) return yield* missing();
      return yield* validateReplay(previous.message, input, source, target);
    }
    if (target === environmentId) {
      return yield* store.withProfileLock(
        Effect.gen(function* () {
          const sender = yield* authorizedSource(input.sourceThreadId);
          const recipient = yield* contact(input.captainId);
          yield* sourceThread(recipient.threadId);
          return (yield* record(input, sender, recipient, "delivered", null)).receipt;
        }),
      );
    }

    const recipient = yield* contact(input.captainId, target);
    const { sender, receipt, created } = yield* store.withProfileLock(
      Effect.gen(function* () {
        const sender = yield* authorizedSource(input.sourceThreadId);
        return { sender, ...(yield* record(input, sender, recipient, "sent", null)) };
      }),
    );
    if (!created) return receipt;
    const response = yield* peer
      .call({
        environmentId: target,
        tool: CAPTAIN_PEER_DELIVER_TOOL,
        arguments: {
          id: input.id,
          captainId: input.captainId,
          recipientThreadId: input.recipientThreadId,
          intent: input.intent,
          text: input.text,
        },
        sender,
        senderCaptainKind: sender.kind,
        limits: actor.kind === "user" ? userLimits : actor.limits,
        success: CaptainPeerReceipt,
      })
      .pipe(Effect.timeout("8 seconds"), Effect.result);
    if (
      response._tag === "Success" &&
      response.success.id === input.id &&
      (response.success.status === "delivered" || response.success.status === "read")
    ) {
      return yield* setStatus(input.id, response.success.status);
    }
    if (response._tag === "Failure" && PeerMcpClient.PeerCallRefusal.is(response.failure)) {
      return yield* setStatus(input.id, "failed");
    }
    return receipt;
  });

  const receive = Effect.fn("CaptainPeerMessages.receive")(function* (
    input: CaptainPeerReceive,
    source: LinkedSender,
  ) {
    const { sender, sessionId, environmentLabel } = source;
    if (sender.environmentId === environmentId || sender.environmentId !== source.environmentId)
      return yield* missing();
    return yield* store.withProfileLock(
      Effect.gen(function* () {
        const existing = yield* find(input.id);
        if (existing !== undefined) {
          if (existing.linkSessionId !== sessionId) return yield* missing();
          return yield* validateReplay(existing.message, input, sender, environmentId);
        }
        const recipient = yield* contact(input.captainId);
        yield* sourceThread(recipient.threadId);
        return (yield* record(
          input,
          { ...sender, environmentLabel },
          recipient,
          "delivered",
          sessionId,
        )).receipt;
      }),
    );
  });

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

  const mailbox = Effect.fn("CaptainPeerMessages.mailbox")(function* (threadId: ThreadId) {
    const { captain } = yield* primary(threadId);
    const rows = yield* sql<{ readonly message_json: string; readonly status: string }>`
      SELECT message_json, status FROM captain_peer_messages
      WHERE (source_thread_id = ${threadId} AND source_environment_id = ${environmentId})
      OR (recipient_captain_id = ${captain.id} AND recipient_environment_id = ${environmentId}
        AND status IN ('delivered', 'read'))
      ORDER BY created_at DESC, id DESC LIMIT 50
    `.pipe(Effect.mapError(unavailable));
    return { messages: yield* Effect.forEach(rows, readMessage) };
  });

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
        return yield* setStatus(id, "read");
      }),
    );
  });

  const refresh = Effect.fn("CaptainPeerMessages.refresh")(function* (
    threadId: ThreadId,
    id: string,
  ) {
    const sender = yield* authorizedSource(threadId);
    const row = yield* find(id);
    if (
      row?.message.sourceEnvironmentId !== environmentId ||
      row.message.sourceThreadId !== threadId
    )
      return yield* missing();
    const { message } = row;
    if (
      message.recipientEnvironmentId === environmentId ||
      message.status === "read" ||
      message.status === "failed"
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
    return receipt === null ||
      receipt.id !== id ||
      (receipt.status !== "delivered" && receipt.status !== "read")
      ? { id, status: message.status }
      : yield* setStatus(id, receipt.status);
  });

  return CaptainPeerMessages.of({
    directory,
    contact,
    send,
    receive,
    linkedReceipt,
    mailbox,
    read,
    refresh,
  });
});

export const layer = Layer.effect(CaptainPeerMessages, make);
