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
  return input.threads.filter(
    (thread) =>
      (thread.activityRunStatus ?? null) !== null &&
      (thread.worktreePath === null
        ? input.projectIds.has(thread.projectId)
        : input.checkoutPaths.some((checkoutPath) =>
            hostPathsEqual(input.path, checkoutPath, thread.worktreePath),
          )),
  );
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
    { concurrency: "unbounded" },
  ).pipe(Effect.map((entries) => new Map(entries)));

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

    const projects = yield* projectService.snapshot.pipe(
      Effect.map((snapshot) => snapshot.projects),
      Effect.orElseSucceed(() => []),
    );
    const projectEntries = yield* Effect.forEach(
      projects,
      (project) =>
        canonicalizeHostPath(fileSystem, path, project.workspaceRoot).pipe(
          Effect.map((canonicalWorkspaceRoot) => ({ project, canonicalWorkspaceRoot })),
        ),
      { concurrency: "unbounded" },
    );

    const direct = projectEntries.filter(({ canonicalWorkspaceRoot }) =>
      checkoutPaths.some((checkoutPath) =>
        hostPathsEqual(path, checkoutPath, canonicalWorkspaceRoot),
      ),
    );
    const directProjectIds = new Set(direct.map(({ project }) => project.id));

    // A project rooted inside the checkout shares it, as in a monorepo package,
    // unless it is its own repository nested there. path.relative supplies the
    // host's separator and case rules, so POSIX backslashes stay ordinary text.
    const nested = yield* Effect.forEach(
      projectEntries.filter(
        ({ project, canonicalWorkspaceRoot }) =>
          canonicalRoot !== null &&
          !directProjectIds.has(project.id) &&
          hostPathContains(path, canonicalRoot, canonicalWorkspaceRoot),
      ),
      ({ project }) =>
        gitWorkflow.repositoryRoot(project.workspaceRoot).pipe(
          Effect.flatMap((projectRoot) =>
            projectRoot === null
              ? Effect.succeed([])
              : canonicalizeHostPath(fileSystem, path, projectRoot).pipe(
                  Effect.map((canonicalProjectRoot) =>
                    canonicalRoot !== null &&
                    hostPathsEqual(path, canonicalProjectRoot, canonicalRoot)
                      ? [project]
                      : [],
                  ),
                ),
          ),
          Effect.orElseSucceed(() => []),
        ),
      { concurrency: "unbounded" },
    );

    const projectIds = new Set(
      [...direct.map(({ project }) => project), ...nested.flat()].map(({ id }) => id),
    );

    // Keep the raw spellings as lookup candidates as well as their canonical
    // targets. A thread created through the same alias can carry that spelling;
    // final membership still uses canonical host-aware equality below.
    const lookupPaths = uniqueHostPaths(path, [
      ...checkoutPaths,
      cwd,
      ...(root === null ? [] : [root]),
    ]);
    // Archiving does not stop a run, so archived threads can still be working. Each lookup fails
    // open on its own, so one failure keeps what the others found.
    const snapshots = yield* Effect.forEach(
      [
        ...lookupPaths.map((worktreePath) => threadManagement.getShellSnapshot({ worktreePath })),
        ...[...projectIds].map((projectId) => threadManagement.getShellSnapshot({ projectId })),
      ],
      (snapshot) =>
        snapshot.pipe(Effect.orElseSucceed(() => ({ threads: [], archivedThreads: [] }))),
      { concurrency: "unbounded" },
    );

    const threads = snapshots.flatMap((snapshot) => [
      ...snapshot.threads,
      ...snapshot.archivedThreads,
    ]);
    const canonicalThreadPaths = yield* canonicalizeAll(
      fileSystem,
      path,
      threads.flatMap((thread) => (thread.worktreePath === null ? [] : [thread.worktreePath])),
    );
    const canonicalThreads = threads.map((thread) => {
      if (thread.worktreePath === null) return thread;
      const canonicalWorktreePath = canonicalThreadPaths.get(thread.worktreePath);
      return canonicalWorktreePath === undefined
        ? thread
        : { ...thread, worktreePath: canonicalWorktreePath };
    });

    const busy = busyThreadsInCheckout({
      path,
      checkoutPaths,
      projectIds,
      threads: canonicalThreads,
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
  function* <A, E, R>(operation: string, cwd: string, effect: Effect.Effect<A, E, R>) {
    const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* gitWorkflow.repositoryRoot(cwd).pipe(Effect.orElseSucceed(() => null));
    return yield* withCheckoutMutationReservation(
      fileSystem,
      path,
      root ?? cwd,
      assertCheckoutIdleWithRoot(operation, cwd, root).pipe(Effect.andThen(effect)),
    );
  },
);
