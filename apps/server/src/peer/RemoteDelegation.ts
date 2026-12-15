import {
  type Captain,
  AuthMcpClientAccess,
  CommandId,
  type EnvironmentId,
  type FleetExecutionCapabilities,
  type FleetProjectReplicaRef,
  type LinkedAssignmentResult,
  type ModelSelection,
  NodeId,
  OrchestratorMcpCapabilitiesInput,
  OrchestratorMcpCapabilitiesResult,
  OrchestratorMcpFailure,
  type OrchestratorMcpDelegateTaskInput,
  type OrchestratorMcpTaskCancelResult,
  type OrchestratorMcpThreadRun,
  type OrchestratorMcpThreadSendInput,
  type OrchestratorMcpThreadSendResult,
  type OrchestratorMcpThreadTimelineItem,
  type OrchestrationV2RemoteTaskChild,
  type OrchestrationV2Subagent,
  type ProjectId,
  type ProviderInstanceId,
  type ProviderInteractionMode,
  ProviderDriverKind,
  repositoryGroupingKeyOf,
  type RunId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";
import { withExecutedModelNote } from "@t3tools/provider-core/server/subagentProjection";
import { derive } from "@t3tools/provider-core/server/IdAllocator";

import {
  assertFleetSoloOwner,
  captainDelegationProject,
  soloRepositoryMatch,
} from "../captains/captainDelegation.ts";
import { formatCaptainCrewRules } from "../captains/captainTurnContext.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import {
  DuetSoloLaunchArguments,
  DuetSoloToolkit,
  ProjectToolkit,
} from "../mcp/toolkits/project/tools.ts";
import {
  providerOptionDescriptors,
  resolveInteractionMode,
  resolveRuntimeMode,
  taskPrompt,
  withoutAgentModePicks,
} from "../mcp/delegatedTaskModes.ts";
import { followUpOwnerRun } from "../orchestration-v2/CommandPolicy.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { forkParked } from "../serverActivation.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as CaptainStore from "../captains/CaptainStore.ts";
import * as DuetSoloJournal from "./DuetSoloJournal.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { ThreadLaunchResult } from "../captains/scratchLineageProtocol.ts";
import {
  DuetSoloReceiptResult,
  duetSoloReceiptTool,
  RecordAcceptedDuetSolo,
  soloCommandId,
  soloFingerprint,
  soloPayloadChanged,
  soloUnavailable,
} from "./duetSoloProtocol.ts";

/** How long one follow of a remote task waits on its thread there before checking again. */
const FOLLOW_WAIT_MS = 10 * 60 * 1_000;
const PENDING_WAIT_MS = 15 * 1_000;
/** A linked environment that stops answering is retried, backing off to this. */
const FOLLOW_MAX_BACKOFF = Duration.minutes(5);
/** A follower that hits this many defects in a row fails its task instead of retrying. */
const FOLLOW_MAX_DEFECTS = 3;
/** How a follower retries; tests step it by hand. */
export const FollowRetrySchedule = Context.Reference<Schedule.Schedule<unknown>>(
  "t3/peer/RemoteDelegation/FollowRetrySchedule",
  {
    defaultValue: () =>
      Schedule.exponential(Duration.seconds(2)).pipe(
        Schedule.modifyDelay(({ duration }) =>
          Effect.succeed(Duration.min(duration, FOLLOW_MAX_BACKOFF)),
        ),
      ),
  },
);

type ThreadScope = McpInvocationContext.McpThreadInvocationScope;
const decodeDuetSoloLaunchArguments = Schema.decodeEffect(DuetSoloLaunchArguments);
type SoloArguments = typeof DuetSoloLaunchArguments.Type;
type SoloPreflight = typeof DuetSoloToolkit.tools.duet_solo_preflight.successSchema.Type;
export type SoloLaunchSite = {
  readonly baseRevision: string;
  readonly modelSelection: ModelSelection;
  readonly driverKind: ProviderDriverKind;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
};
type SoloPlacement = {
  readonly localEligible: boolean;
  readonly local: Effect.Effect<NodeId, OrchestratorMcpFailure>;
  readonly remote?: SoloLaunchSite;
};
const localSoloCommandId = (threadId: ThreadId, key: string) =>
  CommandId.make(
    `command:mcp:${encodeURIComponent(threadId)}:duet-solo-local:${encodeURIComponent(key)}`,
  );
const soloRequestLock = (captain: Captain, key: string) => `request:${captain.id}:${key}`;

const GiB = 1024 ** 3;

function placementScore(
  load: Omit<SoloPreflight, "projectId">,
  elapsedMs: number,
  pending: number,
  weight: number,
) {
  if (
    load.ageMs < 0 ||
    load.ageMs + elapsedMs > 15_000 ||
    load.cpuUtilization === null ||
    load.cpuCount <= 0 ||
    load.totalMemoryBytes <= 0
  )
    return null;
  const memory = load.availableMemoryBytes / load.totalMemoryBytes;
  const disk = load.diskFreeBytes;
  if (
    load.cpuUtilization >= 0.95 ||
    memory <= 0.05 ||
    load.availableMemoryBytes < GiB ||
    (disk != null && disk < 2 * GiB) ||
    load.pressure === "severe"
  )
    return 0;
  return (
    (weight *
      Math.sqrt(load.cpuCount) *
      (1 - load.cpuUtilization) *
      Math.min(1, memory * 2, load.availableMemoryBytes / (8 * GiB)) *
      (disk == null ? 1 : Math.min(1, disk / (16 * GiB))) *
      (load.pressure === "elevated" ? 0.2 : 1)) /
    (1 + 2 * pending)
  );
}

/** `orchestrator_capabilities` there. Its toolkit imports this module, so it is described here. */
const RemoteCapabilitiesTool = Tool.make("orchestrator_capabilities", {
  parameters: OrchestratorMcpCapabilitiesInput,
  success: OrchestratorMcpCapabilitiesResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
});

/**
 * `delegate_task` to a linked environment. The task's child is an ordinary
 * thread there, launched through the link; the parent here records the task
 * like a local one, without a child thread, and a follower completes it when
 * the thread there ends, so the parent wakes as it would for a local child.
 */
export class RemoteDelegation extends Context.Service<
  RemoteDelegation,
  {
    readonly delegate: (
      scope: ThreadScope,
      input: OrchestratorMcpDelegateTaskInput & {
        readonly target: NonNullable<OrchestratorMcpDelegateTaskInput["target"]> & {
          readonly environmentId: EnvironmentId;
        };
      },
      scopedDuet?: Captain,
    ) => Effect.Effect<{ readonly taskId: NodeId }, OrchestratorMcpFailure>;
    readonly placeDuetSolo: (
      scope: ThreadScope,
      input: OrchestratorMcpDelegateTaskInput,
      placement: {
        readonly captain: Captain;
        readonly weights: Readonly<Record<string, number>> | undefined;
        readonly projectId: ProjectId;
        readonly parentRunId: RunId;
        readonly parentNodeId: NodeId;
        readonly parentTitle: string;
        readonly key: string;
        readonly legacyCommandId: CommandId;
        readonly prepare: (
          commandId: CommandId,
        ) => Effect.Effect<SoloPlacement, OrchestratorMcpFailure>;
        readonly restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
      },
    ) => Effect.Effect<
      { readonly taskId: NodeId; readonly remote: boolean },
      OrchestratorMcpFailure
    >;
    readonly withPinnedLocalSolo: (
      scope: ThreadScope,
      captain: Captain,
      key: string,
      launch: Effect.Effect<NodeId, OrchestratorMcpFailure>,
    ) => Effect.Effect<NodeId, OrchestratorMcpFailure>;
    /**
     * A `t3_thread_send` there that started or queued a run on the thread of
     * one of this thread's tasks that has its result: like a follow-up to a
     * finished child here, that run is a new task, whose id the send returns.
     * Any other send is returned as it came.
     */
    readonly followUp: (
      scope: McpInvocationContext.McpInvocationScope,
      environmentId: EnvironmentId,
      request: Pick<OrchestratorMcpThreadSendInput, "message" | "clientRequestId">,
      sent: OrchestratorMcpThreadSendResult,
    ) => Effect.Effect<OrchestratorMcpThreadSendResult, OrchestratorMcpFailure>;
    /**
     * Stops the task's thread there, then completes it here as cancelled. A
     * task that already has its result keeps it; its thread there is still
     * stopped, as cancelling a local task stops follow-up work on its child.
     */
    readonly cancel: (
      scope: ThreadScope,
      task: OrchestrationV2Subagent,
      input: {
        readonly reason?: string | undefined;
        readonly clientRequestId?: string | undefined;
      },
    ) => Effect.Effect<OrchestratorMcpTaskCancelResult, OrchestratorMcpFailure>;
    /**
     * The status of the task's run there, or null when it cannot be read: an
     * unreachable machine reads as no news rather than failing the read here.
     */
    readonly runStatus: (
      scope: ThreadScope,
      task: OrchestrationV2Subagent,
    ) => Effect.Effect<OrchestratorMcpThreadRun["status"] | null>;
    /**
     * Follows every open remote task until it ends, including after a
     * restart, and a finished one again when a Stop here owes it a stop there.
     */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/peer/RemoteDelegation") {}

/** The other side refused because the thread there runs above this caller's modes. */
const isModeRefusal = (error: OrchestratorMcpFailure) =>
  error.code === "runtime_mode_escalation_denied" ||
  error.code === "interaction_mode_escalation_denied";

/**
 * Refusals that following again cannot change: the link was revoked, expired
 * or forgotten, or the thread or run there is gone. Anything else (the other
 * machine asleep, a dropped route) is worth retrying.
 */
const isFinal = (error: OrchestratorMcpFailure) =>
  error.code === "capability_denied" ||
  error.code === "thread_not_found" ||
  error.code === "run_not_found";

const make = Effect.gen(function* () {
  const followRetry = yield* FollowRetrySchedule;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const soloJournal = yield* DuetSoloJournal.DuetSoloJournal;
  const peer = yield* PeerMcpClient.PeerMcpClient;
  const crypto = yield* Digest.Digest;
  const links = yield* PeerLinks.PeerLinks;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const hostResources = yield* Effect.serviceOption(HostResources.HostResources);
  const captainStore = yield* Effect.serviceOption(CaptainStore.CaptainStore);
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const hereId = yield* serverEnvironment.getEnvironmentId;
  // Followers live as long as this service, so shutting down stops them.
  const followers = yield* Scope.Scope;
  const legacyReservations = new Map<string, { environmentId: EnvironmentId; expiresAt: number }>();

  // One follower runs per open task and holds what it read across a wait of
  // up to FOLLOW_WAIT_MS, so it reads its own task, never the parent's whole
  // task list: a parent with thousands of tasks made every restart decode
  // that list once per open task at the same time and ran out of heap.
  const readTask = (parentThreadId: ThreadId, taskId: NodeId) =>
    threads
      .getThreadRecords(parentThreadId, ["subagents"], { subagentIds: [taskId] })
      .pipe(Effect.map(({ thread, subagents }) => ({ thread, task: subagents[0] })));

  /** The peer's project with this thread's repository, or the one the caller named. */
  const resolveRemoteProject = Effect.fn("RemoteDelegation.resolveRemoteProject")(function* (
    scope: ThreadScope,
    environmentId: EnvironmentId,
    parentProjectId: ProjectId,
    requested: ProjectId | undefined,
  ) {
    if (requested !== undefined) return requested;
    const here = yield* projects.getById(parentProjectId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    // The project's own identity is a one-minute cache that reads blank when
    // cold, so resolve it here, as the other side's t3_project_list does.
    const identity =
      here === undefined ? undefined : yield* repositoryIdentities.resolve(here.workspaceRoot);
    if (identity == null) {
      return yield* new OrchestratorMcpFailure({
        code: "target_required",
        message: "Pass target.projectId: this thread's project has no repository to match there.",
      });
    }
    const key = repositoryGroupingKeyOf(identity);
    const matches: Array<{ readonly id: ProjectId; readonly title: string }> = [];
    let cursor: number | null = 0;
    while (cursor !== null) {
      const listed: Tool.Success<typeof ProjectToolkit.tools.t3_project_list> =
        yield* forwarding.call(scope, ProjectToolkit.tools.t3_project_list, environmentId, {
          cursor,
          limit: 100,
        });
      matches.push(
        ...listed.projects.filter(
          (project) =>
            project.repositoryIdentity != null &&
            repositoryGroupingKeyOf(project.repositoryIdentity) === key,
        ),
      );
      cursor = listed.nextCursor;
    }
    if (matches.length === 1) return matches[0]!.id;
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        matches.length === 0
          ? `No project there has this repository (${key}). Pass target.projectId; t3_project_list with this environmentId lists them. To bring the repository there, use t3_project_clone and then t3_project_create with this environmentId.`
          : `Several projects there have this repository: ${matches.map((project) => `${project.title} (${project.id})`).join(", ")}. Pass target.projectId.`,
    });
  });

  const readSourceCheckout = (projectId: ProjectId) =>
    projects.getById(projectId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
      Effect.map((project) => (project?.deletedAt === null ? project.workspaceRoot : undefined)),
    );

  const resolveDuetSourceProject = Effect.fn("RemoteDelegation.resolveDuetSourceProject")(
    function* (
      scope: ThreadScope,
      captain: Captain,
      currentProjectId: ProjectId,
      target: OrchestratorMcpDelegateTaskInput["target"] & { environmentId: EnvironmentId },
      localProjectId: ProjectId | undefined,
      clientRequestId: string | undefined,
    ) {
      const selected = yield* captainDelegationProject({
        captain,
        currentProjectId,
        requestedProjectId: localProjectId,
      }).pipe(Effect.result);
      // A multi-project Duet whose parent sits in one scoped project must not
      // silently keep that project when the caller named a linked project
      // outside the local scope: journal recovery and the probe below find
      // the scoped source that matches the linked checkout.
      const implicitlyCurrent =
        selected._tag === "Success" &&
        localProjectId === undefined &&
        target.projectId !== undefined &&
        captain.scopedProjectIds.length > 1;
      if (selected._tag === "Success") {
        if (!implicitlyCurrent) return selected.success;
      } else if (target.projectId === undefined) {
        return yield* selected.failure;
      }

      if (clientRequestId !== undefined) {
        const existing = yield* soloJournal.findIntent(captain.id, clientRequestId);
        if (existing !== undefined)
          return (yield* soloJournal.getIntent(existing.commandId)).intent.sourceProjectId;
      }

      const nameSource = new OrchestratorMcpFailure({
        code: "invalid_request",
        message:
          "Name the Duet's source project as target.projectId to match a linked checkout automatically.",
      });
      if (links.disabled !== undefined) return yield* PeerForwarding.linkedEnvironmentsOff;
      const resolved = yield* links
        .resolve(target.environmentId)
        .pipe(Effect.mapError(() => nameSource));
      if (resolved.link.access === "read-only") {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `The link to ${resolved.link.label} is read-only. No work was sent.`,
        });
      }
      if (resolved.capabilities.duetSoloReplicaMatching !== true) return yield* nameSource;
      const probe = yield* forwarding.call(
        scope,
        ProjectToolkit.tools.fleet_project_probe,
        target.environmentId,
        { projectId: target.projectId, verifyWorkspace: true, verifyRepository: true },
      );
      const remote = probe.workspace?.repository;
      if (remote === undefined) return yield* nameSource;
      const matches = yield* Effect.filter(
        captain.scopedProjectIds,
        (projectId) =>
          Effect.gen(function* () {
            const checkout = yield* readSourceCheckout(projectId);
            if (checkout === undefined) return false;
            const repository = yield* soloRepositoryMatch(checkout, repositoryIdentities, path);
            return (
              repository?.repositoryKey === remote.repositoryKey &&
              repository.repositoryScope === remote.repositoryScope
            );
          }),
        { concurrency: 4 },
      );
      if (matches.length !== 1) return yield* nameSource;
      return matches[0]!;
    },
  );

  /** The instance there of the driver the caller named, preferring the one this thread runs on, as a task here does. */
  const resolveRemoteInstance = Effect.fn("RemoteDelegation.resolveRemoteInstance")(function* (
    scope: ThreadScope,
    environmentId: EnvironmentId,
    requested: {
      readonly driverKind: ProviderDriverKind;
      readonly providerInstanceId: ProviderInstanceId | undefined;
      readonly inheritedInstanceId: ProviderInstanceId;
    },
  ) {
    const { providers } = yield* forwarding.call(scope, RemoteCapabilitiesTool, environmentId, {});
    if (requested.providerInstanceId !== undefined) {
      const named = providers.find(
        (provider) => provider.providerInstanceId === requested.providerInstanceId,
      );
      if (named !== undefined && named.driverKind !== requested.driverKind) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Provider instance ${named.providerInstanceId} there uses driver ${named.driverKind}, not ${requested.driverKind}.`,
        });
      }
      return requested.providerInstanceId;
    }
    const candidates = providers.filter(
      (provider) => provider.driverKind === requested.driverKind && provider.canRunChildTask,
    );
    const chosen =
      candidates.find(
        (provider) => provider.providerInstanceId === requested.inheritedInstanceId,
      ) ?? (candidates.length === 1 ? candidates[0] : undefined);
    if (chosen === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: candidates.length > 1 ? "target_required" : "provider_unavailable",
        message:
          candidates.length > 1
            ? `Several instances of ${requested.driverKind} can run there. Select the intended target.providerInstanceId.`
            : `No instance of driver ${requested.driverKind} there can run a child task. orchestrator_capabilities with this environmentId lists its providers.`,
      });
    }
    return chosen.providerInstanceId;
  });

  /** Verifies the concrete execution target before any launch leaves this environment. */
  const verifyRemoteExecution = Effect.fn("RemoteDelegation.verifyRemoteExecution")(function* (
    scope: ThreadScope,
    environmentId: EnvironmentId,
    instanceId: ProviderInstanceId,
    model: string,
    required: NonNullable<OrchestratorMcpDelegateTaskInput["target"]>["requiredCapabilities"],
    projectId: ProjectId | undefined,
    nestedRepository: boolean,
    replicaSource: FleetProjectReplicaRef | undefined,
  ) {
    const replica = replicaSource !== undefined && projectId !== undefined;
    if (links.disabled !== undefined) {
      return yield* PeerForwarding.linkedEnvironmentsOff;
    }
    const resolved = yield* links.resolve(environmentId).pipe(
      Effect.mapError(
        (error) =>
          new OrchestratorMcpFailure({
            code: error.reason === "unknown_link" ? "invalid_request" : "orchestration_error",
            message: error.message,
          }),
      ),
    );
    const matchReplica =
      replicaSource !== undefined && resolved.capabilities.duetSoloReplicaMatching === true;
    if (resolved.link.access === "read-only") {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `The link to ${resolved.link.label} is read-only. No work was sent.`,
      });
    }
    if (replica && !matchReplica) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `Upgrade ${resolved.link.label} before selecting a linked Duet replica. No work was sent.`,
      });
    }
    if (resolved.capabilities.fleetProjectOwnership !== true) {
      if (required === undefined && !nestedRepository) return {};
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `Upgrade ${resolved.link.label} before requesting verified execution or a nested workspace. No work was sent.`,
      });
    }
    const remote = yield* forwarding.call(scope, RemoteCapabilitiesTool, environmentId, {
      search: model,
    });
    const provider = remote.providers.find(
      (candidate) => candidate.providerInstanceId === instanceId,
    );
    if (provider === undefined || !provider.canRunChildTask) {
      return yield* new OrchestratorMcpFailure({
        code: "provider_unavailable",
        message: `${resolved.link.label} cannot run a child task on provider instance ${instanceId}. orchestrator_capabilities with this environmentId lists verified providers.`,
      });
    }
    // Search lists at most a few substring matches; the launch there still validates an omitted model.
    if (
      !provider.models.some((candidate) => candidate.id === model) &&
      (provider.omittedModels ?? 0) === 0
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `${resolved.link.label} did not verify model ${model} on provider instance ${instanceId}. Choose a model returned by orchestrator_capabilities with this environmentId.`,
      });
    }
    const platform = resolved.descriptor.platform;
    const mismatches: string[] = [];
    if (required?.os !== undefined && platform.os !== required.os)
      mismatches.push(`os ${platform.os}, not ${required.os}`);
    if (required?.arch !== undefined && platform.arch !== required.arch)
      mismatches.push(`architecture ${platform.arch}, not ${required.arch}`);
    if (required?.machine !== undefined && platform.machine !== required.machine)
      mismatches.push(`machine ${platform.machine ?? "unknown"}, not ${required.machine}`);
    if (required?.wsl !== undefined && platform.wsl !== required.wsl)
      mismatches.push(
        platform.wsl === undefined
          ? "WSL status unverified; upgrade the target and retry"
          : platform.wsl
            ? "WSL, not a native Linux environment"
            : "not WSL",
      );
    if (required?.providerInstanceId !== undefined && instanceId !== required.providerInstanceId)
      mismatches.push("different provider instance than required");
    if (required?.model !== undefined && model !== required.model)
      mismatches.push("different model than required");
    if (
      required?.minimumAccess !== undefined &&
      AuthMcpClientAccess.literals.indexOf(resolved.link.access) <
        AuthMcpClientAccess.literals.indexOf(required.minimumAccess)
    ) {
      mismatches.push(
        `link access ${resolved.link.access}, not ${required.minimumAccess} or higher`,
      );
    }
    // The replica's local Fleet ID may differ. Its server checks the repository and base at launch.
    const verifyWorkspace =
      !matchReplica &&
      (required?.fleetProjectId !== undefined || required?.baseRevision !== undefined);
    let verifiedWorkspace: FleetExecutionCapabilities["workspace"];
    let iosSimulatorSdk: string | undefined;
    if (mismatches.length === 0 && (verifyWorkspace || required?.iosSimulatorSdk)) {
      if (verifyWorkspace && projectId === undefined && required?.fleetProjectId === undefined) {
        mismatches.push("select an explicit fleet project to verify a scoped Solo's workspace");
      } else {
        const probe = yield* forwarding.call(
          scope,
          ProjectToolkit.tools.fleet_project_probe,
          environmentId,
          {
            ...(projectId === undefined || !verifyWorkspace ? {} : { projectId }),
            ...(!verifyWorkspace || required?.fleetProjectId === undefined
              ? {}
              : { fleetProjectId: required.fleetProjectId }),
            verifyWorkspace,
            verifyIosSimulatorSdk: required?.iosSimulatorSdk === true,
          },
        );
        if (verifyWorkspace && (probe.project === null || probe.workspace === null)) {
          mismatches.push(
            probe.ambiguous
              ? "multiple registered replicas match"
              : "no verified workspace matches",
          );
        }
        if (
          verifyWorkspace &&
          required?.baseRevision !== undefined &&
          probe.workspace?.baseRevision !== required.baseRevision
        ) {
          mismatches.push("workspace HEAD does not match the required base commit");
        }
        if (required?.iosSimulatorSdk && probe.iosSimulatorSdk === null) {
          mismatches.push("iOS Simulator SDK not verified");
        }
        if (probe.workspace !== null && probe.project !== null) {
          verifiedWorkspace = {
            ...probe.workspace,
            projectId: probe.project.projectId,
            fleetProjectId: probe.project.fleetProjectId,
          };
        }
        iosSimulatorSdk = probe.iosSimulatorSdk ?? undefined;
      }
    }
    if (mismatches.length > 0) {
      return yield* new OrchestratorMcpFailure({
        code: "provider_unavailable",
        message: `${resolved.link.label} cannot run this task: ${mismatches.join("; ")}. No substitute environment, provider, account, or model was used.`,
      });
    }
    if (Option.isSome(captainStore)) {
      yield* captainStore.value
        .recordFleetEnvironmentCapabilities({
          environmentId,
          label: resolved.link.label,
          capabilities: {
            platform,
            access: resolved.link.access,
            ...(iosSimulatorSdk === undefined ? {} : { iosSimulatorSdk }),
            ...(verifiedWorkspace === undefined ? {} : { workspace: verifiedWorkspace }),
            providers: remote.providers.map((candidate) => ({
              providerInstanceId: candidate.providerInstanceId,
              driverKind: candidate.driverKind,
              models: candidate.models.map((remoteModel) => ({
                id: remoteModel.id,
                ...(remoteModel.label === undefined ? {} : { label: remoteModel.label }),
              })),
              canRunChildTask: candidate.canRunChildTask,
              constraints: candidate.constraints,
            })),
            concurrencyBudget: null,
            observedAt: DateTime.formatIso(yield* DateTime.now),
          },
        })
        .pipe(Effect.ignoreCause({ log: true }));
    }
    return matchReplica
      ? { verifiedProjectId: projectId, replicaSource }
      : { verifiedProjectId: verifiedWorkspace?.projectId };
  });

  const recordSolo = Effect.fn("RemoteDelegation.recordSolo")(function* (
    commandId: CommandId,
    intent: DuetSoloJournal.SoloIntent,
    launched: typeof ThreadLaunchResult.Type,
  ) {
    const expected = yield* soloCommandId(crypto, intent.sender, intent.lookup.clientRequestId);
    if (launched.threadId !== ThreadId.make(expected)) return yield* soloUnavailable;
    yield* soloJournal.updateIntent(commandId, { receipt: launched });
    const link = yield* links.get(intent.environmentId).pipe(Effect.orElseSucceed(Option.none));
    const parentThreadId = intent.sender.threadId;
    yield* threads
      .dispatch({
        type: "delegated_task.remote.request",
        commandId,
        parentThreadId,
        parentRunId: intent.parentRunId,
        parentNodeId: intent.parentNodeId,
        task: intent.task,
        ...(intent.title === undefined ? {} : { title: intent.title }),
        driver: ProviderDriverKind.make("remote"),
        modelSelection: launched.modelSelection,
        remoteChild: {
          environmentId: intent.environmentId,
          threadId: launched.threadId,
          projectId: launched.projectId,
          label: Option.getOrUndefined(link)?.label ?? intent.environmentId,
          title: intent.launchTitle,
          ...(launched.runId === null ? {} : { runId: launched.runId }),
        },
        completionWake: intent.completionWake,
      })
      .pipe(
        Effect.provideService(RecordAcceptedDuetSolo, {
          commandId,
          environmentId: intent.environmentId,
        }),
        Effect.tapError((cause) =>
          Effect.logWarning("remote-delegation.record-solo-failed", { parentThreadId, cause }),
        ),
        Effect.mapError(() => soloUnavailable),
      );
    const taskId = derive.delegatedTaskNode({ commandId });
    yield* followOne(parentThreadId, taskId).pipe(Effect.forkIn(followers));
    yield* soloJournal.updateIntent(commandId, { status: "recorded" });
    return { taskId };
  });

  const reconcileSolo = Effect.fn("RemoteDelegation.reconcileSolo")(function* (
    commandId: CommandId,
  ) {
    const { intent, status, receipt } = yield* soloJournal.getIntent(commandId);
    if (status === "recorded") return { taskId: derive.delegatedTaskNode({ commandId }) };
    if (status === "refused") return null;
    yield* soloJournal.updateIntent(commandId);
    const accepted =
      receipt ??
      (links.disabled === undefined
        ? yield* peer
            .call({
              environmentId: intent.environmentId,
              sender: intent.sender,
              senderCaptainKind: "duet",
              tool: duetSoloReceiptTool,
              arguments: intent.lookup,
              limits: { runtimeMode: "approval-required", interactionMode: "default" },
              success: DuetSoloReceiptResult,
            })
            .pipe(
              Effect.map(({ receipt }) => receipt),
              Effect.timeout("5 seconds"),
              Effect.orElseSucceed(() => null),
            )
        : null);
    return accepted === null ? null : yield* recordSolo(commandId, intent, accepted);
  });

  const refreshSolos = Effect.fn("RemoteDelegation.refreshSolos")(
    function* () {
      const pending = yield* soloJournal.pending;
      yield* Effect.forEach(
        pending,
        ({ commandId }) =>
          soloJournal
            .withLock(commandId, reconcileSolo(commandId))
            .pipe(
              Effect.catch(() =>
                Effect.logWarning("Could not reconcile linked Solo.", { commandId }),
              ),
            ),
        { concurrency: 8, discard: true },
      );
    },
    Effect.catch(() => Effect.logWarning("Could not scan for unconfirmed linked Solos.")),
  );

  const unconfirmedSolo = (key: string) =>
    new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `The linked Solo's launch is unconfirmed. Retry with the original arguments and clientRequestId ${JSON.stringify(key)} to check its receipt.`,
    });

  const recoverSolo = Effect.fn("RemoteDelegation.recoverSolo")(function* (
    scope: ThreadScope,
    captain: Captain,
    key: string,
    fingerprint: string,
  ) {
    const existing = yield* soloJournal.findIntent(captain.id, key);
    if (existing === undefined) return null;
    if (existing.fingerprint !== fingerprint) return yield* soloPayloadChanged;
    const { intent } = yield* soloJournal.getIntent(existing.commandId);
    if (intent.sender.threadId !== scope.thread.threadId) {
      return yield* new OrchestratorMcpFailure({
        code: "parent_not_active",
        message: "This linked Solo belongs to an earlier Duet conversation.",
      });
    }
    if (existing.status === "refused") {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The linked Solo launch was refused. Use a new clientRequestId to launch it.",
      });
    }
    const recovered = yield* soloJournal.withLock(
      existing.commandId,
      reconcileSolo(existing.commandId),
    );
    return recovered ?? (yield* unconfirmedSolo(key));
  });

  const sendSolo = Effect.fn("RemoteDelegation.sendSolo")(function* (
    scope: ThreadScope,
    {
      captain,
      projectId,
      key,
      fingerprint,
      commandId,
      environmentId,
      parentRunId,
      parentNodeId,
      parentTitle,
      lineage,
      completionWake,
      title,
    }: {
      readonly captain: Captain;
      readonly projectId: ProjectId;
      readonly key: string;
      readonly fingerprint: string;
      readonly commandId: CommandId;
      readonly environmentId: EnvironmentId;
      readonly parentRunId: RunId;
      readonly parentNodeId: NodeId;
      readonly parentTitle: string;
      readonly lineage?: DuetSoloJournal.SoloIntent["lineage"];
      readonly completionWake: DuetSoloJournal.SoloIntent["completionWake"];
      readonly title?: string | undefined;
    },
    args: SoloArguments,
  ) {
    const intent: DuetSoloJournal.SoloIntent = {
      sender: { environmentId: hereId, threadId: scope.thread.threadId, title: parentTitle },
      environmentId,
      sourceProjectId: projectId,
      parentRunId,
      parentNodeId,
      task: args.message,
      ...(title === undefined ? {} : { title }),
      launchTitle: args.title,
      completionWake,
      ...(lineage === undefined ? {} : { lineage }),
      ...(args.automaticPlacement === undefined ? {} : { automaticPlacement: true as const }),
      lookup: {
        clientRequestId: yield* PeerForwarding.scopedRequestId(
          crypto,
          scope.thread.threadId,
          `delegate:${scope.thread.threadId}:${key}`,
        ),
        fingerprint: yield* soloFingerprint(
          crypto,
          lineage === undefined ? args : { ...args, lineage },
        ),
        receiptId: yield* random.uuidV4(),
      },
    };
    return yield* soloJournal.withLock(
      commandId,
      Effect.gen(function* () {
        yield* soloJournal.saveIntent(
          captain.id,
          key,
          commandId,
          fingerprint,
          intent,
          args.automaticPlacement !== undefined,
        );
        const forwardedScope = { ...scope, duetSoloProjectId: projectId };
        const launch = {
          ...args,
          clientRequestId: intent.lookup.clientRequestId,
          receiptId: intent.lookup.receiptId,
        };
        const launched = yield* (
          lineage === undefined
            ? forwarding.call(
                forwardedScope,
                DuetSoloToolkit.tools.duet_solo_launch_durable,
                environmentId,
                launch,
              )
            : forwarding.call(
                forwardedScope,
                DuetSoloToolkit.tools.duet_solo_restart,
                environmentId,
                { ...launch, lineage },
              )
        ).pipe(
          Effect.timeoutOrElse({
            duration: "30 seconds",
            orElse: () => Effect.fail(unconfirmedSolo(key)),
          }),
          Effect.result,
        );
        if (launched._tag === "Success")
          return yield* recordSolo(commandId, intent, launched.success);
        const failure = launched.failure;
        const refusal = PeerMcpClient.PeerCallRefusal.is(failure) ? failure : undefined;
        if (
          refusal?.reason === "before_tool" ||
          refusal?.reason === "unsupported_tool" ||
          (refusal?.reason === "tool_error" && failure.code !== "orchestration_error")
        ) {
          yield* soloJournal.updateIntent(commandId, { status: "refused" });
          if (refusal?.reason === "unsupported_tool") {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Upgrade the linked machine before delegating a scoped Duet Solo there.",
            });
          }
          return yield* failure;
        }
        const recovered = yield* reconcileSolo(commandId);
        return recovered ?? (yield* unconfirmedSolo(key));
      }),
    );
  });

  const placeDuetSolo: RemoteDelegation["Service"]["placeDuetSolo"] = Effect.fn(
    "RemoteDelegation.placeDuetSolo",
  )(function* (scope, input, placement) {
    const { captain, projectId, key, restore } = placement;
    const { clientRequestId: _key, timeoutMs: _timeout, ...requested } = input;
    const fingerprint = yield* soloFingerprint(crypto, {
      placement: "automatic",
      ...requested,
      sourceProjectId: projectId,
    });
    const localCommandId = localSoloCommandId(scope.thread.threadId, key);
    return yield* soloJournal.withLock(
      soloRequestLock(captain, key),
      Effect.gen(function* () {
        const recovered = yield* restore(recoverSolo(scope, captain, key, fingerprint));
        if (recovered !== null) return { ...recovered, remote: true };
        for (const commandId of [localCommandId, placement.legacyCommandId]) {
          if (yield* threads.hasReceipt(commandId)) {
            return { taskId: derive.delegatedTaskNode({ commandId }), remote: false };
          }
        }
        const prepared = yield* restore(placement.prepare(localCommandId));
        const weight = (id: EnvironmentId) => placement.weights?.[id] ?? 50;
        const { remote } = prepared;
        const localEligible = prepared.localEligible && weight(hereId) > 0;
        const local =
          prepared.localEligible && !localEligible
            ? Effect.fail(
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message:
                    "No eligible linked host is available and this machine is set to Manual only. Ask the user which host to use.",
                }),
              )
            : prepared.local;
        if (remote === undefined || links.disabled !== undefined || Option.isNone(captainStore))
          return { taskId: yield* local, remote: false };
        const candidates = yield* restore(
          links.names().pipe(
            Effect.timeout("1 second"),
            Effect.orElseSucceed(() => []),
          ),
        );
        if (candidates.length === 0) return { taskId: yield* local, remote: false };
        const owner = yield* restore(
          captainStore.value.reconcileFleetProjects(hereId).pipe(
            Effect.andThen(captainStore.value.listFleetProjects(hereId, projectId)),
            Effect.map(([project]) => project),
            Effect.timeout("5 seconds"),
            Effect.orElseSucceed(() => undefined),
          ),
        );
        const required = input.target?.requiredCapabilities;
        if (
          owner?.ownerStatus !== "active" ||
          owner.owner?.environmentId !== hereId ||
          owner.owner.captainId !== captain.id ||
          owner.projectId !== projectId ||
          (required?.fleetProjectId !== undefined &&
            required.fleetProjectId !== owner.fleetProjectId)
        )
          return { taskId: yield* local, remote: false };
        const project = yield* projects.getById(projectId).pipe(Effect.orElseSucceed(Option.none));
        if (Option.isNone(project) || project.value.deletedAt !== null)
          return { taskId: yield* local, remote: false };
        const repository = yield* restore(
          soloRepositoryMatch(project.value.workspaceRoot, repositoryIdentities, path).pipe(
            Effect.timeout("3 seconds"),
            Effect.orElseSucceed(() => undefined),
          ),
        );
        if (repository === undefined || repository.repositoryScope !== undefined)
          return { taskId: yield* local, remote: false };

        const preflight = {
          repositoryKey: repository.repositoryKey,
          verifiedBaseRevision: remote.baseRevision,
          automaticPlacement: {
            sourceProjectId: projectId,
            ...(required?.fleetProjectId === undefined
              ? {}
              : { fleetProjectId: required.fleetProjectId }),
            driverKind: remote.driverKind,
            ...(required?.iosSimulatorSdk === true ? { iosSimulatorSdk: true } : {}),
          },
          modelSelection: remote.modelSelection,
          runtimeMode: remote.runtimeMode,
          interactionMode: remote.interactionMode,
        };
        const probeStartedAt = yield* Clock.currentTimeMillis;
        const [localLoad, peers, localAlwaysOn] = yield* restore(
          Effect.all(
            [
              !localEligible || Option.isNone(hostResources)
                ? Effect.succeed(null)
                : HostResources.readPlacementLoad().pipe(
                    Effect.provideService(HostResources.HostResources, hostResources.value),
                    Effect.timeout("5 seconds"),
                    Effect.orElseSucceed(() => null),
                  ),
              Effect.forEach(
                candidates,
                ({ environmentId }) =>
                  Effect.gen(function* () {
                    if (environmentId === hereId || weight(environmentId) <= 0) return null;
                    const {
                      descriptor: { platform, alwaysOn },
                      link,
                    } = yield* links.resolve(environmentId);
                    const neededAccess = AuthMcpClientAccess.literals.indexOf(
                      required?.minimumAccess ?? remote.runtimeMode,
                    );
                    const runAccess = AuthMcpClientAccess.literals.indexOf(remote.runtimeMode);
                    if (
                      link.access === "read-only" ||
                      AuthMcpClientAccess.literals.indexOf(link.access) <
                        Math.max(neededAccess, runAccess) ||
                      runAccess < neededAccess ||
                      (required?.os !== undefined && platform.os !== required.os) ||
                      (required?.arch !== undefined && platform.arch !== required.arch) ||
                      (required?.machine !== undefined && platform.machine !== required.machine) ||
                      (required?.wsl !== undefined && platform.wsl !== required.wsl) ||
                      (required?.iosSimulatorSdk === true && platform.os !== "darwin")
                    )
                      return null;
                    const load = yield* forwarding.call(
                      { ...scope, duetSoloProjectId: projectId },
                      DuetSoloToolkit.tools.duet_solo_preflight,
                      environmentId,
                      preflight,
                    );
                    return { environmentId, load, alwaysOn };
                  }).pipe(
                    Effect.timeout("5 seconds"),
                    Effect.catch((error) =>
                      Effect.logDebug("Excluded linked Duet Solo host", {
                        environmentId,
                        reason: "code" in error ? error.code : error._tag,
                      }).pipe(Effect.as(null)),
                    ),
                  ),
                { concurrency: "unbounded" },
              ),
              serverEnvironment.getDescriptor.pipe(
                Effect.timeout("5 seconds"),
                Effect.orElseSucceed(() => undefined),
                Effect.map((descriptor) => descriptor?.alwaysOn),
              ),
            ],
            { concurrency: "unbounded" },
          ),
        );

        const hosts = peers
          .filter((peer) => peer !== null)
          .map((peer) => ({
            ...peer,
            assignments: peer.load.assignments,
          }));
        if (localLoad !== null && localEligible) {
          hosts.unshift({
            environmentId: hereId,
            alwaysOn: localAlwaysOn,
            load: { ...localLoad, projectId },
            assignments: yield* soloJournal.placementLoad,
          });
        }
        const token = yield* random.uuidV4();
        const sender = { environmentId: hereId, threadId: scope.thread.threadId };
        const deadline = (yield* Clock.currentTimeMillis) + 3000;
        // A losing claimant re-scores against the destination's new count, never
        // replays a launch. Only a successful claim can create a durable intent.
        for (let attempt = 0; attempt < 12; attempt++) {
          const now = yield* Clock.currentTimeMillis;
          if (now >= deadline) break;
          const legacyCounts = new Map<EnvironmentId, number>();
          for (const [id, reservation] of legacyReservations) {
            if (reservation.expiresAt <= now) legacyReservations.delete(id);
            else
              legacyCounts.set(
                reservation.environmentId,
                (legacyCounts.get(reservation.environmentId) ?? 0) + 1,
              );
          }
          const score = (host: (typeof hosts)[number]) =>
            (placementScore(
              host.load,
              now - probeStartedAt,
              host.assignments ?? legacyCounts.get(host.environmentId) ?? 0,
              weight(host.environmentId),
            ) ?? 0) * (host.alwaysOn === false ? 0.5 : 1);
          const winner = hosts.toSorted(
            (a, b) =>
              score(b) - score(a) ||
              Number(b.environmentId === hereId) - Number(a.environmentId === hereId) ||
              a.environmentId.localeCompare(b.environmentId),
          )[0];
          if (winner === undefined || score(winner) <= 0) break;
          const { environmentId, assignments } = winner;
          const claim = (expected: number | null) =>
            environmentId === hereId
              ? soloJournal.claimPlacement(sender, token, expected)
              : forwarding.call(
                  { ...scope, duetSoloProjectId: projectId },
                  DuetSoloToolkit.tools.duet_solo_claim,
                  environmentId,
                  {
                    token,
                    expected,
                    runtimeMode: remote.runtimeMode,
                    interactionMode: remote.interactionMode,
                  },
                );
          const release = claim(null).pipe(
            Effect.interruptible,
            Effect.timeout(1000),
            Effect.ignore,
          );
          if (assignments === undefined) {
            legacyReservations.set(token, { environmentId, expiresAt: now + 20_000 });
          } else {
            const result = yield* restore(
              claim(assignments).pipe(Effect.timeout(Math.min(1200, deadline - now))),
            ).pipe(
              Effect.onError(() => release),
              Effect.orElseSucceed(() => null),
            );
            if (result === null) {
              hosts.splice(hosts.indexOf(winner), 1);
              continue;
            }
            if (!result.accepted) {
              winner.assignments = result.load;
              continue;
            }
          }
          return yield* Effect.gen(function* () {
            yield* Effect.annotateCurrentSpan({
              "solo.environmentId": environmentId,
              "solo.placement": environmentId === hereId ? "local" : "linked",
            });
            if (environmentId === hereId) return { taskId: yield* local, remote: false };
            const commandId = CommandId.make(
              `command:mcp:${encodeURIComponent(scope.thread.threadId)}:duet-solo:${encodeURIComponent(environmentId)}:${encodeURIComponent(key)}`,
            );
            const args = yield* decodeDuetSoloLaunchArguments({
              ...preflight,
              title: input.title ?? placement.parentTitle,
              message: taskPrompt({
                ...input,
                task: `${formatCaptainCrewRules(captain, "")}\n\n${input.task}`,
              }),
              isolation: "worktree",
              verifiedProjectId: winner.load.projectId,
            }).pipe(
              Effect.mapError(
                () =>
                  // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field; agents receive only this safe detail
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "The linked Solo launch arguments exceed the supported limits.",
                  }),
              ),
            );
            return {
              ...(yield* restore(
                sendSolo(
                  scope,
                  {
                    ...placement,
                    commandId,
                    environmentId,
                    fingerprint,
                    title: input.title,
                    completionWake: input.mode === "wait" ? "settled_only" : "always",
                  },
                  args,
                ),
              )),
              remote: true,
            };
          }).pipe(
            Effect.onExit((exit) => {
              if (assignments === undefined) {
                legacyReservations.delete(token);
                if (exit._tag === "Success")
                  legacyReservations.set(exit.value.taskId, {
                    environmentId,
                    expiresAt: now + 20_000,
                  });
                return Effect.void;
              }
              return release;
            }),
          );
        }
        return { taskId: yield* local, remote: false };
      }),
    );
  });

  const withPinnedLocalSolo: RemoteDelegation["Service"]["withPinnedLocalSolo"] = Effect.fn(
    "RemoteDelegation.withPinnedLocalSolo",
  )(function* (scope, captain, key, launch) {
    return yield* soloJournal.withLock(
      soloRequestLock(captain, key),
      Effect.gen(function* () {
        const previous = yield* soloJournal.findIntent(captain.id, key);
        if (
          (previous !== undefined &&
            (yield* soloJournal.getIntent(previous.commandId)).intent.automaticPlacement ===
              true) ||
          (yield* threads.hasReceipt(localSoloCommandId(scope.thread.threadId, key)))
        )
          return yield* soloPayloadChanged;
        return yield* launch;
      }),
    );
  });

  const delegate: RemoteDelegation["Service"]["delegate"] = Effect.fn("RemoteDelegation.delegate")(
    function* (scope, input, scopedDuet) {
      const parent = yield* threads.getThreadRecords(scope.thread.threadId, ["runs"]).pipe(
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field; any failed read is reported as thread not found
            new OrchestratorMcpFailure({
              code: "thread_not_found",
              message: "The calling thread was not found.",
            }),
        ),
      );
      const parentRun = parent.runs
        .filter(ThreadManagement.isActiveRun)
        .toSorted((left, right) => right.ordinal - left.ordinal)[0];
      if (
        parentRun === undefined ||
        parentRun.rootNodeId === null ||
        parentRun.providerInstanceId !== scope.thread.providerInstanceId
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "parent_not_active",
          message: "Delegated tasks require an active run owned by this MCP provider session.",
        });
      }
      const parentNodeId = parentRun.rootNodeId;
      const { target } = input;
      const chorusSolo = McpInvocationContext.chorusOnly(scope);
      const localProject =
        target.projectId !== undefined && scopedDuet?.scopedProjectIds.includes(target.projectId)
          ? target.projectId
          : undefined;
      const required = target.requiredCapabilities;
      const duetProjectId =
        scopedDuet === undefined
          ? undefined
          : yield* resolveDuetSourceProject(
              scope,
              scopedDuet,
              parent.thread.projectId,
              target,
              localProject,
              input.clientRequestId,
            );
      const isolation = input.isolation ?? (duetProjectId === undefined ? "shared" : "worktree");
      if (chorusSolo && (isolation !== "worktree" || target.projectId === undefined)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            target.projectId === undefined
              ? 'A linked Chorus Solo requires isolation "worktree" and target.projectId. If the user asked for work on the linked machine outside any project, use t3_thread_launch with environmentId and scratch: true. Do not use Scratch for project work.'
              : 'A linked Chorus Solo requires isolation "worktree" and target.projectId.',
        });
      }
      const key = input.clientRequestId ?? (yield* random.uuidV4());
      const commandId = CommandId.make(
        duetProjectId === undefined
          ? `command:mcp:${encodeURIComponent(scope.requestNamespace)}:remote-delegate:${encodeURIComponent(key)}`
          : `command:mcp:${encodeURIComponent(scope.thread.threadId)}:duet-solo:${encodeURIComponent(target.environmentId)}:${encodeURIComponent(key)}`,
      );
      const { clientRequestId: _key, timeoutMs: _timeout, ...requested } = input;
      const fingerprint =
        duetProjectId === undefined
          ? undefined
          : yield* soloFingerprint(crypto, { ...requested, sourceProjectId: duetProjectId });
      const checkExistingSolo =
        scopedDuet === undefined || fingerprint === undefined
          ? Effect.succeed(null)
          : recoverSolo(scope, scopedDuet, key, fingerprint);
      const retry = yield* checkExistingSolo;
      if (retry !== null) return retry;
      if (duetProjectId !== undefined && scopedDuet !== undefined) {
        if (Option.isNone(captainStore)) return yield* soloUnavailable;
        const store = captainStore.value;
        yield* store.reconcileFleetProjects(hereId).pipe(Effect.mapError(() => soloUnavailable));
        const project = yield* assertFleetSoloOwner(store, hereId, duetProjectId, scopedDuet);
        if (
          required?.fleetProjectId !== undefined &&
          required.fleetProjectId !== project.fleetProjectId
        ) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The requested Fleet project does not match the Duet's source project.",
          });
        }
      }
      let lineage:
        | {
            readonly assignmentId: ThreadId;
            readonly previous: {
              readonly environmentId: EnvironmentId;
              readonly threadId: ThreadId;
              readonly runId: RunId | null;
            };
          }
        | undefined;
      if (input.restartFromClientRequestId !== undefined) {
        const invalidRestart = new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Use a new key and a different host with worktree isolation to restart an accepted Solo for the same Duet project.",
        });
        if (
          scopedDuet === undefined ||
          isolation !== "worktree" ||
          key === input.restartFromClientRequestId
        )
          return yield* invalidRestart;
        const previous = yield* soloJournal.findIntent(
          scopedDuet.id,
          input.restartFromClientRequestId,
        );
        if (previous === undefined || previous.status === "refused") return yield* invalidRestart;
        const { intent, receipt } = yield* soloJournal.getIntent(previous.commandId);
        if (
          receipt === null ||
          intent.sourceProjectId !== duetProjectId ||
          intent.environmentId === target.environmentId
        )
          return yield* invalidRestart;
        lineage = {
          assignmentId: intent.lineage?.assignmentId ?? receipt.threadId,
          previous: {
            environmentId: intent.environmentId,
            threadId: receipt.threadId,
            runId: receipt.runId,
          },
        };
      }
      const sourceCheckout =
        duetProjectId === undefined ? undefined : yield* readSourceCheckout(duetProjectId);
      const repositoryMatch =
        sourceCheckout === undefined
          ? undefined
          : yield* soloRepositoryMatch(sourceCheckout, repositoryIdentities, path);
      if (
        duetProjectId !== undefined &&
        repositoryMatch === undefined &&
        (required?.fleetProjectId === undefined || isolation === "worktree")
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Select a registered Git checkout or explicitly link a fleet replica for root-workspace execution.",
        });
      }
      if (repositoryMatch?.repositoryScope !== undefined && isolation === "worktree") {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            'This nested project can use its exact linked checkout with isolation "shared". A worktree would start at the repository root.',
        });
      }
      // The provider and model inherit as they do for a task here. Another
      // provider there has no model to inherit, so the caller names one.
      const inherited = parent.thread.modelSelection;
      const parentRuntimeMode =
        duetProjectId === undefined
          ? parent.thread.runtimeMode
          : McpInvocationContext.runtimeModeWithinCeiling(
              parent.thread.runtimeMode,
              scope.runtimeModeCeiling,
            );
      const instanceId =
        target.driverKind === undefined
          ? (target.providerInstanceId ?? inherited.instanceId)
          : yield* resolveRemoteInstance(scope, target.environmentId, {
              driverKind: target.driverKind,
              providerInstanceId: target.providerInstanceId,
              inheritedInstanceId: inherited.instanceId,
            });
      const model =
        target.model ?? (instanceId === inherited.instanceId ? inherited.model : undefined);
      if (model === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "target_required",
          message: "Pass target.model from orchestrator_capabilities with this environmentId.",
        });
      }
      const remoteProjectId =
        duetProjectId === undefined
          ? yield* resolveRemoteProject(
              scope,
              target.environmentId,
              parent.thread.projectId,
              target.projectId,
            )
          : localProject === undefined
            ? target.projectId
            : undefined;
      const { verifiedProjectId, replicaSource } = yield* verifyRemoteExecution(
        scope,
        target.environmentId,
        instanceId,
        model,
        required,
        remoteProjectId,
        repositoryMatch?.repositoryScope !== undefined,
        duetProjectId === undefined || repositoryMatch === undefined
          ? undefined
          : { environmentId: hereId, projectId: duetProjectId },
      );
      const inheritedOptions =
        instanceId === inherited.instanceId && model === inherited.model
          ? inherited.options
          : undefined;
      // Only full access may pick an agent's own mode there, and the other side cannot see
      // that this thread already runs in one. Below that the task starts in the agent's default.
      const options =
        target.options ??
        (inheritedOptions === undefined ||
        (parentRuntimeMode === "full-access" &&
          (yield* links.get(target.environmentId).pipe(
            Effect.map((link) => Option.getOrUndefined(link)?.access === "full-access"),
            Effect.orElseSucceed(() => false),
          )))
          ? inheritedOptions
          : withoutAgentModePicks(
              inheritedOptions,
              providerOptionDescriptors(
                (yield* providerRegistry.getProviders).find(
                  (provider) => provider.instanceId === instanceId,
                ),
              ),
            ));
      // Modes asked for are checked against this thread. Omitted ones are left
      // to the other side, which inherits this thread's modes capped by the
      // link's access, so a narrower link still takes the task.
      const runtimeMode =
        input.runtimeMode === undefined || input.runtimeMode === "inherit"
          ? undefined
          : yield* resolveRuntimeMode(parentRuntimeMode, input.runtimeMode);
      const interactionMode =
        input.interactionMode === undefined || input.interactionMode === "inherit"
          ? undefined
          : yield* resolveInteractionMode(parent.thread.interactionMode, input.interactionMode);
      const task = taskPrompt(input);
      const title = input.title ?? parent.thread.title;
      const launchArgs = {
        title,
        modelSelection: { instanceId, model, ...(options === undefined ? {} : { options }) },
        ...(runtimeMode === undefined ? {} : { runtimeMode }),
        ...(interactionMode === undefined ? {} : { interactionMode }),
        message: task,
        clientRequestId: `delegate:${scope.thread.threadId}:${key}`,
      };
      if (scopedDuet !== undefined && duetProjectId !== undefined && fingerprint !== undefined) {
        return yield* soloJournal.withLock(
          soloRequestLock(scopedDuet, key),
          Effect.gen(function* () {
            const retry = yield* checkExistingSolo;
            if (retry !== null) return retry;
            if (yield* threads.hasReceipt(localSoloCommandId(scope.thread.threadId, key)))
              return yield* soloPayloadChanged;
            const { task: legacy } = yield* readTask(
              scope.thread.threadId,
              derive.delegatedTaskNode({ commandId }),
            ).pipe(Effect.mapError(() => soloUnavailable));
            if (legacy !== undefined) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "This Solo predates argument verification. Open its existing task.",
              });
            }
            const baseRevision =
              required?.baseRevision ??
              (isolation === "worktree" && sourceCheckout !== undefined
                ? yield* git
                    .resolveCommit({
                      cwd:
                        parent.thread.projectId === duetProjectId
                          ? (parent.thread.worktreePath ?? sourceCheckout)
                          : sourceCheckout,
                      revision: "HEAD",
                    })
                    .pipe(
                      Effect.map((base) => base.commitSha),
                      Effect.timeout("2 seconds"),
                      Effect.mapError(
                        () =>
                          // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field; agents receive only this safe detail
                          new OrchestratorMcpFailure({
                            code: "invalid_request",
                            message:
                              "Unable to resolve the Duet source checkout's HEAD. No work was sent.",
                          }),
                      ),
                    )
                : undefined);
            const { clientRequestId: _clientRequestId, ...resolved } = launchArgs;
            const args = yield* decodeDuetSoloLaunchArguments({
              ...resolved,
              ...repositoryMatch,
              ...(replicaSource === undefined ? {} : { replicaSource }),
              ...(verifiedProjectId === undefined ? {} : { verifiedProjectId }),
              ...(baseRevision === undefined ? {} : { verifiedBaseRevision: baseRevision }),
              isolation,
              repositories: input.repositories,
            }).pipe(
              Effect.mapError(
                () =>
                  // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field; agents receive only this safe detail
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "The linked Solo launch arguments exceed the supported limits.",
                  }),
              ),
            );
            return yield* sendSolo(
              scope,
              {
                captain: scopedDuet,
                projectId: duetProjectId,
                key,
                commandId,
                fingerprint,
                lineage,
                environmentId: target.environmentId,
                parentRunId: parentRun.id,
                parentNodeId,
                parentTitle: parent.thread.title,
                title: input.title,
                completionWake: input.mode === "wait" ? "settled_only" : "always",
              },
              args,
            );
          }),
        );
      }
      if (remoteProjectId === undefined) return yield* soloUnavailable;
      const projectId = remoteProjectId;
      const pinnedBaseRevision = target.requiredCapabilities?.baseRevision;
      // A pinned base starts the worktree at that commit. Without one it branches
      // from the peer project's default branch, fetching only its configured remote.
      const worktreeStrategy = (baseRef: string | undefined, startFromOrigin: boolean) => ({
        type: "worktree" as const,
        ...(baseRef === undefined ? {} : { baseRef }),
        startFromOrigin,
        ...(input.repositories === undefined
          ? {}
          : { repositories: input.repositories.map((path) => ({ path })) }),
      });
      const launched = yield* forwarding
        .call(
          scope,
          chorusSolo
            ? ProjectToolkit.tools.chorus_solo_launch
            : ProjectToolkit.tools.t3_thread_launch,
          target.environmentId,
          {
            ...launchArgs,
            projectId,
            ...(pinnedBaseRevision === undefined
              ? {}
              : { verifiedBaseRevision: pinnedBaseRevision }),
            ...(chorusSolo
              ? { workspaceStrategy: worktreeStrategy(pinnedBaseRevision ?? "HEAD", false) }
              : input.isolation === "worktree"
                ? {
                    workspaceStrategy:
                      pinnedBaseRevision === undefined
                        ? worktreeStrategy(undefined, true)
                        : worktreeStrategy(pinnedBaseRevision, false),
                  }
                : {}),
            // The thread there shows it is this thread's subagent, with a way back.
            delegatedFrom: {
              environmentId: hereId,
              threadId: parent.thread.id,
              title: parent.thread.title,
            },
          },
        )
        .pipe(
          Effect.catchIf(
            (error) =>
              input.isolation === "worktree" &&
              error.code === "invalid_request" &&
              error.message.includes("baseRef"),
            () =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message:
                  'This linked environment does not yet support isolation "worktree" on delegate_task. Update the peer, omit isolation, or use t3_thread_launch with environmentId and an explicit workspaceStrategy.baseRef.',
              }),
          ),
        );
      const link = yield* links.get(target.environmentId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      const remoteChild: OrchestrationV2RemoteTaskChild = {
        environmentId: target.environmentId,
        threadId: launched.threadId,
        ...(chorusSolo ? { projectId: launched.projectId } : {}),
        label: link?.label ?? target.environmentId,
        title,
        ...(launched.runId === null ? {} : { runId: launched.runId }),
      };
      const recorded = yield* threads
        .dispatch({
          type: "delegated_task.remote.request",
          commandId,
          parentThreadId: scope.thread.threadId,
          parentRunId: parentRun.id,
          parentNodeId,
          task,
          ...(input.title === undefined ? {} : { title: input.title }),
          // The driver runs there; this side only labels the task with it.
          driver: ProviderDriverKind.make("remote"),
          modelSelection: launched.modelSelection,
          remoteChild,
          completionWake: input.mode === "wait" ? "settled_only" : "always",
        })
        .pipe(
          // The cause goes to the log; the caller learns only that recording failed.
          Effect.tapError((cause) =>
            Effect.logWarning("remote-delegation.record-failed", {
              parentThreadId: scope.thread.threadId,
              cause,
            }),
          ),
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Unable to record the delegated task.",
              }),
          ),
          // Nothing here follows a thread the task was never recorded for, so stop it there.
          // A crash between the launch and this record still leaves it running there
          // until a retry with the same clientRequestId records it.
          Effect.tapError(() =>
            stopThere(followScope(scope.thread, remoteChild), remoteChild, "stop").pipe(
              Effect.ignoreCause({ log: true }),
            ),
          ),
        );
      const taskEvent = recorded.storedEvents.find(
        (stored) => stored.event.type === "subagent.updated",
      );
      const taskId =
        taskEvent?.event.type === "subagent.updated"
          ? taskEvent.event.payload.id
          : // A replayed request recorded the task the first time.
            yield* threads.getThreadRecords(scope.thread.threadId, ["subagents"]).pipe(
              Effect.map(
                ({ subagents }) =>
                  subagents.find((task) => task.remoteChild?.threadId === launched.threadId)?.id,
              ),
              Effect.orElseSucceed(() => undefined),
            );
      if (taskId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "The delegated task was not recorded.",
        });
      }
      yield* followOne(scope.thread.threadId, taskId).pipe(Effect.forkIn(followers));
      return { taskId };
    },
  );

  const followUp: RemoteDelegation["Service"]["followUp"] = Effect.fn("RemoteDelegation.followUp")(
    function* (scope, environmentId, request, sent) {
      // A steer joins a run that is already some task's, or no one's.
      if (scope.thread === undefined || (sent.delivery !== "started" && sent.delivery !== "queued"))
        return sent;
      const parentThreadId = scope.thread.threadId;
      const parent = yield* threads
        .getThreadRecords(parentThreadId, ["runs", "subagents"])
        .pipe(Effect.orElseSucceed(() => undefined));
      const isThere = (task: OrchestrationV2Subagent) =>
        task.remoteChild?.environmentId === environmentId &&
        task.remoteChild.threadId === sent.threadId;
      const finished = parent?.subagents.find((task) => isThere(task) && task.result !== null);
      // Bound as a follow-up here is: a background caller's foreground run may have ended.
      const parentRun = parent === undefined ? null : followUpOwnerRun(parent.runs);
      if (
        finished?.remoteChild === undefined ||
        finished.model === null ||
        parentRun === null ||
        parentRun.rootNodeId === null
      )
        return sent;
      // The message id there is the send's, so a retry that reached the same send records once.
      const commandId = CommandId.make(
        `command:remote-followup:${encodeURIComponent(parentThreadId)}:${encodeURIComponent(environmentId)}:${encodeURIComponent(sent.messageId)}`,
      );
      const recorded = yield* threads
        .dispatch({
          type: "delegated_task.remote.request",
          commandId,
          parentThreadId,
          parentRunId: parentRun.id,
          parentNodeId: parentRun.rootNodeId,
          task: request.message,
          ...(finished.title === null ? {} : { title: finished.title }),
          driver: finished.driver,
          modelSelection: { instanceId: finished.providerInstanceId, model: finished.model },
          remoteChild: {
            environmentId,
            threadId: sent.threadId,
            label: finished.remoteChild.label,
            runId: sent.runId,
          },
          completionWake: "always",
          ...(sent.delivery === "queued" ? { queued: true } : {}),
        })
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("remote-delegation.followup-record-failed", {
              parentThreadId,
              cause,
            }),
          ),
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message:
                  request.clientRequestId === undefined
                    ? "The message was sent, but its task was not recorded; read the thread for its answer instead of sending it again."
                    : "The message was sent, but its task was not recorded; send it again with the same clientRequestId to record it.",
              }),
          ),
        );
      const taskEvent = recorded.storedEvents.find(
        (stored) => stored.event.type === "subagent.updated",
      );
      const taskId =
        taskEvent?.event.type === "subagent.updated"
          ? taskEvent.event.payload.id
          : // A replayed request recorded the task the first time.
            yield* threads.getThreadRecords(parentThreadId, ["subagents"]).pipe(
              Effect.map(
                ({ subagents }) =>
                  subagents.find((task) => isThere(task) && task.remoteChild?.runId === sent.runId)
                    ?.id,
              ),
              Effect.orElseSucceed(() => undefined),
            );
      if (taskId === undefined) return sent;
      yield* followOne(parentThreadId, taskId).pipe(Effect.forkIn(followers));
      return { ...sent, taskId };
    },
  );

  /**
   * Completes `task` here with its thread there's final state. Each attempt is its own
   * command, so a failed one never blocks the next; a report refused because the task already
   * has its result (a cancel, a Stop or an earlier report) is done. `stoppedThere` records that
   * nothing is left to stop there, even on a task that already has its result.
   */
  const complete = Effect.fn("RemoteDelegation.complete")(function* (
    parentThreadId: ThreadId,
    taskId: NodeId,
    status: "completed" | "failed" | "cancelled" | "interrupted",
    result: string,
    stoppedThere: "ran-out" | "stopped" | undefined,
    stopCount?: number,
    executedModel?: string,
    assignmentResult?: LinkedAssignmentResult,
  ) {
    const attempt = yield* random.uuidV4();
    yield* threads
      .dispatch({
        type: "delegated_task.remote.complete",
        commandId: CommandId.make(`command:remote-task-complete:${taskId}:${attempt}`),
        parentThreadId,
        taskId,
        status,
        result,
        ...(stoppedThere === undefined ? {} : { stoppedThere }),
        ...(stopCount === undefined ? {} : { stopCount }),
        ...(executedModel === undefined ? {} : { executedModel }),
        ...(assignmentResult === undefined ? {} : { assignmentResult }),
      })
      .pipe(
        Effect.catch((error) =>
          readTask(parentThreadId, taskId).pipe(
            Effect.flatMap(({ task }) => (task?.result != null ? Effect.void : Effect.fail(error))),
          ),
        ),
      );
  });

  /**
   * How this environment reaches a task's thread there: as the parent
   * thread, under one namespace per parent, so a stop sent again after a
   * restart or a dropped route is recorded there once.
   */
  const followScope = (
    parent: { readonly threadId: ThreadId; readonly providerInstanceId: ProviderInstanceId },
    remote: OrchestrationV2RemoteTaskChild,
  ): ThreadScope => ({
    environmentId: hereId,
    requestNamespace: `remote-task:${parent.threadId}`,
    thread: {
      threadId: parent.threadId,
      providerSessionId: `remote-task:${remote.threadId}`,
      providerInstanceId: parent.providerInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
  });

  /**
   * Stops the task's own thread there as its Stop button does: its running turn, queued
   * messages, pull request watches and delegated tasks. `key` names the stop (the follower
   * sends one, each cancel its own), and each is recorded there once however often it is sent.
   */
  const stopThere = (
    scope: ThreadScope,
    remote: OrchestrationV2RemoteTaskChild,
    key: string,
    reason?: string,
  ) =>
    forwarding
      .interruptThread(scope, remote.environmentId, {
        threadId: remote.threadId,
        stop: true,
        ...(reason === undefined ? {} : { reason }),
        clientRequestId: `${key}:${remote.threadId}`,
      })
      .pipe(Effect.asVoid);

  /**
   * Stops the task there. A follow-up whose run there is still queued shares the thread with
   * other runs, so only that run is cancelled, as is one too old to be listed that is not the
   * thread's active run; anything else is stopped as `stopThere` does.
   * A run whose status cannot be read fails the stop rather than stopping the whole thread.
   */
  const stopTaskThere = (
    scope: ThreadScope,
    remote: OrchestrationV2RemoteTaskChild,
    key: string,
    reason?: string,
  ) => {
    const runId = remote.runId;
    if (runId === undefined) return stopThere(scope, remote, key, reason);
    return forwarding
      .readThread(scope, remote.environmentId, {
        threadId: remote.threadId,
        limit: 1,
        runLimit: 50,
      })
      .pipe(
        Effect.map(
          (read) =>
            read.recentRuns.find((run) => run.runId === runId)?.status === "queued" ||
            (read.thread.activeRunId !== runId &&
              !read.recentRuns.some((run) => run.runId === runId)),
        ),
        Effect.flatMap((runScoped) =>
          runScoped
            ? forwarding
                .interruptThread(scope, remote.environmentId, {
                  threadId: remote.threadId,
                  runId,
                  ...(reason === undefined ? {} : { reason }),
                  clientRequestId: `${key}:${remote.threadId}`,
                })
                .pipe(Effect.asVoid)
            : stopThere(scope, remote, key, reason),
        ),
      );
  };

  /**
   * The last reply `runId` gave on the task's thread there, which is its
   * result, read whole however long it is. A failed run prefers its error
   * from the activity view over an earlier reply, without taking another run's.
   * Led by a note when its provider reported running another model than it asked for.
   */
  const lastReply = Effect.fn("RemoteDelegation.lastReply")(function* (
    scope: ThreadScope,
    remote: OrchestrationV2RemoteTaskChild,
    runId: RunId | null,
    failed = false,
    probeSuccess = true,
  ) {
    let reply: OrchestratorMcpThreadTimelineItem | undefined;
    let error: OrchestratorMcpThreadTimelineItem | undefined;
    // Linked peers read newest first without a cursor, so this scan runs forward. It starts
    // after position 0, the message that started the thread, which no run's reply can precede;
    // older peers refuse -1.
    let afterPosition = 0;
    let run: OrchestratorMcpThreadRun | undefined;
    let remainingItems = 0;
    let tailProbed = false;
    while (true) {
      const read = yield* forwarding.readThread(scope, remote.environmentId, {
        threadId: remote.threadId,
        view: failed ? "activity" : "messages",
        limit: 100,
        runLimit: 50,
        // Keep the first and expected final activity pages whole. A result on a
        // middle page then needs an extra text read after the scan.
        maxCharsPerItem: failed && remainingItems > 100 ? 1 : 20_000,
        afterPosition,
      });
      run ??= read.recentRuns.find((candidate) => candidate.runId === runId);
      reply =
        read.items.findLast(
          (item) => item.type === "assistant_message" && (runId === null || item.runId === runId),
        ) ?? reply;
      if (failed) {
        error =
          read.items.findLast(
            (item) => item.type === "error" && (runId === null || item.runId === runId),
          ) ?? error;
      }
      if (!read.hasMore || read.nextPosition === null) break;
      if (!failed && probeSuccess && !tailProbed) {
        tailProbed = true;
        const tailPosition = Math.floor((read.thread.itemCount - 1) / 100) * 100 - 1;
        if (tailPosition > read.nextPosition) {
          const tail = yield* forwarding.readThread(scope, remote.environmentId, {
            threadId: remote.threadId,
            view: "messages",
            limit: 100,
            maxCharsPerItem: 20_000,
            afterPosition: tailPosition,
          });
          const tailReply = tail.items.findLast(
            (item) => item.type === "assistant_message" && (runId === null || item.runId === runId),
          );
          if (!tail.hasMore && tailReply !== undefined) {
            reply = tailReply;
            break;
          }
        }
      }
      afterPosition = read.nextPosition;
      remainingItems = read.thread.itemCount - afterPosition - 1;
    }
    reply = error ?? reply;
    const executedModel = run?.executedModel ?? undefined;
    if (reply === undefined) return { text: undefined, executedModel };
    let text = reply.text ?? "";
    let textOffset = reply.textTruncated ? (reply.nextTextOffset ?? null) : null;
    while (textOffset !== null) {
      const rest = yield* forwarding.readThread(scope, remote.environmentId, {
        threadId: remote.threadId,
        itemId: reply.itemId,
        textOffset,
        maxCharsPerItem: 20_000,
        runLimit: 1,
      });
      const part = rest.items[0];
      if (part === undefined) break;
      text += part.text ?? "";
      textOffset = part.textTruncated ? (part.nextTextOffset ?? null) : null;
    }
    return {
      text: run === undefined ? text : withExecutedModelNote(text, run.model, run.executedModel),
      executedModel,
    };
  });

  /**
   * Why following a task can never succeed, if that is what `error` means.
   * The far side's message already says what was refused and what to do; a
   * link forgotten here only reads as a bad request, so it is named.
   */
  const finalReason = Effect.fn("RemoteDelegation.finalReason")(
    function* (parentThreadId: ThreadId, taskId: NodeId, error: OrchestratorMcpFailure) {
      if (isFinal(error)) return error.message;
      if (error.code !== "invalid_request") return undefined;
      const { task } = yield* readTask(parentThreadId, taskId);
      const environmentId = task?.remoteChild?.environmentId;
      if (environmentId === undefined) return error.message;
      const link = yield* links.get(environmentId);
      return Option.isSome(link) ? undefined : error.message;
    },
    Effect.orElseSucceed(() => undefined),
  );

  /** A task's thread there that ended without a reply. */
  const noReply = "(The thread in the linked environment ended without a reply.)";

  /**
   * Waits for the task's run there to end, completes the task here, and stops it there if it
   * ended here first. A revoked, expired or forgotten link, or a thread or run gone there,
   * fails the task with nothing left to stop; repeated defects here fail it too. Anything else
   * (the other machine asleep, a dropped route) is retried with back-off, and so is completing.
   */
  const follow = (parentThreadId: ThreadId, taskId: NodeId): Effect.Effect<void> =>
    Effect.suspend(() => {
      let defects = 0;
      const noDefect = Effect.sync(() => {
        defects = 0;
      });
      return followOnce(parentThreadId, taskId).pipe(
        Effect.tap(noDefect),
        // `false` means it is still running there: follow again straight away.
        Effect.repeat({ while: (done) => !done }),
        Effect.catchTags({
          OrchestratorMcpFailure: Effect.fn("RemoteDelegation.followFailed")(function* (error) {
            const reason = yield* finalReason(parentThreadId, taskId, error);
            if (reason === undefined) return yield* error;
            // Gone there, or no link to reach it by: nothing left to stop there.
            const { task } = yield* readTask(parentThreadId, taskId);
            const stopCount = task?.remoteChild?.stopCount;
            yield* complete(parentThreadId, taskId, "failed", reason, "stopped", stopCount);
          }),
        }),
        Effect.tapError(() => noDefect),
        Effect.tapDefect(() =>
          Effect.sync(() => {
            defects += 1;
          }),
        ),
        failOnDefect,
        Effect.retry({ schedule: followRetry, while: () => defects < FOLLOW_MAX_DEFECTS }),
        Effect.catch(
          Effect.fn("RemoteDelegation.followGaveUp")(
            function* () {
              const { task } = yield* readTask(parentThreadId, taskId);
              const remote = task?.remoteChild;
              // A task with its result keeps it; completing it again would owe another stop there.
              if (remote === undefined || task?.result !== null) return;
              const result = `Following the thread ${remote.threadId} in ${remote.label} failed repeatedly, so it may still run there (task_cancel stops it).`;
              yield* complete(parentThreadId, taskId, "failed", result, undefined);
            },
            failOnDefect,
            Effect.retry(followRetry),
          ),
        ),
        Effect.ignoreCause({ log: true }),
      );
    });

  /**
   * One wait on the task's thread there; true once the task here is done.
   * A task completed here first (cancelled, or its parent stopped) is
   * stopped there, and done once that stop is recorded here.
   */
  const followOnce = Effect.fn("RemoteDelegation.followOnce")(function* (
    parentThreadId: ThreadId,
    taskId: NodeId,
  ) {
    const sequence = yield* threads.getThreadEventSequence(parentThreadId);
    const { thread, task } = yield* readTask(parentThreadId, taskId);
    if (task?.remoteChild === undefined) return true;
    const remote = task.remoteChild;
    const scope = followScope(
      { threadId: parentThreadId, providerInstanceId: thread.providerInstanceId },
      remote,
    );
    // Ended here, maybe while this follower backed off from an unreachable
    // machine or before a restart: it still has to be stopped there. So
    // does one its parent here was stopped after, for what followed there.
    if (task.result !== null) {
      if (
        remote.stoppedThere === false ||
        ((task.status === "cancelled" || task.status === "interrupted") &&
          remote.stoppedThere !== true)
      ) {
        const count = remote.stopCount === undefined ? "stop" : `stop-${remote.stopCount}`;
        // Named for its run too: a follow-up task shares the thread there and counts its own stops.
        const key = remote.runId === undefined ? count : `${count}:${remote.runId}`;
        yield* stopTaskThere(scope, remote, key).pipe(
          // Its thread there now runs above what this side may touch, say
          // because the parent here was lowered since; no retry changes that.
          Effect.catchIf(isModeRefusal, (error) =>
            Effect.logWarning("A linked environment refused to stop a delegated task", {
              taskId,
              reason: error.message,
            }),
          ),
        );
        yield* complete(
          parentThreadId,
          taskId,
          terminalStatus(task.status),
          task.result,
          "stopped",
          remote.stopCount,
        );
        return yield* settled(parentThreadId, taskId);
      }
      return true;
    }
    const endedHere = threads
      .streamStoredEventsFrom({
        threadId: parentThreadId,
        afterSequence: sequence,
        eventType: "subagent.updated",
      })
      .pipe(
        Stream.filter(
          (stored) =>
            stored.event.type === "subagent.updated" &&
            stored.event.payload.id === taskId &&
            stored.event.payload.result !== null,
        ),
        Stream.runHead,
        Effect.flatMap((ended) =>
          Option.isSome(ended) ? Effect.succeed({ endedHere: true } as const) : Effect.never,
        ),
      );
    const pending = task.status === "pending";
    const waited = yield* forwarding
      .waitForThread(scope, remote.environmentId, {
        threadId: remote.threadId,
        ...(remote.runId === undefined ? {} : { runId: remote.runId }),
        // A wait there ends only with the run, so a queued one is looked at again soon to see it start.
        timeoutMs: pending ? PENDING_WAIT_MS : FOLLOW_WAIT_MS,
        // A thread there whose run ended may still be waiting on its own
        // tasks to wake it for the answer, which a task here waits for too.
        // An older peer ignores this and reports the run alone.
        untilDelegatedWorkSettled: true,
      })
      .pipe(Effect.raceFirst(endedHere));
    // The next look reads the result and stops it there.
    if ("endedHere" in waited) return false;
    if (waited.timedOut) {
      if (pending && waited.status !== "queued") {
        yield* threads
          .dispatch({
            type: "delegated_task.remote.start",
            commandId: CommandId.make(`command:remote-task-start:${taskId}`),
            parentThreadId,
            taskId,
          })
          .pipe(
            // A result or a cancel recorded meanwhile ended it here first.
            Effect.catch((error) =>
              readTask(parentThreadId, taskId).pipe(
                Effect.flatMap(({ task }) =>
                  task?.status !== "pending" ? Effect.void : Effect.fail(error),
                ),
              ),
            ),
          );
      }
      return false;
    }
    // A task recorded without its run waits on the thread's latest; a
    // thread there with none has nothing left to wait for.
    if (waited.runId === null) {
      const reply = yield* lastReply(scope, remote, null);
      yield* complete(
        parentThreadId,
        taskId,
        reply.text === undefined ? "failed" : "completed",
        reply.text ?? "The thread in the linked environment has no run to follow.",
        "ran-out",
      );
      return yield* settled(parentThreadId, taskId);
    }
    if (!isTerminal(waited.status)) return false;
    // A peer without `runScopedThreadWait` names the thread's latest answer, which may be another
    // open follow-up's run or its restart, and no run id here names a restart. While another task
    // shares the thread, this task's answer is then its own run's latest restart, the one waited on.
    const sharedThread =
      waited.resultRun !== undefined &&
      waited.resultRun.runId !== waited.runId &&
      (yield* threads.getThreadRecords(parentThreadId, ["subagents"]).pipe(
        Effect.map(({ subagents }) => {
          const recordedAt = subagents.find((task) => task.id === taskId)?.startedAt ?? null;
          return subagents.some(
            (other) =>
              other.id !== taskId &&
              other.remoteChild?.environmentId === remote.environmentId &&
              other.remoteChild.threadId === remote.threadId &&
              // One that settled before this was recorded ran before it there.
              (recordedAt === null ||
                other.completedAt === null ||
                DateTime.isGreaterThan(other.completedAt, recordedAt)),
          );
        }),
      )) &&
      // A lookup that fails is retried with the wait rather than read as an older peer.
      !(yield* links
        .resolve(remote.environmentId)
        .pipe(Effect.map((peer) => peer.capabilities.runScopedThreadWait === true)));
    const resultRun =
      waited.resultRun !== undefined && !sharedThread
        ? waited.resultRun
        : { runId: waited.runId, status: waited.status };
    const result = yield* lastReply(
      scope,
      remote,
      resultRun.runId,
      resultRun.status === "failed",
      resultRun.status === "completed",
    );
    yield* complete(
      parentThreadId,
      taskId,
      terminalStatus(resultRun.status),
      result.text ?? noReply,
      "ran-out",
      undefined,
      result.executedModel,
      waited.assignmentResults?.find(
        (receipt) =>
          receipt.runId === resultRun.runId &&
          receipt.environmentId === remote.environmentId &&
          (remote.projectId === undefined || receipt.projectId === remote.projectId),
      ),
    );
    return yield* settled(parentThreadId, taskId);
  });

  /**
   * Whether the task is done here after the follower reported its run ran
   * out there. A cancel or Stop that landed while the reply was read keeps
   * its result, and still owes a stop there for what may follow the run;
   * the next look sends it.
   */
  const settled = (parentThreadId: ThreadId, taskId: NodeId) =>
    readTask(parentThreadId, taskId).pipe(
      Effect.map(({ task }) => task?.remoteChild?.stoppedThere === true),
    );

  const following = new Map<NodeId, { again: boolean }>();

  /**
   * `follow`, at most once per task. Asked again while it runs, say by a
   * Stop here on a task that already has its result, it looks once more
   * before it ends, so that stop is not missed.
   */
  const followOne = (parentThreadId: ThreadId, taskId: NodeId) =>
    Effect.suspend(() => {
      const running = following.get(taskId);
      if (running !== undefined) {
        running.again = true;
        return Effect.void;
      }
      const state = { again: false };
      following.set(taskId, state);
      return follow(parentThreadId, taskId).pipe(
        // Checked and released in one step, so a request between them is never lost.
        Effect.repeat({
          while: () => {
            if (state.again) {
              state.again = false;
              return true;
            }
            following.delete(taskId);
            return false;
          },
        }),
        Effect.ensuring(
          Effect.sync(() => {
            if (following.get(taskId) === state) following.delete(taskId);
          }),
        ),
      );
    });

  const cancel: RemoteDelegation["Service"]["cancel"] = Effect.fn("RemoteDelegation.cancel")(
    function* (scope, task, input) {
      const remote = task.remoteChild;
      if (remote === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "task_not_found",
          message: `Delegated task ${task.id} is not remote.`,
        });
      }
      const { reason } = input;
      legacyReservations.delete(task.id);
      const there = followScope(scope.thread, remote);
      // A later cancel stops what started there since; a retry of this one, nothing new.
      const key = `cancel:${encodeURIComponent(scope.requestNamespace)}:${
        input.clientRequestId ?? (yield* random.uuidV4())
      }`;
      if (task.result !== null) {
        // Best effort: the result stands whether or not the stop gets there.
        yield* stopThere(there, remote, key, reason).pipe(
          Effect.andThen(
            complete(
              task.threadId,
              task.id,
              terminalStatus(task.status),
              task.result,
              "stopped",
              remote.stopCount,
            ),
          ),
          Effect.ignoreCause({ log: true }),
        );
        return {
          taskId: task.id,
          status:
            task.status === "completed" || task.status === "failed" || task.status === "interrupted"
              ? task.status
              : "cancelled",
        } satisfies OrchestratorMcpTaskCancelResult;
      }
      // A link that is gone or a machine that is down still cancels the task
      // here; its follower keeps trying to stop it there, across restarts.
      const unstopped = yield* stopTaskThere(there, remote, key, reason).pipe(
        Effect.as(undefined),
        Effect.catch((error) => Effect.succeed(error.message)),
      );
      const cancelled = reason === undefined ? "Cancelled." : `Cancelled: ${reason}`;
      yield* complete(
        task.threadId,
        task.id,
        "cancelled",
        unstopped === undefined
          ? cancelled
          : `${cancelled} It could not be stopped in ${remote.label} and may still run there: ${unstopped}`,
        unstopped === undefined ? "stopped" : undefined,
        remote.stopCount,
      ).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("remote-delegation.cancel-record-failed", { taskId: task.id, cause }),
        ),
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "Unable to record the cancellation.",
            }),
        ),
      );
      return {
        taskId: task.id,
        status: "cancel_requested",
      } satisfies OrchestratorMcpTaskCancelResult;
    },
  );

  const runStatus = Effect.fn("RemoteDelegation.runStatus")(
    function* (scope: ThreadScope, task: OrchestrationV2Subagent) {
      const remote = task.remoteChild;
      if (remote?.runId === undefined) return null;
      const read = yield* forwarding.readThread(
        followScope(scope.thread, remote),
        remote.environmentId,
        { threadId: remote.threadId, limit: 1, runLimit: 50 },
      );
      return read.recentRuns.find((run) => run.runId === remote.runId)?.status ?? null;
    },
    Effect.orElseSucceed(() => null),
  );

  const start: RemoteDelegation["Service"]["start"] = () =>
    forkParked(
      Effect.gen(function* () {
        yield* refreshSolos().pipe(
          Effect.repeat(Schedule.spaced("5 seconds")),
          Effect.forkIn(followers),
        );
        // A finished task's follower has ended, so a Stop here that owes its
        // thread there a stop starts it again. Started before the scan below;
        // a Stop that slips between the two stays owed for the next start.
        yield* Stream.runForEach(threads.streamDomainEvents, (event) =>
          event.type === "subagent.updated" && event.payload.remoteChild?.stoppedThere === false
            ? followOne(event.threadId, event.payload.id).pipe(Effect.forkIn(followers))
            : Effect.void,
        ).pipe(
          Effect.ignoreCause({ log: true }),
          Effect.forkIn(followers, { startImmediately: true }),
        );
        const open = yield* projections.getOpenRemoteDelegatedTasks;
        yield* Effect.forEach(
          open,
          ({ parentThreadId, taskId }) => followOne(parentThreadId, taskId),
          {
            concurrency: "unbounded",
            discard: true,
          },
        );
      }).pipe(Effect.ignoreCause({ log: true })),
    );

  return RemoteDelegation.of({
    delegate,
    placeDuetSolo,
    withPinnedLocalSolo,
    followUp,
    cancel,
    runStatus,
    start,
  });
});

/** A defect, logged, as a failure, so a retry covers it. */
const failOnDefect = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchDefect(effect, (defect) =>
    Effect.logWarning("A remote task's follower hit a defect", Cause.die(defect)).pipe(
      Effect.andThen(Effect.fail(new Cause.UnknownError(defect, "A follower hit a defect."))),
    ),
  );

const isTerminal = (status: string) =>
  status === "completed" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "interrupted" ||
  status === "rolled_back";

const terminalStatus = (status: string): "completed" | "failed" | "cancelled" | "interrupted" =>
  status === "completed" || status === "failed" || status === "interrupted" ? status : "cancelled";

export const layer = Layer.effect(RemoteDelegation, make);
