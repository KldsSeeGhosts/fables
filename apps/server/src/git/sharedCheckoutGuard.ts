import {
  GitCommandError,
  type OrchestrationV2ThreadShell,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  canonicalizeHostPath,
  hostPathContains,
  hostPathsEqual,
  withCheckoutMutationReservation,
} from "../workspace/workspaceLease.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";

type CheckoutThread = Pick<
  OrchestrationV2ThreadShell,
  "id" | "title" | "projectId" | "worktreePath" | "activityRunStatus"
>;

const CHECKOUT_INSPECTION_CONCURRENCY = 4;

/**
 * Threads with an active run whose working directory is one of `checkoutPaths`.
 * Paths are canonicalized by the caller; equality still goes through the host's
 * path semantics because Windows drive and UNC casing need not be identical.
 */
export function busyThreadsInCheckout<T extends CheckoutThread>(input: {
  readonly path: Path.Path;
  readonly checkoutPaths: ReadonlyArray<string>;
  readonly projectIds: ReadonlySet<ProjectId>;
  readonly threads: ReadonlyArray<T>;
}): ReadonlyArray<T> {
  return input.threads.filter((thread) => {
    if ((thread.activityRunStatus ?? null) === null) return false;
    if (thread.worktreePath === null) return input.projectIds.has(thread.projectId);
    const worktreePath = thread.worktreePath;
    return input.checkoutPaths.some((checkoutPath) =>
      hostPathsEqual(input.path, checkoutPath, worktreePath),
    );
  });
}

function describeBusyCheckout(titles: ReadonlyArray<string>): string {
  const quoted = titles.map((title) => `'${title}'`);
  const names =
    quoted.length <= 2
      ? quoted.join(" and ")
      : `${quoted.slice(0, 2).join(", ")} and ${quoted.length - 2} more`;
  return `${names} ${quoted.length === 1 ? "is" : "are"} still working in this checkout. Wait for ${quoted.length === 1 ? "it" : "them"} to finish, or use a worktree for a separate branch.`;
}

const uniqueHostPaths = (path: Path.Path, candidates: ReadonlyArray<string>) => {
  const unique: string[] = [];
  for (const candidate of candidates) {
    if (!unique.some((existing) => hostPathsEqual(path, existing, candidate))) {
      unique.push(candidate);
    }
  }
  return unique;
};

const canonicalizeAll = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  targets: ReadonlyArray<string>,
) =>
  Effect.forEach(
    [...new Set(targets)],
    (target) =>
      canonicalizeHostPath(fileSystem, path, target).pipe(
        Effect.map((canonical) => [target, canonical] as const),
      ),
    { concurrency: CHECKOUT_INSPECTION_CONCURRENCY },
  ).pipe(Effect.map((entries) => new Map(entries)));

const checkoutInspectionError = (input: {
  readonly operation: string;
  readonly cwd: string;
  readonly detail: string;
  readonly cause?: unknown;
}) =>
  new GitCommandError({
    operation: input.operation,
    command: "git checkout",
    cwd: input.cwd,
    detail: input.detail,
    ...(input.cause === undefined ? {} : { cause: input.cause }),
  });

const assertCheckoutIdleWithRoot = Effect.fn("sharedCheckoutGuard.assertCheckoutIdleWithRoot")(
  function* (operation: string, cwd: string, root: string | null) {
    const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
    const projectService = yield* ProjectService.ProjectService;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    // `git checkout` from a subdirectory moves the whole checkout; records may
    // hold either spelling or a symlink alias. Canonicalize before every
    // equality, containment, and lookup decision.
    const canonicalCwd = yield* canonicalizeHostPath(fileSystem, path, cwd);
    const canonicalRoot =
      root === null ? null : yield* canonicalizeHostPath(fileSystem, path, root);
    const checkoutPaths = uniqueHostPaths(path, [
      canonicalCwd,
      ...(canonicalRoot === null ? [] : [canonicalRoot]),
    ]);

    // Active execution rows are the only threads that can occupy the checkout. Reading them
    // across projects avoids making occupancy depend on the spelling stored in the thread.
    const occupants = yield* threadManagement.listWorkspaceOccupants().pipe(
      Effect.mapError((cause) =>
        checkoutInspectionError({
          operation,
          cwd,
          detail:
            "Failed to inspect active threads before changing the checkout; the checkout was not changed.",
          cause,
        }),
      ),
    );
    if (occupants.length === 0) return;

    const canonicalOccupantPaths = yield* canonicalizeAll(
      fileSystem,
      path,
      occupants.flatMap((thread) => (thread.worktreePath === null ? [] : [thread.worktreePath])),
    );
    const canonicalOccupants = occupants.map((thread) => {
      if (thread.worktreePath === null) return thread;
      const canonicalWorktreePath = canonicalOccupantPaths.get(thread.worktreePath);
      return canonicalWorktreePath === undefined
        ? thread
        : { ...thread, worktreePath: canonicalWorktreePath };
    });

    // Only local-thread projects need classification. Probing every nested project would make
    // the cost of a checkout mutation depend on unrelated projects in the environment.
    const localOccupantProjectIds = new Set(
      occupants.flatMap((thread) => (thread.worktreePath === null ? [thread.projectId] : [])),
    );
    const projectIds = new Set<ProjectId>();
    if (localOccupantProjectIds.size > 0) {
      const projects = yield* projectService
        .listShells({
          projectIds: [...localOccupantProjectIds],
        })
        .pipe(
          Effect.mapError((cause) =>
            checkoutInspectionError({
              operation,
              cwd,
              detail:
                "Failed to inspect project workspaces before changing the checkout; the checkout was not changed.",
              cause,
            }),
          ),
        );
      const projectEntries = yield* Effect.forEach(
        projects,
        (project) =>
          canonicalizeHostPath(fileSystem, path, project.workspaceRoot).pipe(
            Effect.map((canonicalWorkspaceRoot) => ({ project, canonicalWorkspaceRoot })),
          ),
        { concurrency: CHECKOUT_INSPECTION_CONCURRENCY },
      );

      for (const { project, canonicalWorkspaceRoot } of projectEntries) {
        if (
          checkoutPaths.some((checkoutPath) =>
            hostPathsEqual(path, checkoutPath, canonicalWorkspaceRoot),
          )
        ) {
          projectIds.add(project.id);
        }
      }

      // A project rooted inside the checkout shares it, as in a monorepo package,
      // unless it is its own repository nested there. path.relative supplies the
      // host's separator and case rules, so POSIX backslashes stay ordinary text.
      const nestedCandidates = projectEntries.filter(
        ({ project, canonicalWorkspaceRoot }) =>
          canonicalRoot !== null &&
          !projectIds.has(project.id) &&
          hostPathContains(path, canonicalRoot, canonicalWorkspaceRoot),
      );
      const nestedWorkspaceRoots = uniqueHostPaths(
        path,
        nestedCandidates.map(({ canonicalWorkspaceRoot }) => canonicalWorkspaceRoot),
      );
      const nestedRoots = yield* Effect.forEach(
        nestedWorkspaceRoots,
        (workspaceRoot) =>
          gitWorkflow
            .repositoryRoot(workspaceRoot, {
              bypassCache: true,
              strictWorkTreeProbe: true,
            })
            .pipe(
              Effect.mapError((cause) =>
                checkoutInspectionError({
                  operation,
                  cwd,
                  detail:
                    "Failed to inspect a nested project repository before changing the checkout; the checkout was not changed.",
                  cause,
                }),
              ),
              Effect.flatMap((projectRoot) =>
                // Null is not positive proof of a separate checkout; the path is inside the outer one.
                projectRoot === null
                  ? Effect.succeed([workspaceRoot, true] as const)
                  : canonicalizeHostPath(fileSystem, path, projectRoot).pipe(
                      Effect.map(
                        (canonicalProjectRoot) =>
                          [
                            workspaceRoot,
                            canonicalRoot !== null &&
                              hostPathsEqual(path, canonicalProjectRoot, canonicalRoot),
                          ] as const,
                      ),
                    ),
              ),
            ),
        { concurrency: CHECKOUT_INSPECTION_CONCURRENCY },
      );
      for (const { project, canonicalWorkspaceRoot } of nestedCandidates) {
        const sharesCheckout = nestedRoots.some(
          ([workspaceRoot, shares]) =>
            shares && hostPathsEqual(path, workspaceRoot, canonicalWorkspaceRoot),
        );
        if (sharesCheckout) projectIds.add(project.id);
      }
    }

    const busy = busyThreadsInCheckout({
      path,
      checkoutPaths,
      projectIds,
      threads: canonicalOccupants,
    });
    const titles = [...new Map(busy.map((thread) => [thread.id, thread.title])).values()];
    if (titles.length === 0) return;
    return yield* new GitCommandError({
      operation,
      command: "git checkout",
      cwd,
      detail: describeBusyCheckout(titles),
    });
  },
);

/** Switching a shared checkout's ref moves every thread working in it, mid-turn included. */
export const assertCheckoutIdle = Effect.fn("sharedCheckoutGuard.assertCheckoutIdle")(function* (
  operation: string,
  cwd: string,
) {
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const root = yield* gitWorkflow.repositoryRoot(cwd).pipe(Effect.orElseSucceed(() => null));
  return yield* assertCheckoutIdleWithRoot(operation, cwd, root);
});

/**
 * Runs a checkout mutation only while its idle decision is protected from an
 * overlapping turn startup. The mutation itself keeps its narrower workspace
 * lease inside GitWorkflowService; this overlapping reservation is what makes a
 * nested project root contend with the enclosing checkout.
 */
export const withCheckoutMutationGuard = Effect.fn("sharedCheckoutGuard.withCheckoutMutationGuard")(
  function* <A, E, R>(
    operation: string,
    cwd: string,
    useCheckout: (checkoutCwd: string) => Effect.Effect<A, E, R>,
  ) {
    const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const probeCheckout = (verification: boolean) =>
      gitWorkflow.repositoryRoot(cwd, { bypassCache: true }).pipe(
        Effect.mapError(
          (cause) =>
            new GitCommandError({
              operation,
              command: "git rev-parse",
              cwd,
              detail: verification
                ? "Failed to verify the checkout before changing it; the checkout was not changed."
                : "Failed to resolve the checkout before changing it; the checkout was not changed.",
              cause,
            }),
        ),
        Effect.flatMap((root) =>
          root === null
            ? Effect.fail(
                new GitCommandError({
                  operation,
                  command: "git rev-parse",
                  cwd,
                  reason: "not_a_repository",
                  detail:
                    "The path is not inside a Git work tree, so the checkout was not changed.",
                }),
              )
            : canonicalizeHostPath(fileSystem, path, root),
        ),
      );

    const canonicalRoot = yield* probeCheckout(false);
    return yield* withCheckoutMutationReservation(
      fileSystem,
      path,
      canonicalRoot,
      probeCheckout(true).pipe(
        Effect.flatMap((verifiedRoot) =>
          hostPathsEqual(path, canonicalRoot, verifiedRoot)
            ? Effect.void
            : Effect.fail(
                new GitCommandError({
                  operation,
                  command: "git rev-parse",
                  cwd,
                  detail:
                    "The checkout path was retargeted while it was being reserved, so the checkout was not changed.",
                }),
              ),
        ),
        Effect.andThen(assertCheckoutIdleWithRoot(operation, cwd, canonicalRoot)),
        Effect.andThen(Effect.suspend(() => useCheckout(canonicalRoot))),
      ),
    );
  },
);
