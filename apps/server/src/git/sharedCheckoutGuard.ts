import { GitCommandError } from "@t3tools/contracts";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import {
  checkoutOverlapsWorkspace,
  readDirectoryId,
  resolveWorkspaceIdentity,
  sameWorkspaceDirectory,
  type WorkspaceIdentity,
} from "../workspace/workspaceIdentity.ts";
import { withCheckoutMutationReservation } from "../workspace/workspaceLease.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";

function describeBusyCheckout(titles: ReadonlyArray<string>): string {
  const quoted = titles.map((title) => `'${title}'`);
  const names =
    quoted.length <= 2
      ? quoted.join(" and ")
      : `${quoted.slice(0, 2).join(", ")} and ${quoted.length - 2} more`;
  return `${names} ${quoted.length === 1 ? "is" : "are"} still working in a workspace that overlaps this checkout. Wait for ${quoted.length === 1 ? "it" : "them"} to finish, or use a separate worktree.`;
}

const assertCheckoutIdle = Effect.fn("sharedCheckoutGuard.assertCheckoutIdle")(function* (
  operation: string,
  cwd: string,
  checkout: WorkspaceIdentity,
) {
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const inspectionError = (detail: string, cause?: unknown) =>
    new GitCommandError({
      operation,
      command: "git checkout",
      cwd,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  const occupants = yield* threadManagement
    .listWorkspaceOccupants()
    .pipe(
      Effect.mapError((cause) =>
        inspectionError("Failed to inspect active threads before changing the checkout.", cause),
      ),
    );

  const workspacePaths = new Set<string>();
  for (const { workspacePath, title, boundWorkspaces } of occupants) {
    if (boundWorkspaces !== undefined) continue;
    if (workspacePath === null) {
      return yield* inspectionError(
        `The project workspace for active thread '${title}' is missing.`,
      );
    }
    if (typeof workspacePath !== "string" || !path.isAbsolute(workspacePath)) {
      return yield* inspectionError(`The workspace path for active thread '${title}' is invalid.`);
    }
    workspacePaths.add(workspacePath);
  }

  const overlappingPaths = yield* Effect.forEach(
    workspacePaths,
    (workspacePath) =>
      resolveWorkspaceIdentity(fileSystem, path, workspacePath, {
        allowMissing: true,
        trackLinks: true,
      }).pipe(
        Effect.mapError((cause) =>
          inspectionError(
            "Failed to resolve an active workspace before changing the checkout.",
            cause,
          ),
        ),
        Effect.map((workspace) =>
          checkoutOverlapsWorkspace(path, checkout, workspace) ? workspacePath : null,
        ),
      ),
    { concurrency: 4 },
  );
  const overlapping = new Set(overlappingPaths);
  const titles = [
    ...new Map(
      occupants
        .filter(({ workspacePath, boundWorkspaces }) =>
          boundWorkspaces === undefined
            ? overlapping.has(workspacePath)
            : boundWorkspaces.some((workspace) =>
                checkoutOverlapsWorkspace(path, checkout, workspace),
              ),
        )
        .map(({ id, title }) => [id, title]),
    ).values(),
  ];
  if (titles.length > 0) return yield* inspectionError(describeBusyCheckout(titles));
});

/** Holds the checkout root through verification, occupancy inspection and mutation. */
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
      gitWorkflow.repositoryRoot(cwd, { bypassCache: true, strictWorkTreeProbe: true }).pipe(
        Effect.flatMap((root) =>
          root === null ? Effect.succeed(null) : resolveWorkspaceIdentity(fileSystem, path, root),
        ),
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
        Effect.filterOrFail(
          (root) => root !== null,
          () =>
            new GitCommandError({
              operation,
              command: "git rev-parse",
              cwd,
              reason: "not_a_repository",
              detail: "The path is not inside a Git work tree, so the checkout was not changed.",
            }),
        ),
      );

    const canonicalRoot = yield* probeCheckout(false);
    return yield* withCheckoutMutationReservation(
      path,
      canonicalRoot,
      Effect.gen(function* () {
        const verifiedRoot = yield* probeCheckout(true);
        if (!sameWorkspaceDirectory(path, canonicalRoot, verifiedRoot)) {
          return yield* new GitCommandError({
            operation,
            command: "git rev-parse",
            cwd,
            detail:
              "The checkout path was retargeted while it was being reserved, so the checkout was not changed.",
          });
        }
        yield* assertCheckoutIdle(operation, cwd, canonicalRoot);
        const changed = (cause?: unknown) =>
          new GitCommandError({
            operation,
            command: "git checkout",
            cwd,
            detail: "The checkout directory changed before the checkout could be modified.",
            ...(cause === undefined ? {} : { cause }),
          });
        const id = yield* readDirectoryId(fileSystem, canonicalRoot.cwd).pipe(
          Effect.mapError(changed),
        );
        if (id === null || id !== canonicalRoot.id) return yield* changed();
        return yield* useCheckout(canonicalRoot.cwd);
      }),
    );
  },
);
