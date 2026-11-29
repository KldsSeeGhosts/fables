import {
  CaptainId,
  EnvironmentId,
  FleetProjectId,
  NonNegativeInt,
  IsoDateTime,
  MessageId,
  OrchestrationV2LinkedSender,
  OrchestrationV2RunStatus,
  OrchestratorMcpThreadSendResult,
  OrchestratorMcpFailure,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";

export const routeStatusTool = "chorus_route_status";
export const routeDeliveryTool = "chorus_route_deliver";
export const fleetRouteDeliveryTool = "chorus_fleet_route_deliver";
export const ChorusRouteRequestId = Schema.String.check(Schema.isUUID(4));

export const routeReceiptTool = "chorus_route_receipt";
export const routeReceiptBatchTool = "chorus_route_receipt_batch";
export const RouteReceiptInput = Schema.Struct({ requestId: ChorusRouteRequestId });
export const RouteStatusInput = Schema.Struct({ messageId: MessageId });

const RouteStatus = Schema.Struct({
  messageId: MessageId,
  threadId: ThreadId,
  runId: RunId,
  status: Schema.Union([OrchestrationV2RunStatus, Schema.Literal("unknown")]),
  terminal: Schema.Boolean,
  result: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1000))),
});

export const RouteStatusResult = Schema.Struct({
  route: Schema.NullOr(RouteStatus),
});

export const RouteReceiptBatchInput = Schema.Struct({
  routes: Schema.Array(
    Schema.Struct({
      requestId: ChorusRouteRequestId,
      version: Schema.optional(Schema.String),
    }),
  ),
});

export const RouteReceiptBatchResult = Schema.Struct({
  routes: Schema.Array(
    Schema.Struct({
      requestId: ChorusRouteRequestId,
      changed: Schema.Boolean,
      version: Schema.String,
      route: Schema.NullOr(RouteStatus),
    }),
  ),
});

export const DuetSendFields = {
  duetId: CaptainId,
  message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100000)),
  mode: Schema.optional(Schema.Literals(["auto", "queue", "steer", "restart"])),
};

export const RouteDeliveryInput = Schema.Struct({
  ...DuetSendFields,
  requestId: ChorusRouteRequestId,
});
export const FleetRouteBinding = Schema.Struct({
  fleetProjectId: FleetProjectId,
  revision: NonNegativeInt,
});
export type FleetRouteBinding = typeof FleetRouteBinding.Type;
export const FleetRouteDeliveryInput = Schema.Struct({
  ...RouteDeliveryInput.fields,
  fleetProject: FleetRouteBinding,
});

export const DuetSendReceipt = Schema.Struct({
  ...OrchestratorMcpThreadSendResult.fields,
  duetId: CaptainId,
  environmentId: EnvironmentId,
  link: Schema.String,
  linkedSender: Schema.optionalKey(OrchestrationV2LinkedSender),
  duetName: Schema.optionalKey(Schema.String),
});

const RouteError = Schema.Struct({
  code: OrchestratorMcpFailure.fields.code,
  message: OrchestratorMcpFailure.fields.message,
});

export const RouteDeliveryResult = Schema.Union([
  DuetSendReceipt,
  Schema.Struct({ rejected: RouteError }),
  Schema.Struct({ confirmationPending: Schema.Literal(true) }),
]);

export const DuetSendResult = Schema.Struct({
  ...DuetSendReceipt.fields,
  requestId: Schema.optionalKey(ChorusRouteRequestId),
  deliveryState: Schema.optionalKey(
    Schema.Literals([
      "pending",
      "confirmation_pending",
      "unconfirmed",
      "accepted",
      "terminal",
      "blocked",
      "rejected",
    ]),
  ),
  sentAt: Schema.optionalKey(IsoDateTime),
  lastConfirmedAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  statusUnavailable: Schema.optionalKey(Schema.Boolean),
  note: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(RouteError),
  threadId: Schema.optionalKey(ThreadId),
  messageId: Schema.optionalKey(MessageId),
  runId: Schema.optionalKey(RunId),
  link: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.Union([OrchestrationV2RunStatus, Schema.Literal("unknown")])),
  delivery: Schema.optionalKey(DuetSendReceipt.fields.delivery),
});

export const DuetRouteStatusResult = Schema.Struct({ routes: Schema.Array(DuetSendResult) });

export const hashRouteIdentity = (crypto: Digest.Digest["Service"], parts: ReadonlyArray<string>) =>
  crypto
    .digest(Digest.sha256, new TextEncoder().encode(JSON.stringify(parts)))
    .pipe(Effect.map(Hex.encode), Effect.orDie);

export const routeStatusVersion = (
  crypto: Digest.Digest["Service"],
  route: {
    readonly messageId: string;
    readonly threadId: string;
    readonly runId: string;
    readonly status: string;
    readonly terminal: boolean;
    readonly result: string | null;
  },
) =>
  hashRouteIdentity(crypto, [
    route.messageId,
    route.threadId,
    route.runId,
    route.status,
    route.terminal ? "terminal" : "active",
    route.result ?? "",
  ]);

// Keep the random request ID out of message IDs, which other peers can read.
export const incomingRouteKey = (
  crypto: Digest.Digest["Service"],
  sender: Pick<OrchestrationV2LinkedSender, "environmentId" | "threadId">,
  id: string,
) =>
  hashRouteIdentity(crypto, [
    sender.environmentId,
    sender.threadId.slice(0, sender.threadId.lastIndexOf(":")),
    id,
  ]);

export const durableRouteMessageId = (deliveryKey: string) =>
  MessageId.make(`message:mcp:chorus-delivery:duet-send:${deliveryKey}`);
