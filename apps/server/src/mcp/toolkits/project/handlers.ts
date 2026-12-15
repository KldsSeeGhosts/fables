import {
  CommandId,
  type EnvironmentId,
  GitRefName,
  linkOriginIsFenced,
  MessageId,
  type ModelSelection,
  ThreadId,
  OrchestratorMcpFailure,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ProjectId,
  type ProviderInstanceId,
  type TaskFolderError,
  type Project as ProjectRecord,
  type RunId,
  type ServerProvider,
  T3_PROJECT_FILE_NAME,
} from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { OrchestratorRuntimeModeAboveCeilingError } from "../../../orchestration-v2/Orchestrator.ts";
import { outputRequestProblem } from "../../../orchestration-v2/runOutput.ts";
import { runOutcome } from "../../../orchestration-v2/RestartBackgroundNote.ts";
import * as ThreadImportService from "../../../orchestration-v2/ThreadImportService.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as HandoffImport from "../../../peer/handoff/HandoffImport.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as Claims from "../../../orchestration-v2/AttachmentClaims.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../project/RepositoryIdentityResolver.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import { mutateProjectWithClone } from "../../../project/ProjectMutation.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as Repositories from "../../../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as DateTime from "effect/DateTime";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import {
  resolveProjectFileBackedSetting,
  resolveProjectSettings,
} from "@t3tools/shared/projectSettings";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import * as CaptainStore from "../../../captains/CaptainStore.ts";
import { canUseFleetReplica, readFleetProjectProbe } from "../../../captains/fleetProjectProbe.ts";
import { ScratchLineage } from "../../../captains/ScratchLineage.ts";
import { isStandaloneScratch } from "../../../captains/scratchLineageProtocol.ts";
import {
  assertChorusProjectUncovered,
  soloRepositoryMatch,
} from "../../../captains/captainDelegation.ts";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import {
  providerOptionDescriptors,
  refuseAgentModePick,
  resolveRuntimeMode,
} from "../../delegatedTaskModes.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestrationMcp from "../../OrchestratorMcpService.ts";
import { firstLineTitle } from "../../firstLineTitle.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as SpawnGroup from "../../spawnGroup.ts";
import {
  assertChorusUsesDelegateTask,
  assertTargetWithinLimits,
  loadCaller,
  newCommandId,
  readCaller,
  resolveProjectId,
  unavailable,
} from "../../threadAccess.ts";
import { assertSameLink } from "../../linkOrigin.ts";
import * as DuetSoloJournal from "../../../peer/DuetSoloJournal.ts";
import { soloDenied, soloSender } from "../../../peer/duetSoloProtocol.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import { ThreadToolkit } from "../thread/tools.ts";
import { DuetSoloToolkit, ProjectToolkit } from "./tools.ts";

const isAboveCeilingError = Schema.is(OrchestratorRuntimeModeAboveCeilingError);
const EXACT_COMMIT_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

function projectFailure(error: Project.ProjectServiceError) {
  if (error._tag === "ProjectOperationError") return unavailable();
  const message =
    error._tag === "ProjectInvalidError"
      ? error.detail
      : error._tag === "ProjectNotFoundError"
        ? "The project was not found."
        : error._tag === "ProjectConflictError"
          ? "The workspace is already registered to a project."
          : "The project is not empty; force=true is required to delete it.";
  return new OrchestratorMcpFailure({ code: "invalid_request", message });
}

function worktreeCheckHint(
  error:
    | ThreadLaunch.ThreadLaunchBaseRefError
    | ThreadLaunch.ThreadLaunchBranchExistsError
    | ThreadLaunch.ThreadLaunchBranchConflictError
    | ThreadLaunch.ThreadLaunchNotRepositoryError
    | ThreadLaunch.ThreadLaunchRepositoryUnusableError
    | TaskFolderError,
  strategy: { readonly startFromOrigin?: boolean | undefined },
) {
  if (error._tag === "TaskFolderError")
    return "Pass `repositories` paths from the project's tracked Git folders.";
  if (error._tag === "ThreadLaunchRepositoryUnusableError")
    return `Fix the repository's Git configuration, or use workspaceStrategy: {type: "root"}.`;
  if (error._tag === "ThreadLaunchNotRepositoryError")
    return `Use workspaceStrategy: {type: "root"}, or pass the projectId of a Git repository.`;
  if (error._tag === "ThreadLaunchBranchExistsError")
    return "Pass a branch name that does not exist yet, or omit branch to get a generated name.";
  if (error._tag === "ThreadLaunchBranchConflictError") {
    const sibling = error.branch.replaceAll("/", "-");
    return `Use a name that does not nest under or contain an existing branch${
      sibling === error.branch ? "" : `, such as "${sibling}"`
    }.`;
  }
  return `Pass a branch, tag, or commit that exists there${
    strategy.startFromOrigin === true
      ? "; no remote of the project has it either."
      : ", or set startFromOrigin:true if it exists only on a remote."
  }`;
}

/**
 * Require project worktrees so launches cannot target arbitrary host directories. Returns the
 * path Git registered, so the thread stays bound to that worktree.
 */
const projectWorktreePath = Effect.fn("mcp.assertProjectWorktree")(function* (
  workspaceRoot: string,
  worktreePath: string,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const real = (path: string) => fileSystem.realPath(path).pipe(Effect.orElseSucceed(() => null));
  const registered = yield* git
    .listWorktreePaths(workspaceRoot)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const requested = yield* real(worktreePath);
  for (const candidate of registered) {
    if (requested !== null && (yield* real(candidate)) === requested) return candidate;
  }
  return yield* new OrchestratorMcpFailure({
    code: "invalid_request",
    message:
      "worktreePath must be one of the project's git worktrees. t3_worktree_list shows them.",
  });
});

/** The composer falls back to the project's t3.json when no setting picks the mode. */
const projectFileThreadEnvMode = Effect.fn("mcp.projectFileThreadEnvMode")(function* (
  workspaceRoot: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const contents = yield* fileSystem
    .readFileString(`${workspaceRoot}/${T3_PROJECT_FILE_NAME}`)
    .pipe(Effect.orElseSucceed(() => null));
  return resolveProjectFileBackedSetting(
    "defaultThreadEnvMode",
    null,
    contents === null ? null : parseT3ProjectFile(contents),
  ).value;
});

// Anchored to the fatal line: other diagnostics, such as a dubious-ownership refusal, quote the path.
const NON_REPOSITORY_FATAL =
  /^fatal: (?:not a git repository|gitfile does not point to a valid repository)/im;

/** Branches from the checkout's current branch, as the composer does; a checkout with no commit or a detached HEAD stays shared. */
const defaultWorktreeStrategy = Effect.fn("mcp.defaultWorktreeStrategy")(function* (
  workspaceRoot: string,
): Effect.fn.Return<
  OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined,
  OrchestratorMcpFailure,
  GitVcsDriver.GitVcsDriver
> {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const unreadable = new OrchestratorMcpFailure({
    code: "orchestration_error",
    message:
      "Could not read the project's current branch for the new worktree. No thread was created. Retry, or pass workspaceStrategy.",
  });
  const commit = yield* git
    .execute({
      operation: "mcp.defaultWorktreeStrategy",
      cwd: workspaceRoot,
      // Not peeled: a branch whose tip object is missing still resolves, so only an unborn HEAD exits 1.
      args: ["rev-parse", "--verify", "--quiet", "HEAD"],
      allowNonZeroExit: true,
      timeoutMs: 5_000,
    })
    .pipe(Effect.orElseSucceed(() => null));
  // Only Git saying "no commit yet" (exit 1) or "not a repository" keeps the launch shared.
  if (commit?.exitCode === 1 || (commit !== null && NON_REPOSITORY_FATAL.test(commit.stderr)))
    return undefined;
  if (commit?.exitCode !== 0) return yield* unreadable;
  // symbolic-ref skips the index, so a held index lock cannot drop the launch into the shared checkout.
  const head = yield* git
    .execute({
      operation: "mcp.defaultWorktreeStrategy",
      cwd: workspaceRoot,
      args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
      allowNonZeroExit: true,
      timeoutMs: 5_000,
    })
    .pipe(Effect.orElseSucceed(() => null));
  if (head?.exitCode === 1) return undefined;
  const branch = head?.exitCode === 0 ? head.stdout.trim() : "";
  if (branch.length === 0) return yield* unreadable;
  return { type: "worktree" as const, baseRef: branch };
});

/** A fixed-length id, so a long key fits in the scratch folder name derived from it. */
const launchCommandId = Effect.fn("mcp.launchCommandId")(function* (
  namespace: string,
  key: string,
) {
  const crypto = yield* Digest.Digest;
  // oxlint-disable-next-line effecttsgo/global-json-in-effect -- a JSON pair keeps the caller apart from the key.
  const bytes = new TextEncoder().encode(JSON.stringify([namespace, key]));
  const digest = yield* crypto.digest(Digest.sha256, bytes).pipe(Effect.mapError(unavailable));
  return CommandId.make(`mcp:launch:${Hex.encode(digest)}`);
});

const access = Effect.gen(function* () {
  yield* readCaller();
  return yield* Project.ProjectService;
});

/** Settings, not the project record, hold the default model and actions that new threads use. */
const withSavedProjectSettings = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.flatMap((service) => service.getSettings),
    Effect.mapError(unavailable),
  );
  return (project: ProjectRecord) => {
    const resolved = resolveProjectSettings(settings, project.id, project);
    return {
      ...project,
      defaultModelSelection:
        resolved.sources.defaultModelSelection === "project"
          ? resolved.settings.defaultModelSelection
          : null,
      scripts: resolveProjectScripts(settings, project),
      autoPull: resolved.settings.defaultAutoPull,
    };
  };
});

// The project is already committed, so a failed Settings read must not report the create as failed.
const withSavedProjectSettingsAfterCreate = withSavedProjectSettings.pipe(
  Effect.orElseSucceed(() => (project: ProjectRecord) => project),
);

type ThreadLaunchParameters = typeof ProjectToolkit.tools.t3_thread_launch.parametersSchema.Type;
const NOTICE_WAIT_MS = 24 * 60 * 60 * 1000;

/**
 * For `notifyOnCompletion`: queues one message to the caller once the launch's first run and the
 * work it delegated end. Best effort and detached from the tool call: a restart, a lost link or
 * any error drops it. Stable ids make a launch retry's second notice a replay.
 */
const notifyWhenLaunchEnds = Effect.fn("mcp.notifyWhenLaunchEnds")(
  function* (
    launched: {
      readonly callerId: ThreadId;
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly runId: RunId;
      readonly link: string | undefined;
    },
    environmentId?: EnvironmentId,
  ) {
    const { scope, threads } = yield* loadCaller();
    const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
    const wait = { threadId: launched.threadId, runId: launched.runId };
    const status =
      environmentId === undefined
        ? yield* threads
            .waitForThread({
              ...wait,
              projectId: launched.projectId,
              timeoutMs: NOTICE_WAIT_MS,
              untilDelegatedWorkSettled: true,
            })
            .pipe(
              Effect.map((result) => {
                const run = result.timedOut ? undefined : (result.resultRun ?? result.run);
                return run == null ? undefined : runOutcome(run);
              }),
            )
        : Option.isNone(forwarding)
          ? undefined
          : yield* forwarding.value
              .waitForThread(scope, environmentId, {
                ...wait,
                timeoutMs: 45_000,
                untilDelegatedWorkSettled: true,
              })
              .pipe(
                Effect.repeat({
                  while: (result) => result.timedOut,
                  schedule: Schedule.spaced("1 second"),
                }),
                Effect.timeoutOption(NOTICE_WAIT_MS),
                Effect.map(
                  Option.match({
                    onNone: () => undefined,
                    onSome: (result) => result.resultRun?.status ?? result.status,
                  }),
                ),
              );
    // An archived or deleted caller is not woken; loadCaller refuses a deleted one.
    const { caller } = yield* loadCaller();
    if (status === undefined || caller === undefined || caller.archivedAt !== null) return;
    const key = `${environmentId ?? "here"}:${launched.threadId}:${launched.runId}`;
    const where = environmentId === undefined ? "" : ` environmentId ${environmentId}`;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:launch-notice:${key}`),
      threadId: launched.callerId,
      messageId: MessageId.make(`message:launch-notice:${key}`),
      text: `The thread you launched, ${launched.link ?? launched.threadId}, ended: ${status}. Read it with t3_thread_read threadId ${launched.threadId}${where}.`,
      notification: {
        source: { kind: "system" },
        outcome:
          status === "completed" || status === "failed"
            ? status
            : status === "cancelled" || status === "interrupted"
              ? "cancelled"
              : "unknown",
        summary: `Launched thread ${status}`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  },
  (effect) => effect.pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid),
);

const prepareLaunch = Effect.fn("ProjectMcp.prepareLaunch")(function* (
  solo:
    | "chorus"
    | {
        readonly duetAdapters: ReadonlyArray<ProviderInstanceId>;
        readonly exactOptions: boolean;
      }
    | undefined,
  input: ThreadLaunchParameters,
  { runtimeMode, interactionMode, linkOrigin }: McpToolAccess.StartedModes,
  trustedCommandId?: CommandId,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const context = yield* readCaller();
  const { caller } = context;
  const chorus = solo === "chorus" ? McpInvocationContext.forwardedChorus(scope) : undefined;
  if (
    chorus !== undefined &&
    (input.delegatedFrom?.environmentId !== chorus.environmentId ||
      input.delegatedFrom.threadId !== chorus.threadId ||
      input.projectId === undefined ||
      input.scratch === true ||
      input.workspaceStrategy?.type !== "worktree")
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "A linked Chorus must start its Solos with delegate_task.",
    });
  }
  // A retry with the same key replays the first launch: the ids derive
  // from the caller and the key, and the launch service replays a
  // command it already accepted.
  const commandId =
    trustedCommandId ??
    (input.clientRequestId === undefined
      ? yield* newCommandId()
      : yield* launchCommandId(
          solo === "chorus" ? `${scope.requestNamespace}:chorus-solo` : scope.requestNamespace,
          input.clientRequestId,
        ));
  const threadId = ThreadId.make(commandId);
  const messageId = MessageId.make(commandId);
  const attachments = input.attachments ?? [];
  if (input.generateTitle === true && !input.message?.trim() && attachments.length === 0)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Title generation requires a message or attachments. No thread was created.",
    });
  const schemaProblem =
    input.outputSchema === undefined
      ? null
      : outputRequestProblem(input.outputSchema, {
          text: input.message ?? "",
          attachments: input.attachments,
        });
  if (schemaProblem !== null || (input.outputSchema !== undefined && !input.message?.trim()))
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: schemaProblem ?? "outputSchema needs a message that asks for the result.",
    });
  if (attachments.some((attachment) => !Claims.attachmentIsPendingUpload(attachment)))
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "A new thread accepts only pending attachment uploads.",
    });
  if (
    input.scratch === true &&
    (input.projectId !== undefined || input.workspaceStrategy !== undefined)
  )
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "scratch:true picks its own project and folder; omit projectId and workspaceStrategy.",
    });
  const projectId =
    input.scratch === true
      ? (yield* ManagedProjectFolders.ManagedProjectFolders.pipe(
          Effect.flatMap((folders) => folders.ensureScratchProject),
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: error.message,
              }),
          ),
        )).projectId
      : yield* resolveProjectId(context, input.projectId);
  // A retry of an accepted launch replays it: it keeps the model it started
  // with and skips the checks only a new launch needs, which the project
  // may no longer pass, such as a base branch deleted since.
  const launched =
    input.clientRequestId === undefined
      ? null
      : yield* context.threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  const launchedModel =
    launched === null || launched.deletedAt !== null ? undefined : launched.modelSelection;
  const replaying = launchedModel !== undefined;
  if (launched !== null && replaying && launched.projectId !== projectId)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "A launch retry must use the original project.",
    });
  const chorusStore =
    chorus === undefined || replaying
      ? undefined
      : Option.getOrUndefined(yield* Effect.serviceOption(CaptainStore.CaptainStore));
  if (chorus !== undefined && !replaying && chorusStore === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "Duet coverage is unavailable on the linked machine.",
    });
  }
  if (chorusStore !== undefined) {
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    if (yield* folders.isScratchProject(projectId)) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "A linked Chorus Solo requires a project that can run in a worktree.",
      });
    }
  }
  if (chorusStore !== undefined) {
    yield* assertChorusProjectUncovered(chorusStore, projectId, scope.environmentId);
  }
  const project =
    replaying && input.workspaceStrategy?.type !== "existing_worktree"
      ? undefined
      : yield* Project.ProjectService.pipe(
          Effect.flatMap((projects) => projects.getById(projectId)),
          Effect.mapError(unavailable),
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "The project was not found.",
                  }),
                ),
              onSome: Effect.succeed,
            }),
          ),
        );
  if (!replaying && scope.client?.linked === true && input.verifiedBaseRevision !== undefined) {
    if (project === undefined) return yield* unavailable();
    const git = yield* GitVcsDriver.GitVcsDriver;
    const revision = input.verifiedBaseRevision;
    if (typeof solo === "object" && input.workspaceStrategy?.type === "worktree") {
      const present =
        EXACT_COMMIT_SHA.test(revision) &&
        (yield* git
          .execute({
            operation: "ProjectMcp.verifyDuetSoloBase",
            cwd: project.workspaceRoot,
            args: ["cat-file", "-e", `${revision}^{commit}`],
            env: { GIT_NO_LAZY_FETCH: "1" },
            timeoutMs: 2_000,
          })
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ));
      if (!present) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `The linked checkout does not have required commit ${revision}. Fetch it on the linked machine first. No work was sent.`,
        });
      }
    } else {
      const head = yield* git.resolveCommit({ cwd: project.workspaceRoot, revision: "HEAD" }).pipe(
        Effect.map((result) => result.commitSha),
        Effect.timeout("2 seconds"),
        Effect.orElseSucceed(() => null),
      );
      if (head !== input.verifiedBaseRevision) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The workspace no longer matches the required base commit. No work was sent.",
        });
      }
    }
  }
  let launchWorkspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined;
  if (input.workspaceStrategy?.type !== "worktree") {
    launchWorkspaceStrategy = input.workspaceStrategy;
  } else if (input.workspaceStrategy.baseRef !== undefined) {
    launchWorkspaceStrategy = {
      ...input.workspaceStrategy,
      baseRef: input.workspaceStrategy.baseRef,
    };
  } else if (replaying) {
    launchWorkspaceStrategy = {
      ...input.workspaceStrategy,
      baseRef: GitRefName.make("HEAD"),
    };
  } else if (project !== undefined) {
    const git = yield* GitVcsDriver.GitVcsDriver;
    const remoteDefault = yield* git.resolvePrimaryRemoteName(project.workspaceRoot).pipe(
      Effect.flatMap((remoteName) =>
        git
          .resolveDefaultBranchName(project.workspaceRoot, remoteName)
          .pipe(
            Effect.map((branch) =>
              branch === null ? null : GitRefName.make(`${remoteName}/${branch}`),
            ),
          ),
      ),
      Effect.orElseSucceed(() => null),
    );
    let baseRef: typeof GitRefName.Type;
    if (remoteDefault !== null) {
      baseRef = remoteDefault;
    } else {
      const fallback = yield* defaultWorktreeStrategy(project.workspaceRoot);
      baseRef = fallback?.type === "worktree" ? fallback.baseRef : GitRefName.make("HEAD");
    }
    launchWorkspaceStrategy = {
      ...input.workspaceStrategy,
      baseRef,
    };
  } else {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The worktree base could not be resolved. No thread was created.",
    });
  }
  let resolvedWorkspaceStrategy = launchWorkspaceStrategy;
  if (
    solo !== undefined &&
    !replaying &&
    project !== undefined &&
    launchWorkspaceStrategy?.type === "worktree" &&
    input.verifiedBaseRevision === undefined
  ) {
    const requestedBase = launchWorkspaceStrategy.baseRef;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const base = yield* git
      .resolveCommit({ cwd: project.workspaceRoot, revision: requestedBase })
      .pipe(
        Effect.tapError((cause) =>
          Effect.logDebug("Could not resolve the requested worktree base commit.", { cause }),
        ),
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `The project cannot resolve worktree base "${requestedBase}" to a commit. No work was sent.`,
            }),
        ),
      );
    resolvedWorkspaceStrategy = {
      ...launchWorkspaceStrategy,
      baseRef: base.commitSha,
      ...(launchWorkspaceStrategy.baseBranch !== undefined ||
      EXACT_COMMIT_SHA.test(requestedBase) ||
      requestedBase === "HEAD"
        ? {}
        : { baseBranch: requestedBase }),
    };
  }
  const workspaceStrategy =
    project !== undefined && resolvedWorkspaceStrategy?.type === "existing_worktree"
      ? {
          ...resolvedWorkspaceStrategy,
          worktreePath: yield* projectWorktreePath(
            project.workspaceRoot,
            resolvedWorkspaceStrategy.worktreePath,
          ),
        }
      : resolvedWorkspaceStrategy;
  let validatedModelSelection = input.modelSelection;
  if (!replaying && input.modelSelection !== undefined) {
    const requestedSelection = input.modelSelection;
    const { instanceId, model } = requestedSelection;
    const registry = yield* ProviderRegistry.ProviderRegistry;
    // The thread runs in this folder, whose own provider config can add models.
    const cwd =
      workspaceStrategy?.type === "existing_worktree"
        ? workspaceStrategy.worktreePath
        : project?.workspaceRoot;
    const validateSelection = Effect.fn("mcp.validateLaunchModelSelection")(function* (
      providers: ReadonlyArray<ServerProvider>,
    ): Effect.fn.Return<ModelSelection, OrchestratorMcpFailure> {
      const provider = OrchestrationMcp.withWorkspaceModels(providers, cwd).find(
        (candidate) => candidate.instanceId === instanceId,
      );
      if (typeof solo === "object") {
        const constraints =
          provider === undefined
            ? ["Provider instance is not registered."]
            : OrchestrationMcp.providerConstraints(
                provider,
                solo.duetAdapters.includes(instanceId),
              );
        if (constraints.length > 0) {
          return yield* new OrchestratorMcpFailure({
            code: "provider_unavailable",
            message: `Provider ${instanceId} cannot run this linked Solo. ${constraints.join(" ")}`,
          });
        }
      }
      // Checked with the same provider snapshot that validates the options below.
      yield* refuseAgentModePick({
        callerRuntimeMode: context.limits.runtimeMode,
        picked: requestedSelection.options,
        descriptors: providerOptionDescriptors(provider),
        held:
          caller?.modelSelection.instanceId === instanceId
            ? caller.modelSelection.options
            : undefined,
      });
      if (provider === undefined) return requestedSelection;
      const optionCatalogModel = OrchestrationMcp.modelCatalogSwitchedByOptions(
        provider,
        model,
        requestedSelection.options,
      );
      if (optionCatalogModel === undefined) {
        yield* OrchestrationMcp.requireAdvertisedModel(provider, model);
      }
      const options = yield* OrchestrationMcp.validateModelOptions(
        provider,
        model,
        requestedSelection.options,
        typeof solo === "object" && solo.exactOptions,
        optionCatalogModel,
      );
      return options === undefined || options === requestedSelection.options
        ? requestedSelection
        : { ...requestedSelection, options };
    });
    const checked = validateSelection(yield* registry.getProviders);
    validatedModelSelection = yield* cwd === undefined
      ? checked
      : checked.pipe(
          Effect.catchIf(
            (error) => error.code === "model_unavailable",
            () =>
              Project.ProjectService.pipe(
                Effect.flatMap((projects) => projects.workspaceScanDirectory(cwd)),
                Effect.flatMap((scanCwd) =>
                  registry.refreshWorkspaceSnapshot({ instanceId, cwd, scanCwd }),
                ),
                Effect.flatMap(validateSelection),
              ),
          ),
        );
  }
  const projectSettings =
    replaying || project === undefined
      ? undefined
      : yield* ServerSettings.ServerSettingsService.pipe(
          Effect.flatMap((settings) => settings.getSettings),
          Effect.mapError(unavailable),
          Effect.map((settings) => resolveProjectSettings(settings, projectId, project).settings),
        );
  // An outside caller that names no workspace follows the new-threads-in-a-worktree
  // default, as the composer does.
  const requestedStrategy =
    input.scratch !== true &&
    workspaceStrategy === undefined &&
    caller === undefined &&
    project !== undefined &&
    projectSettings !== undefined &&
    (projectSettings.defaultThreadEnvMode ??
      (yield* projectFileThreadEnvMode(project.workspaceRoot))) === "worktree"
      ? yield* defaultWorktreeStrategy(project.workspaceRoot)
      : workspaceStrategy;
  // An omitted startFromOrigin follows the new-worktree setting, as the composer and
  // t3_worktree_handoff do. Otherwise a stale local branch silently becomes the base.
  const strategy =
    projectSettings !== undefined &&
    requestedStrategy?.type === "worktree" &&
    requestedStrategy.startFromOrigin === undefined
      ? {
          ...requestedStrategy,
          startFromOrigin: projectSettings.newWorktreesStartFromOrigin,
        }
      : requestedStrategy;
  // Reject unresolved base refs and blocked branch names before accepting a launch; worktree provisioning happens later.
  if (!replaying && strategy?.type === "worktree")
    yield* ThreadLaunch.ThreadLaunchService.pipe(
      Effect.flatMap((launches) =>
        launches.checkWorktreeBase({ projectId, workspaceStrategy: strategy }),
      ),
      Effect.mapError(
        (error) =>
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `${error.message} No thread was created. ${worktreeCheckHint(error, strategy)}`,
          }),
      ),
    );
  // A caller outside a thread has nothing to inherit, so it starts with the
  // project's effective defaults, as the composer does. Its mode stays
  // within the ceiling it was approved with.
  const projectDefaults = caller === undefined ? projectSettings : undefined;
  const modelSelection =
    launchedModel ??
    validatedModelSelection ??
    caller?.modelSelection ??
    (projectDefaults
      ? resolveNewThreadModelSelection({
          defaultSelection: projectDefaults.defaultModelSelection,
          fallbackSelection: projectDefaults.fallbackModelSelection,
          providers: yield* ProviderRegistry.ProviderRegistry.pipe(
            Effect.flatMap((registry) => registry.getProviders),
          ),
          settings: projectDefaults,
          projectId,
          now: DateTime.toEpochMillis(yield* DateTime.now),
        }).selection
      : null) ??
    undefined;
  if (modelSelection === undefined)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "Pass modelSelection: the project has no default model. orchestrator_capabilities lists providers and models.",
    });
  let startedRuntimeMode =
    projectDefaults !== undefined && input.runtimeMode === undefined
      ? yield* resolveRuntimeMode(runtimeMode, projectDefaults.defaultRuntimeMode).pipe(
          Effect.orElseSucceed(() => runtimeMode),
        )
      : runtimeMode;
  if (!replaying) {
    const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
    startedRuntimeMode = yield* resolveRuntimeMode(startedRuntimeMode, input.runtimeMode, {
      modelSelection,
      supportedRuntimeModes: providers.find(
        (provider) => provider.instanceId === modelSelection.instanceId,
      )?.supportedRuntimeModes,
    });
  }
  const launch = ThreadMessageIntake.launchThread({
    commandId,
    threadId,
    projectId,
    title: firstLineTitle(input.title) ?? input.title,
    ...(input.generateTitle === undefined ? {} : { generateTitle: input.generateTitle }),
    ...(input.generateTitle === true ? {} : { titleRenamed: true }),
    modelSelection,
    runtimeMode: startedRuntimeMode,
    interactionMode,
    ...(caller?.toolOverrides === undefined ? {} : { toolOverrides: caller.toolOverrides }),
    workspaceStrategy: strategy ?? { type: "root" },
    ...(!input.message?.trim() && attachments.length === 0
      ? {}
      : {
          initialMessage: {
            messageId,
            ...(caller === undefined ? {} : { senderThreadId: caller.id }),
            text: input.message ?? "",
            attachments,
            ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
          },
        }),
    createdBy: "agent",
    creationSource: "mcp",
    ...(linkOrigin === undefined ? {} : { linkOrigin }),
    // Kept only alongside linkOrigin: thread.create drops it otherwise.
    ...(input.delegatedFrom === undefined ? {} : { delegatedFrom: input.delegatedFrom }),
    // A link's word for it, like `delegatedFrom`: nothing else may name a run.
    ...(linkOrigin === undefined || input.workflowRun === undefined
      ? {}
      : { workflowRun: input.workflowRun }),
  }).pipe(
    Effect.mapError((error) => {
      if (error._tag === "AttachmentClaimError") {
        return new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: error.message,
        });
      }
      if (error._tag === "ThreadManagementProviderInstanceDisabledError") {
        return new OrchestratorMcpFailure({
          code: "invalid_request",
          message: error.message,
        });
      }
      // The administrator's ceiling refuses the mode; say so rather than "unavailable".
      if (error._tag === "ThreadLaunchError" && isAboveCeilingError(error.cause)) {
        return new OrchestratorMcpFailure({
          code: "invalid_request",
          message: error.cause.message,
        });
      }
      return unavailable();
    }),
  );
  return (
    chorusStore === undefined
      ? launch
      : chorusStore.withProfileLock(
          assertChorusProjectUncovered(chorusStore, projectId, scope.environmentId).pipe(
            Effect.andThen(launch),
          ),
        )
  ).pipe(
    Effect.flatMap(
      Effect.fnUntraced(function* (result) {
        const thread = result.projection.thread;
        const run = result.projection.runs.find((run) => run.userMessageId === messageId);
        if (solo === undefined && caller !== undefined && !replaying && !result.resumed)
          yield* SpawnGroup.groupSpawnedThread(scope, context.threads, caller.id, (group) =>
            SpawnGroup.joinSpawnGroup(context.threads, thread.id, group),
          );
        const link = McpInvocationContext.threadLinkFor(scope, thread.id, thread.title);
        if (input.notifyOnCompletion === true && caller !== undefined && run !== undefined)
          yield* notifyWhenLaunchEnds({
            callerId: caller.id,
            threadId: thread.id,
            projectId: thread.projectId,
            runId: run.id,
            link,
          });
        return {
          threadId: thread.id,
          link,
          projectId: thread.projectId,
          modelSelection: thread.modelSelection,
          runId: run?.id ?? null,
          status: run?.status ?? null,
        };
      }),
    ),
  );
});

const performLaunch = (...args: Parameters<typeof prepareLaunch>) =>
  prepareLaunch(...args).pipe(Effect.flatten);

const launchThread = (requiresChorus: boolean) =>
  McpToolAccess.startsThreads(
    (input: ThreadLaunchParameters) => input,
    (input, modes) => performLaunch(requiresChorus ? "chorus" : undefined, input, modes),
    // The launched thread carries the caller's link, if it has one.
    "stamped",
    requiresChorus
      ? (scope) =>
          McpInvocationContext.forwardedChorus(scope) === undefined
            ? Effect.fail(
                new OrchestratorMcpFailure({
                  code: "capability_denied",
                  message: "This tool belongs to the active primary thread of a linked Chorus.",
                }),
              )
            : Effect.void
      : (scope, input) =>
          input.scratch === true &&
          (input.delegatedFrom !== undefined || input.workflowRun !== undefined) &&
          (input.environmentId !== undefined || scope.client?.linked === true)
            ? Effect.fail(
                new OrchestratorMcpFailure({
                  code: "capability_denied",
                  message: "A linked Scratch launch cannot claim delegated or workflow ownership.",
                }),
              )
            : isStandaloneScratch(input) &&
                ((input.environmentId !== undefined && McpInvocationContext.chorusOnly(scope)) ||
                  McpInvocationContext.forwardedChorus(scope) !== undefined)
              ? Effect.void
              : assertChorusUsesDelegateTask(scope),
  );

type DuetSoloParameters = typeof DuetSoloToolkit.tools.duet_solo_launch.parametersSchema.Type;

const resolveDuetSoloProject = Effect.fn("ProjectMcp.resolveDuetSoloProject")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  args: Pick<
    DuetSoloParameters,
    | "repositoryKey"
    | "repositoryScope"
    | "replicaSource"
    | "verifiedProjectId"
    | "verifiedBaseRevision"
    | "automaticPlacement"
    | "isolation"
    | "repositories"
  >,
) {
  const { repositoryKey, repositoryScope, verifiedProjectId, automaticPlacement, replicaSource } =
    args;
  const isolation = args.isolation ?? "worktree";
  if (args.repositories !== undefined && isolation !== "worktree") {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: 'Repositories apply only with isolation "worktree". No Solo was created.',
    });
  }
  if (repositoryScope !== undefined && isolation === "worktree") {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "A linked worktree would widen this nested workspace to the repository root. No Solo was created.",
    });
  }
  const resolver = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const path = yield* Path.Path;
  const projects = yield* Project.ProjectService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const listed = yield* projects.listShells().pipe(Effect.mapError(unavailable));
  const matches = yield* Effect.filter(
    listed,
    (project) => {
      if (
        automaticPlacement === undefined &&
        verifiedProjectId !== undefined &&
        project.id !== verifiedProjectId
      )
        return Effect.succeed(false);
      return soloRepositoryMatch(project.workspaceRoot, resolver, path).pipe(
        Effect.map((match) =>
          repositoryKey === undefined
            ? verifiedProjectId !== undefined && isolation !== "worktree" && match === undefined
            : match?.repositoryKey === repositoryKey && match.repositoryScope === repositoryScope,
        ),
      );
    },
    { concurrency: 4 },
  );
  const project = matches.length === 1 ? matches[0] : undefined;
  if (
    project === undefined ||
    (verifiedProjectId !== undefined && project.id !== verifiedProjectId) ||
    (yield* folders.isScratchProject(project.id))
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        matches.length > 1
          ? `Several projects on the linked machine match ${repositoryKey}. Register only one counterpart for this repository.`
          : `No registered Git project on the linked machine matches ${repositoryKey}. Register its checkout and verify both Git remotes.`,
    });
  }
  const sender = soloSender(scope);
  if (
    (replicaSource !== undefined && replicaSource.environmentId !== sender?.environmentId) ||
    (replicaSource !== undefined &&
      automaticPlacement !== undefined &&
      replicaSource.projectId !== automaticPlacement.sourceProjectId)
  )
    return yield* soloDenied;
  const captains = yield* Effect.serviceOption(CaptainStore.CaptainStore);
  const unavailableReplica = new OrchestratorMcpFailure({
    code: "invalid_request",
    message:
      "The linked checkout must be unassigned or a Fleet replica of the Duet's source project.",
  });
  if (sender === undefined || Option.isNone(captains)) return yield* unavailableReplica;
  const store = captains.value;
  const [[fleet], covered] = yield* store.reconcileFleetProjects(scope.environmentId).pipe(
    Effect.andThen(
      Effect.all([
        store.listFleetProjects(scope.environmentId, project.id),
        store.hasCompetingProjectCoverage(project.id),
      ]),
    ),
    Effect.mapError(() => unavailableReplica),
  );
  const sourceProjectId = replicaSource?.projectId ?? automaticPlacement?.sourceProjectId;
  if (
    covered ||
    !canUseFleetReplica(
      fleet,
      sourceProjectId === undefined
        ? undefined
        : {
            environmentId: sender.environmentId,
            projectId: sourceProjectId,
          },
    )
  )
    return yield* unavailableReplica;
  if (
    replicaSource !== undefined &&
    isolation === "worktree" &&
    args.verifiedBaseRevision === undefined
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "A linked replica worktree requires a source commit. Upgrade the sending machine and retry.",
    });
  }
  if (automaticPlacement !== undefined) {
    const unavailableWorkspace = new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Automatic placement requires a plain worktree in the matching Duet project.",
    });
    if (
      isolation !== "worktree" ||
      args.repositories !== undefined ||
      repositoryKey === undefined ||
      args.verifiedBaseRevision === undefined ||
      !EXACT_COMMIT_SHA.test(args.verifiedBaseRevision)
    )
      return yield* unavailableWorkspace;
    const taskFolders = yield* TaskFolders.TaskFolders;
    const [plan, sdk] = yield* Effect.all(
      [
        taskFolders.plan({ projectId: project.id }),
        automaticPlacement.iosSimulatorSdk === true
          ? readFleetProjectProbe(store, scope.environmentId, {
              verifyIosSimulatorSdk: true,
            }).pipe(Effect.map(({ iosSimulatorSdk }) => iosSimulatorSdk))
          : Effect.succeed(null),
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.mapError(() => unavailableWorkspace));
    if (plan !== null || (automaticPlacement.iosSimulatorSdk === true && sdk === null))
      return yield* unavailableWorkspace;
  }
  return project;
});

const duetLaunchProviders = Effect.fn("ProjectMcp.duetLaunchProviders")(function* (
  selection: ModelSelection,
  placement: DuetSoloParameters["automaticPlacement"],
) {
  const adapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  if (placement !== undefined) {
    const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
    if (
      !providers.some(
        (provider) =>
          provider.instanceId === selection.instanceId && provider.driver === placement.driverKind,
      )
    )
      return yield* new OrchestratorMcpFailure({
        code: "provider_unavailable",
        message: "The exact provider instance and driver are not registered here.",
      });
  }
  return { duetAdapters: yield* adapters.list(), exactOptions: placement !== undefined };
});

const preflightDuetSolo = Effect.fn("ProjectMcp.preflightDuetSolo")(function* (
  input: typeof DuetSoloToolkit.tools.duet_solo_preflight.parametersSchema.Type,
  modes: McpToolAccess.StartedModes,
) {
  const context = yield* readCaller();
  if (
    soloSender(context.scope) === undefined ||
    input.automaticPlacement === undefined ||
    input.verifiedBaseRevision === undefined
  )
    return yield* soloDenied;
  const project = yield* resolveDuetSoloProject(context.scope, input);
  const providers = yield* duetLaunchProviders(input.modelSelection, input.automaticPlacement);
  const [load] = yield* Effect.all(
    [
      HostResources.readPlacementLoad(),
      prepareLaunch(
        providers,
        {
          title: project.title,
          projectId: project.id,
          modelSelection: input.modelSelection,
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
          verifiedBaseRevision: input.verifiedBaseRevision,
          workspaceStrategy: {
            type: "worktree",
            baseRef: input.verifiedBaseRevision,
            startFromOrigin: false,
          },
        },
        modes,
      ),
      context.threads
        .isProviderInstanceEnabledForProject({
          projectId: project.id,
          instanceId: input.modelSelection.instanceId,
        })
        .pipe(
          Effect.flatMap((enabled) =>
            enabled
              ? Effect.void
              : Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "provider_unavailable",
                    message: "This provider instance is disabled for the linked project.",
                  }),
                ),
          ),
        ),
    ],
    { concurrency: "unbounded" },
  );
  const journal = yield* DuetSoloJournal.DuetSoloJournal;
  return { projectId: project.id, ...load, assignments: yield* journal.placementLoad };
});

const launchDuetSolo = Effect.fn("ProjectMcp.launchDuetSolo")(function* (
  input: typeof DuetSoloToolkit.tools.duet_solo_launch.parametersSchema.Type & {
    readonly receiptId?: string;
    readonly lineage?: (typeof DuetSoloToolkit.tools.duet_solo_restart.parametersSchema.Type)["lineage"];
  },
  modes: McpToolAccess.StartedModes,
) {
  const journal = yield* DuetSoloJournal.DuetSoloJournal;
  const context = yield* readCaller();
  const { clientRequestId, receiptId, lineage, ...argsToLaunch } = input;
  return yield* journal.receive(
    context.scope,
    clientRequestId,
    receiptId,
    lineage === undefined ? argsToLaunch : { ...argsToLaunch, lineage },
    (commandId, sender, accepted) =>
      Effect.gen(function* () {
        const previous = yield* context.threads
          .getThreadShell(ThreadId.make(commandId))
          .pipe(Effect.mapError(unavailable));
        if (previous !== null) {
          yield* assertSameLink(context, previous);
          yield* assertTargetWithinLimits(context.limits, previous);
        }
        if (accepted !== null) {
          if (previous === null || previous.deletedAt !== null) {
            return yield* new OrchestratorMcpFailure({
              code: "thread_not_found",
              message: "The Solo accepted for this request was deleted.",
            });
          }
          return {
            ...accepted,
            link: McpInvocationContext.threadLinkFor(context.scope, previous.id, previous.title),
          };
        }
        if (previous !== null) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "This Solo predates argument verification. Open its existing thread.",
          });
        }
        const { isolation = "worktree", repositories } = argsToLaunch;
        if (
          lineage !== undefined &&
          (isolation !== "worktree" ||
            lineage.previous.environmentId === context.scope.environmentId)
        ) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "A linked Solo restart requires a fresh worktree on a different host.",
          });
        }
        const project = yield* resolveDuetSoloProject(context.scope, argsToLaunch);
        const {
          repositoryKey: _key,
          repositoryScope: _scope,
          replicaSource: _source,
          verifiedProjectId: _project,
          automaticPlacement: _placement,
          isolation: _isolation,
          repositories: _repositories,
          ...args
        } = argsToLaunch;
        const providers = yield* duetLaunchProviders(args.modelSelection, _placement);
        return yield* performLaunch(
          providers,
          {
            ...args,
            clientRequestId,
            projectId: project.id,
            delegatedFrom: sender,
            workspaceStrategy:
              isolation === "shared"
                ? { type: "root" }
                : {
                    type: "worktree",
                    baseRef: args.verifiedBaseRevision ?? "HEAD",
                    startFromOrigin: false,
                    ...(repositories === undefined
                      ? {}
                      : { repositories: repositories.map((path) => ({ path })) }),
                  },
          },
          modes,
          commandId,
        );
      }),
  );
});

export const layerDuetSolo = McpToolAccess.toLayer(DuetSoloToolkit, {
  duet_solo_claim: McpToolAccess.startsThreads(
    (input: typeof DuetSoloToolkit.tools.duet_solo_claim.parametersSchema.Type) => input,
    Effect.fn("ProjectMcp.claimDuetSolo")(function* (input) {
      const sender = soloSender(yield* McpInvocationContext.McpInvocationContext);
      if (sender === undefined) return yield* soloDenied;
      const journal = yield* DuetSoloJournal.DuetSoloJournal;
      return yield* journal.claimPlacement(sender, input.token, input.expected);
    }),
    "stamped",
  ),
  duet_solo_preflight: McpToolAccess.startsThreads(
    (input: typeof DuetSoloToolkit.tools.duet_solo_preflight.parametersSchema.Type) => input,
    preflightDuetSolo,
    "stamped",
  ),
  duet_solo_launch: McpToolAccess.startsThreads(
    (input: typeof DuetSoloToolkit.tools.duet_solo_launch.parametersSchema.Type) => input,
    launchDuetSolo,
    "stamped",
  ),
  duet_solo_launch_durable: McpToolAccess.startsThreads(
    (input: typeof DuetSoloToolkit.tools.duet_solo_launch_durable.parametersSchema.Type) => input,
    launchDuetSolo,
    "stamped",
  ),
  duet_solo_restart: McpToolAccess.startsThreads(
    (input: typeof DuetSoloToolkit.tools.duet_solo_restart.parametersSchema.Type) => input,
    launchDuetSolo,
    "stamped",
  ),
  duet_solo_receipt: McpToolAccess.reads(
    (input: typeof DuetSoloToolkit.tools.duet_solo_receipt.parametersSchema.Type) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const journal = yield* DuetSoloJournal.DuetSoloJournal;
        return yield* journal.readReceipt(scope, input);
      }),
  ),
});

export const layer = McpToolAccess.toLayer(ProjectToolkit, {
  fleet_project_probe: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      if (scope.client?.linked !== true) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Fleet verification requires an authenticated peer link.",
        });
      }
      const store = yield* Effect.serviceOption(CaptainStore.CaptainStore);
      if (Option.isNone(store)) return yield* unavailable();
      return yield* readFleetProjectProbe(store.value, scope.environmentId, input).pipe(
        Effect.mapError(unavailable),
      );
    }),
  ),
  t3_thread_launch: McpToolAccess.afterForwarding(
    launchThread(false),
    (input, environmentId, launched) =>
      Effect.gen(function* () {
        const { scope, threads, caller } = yield* loadCaller();
        const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
        if (input.notifyOnCompletion === true && caller !== undefined && launched.runId !== null)
          yield* notifyWhenLaunchEnds(
            {
              callerId: caller.id,
              threadId: launched.threadId,
              projectId: launched.projectId,
              runId: launched.runId,
              link: launched.link,
            },
            environmentId,
          );
        // A task or a workflow step there belongs to its run here, not to a group.
        if (
          caller === undefined ||
          Option.isNone(forwarding) ||
          input.delegatedFrom !== undefined ||
          input.workflowRun !== undefined
        )
          return launched;
        yield* SpawnGroup.groupSpawnedThread(
          scope,
          threads,
          caller.id,
          (group) =>
            forwarding.value.call(scope, ThreadToolkit.tools.t3_thread_group, environmentId, {
              threadId: launched.threadId,
              action: "group",
              group,
            }),
          `${environmentId}:${launched.threadId}`,
        );
        return launched;
      }).pipe(Effect.orElseSucceed(() => launched)),
  ),
  chorus_solo_launch: launchThread(true),
  captain_scratch_launch: McpToolAccess.startsThreads(
    (input: typeof ProjectToolkit.tools.captain_scratch_launch.parametersSchema.Type) => input,
    ({ requestId, ...args }, modes) =>
      Effect.gen(function* () {
        const { scope, threads } = yield* readCaller();
        const lineage = yield* Effect.serviceOption(ScratchLineage);
        if (Option.isNone(lineage)) return yield* unavailable();
        return yield* lineage.value.receive(scope, requestId, args, threads, (commandId) =>
          performLaunch(undefined, { ...args, scratch: true }, modes, commandId),
        );
      }),
    "stamped",
  ),
  captain_scratch_receipt: McpToolAccess.reads(
    ({ requestId }: typeof ProjectToolkit.tools.captain_scratch_receipt.parametersSchema.Type) =>
      Effect.gen(function* () {
        const { scope, threads } = yield* readCaller();
        const lineage = yield* Effect.serviceOption(ScratchLineage);
        if (Option.isNone(lineage)) return yield* unavailable();
        return yield* lineage.value.readReceipt(scope, requestId, threads);
      }),
  ),

  t3_thread_import: McpToolAccess.startsThreads(
    (input) => input,
    (input, { runtimeMode, interactionMode, linkOrigin }) =>
      Effect.gen(function* () {
        // The receiving half of a move, which only arrives over a link.
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (scope.client?.linked !== true)
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Only a linked environment moving a thread here can import one.",
          });
        if (input.messages.some((message) => Option.isNone(DateTime.make(message.createdAt))))
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Every message needs a createdAt that is a date.",
          });
        const projects = yield* access;
        const project = yield* projects
          .getById(input.projectId)
          .pipe(Effect.mapError(unavailable), Effect.map(Option.getOrUndefined));
        if (project === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The project was not found.",
          });
        if (input.subagentBranches?.length && input.bundle === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Subagent branches require a Git bundle.",
          });
        if (input.worktreePath !== undefined && input.bundle !== undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "A bundle lands in a new worktree; omit worktreePath.",
          });
        const worktreePath =
          input.worktreePath === undefined
            ? undefined
            : yield* projectWorktreePath(project.workspaceRoot, input.worktreePath);
        const cwd = worktreePath ?? project.workspaceRoot;
        const registry = yield* ProviderRegistry.ProviderRegistry;
        const { instanceId, options } = input.modelSelection;
        let providers = yield* registry.getProviders;
        const workspaceSnapshot = providers
          .find((candidate) => candidate.instanceId === instanceId)
          ?.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
        if (runtimeMode !== "full-access" && options?.length && workspaceSnapshot === undefined) {
          const scanCwd = yield* projects.workspaceScanDirectory(cwd);
          providers = yield* registry.refreshWorkspaceSnapshot({ instanceId, cwd, scanCwd });
        }
        const provider = OrchestrationMcp.withWorkspaceModels(providers, cwd).find(
          (candidate) => candidate.instanceId === instanceId,
        );
        yield* refuseAgentModePick({
          callerRuntimeMode: runtimeMode,
          picked: input.modelSelection.options,
          descriptors: providerOptionDescriptors(provider),
          held: undefined,
        });
        // A mode this provider does not offer steps down, so the thread shows what it runs in.
        const offeredMode = yield* resolveRuntimeMode(runtimeMode, undefined, {
          modelSelection: input.modelSelection,
          supportedRuntimeModes: provider?.supportedRuntimeModes,
        });
        const imports = yield* ThreadImportService.ThreadImportService;
        const handoffs = yield* HandoffImport.HandoffImport;
        const bundle = input.bundle;
        const workspace =
          bundle === undefined
            ? undefined
            : handoffs.applyBundle({
                projectId: input.projectId,
                repoRoot: project.workspaceRoot,
                handoffId: input.source.handoffId,
                fenced: linkOrigin !== undefined && linkOriginIsFenced(linkOrigin),
                bundle,
                subagentBranches: input.subagentBranches,
                uploadOwner: McpInvocationContext.pendingUploadOwner(scope),
              });
        // A moved thread keeps its group only where Thread groups is on.
        const { group, ...moved } = input;
        return yield* imports
          .importThread({
            ...moved,
            ...(scope.threadGroups === true && group !== undefined ? { group } : {}),
            ...(worktreePath === undefined ? {} : { worktreePath }),
            runtimeMode: offeredMode,
            interactionMode,
            linkOrigin,
            ...(workspace === undefined ? {} : { workspace }),
          })
          .pipe(
            Effect.mapError((error) =>
              error._tag === "OrchestratorMcpFailure"
                ? error
                : new OrchestratorMcpFailure({
                    code:
                      error._tag === "ThreadImportProjectMismatchError" ||
                      error._tag === "ThreadImportOtherLinkError"
                        ? "invalid_request"
                        : "orchestration_error",
                    message: error.message,
                  }),
            ),
          );
      }),
    // A moved thread carries the link that moved it, like a launch.
    "stamped",
  ),
  t3_project_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const projects = yield* access;
      // Identities are resolved: linked environments find this side's project by repository.
      const page = yield* projects
        .listPage({ cursor: input.cursor ?? 0, limit: input.limit ?? 20 })
        .pipe(Effect.mapError(unavailable));
      return { ...page, projects: page.projects.map(yield* withSavedProjectSettings) };
    }),
  ),
  t3_project_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const projects = yield* access;
      const result = yield* projects.getById(input.projectId).pipe(Effect.mapError(unavailable));
      if (Option.isNone(result))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The project was not found.",
        });
      return (yield* withSavedProjectSettings)(result.value);
    }),
  ),
  t3_project_create: McpToolAccess.writesEnvironment(
    ({ workspaceRoot, ...input }) =>
      Effect.gen(function* () {
        const projects = yield* Project.ProjectService;
        if (workspaceRoot === undefined) {
          // Only updates record model defaults; reject defaults that creation would silently drop.
          if (
            (input.scripts?.length ?? 0) > 0 ||
            (input.trackedFolders?.length ?? 0) > 0 ||
            input.createWorkspaceRootIfMissing !== undefined ||
            (input.defaultModelSelection !== undefined && input.defaultModelSelection !== null)
          )
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "A project started from its title takes only a title; set scripts or defaultModelSelection afterwards with t3_project_update.",
            });
          const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
          const created = yield* folders
            .createNamedProject({
              name: input.title,
              ...(input.scripts === undefined ? {} : { scripts: input.scripts }),
            })
            .pipe(
              Effect.mapError(
                (error) =>
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: error.message,
                  }),
              ),
            );
          const project = yield* projects
            .getById(created.projectId)
            .pipe(
              Effect.mapError(unavailable),
              Effect.flatMap(
                Option.match({ onNone: () => Effect.fail(unavailable()), onSome: Effect.succeed }),
              ),
            );
          return {
            ...(yield* withSavedProjectSettingsAfterCreate)(project),
            ...(created.commitError === undefined ? {} : { commitError: created.commitError }),
          };
        }
        if (input.defaultModelSelection !== undefined && input.defaultModelSelection !== null)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "Creating a project does not set its default model; set defaultModelSelection afterwards with t3_project_update.",
          });
        const commandId = yield* newCommandId();
        const created = yield* projects
          .create({ ...input, workspaceRoot, commandId, projectId: ProjectId.make(commandId) })
          .pipe(Effect.mapError(projectFailure));
        return (yield* withSavedProjectSettingsAfterCreate)(created);
      }),
    // Linked work may bring the repository it works in; an existing
    // registered workspace is still refused.
    { linkedCallers: "allowed" },
  ),
  t3_project_update: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const projects = yield* Project.ProjectService;
      const updated = yield* projects
        .update({ ...input, commandId: yield* newCommandId() })
        .pipe(Effect.mapError(projectFailure));
      return (yield* withSavedProjectSettings)(updated);
    }),
  ),
  t3_project_delete: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
      if (yield* folders.isScratchProject(input.projectId))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            '"No project" is the built-in scratch project and cannot be deleted through MCP. The user can remove it in Settings.',
        });
      const projects = yield* Project.ProjectService;
      const clones = yield* ProjectCloneTracker.ProjectCloneTracker;
      return yield* mutateProjectWithClone(projects, clones, {
        ...input,
        type: "project.delete",
        commandId: yield* newCommandId(),
      }).pipe(Effect.mapError(projectFailure));
    }),
  ),
  t3_project_clone: McpToolAccess.writesEnvironment(
    (input) =>
      Effect.gen(function* () {
        const repositories = yield* Repositories.SourceControlRepositoryService;
        // Agents' MCP calls have their own long budget, and an aborted call interrupts git.
        return yield* repositories.cloneRepository(input, { timeoutMs: null }).pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: error.detail,
              }),
          ),
        );
      }),
    // An existing destination is never adopted.
    { linkedCallers: "allowed" },
  ),
});
