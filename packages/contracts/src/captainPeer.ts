import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { EnvironmentId, IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { CaptainAvatar, CaptainId, CaptainKind } from "./captain.ts";

export const CaptainPeerMessageId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u),
);
export const CaptainPeerIntent = Schema.Literals(["note", "handoff"]);
export type CaptainPeerIntent = typeof CaptainPeerIntent.Type;
export const CaptainPeerText = TrimmedNonEmptyString.check(Schema.isMaxLength(2_000));
export const CaptainPeerContact = Schema.Struct({
  id: CaptainId,
  name: Schema.String,
  kind: CaptainKind,
  avatar: CaptainAvatar,
  threadId: ThreadId,
  environmentId: EnvironmentId,
  environmentLabel: Schema.String,
});
export type CaptainPeerContact = typeof CaptainPeerContact.Type;
export const CaptainPeerDirectory = Schema.Struct({
  captains: Schema.Array(CaptainPeerContact),
});
export const CaptainPeerDirectoryInput = Schema.Struct({
  environmentId: Schema.optionalKey(EnvironmentId),
});

export const CaptainPeerDestination = Schema.Struct({
  captainId: CaptainId,
  environmentId: Schema.optionalKey(EnvironmentId),
});
export const CaptainPeerCompose = Schema.Struct({
  ...CaptainPeerDestination.fields,
  text: CaptainPeerText,
});
export const CaptainPeerSend = Schema.Struct({
  ...CaptainPeerCompose.fields,
  id: CaptainPeerMessageId,
  sourceThreadId: ThreadId,
  recipientThreadId: ThreadId,
});
export type CaptainPeerSend = typeof CaptainPeerSend.Type;

export const CaptainPeerStatus = Schema.Literals([
  "pending_approval",
  "sent",
  "delivered",
  "read",
  "failed",
  "dismissed",
]);
export type CaptainPeerStatus = typeof CaptainPeerStatus.Type;
export const CaptainPeerReceipt = Schema.Struct({
  id: CaptainPeerMessageId,
  status: CaptainPeerStatus,
});
export type CaptainPeerReceipt = typeof CaptainPeerReceipt.Type;
export const CaptainPeerReceiptResult = Schema.Struct({
  receipt: Schema.NullOr(CaptainPeerReceipt),
});
export const CaptainPeerMessage = Schema.Struct({
  ...CaptainPeerReceipt.fields,
  sourceEnvironmentId: EnvironmentId,
  sourceThreadId: ThreadId,
  sourceTitle: Schema.String,
  sourceEnvironmentLabel: Schema.optionalKey(Schema.String),
  origin: Schema.Literal("peer-mail").pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("peer-mail")),
  ),
  recipientEnvironmentId: EnvironmentId,
  recipientThreadId: ThreadId,
  recipientCaptainId: CaptainId,
  recipientName: Schema.String,
  intent: CaptainPeerIntent,
  text: CaptainPeerText,
  createdAt: IsoDateTime,
});
export type CaptainPeerMessage = typeof CaptainPeerMessage.Type;
export const CaptainPeerMailbox = Schema.Struct({
  messages: Schema.Array(CaptainPeerMessage),
});
export const CaptainPeerMailboxInput = Schema.Struct({ threadId: ThreadId });
export const CaptainPeerMessageInput = Schema.Struct({
  ...CaptainPeerMailboxInput.fields,
  id: CaptainPeerMessageId,
});

export const CaptainPeerReceive = Schema.Struct({
  id: CaptainPeerMessageId,
  captainId: CaptainId,
  recipientThreadId: ThreadId,
  intent: CaptainPeerIntent,
  text: CaptainPeerText,
});
export type CaptainPeerReceive = typeof CaptainPeerReceive.Type;

export const CaptainPeerDismiss = Schema.Struct({
  id: CaptainPeerMessageId,
  captainId: CaptainId,
  recipientThreadId: ThreadId,
});
export type CaptainPeerDismiss = typeof CaptainPeerDismiss.Type;

export const CAPTAIN_PEER_DELIVER_TOOL = "captain_peer_deliver";
export const CAPTAIN_PEER_RECEIPT_TOOL = "captain_peer_receipt";
export const CAPTAIN_PEER_DISMISS_TOOL = "captain_peer_dismiss";
export const CAPTAIN_PEER_CONTACTS_TOOL = "captain_peer_contacts";
