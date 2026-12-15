import {
  CommandId,
  OrchestratorMcpClientRequestId,
  OrchestratorMcpFailure,
  AssignmentRestartLineage,
  type EnvironmentId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2LinkedSender,
} from "@t3tools/contracts";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Digest from "effect/crypto/Digest";
import * as SqlClient from "effect/sql/SqlClient";

import { hashRouteIdentity } from "../captains/chorusRouteProtocol.ts";
import { ThreadLaunchResult, launchJson } from "../captains/scratchLineageProtocol.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";

export const legacyDuetSoloTool = "duet_solo_launch";
export const durableDuetSoloTool = "duet_solo_launch_durable";
export const restartDuetSoloTool = "duet_solo_restart";
export const duetSoloReceiptTool = "duet_solo_receipt";
export const duetSoloPreflightTool = "duet_solo_preflight";
export const duetSoloClaimTool = "duet_solo_claim";

export const soloLineageJson = Schema.fromJsonString(AssignmentRestartLineage);

export const DuetSoloReceiptId = Schema.String.check(Schema.isUUID(4));
export const DuetSoloReceiptInput = Schema.Struct({
  clientRequestId: OrchestratorMcpClientRequestId,
  receiptId: DuetSoloReceiptId,
  fingerprint: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});
export const DuetSoloReceiptResult = Schema.Struct({ receipt: Schema.NullOr(ThreadLaunchResult) });

export const soloFingerprint = (crypto: Digest.Digest["Service"], args: unknown) =>
  hashRouteIdentity(crypto, [stableStringify(args)]);

export const soloCommandId = (
  crypto: Digest.Digest["Service"],
  sender: Pick<OrchestrationV2LinkedSender, "environmentId" | "threadId">,
  requestId: string,
) =>
  hashRouteIdentity(crypto, [
    `duet-solo:${encodeURIComponent(sender.environmentId)}:${encodeURIComponent(sender.threadId)}`,
    requestId,
  ]).pipe(Effect.map((hash) => CommandId.make(`mcp:launch:${hash}`)));

export const soloSender = (scope: McpInvocationScope): OrchestrationV2LinkedSender | undefined => {
  const { client } = scope;
  return client?.linked === true &&
    client.senderCaptainKind === "duet" &&
    client.senderThread?.environmentId !== scope.environmentId
    ? client.senderThread
    : undefined;
};

export const soloDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "This tool requires an authenticated linked Duet conversation.",
});
export const soloPayloadChanged = new OrchestratorMcpFailure({
  code: "invalid_request",
  message: "A linked Solo retry must use the original destination and launch arguments.",
});
export const soloUnavailable = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "Unable to read or save linked Solo acceptance.",
});

export class DuetSoloAcceptance extends Context.Service<
  DuetSoloAcceptance,
  { readonly commandId: CommandId }
>()("t3/peer/duetSoloProtocol/DuetSoloAcceptance") {}

export class RecordAcceptedDuetSolo extends Context.Reference<
  { readonly commandId: CommandId; readonly environmentId: EnvironmentId } | undefined
>("t3/peer/RecordAcceptedDuetSolo", { defaultValue: () => undefined }) {}

const encodeLaunch = Schema.encodeEffect(launchJson);

export const commitDuetSolo = Effect.fn("DuetSoloReceipts.commit")(function* (
  commandId: CommandId,
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
) {
  const sql = yield* SqlClient.SqlClient;
  const created = events.find((event) => event.type === "thread.created");
  const run = events.find((event) => event.type === "run.created");
  if (created?.payload.linkOrigin === undefined || created.payload.delegatedFrom === undefined) {
    return yield* Effect.die("A linked Solo must create a thread with its linked owner.");
  }
  const launch = yield* encodeLaunch({
    threadId: created.threadId,
    projectId: created.payload.projectId,
    modelSelection: created.payload.modelSelection,
    runId: run?.payload.id ?? null,
    status: run?.payload.status ?? null,
  });
  const rows = yield* sql`
    UPDATE duet_solo_launch_receipts SET launch_json = ${launch}
    WHERE command_id = ${commandId} AND launch_json IS NULL
      AND source_environment_id = ${created.payload.delegatedFrom.environmentId}
      AND source_thread_id = ${created.payload.delegatedFrom.threadId}
    RETURNING command_id
  `;
  if (rows.length !== 1)
    return yield* Effect.die("The linked Solo's receipt did not match its launch intent.");
});
