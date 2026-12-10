import {
  CaptainId,
  FleetProjectId,
  FleetProjectRecord,
  OrchestratorMcpFailure,
  ProjectId,
  fleetProjectIdForProject,
  type EnvironmentId,
  type FleetProjectReplicaRef,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as CaptainStore from "./CaptainStore.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { soloRepositoryMatch } from "./captainDelegation.ts";

export const fleetProjectProbeTool = "fleet_project_probe";
export const FleetProjectProbeInput = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  fleetProjectId: Schema.optionalKey(FleetProjectId),
  captainId: Schema.optionalKey(CaptainId),
  verifyWorkspace: Schema.optionalKey(Schema.Boolean),
  verifyRepository: Schema.optionalKey(Schema.Boolean),
  verifyIosSimulatorSdk: Schema.optionalKey(Schema.Boolean),
});
const FleetProjectSummary = FleetProjectRecord.mapFields(
  ({
    workspaceRoot: _workspaceRoot,
    repositoryKey: _repositoryKey,
    scopePath: _scopePath,
    ...fields
  }) => fields,
);

export function canUseFleetReplica(
  project: typeof FleetProjectSummary.Type | null | undefined,
  source?: FleetProjectReplicaRef,
) {
  if (project == null || project.owner !== null) return false;
  if (project.replicaOf === null) return project.ownerStatus === "unassigned";
  return (
    source !== undefined &&
    project.replicaOf.environmentId === source.environmentId &&
    project.replicaOf.projectId === source.projectId &&
    project.fleetProjectId === fleetProjectIdForProject(source.environmentId, source.projectId)
  );
}
export const FleetProjectProbeResult = Schema.Struct({
  project: Schema.NullOr(FleetProjectSummary),
  ambiguous: Schema.Boolean,
  activeDuet: Schema.Boolean,
  workspace: Schema.NullOr(
    Schema.Struct({
      baseRevision: Schema.NullOr(Schema.String),
      repository: Schema.optionalKey(
        Schema.Struct({
          workspaceRoot: Schema.String,
          repositoryKey: Schema.String,
          repositoryScope: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
  iosSimulatorSdk: Schema.NullOr(Schema.String),
});

export const readFleetProjectProbe = Effect.fn("FleetProjectProbe.read")(function* (
  store: CaptainStore.CaptainStore["Service"],
  environmentId: EnvironmentId,
  input: typeof FleetProjectProbeInput.Type,
) {
  const projects =
    input.projectId === undefined && input.fleetProjectId === undefined
      ? []
      : yield* store.reconcileFleetProjects(environmentId).pipe(
          Effect.andThen(store.listFleetProjects(environmentId, input.projectId)),
          Effect.map((rows) =>
            rows.filter(
              (row) =>
                input.fleetProjectId === undefined || row.fleetProjectId === input.fleetProjectId,
            ),
          ),
        );
  const project = projects.length === 1 ? projects[0] : undefined;
  const captain = input.captainId === undefined ? undefined : yield* store.find(input.captainId);
  const fs = yield* FileSystem.FileSystem;
  const git = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);
  const runner = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);
  let workspace = null;
  if (input.verifyWorkspace && project !== undefined) {
    const directory = yield* fs.stat(project.workspaceRoot).pipe(
      Effect.map((stat) => stat.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
    if (directory) {
      const baseRevision = Option.isNone(git)
        ? null
        : yield* git.value
            .resolveCommit({
              cwd: project.workspaceRoot,
              revision: "HEAD",
            })
            .pipe(
              Effect.map((result) => result.commitSha),
              Effect.timeout("2 seconds"),
              Effect.orElseSucceed(() => null),
            );
      const resolver = yield* Effect.serviceOption(
        RepositoryIdentityResolver.RepositoryIdentityResolver,
      );
      const paths = yield* Effect.serviceOption(Path.Path);
      const repository =
        input.verifyRepository === true &&
        Option.isSome(resolver) &&
        Option.isSome(paths) &&
        !(yield* store.hasCompetingProjectCoverage(project.projectId))
          ? yield* soloRepositoryMatch(project.workspaceRoot, resolver.value, paths.value)
          : undefined;
      workspace = {
        baseRevision,
        ...(repository === undefined
          ? {}
          : {
              repository: { workspaceRoot: project.workspaceRoot, ...repository },
            }),
      };
    }
  }
  let iosSimulatorSdk = null;
  if (
    input.verifyIosSimulatorSdk &&
    Option.isSome(runner) &&
    (yield* HostProcess.Platform) === "darwin"
  ) {
    iosSimulatorSdk = yield* runner.value
      .run({
        command: "xcrun",
        args: ["--sdk", "iphonesimulator", "--show-sdk-version"],
        timeout: "3 seconds",
        maxOutputBytes: 1024,
      })
      .pipe(
        Effect.map((result) => {
          const version = result.stdout.trim();
          return result.code === 0 && /^\d+(?:\.\d+)*$/u.test(version) ? version : null;
        }),
        Effect.orElseSucceed(() => null),
      );
  }
  return {
    project: project ?? null,
    ambiguous: projects.length > 1,
    activeDuet: captain?.kind === "duet" && captain.archivedAt === null,
    workspace,
    iosSimulatorSdk,
  } satisfies typeof FleetProjectProbeResult.Type;
});

export const readPeerFleetProject = Effect.fn("FleetProjectProbe.readPeer")(function* (
  peer: PeerMcpClient.PeerMcpClient["Service"],
  environmentId: EnvironmentId,
  input: typeof FleetProjectProbeInput.Type,
) {
  return yield* peer
    .call({
      tool: fleetProjectProbeTool,
      environmentId,
      arguments: input,
      limits: { runtimeMode: "approval-required", interactionMode: "default" },
      success: FleetProjectProbeResult,
    })
    .pipe(
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () =>
          Effect.fail(
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "The linked fleet environment did not answer. No work was sent.",
            }),
          ),
      }),
      Effect.mapError((error) =>
        PeerMcpClient.PeerCallRefusal.is(error) && error.reason === "unsupported_tool"
          ? new OrchestratorMcpFailure({
              code: "capability_denied",
              message:
                "Upgrade the linked environment before using explicit fleet ownership. No work was sent.",
            })
          : error,
      ),
    );
});

export const fleetProjectForRouting = Effect.fn("FleetProjectProbe.forRouting")(function* (
  store: CaptainStore.CaptainStore["Service"],
  peer: PeerMcpClient.PeerMcpClient["Service"] | undefined,
  environmentId: EnvironmentId,
  projectId: ProjectId,
) {
  const [local] = yield* store.reconcileFleetProjects(environmentId).pipe(
    Effect.andThen(store.listFleetProjects(environmentId, projectId)),
    Effect.mapError(
      (error) =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: error.message,
        }),
    ),
  );
  if (local === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Fleet project not found.",
    });
  }
  if (local.replicaOf === null) return local;
  // Replicas never cache an owner. A stale lookup cannot redirect work after a transfer.
  if (peer === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "The fleet project's authority is not linked. No work was sent.",
    });
  }
  const { project } = yield* readPeerFleetProject(peer, local.replicaOf.environmentId, {
    projectId: local.replicaOf.projectId,
    fleetProjectId: local.fleetProjectId,
  });
  if (project === null || project.replicaOf !== null) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "The fleet project's authority no longer recognizes this project. Verify the replica link before routing work.",
    });
  }
  return project;
});
