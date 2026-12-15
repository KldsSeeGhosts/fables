import { McpAttachmentInput } from "../attachment/input.ts";
import {
  AssignmentRestartLineage,
  clampedPositiveInt,
  FleetProjectId,
  FleetProjectReplicaRef,
  GitRefName,
  HostPressureLevel,
  ProviderDriverKind,
  NonNegativeInt,
  ModelSelection,
  PROJECT_TRACKED_FOLDERS_MAX,
  TrimmedNonEmptyString,
  OrchestrationV2DelegatedFrom,
  OrchestrationV2WorkflowOrigin,
  RuntimeMode,
  ProviderInteractionMode,
  Project,
  ProjectCreatePayload,
  ProjectUpdatePayload,
  ProjectId,
  OrchestratorMcpClientRequestId,
  OrchestratorMcpDelegateTaskInput,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  OrchestratorMcpModelSelection,
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  OrchestratorMcpThreadImportInput,
  OrchestratorMcpThreadImportResult,
} from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ServerConfig from "../../../config.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ThreadImportService from "../../../orchestration-v2/ThreadImportService.ts";
import * as HandoffImport from "../../../peer/handoff/HandoffImport.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../project/RepositoryIdentityResolver.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SourceControlRepositoryService from "../../../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import {
  FleetProjectProbeInput,
  FleetProjectProbeResult,
  fleetProjectProbeTool,
} from "../../../captains/fleetProjectProbe.ts";
import {
  launchTool,
  receiptTool,
  ScratchDeliveryResult,
  ScratchReceiptResult,
  ScratchRequestId,
  ThreadLaunchResult,
} from "../../../captains/scratchLineageProtocol.ts";

import * as DuetSoloJournal from "../../../peer/DuetSoloJournal.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import {
  DuetSoloReceiptId,
  DuetSoloReceiptInput,
  DuetSoloReceiptResult,
  duetSoloReceiptTool,
  duetSoloPreflightTool,
  duetSoloClaimTool,
  durableDuetSoloTool,
  restartDuetSoloTool,
  legacyDuetSoloTool,
} from "../../../peer/duetSoloProtocol.ts";

const shared = {
  success: Project,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    ServerSettings.ServerSettingsService,
    SecureRandom.SecureRandom,
  ],
};
const ProjectListTool = Tool.make("t3_project_list", {
  ...shared,
  description: "List projects. Pages can shift.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    cursor: Schema.optional(NonNegativeInt),
    limit: Schema.optional(clampedPositiveInt(100)),
  }),
  success: Schema.Struct({
    projects: Schema.Array(Project),
    nextCursor: Schema.NullOr(NonNegativeInt),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const ProjectReadTool = Tool.make("t3_project_read", {
  ...shared,
  description: "Read one project: workspace and saved scripts.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: ProjectId,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const ProjectCreateTool = Tool.make("t3_project_create", {
  ...shared,
  description:
    "Register a project folder. `createWorkspaceRootIfMissing` creates it; a registered folder is rejected. No `workspaceRoot`: makes a git repo from `title` with README, icon, first commit (`commitError` on failure; project still exists). Clone first with `t3_project_clone` if needed.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...ProjectCreatePayload.fields,
    workspaceRoot: Schema.optional(ProjectCreatePayload.fields.workspaceRoot),
    defaultModelSelection: Schema.optional(Schema.NullOr(OrchestratorMcpModelSelection)),
  }),
  success: Schema.Struct({ ...Project.fields, commitError: Schema.optional(Schema.String) }),
  dependencies: [...shared.dependencies, ManagedProjectFolders.ManagedProjectFolders],
}).annotate(Tool.Destructive, true);
const ProjectUpdateTool = Tool.make("t3_project_update", {
  ...shared,
  description: "Update one project's settings. Omitted fields are unchanged.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: ProjectId,
    ...ProjectUpdatePayload.fields,
    defaultModelSelection: Schema.optional(Schema.NullOr(OrchestratorMcpModelSelection)),
  }),
}).annotate(Tool.Destructive, true);
const ProjectDeleteTool = Tool.make("t3_project_delete", {
  ...shared,
  description: "Delete one project. Nonempty needs `force: true`. Folder on disk stays.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: ProjectId,
    force: Schema.optionalKey(Schema.Boolean),
  }),
  dependencies: [
    ...shared.dependencies,
    ProjectCloneTracker.ProjectCloneTracker,
    ManagedProjectFolders.ManagedProjectFolders,
  ],
}).annotate(Tool.Destructive, true);
const ProjectCloneTool = Tool.make("t3_project_clone", {
  ...shared,
  description:
    "Clone a repository (`destinationPath` new or empty). Register after with `t3_project_create`, with the same `environmentId`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...SourceControlCloneRepositoryInput.fields,
  }),
  success: SourceControlCloneRepositoryResult,
  dependencies: [
    ...shared.dependencies,
    SourceControlRepositoryService.SourceControlRepositoryService,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);
const ThreadLaunchWorkspaceStrategy = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("root"),
    branch: Schema.optional(GitRefName),
  }),
  Schema.Struct({
    type: Schema.Literal("existing_worktree"),
    worktreePath: TrimmedNonEmptyString,
    branch: Schema.optional(GitRefName),
  }),
  Schema.Struct({
    type: Schema.Literal("worktree"),
    baseRef: Schema.optional(GitRefName),
    baseBranch: Schema.optional(GitRefName),
    branch: Schema.optional(GitRefName),
    startFromOrigin: Schema.optional(Schema.Boolean),
    repositories: Schema.optional(
      Schema.Array(Schema.Struct({ path: TrimmedNonEmptyString }))
        .check(Schema.isMaxLength(PROJECT_TRACKED_FOLDERS_MAX))
        .annotate({
          description: "Tracked Git folders to give a worktree. Default: all, or none above 8.",
        }),
    ),
  }),
]);
const threadLaunchOptions = {
  ...shared,
  description:
    "Create a top-level thread at the user's request. Chorus also uses this for requested linked-machine work without a project owner or project Solo. Pass `environmentId` and `scratch: true` without `projectId` or `workspaceStrategy`. Do not bypass ownership conflicts. For a Solo use `delegate_task`. To move this thread to its own checkout use `t3_worktree_handoff`. Task in `message`. Omit project, model and modes to inherit yours. Outside a thread pass `projectId` or `scratch`. Set `clientRequestId` and reuse it on retry. Follow up with `t3_thread_read` or `t3_thread_wait`. Return its `link`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
    scratch: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "No project: a new Scratch folder. Not with `projectId` or `workspaceStrategy`.",
      }),
    ),
    title: TrimmedNonEmptyString,
    generateTitle: Schema.optional(Schema.Boolean),
    modelSelection: Schema.optional(OrchestratorMcpModelSelection),
    runtimeMode: Schema.optional(RuntimeMode),
    interactionMode: Schema.optional(ProviderInteractionMode),
    workspaceStrategy: Schema.optional(
      ThreadLaunchWorkspaceStrategy.annotate({
        description:
          "'worktree': new checkout from `baseRef` (omit for project default branch). Honor a requested base. Otherwise, independent work uses `remote/branch` (e.g. `origin/main`) with `startFromOrigin: true`; with no remote, local default. Unpublished or stacked work: local base, `startFromOrigin: false`. 'existing_worktree': bind `worktreePath`. 'root': project checkout, the default, not your worktree. Uncommitted edits are not copied.",
      }),
    ),
    message: Schema.optional(
      Schema.String.check(Schema.isMaxLength(120000)).annotate({
        description: "First prompt. Omit it and `attachments` for idle.",
      }),
    ),
    attachments: Schema.optional(Schema.Array(McpAttachmentInput).check(Schema.isMaxLength(8))),
    outputSchema: Schema.optional(
      Schema.Record(Schema.String, Schema.Json).annotate({
        description: "As in `t3_thread_send`. Needs `message`.",
      }),
    ),
    clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
    notifyOnCompletion: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Wake you once when its first run ends, only to act on its result. Best effort.",
      }),
    ),
    /** Set by a linked environment launching its agent's delegated task here; ignored otherwise. */
    delegatedFrom: Schema.optional(OrchestrationV2DelegatedFrom),
    verifiedBaseRevision: Schema.optionalKey(TrimmedNonEmptyString),
    /** Set by a linked environment whose workflow run this thread is a step of; ignored otherwise. */
    workflowRun: Schema.optional(OrchestrationV2WorkflowOrigin),
  }),
  success: ThreadLaunchResult,
  dependencies: [
    ...shared.dependencies,
    ThreadLaunchService.ThreadLaunchService,
    ManagedProjectFolders.ManagedProjectFolders,
    GitVcsDriver.GitVcsDriver,
    FileSystem.FileSystem,
    ServerConfig.ServerConfig,
    ServerSettings.ServerSettingsService,
    ProviderRegistry.ProviderRegistry,
    DocumentText.DocumentText,
    Digest.Digest,
  ],
};

const ThreadLaunchTool = Tool.make("t3_thread_launch", threadLaunchOptions)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);
const ChorusSoloLaunchTool = Tool.make("chorus_solo_launch", {
  ...threadLaunchOptions,
  description: "Launch a linked Chorus Solo after checking local Duet coverage.",
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpInvocationContext.ListedWhen, () => false);

const scratchFields = threadLaunchOptions.parameters.fields;
export const DuetSoloLaunchArguments = Schema.Struct({
  replicaSource: Schema.optionalKey(FleetProjectReplicaRef),
  repositoryKey: Schema.optionalKey(TrimmedNonEmptyString),
  repositoryScope: Schema.optionalKey(TrimmedNonEmptyString),
  verifiedProjectId: Schema.optionalKey(ProjectId),
  verifiedBaseRevision: Schema.optionalKey(TrimmedNonEmptyString),
  automaticPlacement: Schema.optionalKey(
    Schema.Struct({
      sourceProjectId: ProjectId,
      fleetProjectId: Schema.optionalKey(FleetProjectId),
      driverKind: ProviderDriverKind,
      iosSimulatorSdk: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  title: scratchFields.title,
  modelSelection: ModelSelection,
  runtimeMode: scratchFields.runtimeMode,
  interactionMode: scratchFields.interactionMode,
  message: Schema.String.check(Schema.isMaxLength(120000)),
  isolation: OrchestratorMcpDelegateTaskInput.fields.isolation,
  repositories: OrchestratorMcpDelegateTaskInput.fields.repositories,
});
const DuetSoloPreflightTool = Tool.make(duetSoloPreflightTool, {
  ...shared,
  description: "Verify a linked Duet Solo's exact execution and read current host load.",
  parameters: DuetSoloLaunchArguments.mapFields(
    ({
      repositoryKey,
      verifiedBaseRevision,
      automaticPlacement,
      modelSelection,
      runtimeMode,
      interactionMode,
    }) => ({
      repositoryKey,
      verifiedBaseRevision,
      automaticPlacement,
      modelSelection,
      runtimeMode,
      interactionMode,
    }),
  ),
  success: Schema.Struct({
    projectId: ProjectId,
    ageMs: Schema.Int,
    cpuCount: NonNegativeInt,
    cpuUtilization: Schema.NullOr(
      Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
    ),
    availableMemoryBytes: NonNegativeInt,
    diskFreeBytes: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
    assignments: Schema.optionalKey(NonNegativeInt),
    totalMemoryBytes: NonNegativeInt,
    pressure: HostPressureLevel,
  }),
  dependencies: [
    ...threadLaunchOptions.dependencies,
    RepositoryIdentityResolver.RepositoryIdentityResolver,
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    Path.Path,
    HostResources.HostResources,
    DuetSoloJournal.DuetSoloJournal,
    TaskFolders.TaskFolders,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(McpInvocationContext.ListedWhen, () => false);
const DuetSoloClaimTool = Tool.make(duetSoloClaimTool, {
  ...shared,
  description: "Claim or release capacity for a verified linked Solo.",
  parameters: Schema.Struct({
    token: DuetSoloReceiptId,
    expected: Schema.NullOr(NonNegativeInt),
    runtimeMode: scratchFields.runtimeMode,
    interactionMode: scratchFields.interactionMode,
  }),
  success: Schema.Struct({ accepted: Schema.Boolean, load: NonNegativeInt }),
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    DuetSoloJournal.DuetSoloJournal,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(McpInvocationContext.ListedWhen, () => false);
const duetSoloLaunchOptions = {
  ...threadLaunchOptions,
  description: "Launch a scoped Duet's Solo in its verified linked project.",
  parameters: Schema.Struct({
    ...DuetSoloLaunchArguments.fields,
    clientRequestId: OrchestratorMcpClientRequestId,
  }),
  dependencies: [
    ...threadLaunchOptions.dependencies,
    RepositoryIdentityResolver.RepositoryIdentityResolver,
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    Path.Path,
    TaskFolders.TaskFolders,
    DuetSoloJournal.DuetSoloJournal,
  ],
};
const DuetSoloLaunchTool = Tool.make(legacyDuetSoloTool, duetSoloLaunchOptions)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpInvocationContext.ListedWhen, () => false);
const DurableDuetSoloLaunchTool = Tool.make(durableDuetSoloTool, {
  ...duetSoloLaunchOptions,
  parameters: Schema.Struct({
    ...duetSoloLaunchOptions.parameters.fields,
    receiptId: DuetSoloReceiptId,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpInvocationContext.ListedWhen, () => false);
const RestartDuetSoloTool = Tool.make(restartDuetSoloTool, {
  ...duetSoloLaunchOptions,
  parameters: Schema.Struct({
    ...DurableDuetSoloLaunchTool.parametersSchema.fields,
    lineage: AssignmentRestartLineage,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpInvocationContext.ListedWhen, () => false);
const DuetSoloReceiptTool = Tool.make(duetSoloReceiptTool, {
  ...shared,
  description: "Read acceptance for a linked Duet's Solo launch.",
  parameters: DuetSoloReceiptInput,
  success: DuetSoloReceiptResult,
  dependencies: [McpInvocationContext.McpInvocationContext, DuetSoloJournal.DuetSoloJournal],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpInvocationContext.ListedWhen, () => false);

const ScratchLaunchTool = Tool.make(launchTool, {
  ...threadLaunchOptions,
  description: "Accept a linked Captain's standalone Scratch launch.",
  parameters: Schema.Struct({
    requestId: ScratchRequestId,
    title: scratchFields.title,
    generateTitle: scratchFields.generateTitle,
    modelSelection: scratchFields.modelSelection,
    runtimeMode: scratchFields.runtimeMode,
    interactionMode: scratchFields.interactionMode,
    message: scratchFields.message,
    outputSchema: scratchFields.outputSchema,
  }),
  success: ScratchDeliveryResult,
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpInvocationContext.ListedWhen, () => false);

const ScratchReceiptTool = Tool.make(receiptTool, {
  ...shared,
  description: "Read the receipt for a linked Captain's accepted Scratch launch.",
  parameters: Schema.Struct({ requestId: ScratchRequestId }),
  success: ScratchReceiptResult,
  dependencies: [...shared.dependencies, Digest.Digest],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpInvocationContext.ListedWhen, () => false);

const ThreadImportTool = Tool.make("t3_thread_import", {
  ...shared,
  description:
    "Create a thread here that continues a conversation handed off from another T3 Code environment. `messages` become its history; `continuationPrompt` starts its first run. A retry with the same `source` returns the same thread.",
  parameters: OrchestratorMcpThreadImportInput,
  success: OrchestratorMcpThreadImportResult,
  dependencies: [
    ...shared.dependencies,
    ThreadImportService.ThreadImportService,
    ProviderRegistry.ProviderRegistry,
    HandoffImport.HandoffImport,
    GitVcsDriver.GitVcsDriver,
    FileSystem.FileSystem,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  // A linked environment's handoff calls this; nothing else is offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.linkedCallersOnly);

export const ProjectToolkit = Toolkit.make(
  ThreadLaunchTool,
  ChorusSoloLaunchTool,
  ScratchLaunchTool,
  ScratchReceiptTool,
  ThreadImportTool,
  ProjectListTool,
  ProjectReadTool,
  Tool.make(fleetProjectProbeTool, {
    ...shared,
    parameters: FleetProjectProbeInput,
    success: FleetProjectProbeResult,
    dependencies: [...shared.dependencies, FileSystem.FileSystem],
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpInvocationContext.ListedWhen, () => false),
  ProjectCreateTool,
  ProjectUpdateTool,
  ProjectDeleteTool,
  ProjectCloneTool,
);

export const DuetSoloToolkit = Toolkit.make(
  DuetSoloClaimTool,
  DuetSoloPreflightTool,
  DuetSoloLaunchTool,
  DurableDuetSoloLaunchTool,
  RestartDuetSoloTool,
  DuetSoloReceiptTool,
);
