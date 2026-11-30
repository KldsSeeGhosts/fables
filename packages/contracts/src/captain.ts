import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  ForwardCompatibleOptional,
  GitRefName,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RunId,
  RunAttemptId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import {
  OrchestrationV2CreationSource,
  OrchestrationV2PendingRuntimeRequestSummary,
  OrchestrationV2RunAttempt,
  OrchestrationV2ShellThreadStatus,
  OrchestrationV2Subagent,
} from "./orchestrationV2.ts";
import { FleetEnvironmentCapabilities, FleetProjectRecord } from "./fleet.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

export const CaptainId = TrimmedNonEmptyString.check(Schema.isMaxLength(128)).pipe(
  Schema.brand("CaptainId"),
);
export type CaptainId = typeof CaptainId.Type;

export const captainPrimaryThreadId = (id: CaptainId, ordinal: number): ThreadId =>
  ThreadId.make(`captain:${id}:${ordinal}`);

export const isCaptainThreadId = (id: ThreadId): boolean => id.startsWith("captain:");

export const CaptainMemoryId = TrimmedNonEmptyString.check(Schema.isMaxLength(128)).pipe(
  Schema.brand("CaptainMemoryId"),
);
export type CaptainMemoryId = typeof CaptainMemoryId.Type;

const captainAvatarPickerShapeLiterals = [
  "circle",
  "cloud",
  "diamond",
  "sparkle",
  "clover",
  "pebble",
  "flower",
  "drop",
  "pill",
  "triangle",
  "pentagon",
  "gear",
  "hexagon",
] as const;
export const CaptainAvatarPickerShape = Schema.Literals(captainAvatarPickerShapeLiterals);
export type CaptainAvatarPickerShape = typeof CaptainAvatarPickerShape.Type;
export const CaptainAvatarShape = Schema.Literals([
  ...captainAvatarPickerShapeLiterals,
  "squircle",
]);
export type CaptainAvatarShape = typeof CaptainAvatarShape.Type;
// The icon presets predate shapes and stay readable for Captains saved with them.
export const CaptainAvatarPreset = Schema.Union([
  CaptainAvatarShape,
  Schema.Literals(["compass", "mountain", "terminal", "flag"]),
]);
const captainAvatarPickerColorLiterals = [
  "black",
  "brown",
  "red",
  "tangerine",
  "orange",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
  "gray",
] as const;
export const CaptainAvatarPickerColor = Schema.Literals(captainAvatarPickerColorLiterals);
export type CaptainAvatarPickerColor = typeof CaptainAvatarPickerColor.Type;
export const CaptainAvatarColor = Schema.Literals([
  ...captainAvatarPickerColorLiterals,
  "ink",
  "violet",
  "emerald",
  "amber",
  "rose",
]);
export const CaptainAvatar = Schema.Struct({
  preset: CaptainAvatarPreset,
  color: CaptainAvatarColor,
  // Older clients decode color as a closed set and drop this optional palette id.
  palette: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
});
export type CaptainAvatar = typeof CaptainAvatar.Type;

export const CaptainReportPolicy = Schema.Literals(["react", "context", "ignore"]);
export type CaptainReportPolicy = typeof CaptainReportPolicy.Type;

export const CaptainKind = Schema.Literals(["duet", "chorus"]);
export type CaptainKind = typeof CaptainKind.Type;

export const CaptainConversationEndReason = Schema.Literals([
  "manual",
  "context_overflow",
  "compaction_failed",
  "threshold",
]);
export type CaptainConversationEndReason = typeof CaptainConversationEndReason.Type;

const CaptainHandoffIdText = Schema.String.check(Schema.isMaxLength(128));
const CaptainHandoffLineText = Schema.String.check(Schema.isMaxLength(256));

export const CaptainHandoffTask = Schema.Struct({
  id: CaptainHandoffIdText,
  title: CaptainHandoffLineText,
  status: Schema.String.check(Schema.isMaxLength(32)),
  progress: Schema.optional(CaptainHandoffLineText),
  followId: CaptainHandoffLineText,
});
export type CaptainHandoffTask = typeof CaptainHandoffTask.Type;

export const CaptainHandoffRequest = Schema.Struct({
  kind: Schema.String.check(Schema.isMaxLength(32)),
  threadId: CaptainHandoffLineText,
  requestId: CaptainHandoffIdText,
  detail: Schema.optional(CaptainHandoffLineText),
});
export type CaptainHandoffRequest = typeof CaptainHandoffRequest.Type;

/** The bounded canonical continuity record; NOTES.md is only one presentation of it. */
export const CaptainHandoffFacts = Schema.Struct({
  generatedAt: IsoDateTime,
  activeTasks: Schema.Array(CaptainHandoffTask).check(Schema.isMaxLength(12)),
  pendingRequests: Schema.Array(CaptainHandoffRequest).check(Schema.isMaxLength(12)),
  lastUserMessage: Schema.optional(Schema.String.check(Schema.isMaxLength(501))),
  lastAssistantMessage: Schema.optional(Schema.String.check(Schema.isMaxLength(1_001))),
  scheduledTaskCount: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  resetReason: Schema.optional(CaptainConversationEndReason),
});
export type CaptainHandoffFacts = typeof CaptainHandoffFacts.Type;

export const CaptainHandoffRecoveryState = Schema.Literals([
  "pending",
  "failed",
  "recovered",
  "abandoned",
]);
export type CaptainHandoffRecoveryState = typeof CaptainHandoffRecoveryState.Type;

export const CaptainHandoffRecoveryFailureCode = Schema.Literals([
  "preparation_failed",
  "notes_full",
  "write_failed",
]);
export type CaptainHandoffRecoveryFailureCode = typeof CaptainHandoffRecoveryFailureCode.Type;

export const CaptainHandoffRecovery = Schema.Struct({
  captainId: CaptainId,
  previousThreadId: ThreadId,
  primaryThreadId: ThreadId,
  reason: CaptainConversationEndReason,
  state: CaptainHandoffRecoveryState,
  regenerationRequired: Schema.Boolean,
  failureCode: Schema.NullOr(CaptainHandoffRecoveryFailureCode),
  failureMessage: Schema.NullOr(Schema.String.check(Schema.isMaxLength(240))),
  factsGeneratedAt: Schema.NullOr(IsoDateTime),
  attempts: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type CaptainHandoffRecovery = typeof CaptainHandoffRecovery.Type;

/** Reasons align by index with `earlierThreadIds`; absent entries predate reasons and are manual. */
export const captainEarlierConversations = (
  captain: Pick<Captain, "earlierThreadIds" | "earlierThreadEndReasons">,
) =>
  captain.earlierThreadIds.map((threadId, index) => ({
    threadId,
    endReason: captain.earlierThreadEndReasons?.[index] ?? ("manual" as const),
  }));

const CaptainProfile = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  role: Schema.String.check(Schema.isMaxLength(120)),
  instructions: Schema.String.check(Schema.isMaxLength(16_000)),
  avatar: CaptainAvatar,
  scopedProjectIds: Schema.Array(ProjectId),
  reportPolicy: CaptainReportPolicy,
});

export const Captain = Schema.Struct({
  ...CaptainProfile.fields,
  // Absent from servers older than the coordinator setting.
  coordinatorOnly: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  // Absent from servers older than Chorus.
  kind: CaptainKind.pipe(Schema.withDecodingDefaultKey(Effect.succeed("duet"))),
  id: CaptainId,
  primaryThreadId: ThreadId,
  earlierThreadIds: Schema.Array(ThreadId),
  earlierThreadEndReasons: Schema.optionalKey(Schema.Array(CaptainConversationEndReason)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
});
export type Captain = typeof Captain.Type;

export const CaptainDocumentName = Schema.Literals([
  "NOTES.md",
  "AGENTS.md",
  "CREW.md",
  "DIGEST.md",
]);
export type CaptainDocumentName = typeof CaptainDocumentName.Type;

export const CaptainDocumentContent = Schema.String.check(Schema.isMaxLength(64_000));
export const CaptainDocumentRevision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const CaptainDocument = Schema.Struct({
  captainId: CaptainId,
  name: CaptainDocumentName,
  content: CaptainDocumentContent,
  revision: CaptainDocumentRevision,
  updatedAt: IsoDateTime,
});
export type CaptainDocument = typeof CaptainDocument.Type;

export const CaptainMemoryText = TrimmedNonEmptyString.check(Schema.isMaxLength(4_000));
export const CaptainMemory = Schema.Struct({
  id: CaptainMemoryId,
  captainId: CaptainId,
  text: CaptainMemoryText,
  essential: Schema.Boolean,
  userControlled: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type CaptainMemory = typeof CaptainMemory.Type;

export const CaptainSnapshot = Schema.Struct({
  captains: Schema.Array(Captain),
  documents: Schema.Array(CaptainDocument),
  memories: Schema.Array(CaptainMemory),
  // Optional so clients can pair with servers older than durable reset recovery.
  handoffRecoveries: Schema.optionalKey(Schema.Array(CaptainHandoffRecovery)),
  // Absent from servers before explicit fleet ownership.
  fleetProjects: ForwardCompatibleOptional(Schema.Array(FleetProjectRecord)),
  fleetEnvironments: ForwardCompatibleOptional(Schema.Array(FleetEnvironmentCapabilities)),
  assignmentTracking: ForwardCompatibleOptional(Schema.Literal(true)),
});
export type CaptainSnapshot = typeof CaptainSnapshot.Type;

export const FleetChorusHome = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  threadId: Schema.NullOr(ThreadId),
});
export type FleetChorusHome = typeof FleetChorusHome.Type;

export const FleetChorusState = Schema.Literals([
  "ready",
  "offline",
  "too_old",
  "unconfigured",
  "setting_up",
  "conflict",
]);
export type FleetChorusState = typeof FleetChorusState.Type;

/** The fleet's one Chorus as the environment the client connected to knows it. */
export const FleetChorusStatus = Schema.Struct({
  state: FleetChorusState,
  home: Schema.NullOr(FleetChorusHome),
  /** This environment's own Chorus home switch. */
  localHome: Schema.Boolean,
  /** Other machines currently claiming the home, when a conflict is visible. */
  conflictingHomes: Schema.Array(Schema.String),
  updatedAt: IsoDateTime,
});
export type FleetChorusStatus = typeof FleetChorusStatus.Type;

export const CaptainSubscribeInput = Schema.Struct({
  captainId: Schema.optionalKey(CaptainId),
});
export type CaptainSubscribeInput = typeof CaptainSubscribeInput.Type;

export const CaptainDelegatedTasksInput = Schema.Struct({
  captainId: CaptainId,
  cursor: Schema.NullOr(Schema.String),
  limit: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(100)),
});
export type CaptainDelegatedTasksInput = typeof CaptainDelegatedTasksInput.Type;

export const CaptainDelegatedTasksPage = Schema.Struct({
  subagents: Schema.Array(OrchestrationV2Subagent),
  nextCursor: Schema.NullOr(Schema.String),
  hasMore: Schema.Boolean,
});
export type CaptainDelegatedTasksPage = typeof CaptainDelegatedTasksPage.Type;

const AssignmentText = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
const AssignmentCommit = Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u));
const AssignmentEvidence = Schema.Struct({
  kind: Schema.Literals(["commit", "diff", "artifact"]),
  id: AssignmentText,
  // Uncaptured references are display-only. Their locator is never read from disk or fetched.
  content: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(131_072))),
});
export const AssignmentSource = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: Schema.optionalKey(ProjectId),
  repositoryKey: Schema.optionalKey(Schema.NullOr(AssignmentText)),
  workspacePath: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(Schema.NullOr(GitRefName)),
  baseCommit: Schema.optionalKey(Schema.NullOr(AssignmentCommit)),
});
export const AssignmentVerification = Schema.Struct({
  requirement: AssignmentText,
  outcome: Schema.Literals(["verified", "failed", "unverified"]),
  detail: Schema.optionalKey(AssignmentText),
});
export const AssignmentReviewer = Schema.Struct({
  kind: Schema.Literals(["user", "captain", "agent"]),
  id: AssignmentText,
  environmentId: Schema.optionalKey(EnvironmentId),
});
export const AssignmentIntegrationOutcome = Schema.Literals(["landed", "conflicted", "failed"]);
export const AssignmentIntegrationReceipt = Schema.Struct({
  id: AssignmentText,
  outcome: AssignmentIntegrationOutcome,
  targetBranch: Schema.optionalKey(Schema.NullOr(GitRefName)),
  baseCommit: Schema.optionalKey(Schema.NullOr(AssignmentCommit)),
  detail: Schema.NullOr(AssignmentText),
  actor: Schema.NullOr(AssignmentReviewer),
  createdAt: IsoDateTime,
});
export const AssignmentResult = Schema.Struct({
  source: Schema.optionalKey(AssignmentSource),
  verification: Schema.optionalKey(
    Schema.Array(AssignmentVerification).check(Schema.isMaxLength(20)),
  ),
  evidence: Schema.Array(AssignmentEvidence).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
  tests: Schema.Array(
    Schema.Struct({
      command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      outcome: Schema.Literals(["passed", "failed", "not_run"]),
    }),
  ).check(Schema.isMaxLength(20)),
  limitations: Schema.Array(AssignmentText).check(Schema.isMaxLength(12)),
  push: Schema.Literals(["not_attempted", "succeeded", "failed", "unknown"]),
});
export const AssignmentIntegration = Schema.Struct({
  outcome: Schema.optionalKey(AssignmentIntegrationOutcome),
  commit: Schema.NullOr(AssignmentCommit),
  targetBranch: Schema.optionalKey(Schema.NullOr(GitRefName)),
  baseCommit: Schema.optionalKey(Schema.NullOr(AssignmentCommit)),
  receipt: Schema.optionalKey(AssignmentIntegrationReceipt),
  deploymentReceipt: Schema.optionalKey(AssignmentText),
}).check(
  Schema.makeFilter(
    (integration) => {
      const outcome = integration.outcome ?? "landed";
      const landed = outcome === "landed";
      return (
        landed === (integration.commit !== null) &&
        (landed || integration.deploymentReceipt === undefined) &&
        (integration.receipt === undefined || integration.receipt.outcome === outcome)
      );
    },
    {
      expected:
        "Only a landed integration can have a commit or deployment receipt, and the receipt must agree with the outcome.",
    },
  ),
);
export const AssignmentReview = Schema.Literals([
  "approved",
  "changes_requested",
  "reopened",
  "discarded",
]);
export const CaptainAssignmentResultRecord = Schema.Struct({
  result: AssignmentResult,
  review: Schema.NullOr(AssignmentReview),
  reviewer: Schema.NullOr(AssignmentReviewer).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  integration: Schema.NullOr(AssignmentIntegration),
  integrationAttempts: Schema.optionalKey(Schema.Array(AssignmentIntegration)),
  revision: NonNegativeInt,
  updatedAt: IsoDateTime,
});
export type CaptainAssignmentResultRecord = typeof CaptainAssignmentResultRecord.Type;

export const CaptainAssignmentExecutionInput = Schema.Struct({
  threadId: ThreadId,
  runId: RunId,
  attemptId: Schema.optionalKey(RunAttemptId),
});
export type CaptainAssignmentExecutionInput = typeof CaptainAssignmentExecutionInput.Type;
export const CaptainAssignmentRecordInput = Schema.Struct({
  threadId: ThreadId,
  runId: RunId,
  expectedRevision: NonNegativeInt,
  change: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("produce"), result: AssignmentResult }),
    Schema.Struct({
      kind: Schema.Literal("review"),
      decision: AssignmentReview,
      reviewer: Schema.optionalKey(AssignmentReviewer),
    }),
    Schema.Struct({ kind: Schema.Literal("integrate"), integration: AssignmentIntegration }),
  ]),
});
export type CaptainAssignmentRecordInput = typeof CaptainAssignmentRecordInput.Type;

const AssignmentExecutionState = Schema.Literals([
  "queued",
  "running",
  "blocked",
  "completed",
  "failed",
  "cancelled",
  "unknown",
]);
const AssignmentSettlement = Schema.Literals([
  "none",
  "result_produced",
  "reviewed",
  "integrated",
  "integration_conflicted",
  "integration_failed",
]);

const AssignmentAttempt = Schema.Struct({
  id: RunAttemptId,
  providerInstanceId: ProviderInstanceId,
  status: OrchestrationV2RunAttempt.fields.status,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  permissions: Schema.NullOr(
    Schema.Struct({ runtimeMode: RuntimeMode, interactionMode: ProviderInteractionMode }),
  ),
  workspace: Schema.NullOr(
    Schema.Struct({
      path: Schema.String,
      baseCommit: Schema.NullOr(AssignmentCommit),
    }),
  ),
});

export const CaptainAssignmentExecution = Schema.Struct({
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
  state: AssignmentExecutionState,
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  attempt: Schema.NullOr(AssignmentAttempt),
  record: Schema.NullOr(CaptainAssignmentResultRecord),
});
export type CaptainAssignmentExecution = typeof CaptainAssignmentExecution.Type;

export const CaptainAssignmentSummary = Schema.Struct({
  id: Schema.String,
  captainId: CaptainId,
  ownerEnvironmentId: EnvironmentId,
  sourceThreadId: Schema.NullOr(ThreadId),
  receiptKey: Schema.NullOr(Schema.String),
  destinationProjection: Schema.Boolean,
  environmentId: EnvironmentId,
  threadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(RunId),
  title: Schema.String,
  delivery: Schema.Literals(["source_queued", "destination_accepted", "rejected"]),
  execution: AssignmentExecutionState,
  settlement: AssignmentSettlement,
  statusAvailable: Schema.Boolean,
  pendingRequest: Schema.NullOr(
    Schema.Struct({
      id: RuntimeRequestId,
      kind: OrchestrationV2PendingRuntimeRequestSummary.fields.kind,
    }),
  ),
  updatedAt: IsoDateTime,
});
export type CaptainAssignmentSummary = typeof CaptainAssignmentSummary.Type;

const CaptainAssignmentCursor = Schema.Struct({
  open: Schema.Boolean,
  updatedAt: IsoDateTime,
  id: Schema.String,
});
export const CaptainAssignmentsInput = Schema.Struct({
  cursor: Schema.optionalKey(CaptainAssignmentCursor),
});
export type CaptainAssignmentsInput = typeof CaptainAssignmentsInput.Type;
export const CaptainAssignmentsPage = Schema.Struct({
  assignments: Schema.Array(CaptainAssignmentSummary),
  nextCursor: Schema.NullOr(CaptainAssignmentCursor),
});
export type CaptainAssignmentsPage = typeof CaptainAssignmentsPage.Type;

export const CaptainKey = Schema.Struct({ captainId: CaptainId });

export const CaptainCreateInput = Schema.Struct({
  ...CaptainProfile.fields,
  coordinatorOnly: Schema.optional(Schema.Boolean),
  kind: Schema.optional(CaptainKind),
  captainId: CaptainId,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  creationSource: Schema.optional(OrchestrationV2CreationSource),
});
export type CaptainCreateInput = typeof CaptainCreateInput.Type;

export const CaptainUpdateInput = Schema.Struct({
  ...CaptainKey.fields,
  name: Schema.optional(CaptainProfile.fields.name),
  role: Schema.optional(CaptainProfile.fields.role),
  instructions: Schema.optional(CaptainProfile.fields.instructions),
  avatar: Schema.optional(CaptainAvatar),
  scopedProjectIds: Schema.optional(CaptainProfile.fields.scopedProjectIds),
  reportPolicy: Schema.optional(CaptainReportPolicy),
  coordinatorOnly: Schema.optional(Schema.Boolean),
});
export type CaptainUpdateInput = typeof CaptainUpdateInput.Type;

export const CaptainResetInput = Schema.Struct({
  ...CaptainKey.fields,
  expectedThreadId: ThreadId,
  reason: Schema.optionalKey(CaptainConversationEndReason),
});
export type CaptainResetInput = typeof CaptainResetInput.Type;

export const CaptainResolveHandoffInput = Schema.Struct({
  ...CaptainKey.fields,
  primaryThreadId: ThreadId,
  action: Schema.Literals(["retry", "abandon"]),
});
export type CaptainResolveHandoffInput = typeof CaptainResolveHandoffInput.Type;

export const CaptainUpdateDocumentInput = Schema.Struct({
  ...CaptainKey.fields,
  name: CaptainDocumentName,
  content: CaptainDocumentContent,
  expectedRevision: CaptainDocumentRevision,
});
export type CaptainUpdateDocumentInput = typeof CaptainUpdateDocumentInput.Type;

export const CaptainUpsertMemoryInput = Schema.Struct({
  ...CaptainKey.fields,
  id: CaptainMemoryId,
  text: CaptainMemoryText,
  essential: Schema.Boolean,
});
export type CaptainUpsertMemoryInput = typeof CaptainUpsertMemoryInput.Type;

export const CaptainDeleteMemoryInput = Schema.Struct({
  ...CaptainKey.fields,
  id: CaptainMemoryId,
});
export type CaptainDeleteMemoryInput = typeof CaptainDeleteMemoryInput.Type;

export class CaptainError extends Schema.TaggedError<CaptainError>()("CaptainError", {
  code: Schema.Literals(["not_found", "invalid_request", "conflict", "locked", "unavailable"]),
  message: Schema.String,
}) {}

export const CaptainScratchLineageInput = Schema.Struct({
  captainId: CaptainId,
  conversationThreadId: ThreadId,
});
export type CaptainScratchLineageInput = typeof CaptainScratchLineageInput.Type;

export const CaptainScratchThreadState = Schema.Struct({
  title: Schema.String,
  status: Schema.Union([OrchestrationV2ShellThreadStatus, Schema.Literal("deleted")]),
  archived: Schema.Boolean,
  pendingRequestKind: Schema.NullOr(OrchestrationV2PendingRuntimeRequestSummary.fields.kind),
});
export type CaptainScratchThreadState = typeof CaptainScratchThreadState.Type;

export const CaptainScratchLineageEntry = Schema.Struct({
  origin: Schema.Struct({
    environmentId: EnvironmentId,
    captainId: CaptainId,
    kind: CaptainKind,
    threadId: ThreadId,
  }),
  destination: Schema.Struct({
    environmentId: EnvironmentId,
    label: Schema.String,
    threadId: ThreadId,
    projectId: ProjectId,
    link: Schema.String,
  }),
  state: CaptainScratchThreadState,
  acceptedAt: IsoDateTime,
  lastConfirmedAt: IsoDateTime,
  /** True when the most recent status check confirmed the destination and remains fresh. */
  statusAvailable: Schema.Boolean,
});
export type CaptainScratchLineageEntry = typeof CaptainScratchLineageEntry.Type;

export const CaptainScratchLineageSnapshot = Schema.Struct({
  entries: Schema.Array(CaptainScratchLineageEntry),
});
export type CaptainScratchLineageSnapshot = typeof CaptainScratchLineageSnapshot.Type;
