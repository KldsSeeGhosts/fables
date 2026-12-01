import { McpAttachmentInput } from "../attachment/input.ts";
import {
  AssignmentRestartLineage,
  clampedPositiveInt,
  NonNegativeInt,
  ModelSelection,
  TrimmedNonEmptyString,
  OrchestrationV2DelegatedFrom,
  OrchestrationV2WorkflowOrigin,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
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
import {
  DuetSoloReceiptId,
  DuetSoloReceiptInput,
  DuetSoloReceiptResult,
  duetSoloReceiptTool,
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
const threadLaunchOptions = {
  ...shared,
  description:
    "Create a top-level thread when the user explicitly asks for one. For Chorus, this is also the default for user-requested work on a linked machine when neither a project owner nor a project Solo applies. Pass `environmentId` and `scratch: true` without `projectId` or `workspaceStrategy`; the user need not say Scratch or thread. Do not substitute Scratch for an ownership conflict. Task in `message`. Omit `projectId`, model and modes to inherit yours (outside a thread, pass `projectId` or `scratch`); modes cannot exceed yours. Set `clientRequestId` and reuse it on retry. For follow-up, use `t3_thread_read` or `t3_thread_wait`. Mention it with its `link`.",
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
    modelSelection: Schema.optional(ModelSelection),
    runtimeMode: Schema.optional(RuntimeMode),
    interactionMode: Schema.optional(ProviderInteractionMode),
    workspaceStrategy: Schema.optional(
      OrchestrationV2ThreadLaunchWorkspaceStrategy.annotate({
        description:
          "'worktree': new checkout from `baseRef`. Honor a requested base. Otherwise, independent work uses the default branch as `remote/branch` (e.g. `origin/main`) with `startFromOrigin: true`; with no remote, use the local default branch. Required unpublished commits and dependent or stacked work use their local base with `startFromOrigin: false`. 'existing_worktree': bind `worktreePath`, a project worktree. 'root': project checkout, the default, not your worktree. Uncommitted edits are not copied.",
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
  repositoryKey: Schema.optionalKey(TrimmedNonEmptyString),
  repositoryScope: Schema.optionalKey(TrimmedNonEmptyString),
  verifiedProjectId: Schema.optionalKey(ProjectId),
  verifiedBaseRevision: Schema.optionalKey(TrimmedNonEmptyString),
  title: scratchFields.title,
  modelSelection: ModelSelection,
  runtimeMode: scratchFields.runtimeMode,
  interactionMode: scratchFields.interactionMode,
  message: Schema.String.check(Schema.isMaxLength(120000)),
  isolation: OrchestratorMcpDelegateTaskInput.fields.isolation,
  repositories: OrchestratorMcpDelegateTaskInput.fields.repositories,
});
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
  DuetSoloLaunchTool,
  DurableDuetSoloLaunchTool,
  RestartDuetSoloTool,
  DuetSoloReceiptTool,
);
