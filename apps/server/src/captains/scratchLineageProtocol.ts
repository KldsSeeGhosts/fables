import {
  CaptainScratchThreadState,
  CommandId,
  IsoDateTime,
  ModelSelection,
  OrchestrationV2RunStatus,
  OrchestratorMcpFailure,
  ProjectId,
  RunId,
  ThreadId,
  type CaptainKind,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Digest from "effect/crypto/Digest";
import * as SqlClient from "effect/sql/SqlClient";

import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import { hashRouteIdentity } from "./chorusRouteProtocol.ts";

export const launchTool = "captain_scratch_launch";
export const receiptTool = "captain_scratch_receipt";
export const ScratchRequestId = Schema.String.check(Schema.isUUID(4));

export const ThreadLaunchResult = Schema.Struct({
  threadId: ThreadId,
  link: Schema.optional(Schema.String),
  projectId: ProjectId,
  modelSelection: ModelSelection,
  runId: Schema.NullOr(RunId),
  status: Schema.NullOr(OrchestrationV2RunStatus),
});

export const ScratchReceipt = Schema.Struct({
  acceptedAt: IsoDateTime,
  launch: ThreadLaunchResult,
  state: CaptainScratchThreadState,
});
export type ScratchReceipt = typeof ScratchReceipt.Type;
export const ScratchReceiptResult = Schema.Struct({ receipt: Schema.NullOr(ScratchReceipt) });
export const ScratchDeliveryResult = Schema.Union([
  Schema.Struct({ receipt: ScratchReceipt }),
  Schema.Struct({
    rejected: Schema.Struct({
      code: OrchestratorMcpFailure.fields.code,
      message: OrchestratorMcpFailure.fields.message,
    }),
  }),
]);

export const isStandaloneScratch = (input: Readonly<Record<string, unknown>>) =>
  input.scratch === true &&
  input.projectId === undefined &&
  input.workspaceStrategy === undefined &&
  input.delegatedFrom === undefined &&
  input.workflowRun === undefined;

export const commandForScratch = (
  crypto: Digest.Digest["Service"],
  environmentId: EnvironmentId,
  requestId: string,
) =>
  hashRouteIdentity(crypto, [environmentId, requestId]).pipe(
    Effect.map((hash) => CommandId.make(`mcp:scratch:${hash}`)),
  );

export class ScratchLaunchDispatch extends Context.Service<
  ScratchLaunchDispatch,
  {
    readonly commandId: CommandId;
    readonly sourceEnvironmentId: EnvironmentId;
    readonly sourceThreadId: ThreadId;
    readonly sourceKind: CaptainKind;
    readonly fingerprint: string;
  }
>()("t3/captains/scratchLineageProtocol/ScratchLaunchDispatch") {}

export const launchJson = Schema.fromJsonString(ThreadLaunchResult);
const encodeLaunch = Schema.encodeEffect(launchJson);

export const commitScratchLaunch = Effect.fn("ScratchLineage.commitScratchLaunch")(function* (
  receipt: ScratchLaunchDispatch["Service"],
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
  acceptedAt: DateTime.Utc,
) {
  const sql = yield* SqlClient.SqlClient;
  const created = events.find((event) => event.type === "thread.created");
  const run = events.find((event) => event.type === "run.created");
  if (created === undefined || created.payload.linkOrigin === undefined) {
    return yield* Effect.die("A linked Scratch launch must create a thread with its link origin.");
  }
  const launch = yield* encodeLaunch({
    threadId: created.threadId,
    projectId: created.payload.projectId,
    modelSelection: created.payload.modelSelection,
    runId: run?.payload.id ?? null,
    status: run?.payload.status ?? null,
  });
  yield* sql`
    INSERT INTO captain_scratch_launch_receipts (
      command_id, source_environment_id, source_thread_id, source_kind, fingerprint,
      accepted_at, launch_json, title
    ) VALUES (
      ${receipt.commandId}, ${receipt.sourceEnvironmentId}, ${receipt.sourceThreadId},
      ${receipt.sourceKind}, ${receipt.fingerprint}, ${DateTime.formatIso(acceptedAt)},
      ${launch}, ${created.payload.title}
    )
  `;
});
