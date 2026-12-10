import {
  isCaptainThreadId,
  OrchestratorMcpFailure,
  repositoryGroupingKeyOf,
  type Captain,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as CaptainStore from "./CaptainStore.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";

const nameList = (names: ReadonlyArray<string>) =>
  names.length <= 2
    ? names.join(" or ")
    : `${names.slice(0, -1).join(", ")}, or ${names[names.length - 1]}`;

export const captainDelegationProject = Effect.fn("CaptainService.delegationProject")(
  function* (input: {
    readonly captain: Captain | undefined;
    readonly currentProjectId: ProjectId;
    readonly requestedProjectId?: ProjectId | undefined;
  }) {
    const { captain, currentProjectId, requestedProjectId } = input;
    const scope = captain?.scopedProjectIds ?? [];
    if (scope.length === 0) return requestedProjectId ?? currentProjectId;
    const projectId = requestedProjectId ?? (scope.length === 1 ? scope[0]! : currentProjectId);
    if (!scope.includes(projectId)) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "Choose a local project in this Duet's workspace scope for the delegated task.",
      });
    }
    return projectId;
  },
);

export const assertFleetSoloOwner = Effect.fn("CaptainService.assertFleetSoloOwner")(function* (
  store: CaptainStore.CaptainStore["Service"],
  environmentId: EnvironmentId,
  projectId: ProjectId,
  captain: Captain,
) {
  const [project] = yield* store
    .listFleetProjects(environmentId, projectId)
    .pipe(
      Effect.mapError(
        (error) =>
          new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
      ),
    );
  if (
    project?.ownerStatus !== "active" ||
    project.owner?.environmentId !== environmentId ||
    project.owner.captainId !== captain.id
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Only the fleet project's current Duet owner can delegate work for it.",
    });
  }
  return project;
});

export const soloRepositoryMatch = Effect.fn("CaptainService.soloRepositoryMatch")(function* (
  workspaceRoot: string,
  resolver: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"],
  path: Path.Path,
) {
  const identity = yield* resolver.resolve(workspaceRoot, { refresh: true });
  if (identity?.rootPath === undefined) return undefined;
  const scope = path.relative(identity.rootPath, workspaceRoot);
  if (scope === ".." || path.isAbsolute(scope) || scope.startsWith(`..${path.sep}`))
    return undefined;
  return {
    repositoryKey: repositoryGroupingKeyOf(identity),
    ...(scope === "" ? {} : { repositoryScope: scope.split(path.sep).join("/") }),
  };
});

export const assertChorusProjectUncovered = Effect.fn(
  "CaptainService.assertChorusProjectUncovered",
)(function* (
  store: CaptainStore.CaptainStore["Service"],
  projectId: ProjectId,
  environmentId?: EnvironmentId,
) {
  const failed = (error: { readonly message: string }) =>
    new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });
  if (environmentId !== undefined) {
    const [project] = yield* store
      .reconcileFleetProjects(environmentId)
      .pipe(
        Effect.andThen(store.listFleetProjects(environmentId, projectId)),
        Effect.mapError(failed),
      );
    if (project !== undefined) {
      if (project.ownerStatus === "conflict") {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This project has overlapping Duet scopes. Choose an owner before execution: ${nameList(project.candidateCaptainIds)}.`,
        });
      }
      if (project.replicaOf !== null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This is a replica. Use project ${project.replicaOf.projectId} on ${project.replicaOf.environmentId} to resolve ownership before starting work.`,
        });
      }
      if (project.owner !== null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            project.ownerStatus === "unavailable"
              ? `The Duet ${project.owner.captainId} owns this project but is archived or removed. Restore it or transfer ownership before execution.`
              : `Route this with duet_send to ${project.owner.captainId} on ${project.owner.environmentId}, its owner at revision ${project.revision}. Do not start a Solo or choose a substitute.`,
        });
      }
      return;
    }
  }
  const names = yield* store.coveringDuetNames(projectId).pipe(Effect.mapError(failed));
  if (names.length > 0) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `Route this with duet_send to ${nameList(names)}. Do not start a Solo for this project yourself.`,
    });
  }
});

export const makeCaptainCanWake = Effect.gen(function* () {
  const store = yield* Effect.serviceOption(CaptainStore.CaptainStore);

  return Effect.fn("CaptainService.canWake")(
    function* (threadId: ThreadId) {
      if (!isCaptainThreadId(threadId) || Option.isNone(store)) return true;
      const captain = yield* store.value.findByConversation(threadId);
      return (
        captain === undefined ||
        (captain.primaryThreadId === threadId &&
          captain.archivedAt === null &&
          captain.reportPolicy === "react")
      );
    },
    Effect.orElseSucceed(() => false),
  );
});
