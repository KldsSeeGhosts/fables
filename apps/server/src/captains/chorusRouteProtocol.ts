import {
  CaptainId,
  EnvironmentId,
  IsoDateTime,
  MessageId,
  OrchestrationV2LinkedSender,
  OrchestrationV2RunStatus,
  OrchestratorMcpThreadSendResult,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";

export const routeStatusTool = "chorus_route_status";
export const routeDeliveryTool = "chorus_route_deliver";
const requestId = Schema.String.check(Schema.isUUID(4));

export const routeReceiptTool = "chorus_route_receipt";
export const RouteReceiptInput = Schema.Struct({ requestId });
export const RouteStatusInput = Schema.Struct({ messageId: MessageId });

export const RouteStatusResult = Schema.Struct({
  route: Schema.NullOr(
    Schema.Struct({
      messageId: MessageId,
      threadId: ThreadId,
      runId: RunId,
      status: Schema.Union([OrchestrationV2RunStatus, Schema.Literal("unknown")]),
      terminal: Schema.Boolean,
      result: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1000))),
    }),
  ),
});

export const DuetSendFields = {
  duetId: CaptainId,
  message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100000)),
  mode: Schema.optional(Schema.Literals(["auto", "queue", "steer", "restart"])),
};

export const RouteDeliveryInput = Schema.Struct({ ...DuetSendFields, requestId });

export const DuetSendReceipt = Schema.Struct({
  ...OrchestratorMcpThreadSendResult.fields,
  duetId: CaptainId,
  environmentId: EnvironmentId,
  link: Schema.String,
  linkedSender: Schema.optionalKey(OrchestrationV2LinkedSender),
  duetName: Schema.optionalKey(Schema.String),
});

export const DuetSendResult = Schema.Struct({
  ...DuetSendReceipt.fields,
  requestId: Schema.optionalKey(requestId),
  deliveryState: Schema.optionalKey(
    Schema.Literals(["pending", "confirmation_pending", "accepted", "terminal"]),
  ),
  sentAt: Schema.optionalKey(IsoDateTime),
  lastConfirmedAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  statusUnavailable: Schema.optionalKey(Schema.Boolean),
  note: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(ThreadId),
  messageId: Schema.optionalKey(MessageId),
  runId: Schema.optionalKey(RunId),
  link: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.Union([OrchestrationV2RunStatus, Schema.Literal("unknown")])),
  delivery: Schema.optionalKey(DuetSendReceipt.fields.delivery),
});

export const hashRouteIdentity = (crypto: Digest.Digest["Service"], parts: ReadonlyArray<string>) =>
  crypto
    .digest(Digest.sha256, new TextEncoder().encode(JSON.stringify(parts)))
    .pipe(Effect.map(Hex.encode), Effect.orDie);

// Keep the random request ID out of message IDs, which other peers can read.
export const incomingRouteKey = (
  crypto: Digest.Digest["Service"],
  sender: OrchestrationV2LinkedSender,
  id: string,
) =>
  hashRouteIdentity(crypto, [
    sender.environmentId,
    sender.threadId.slice(0, sender.threadId.lastIndexOf(":")),
    id,
  ]);
