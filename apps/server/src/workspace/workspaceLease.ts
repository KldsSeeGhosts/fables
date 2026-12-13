import * as Quiescence from "@t3tools/shared/Quiescence";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as PlatformError from "effect/PlatformError";

import {
  checkoutOverlapsWorkspace,
  hostPathsEqual,
  normalizeHostPath,
  resolveWorkspaceIdentity,
  sameWorkspaceDirectory,
  workspaceIdentitiesOverlap,
  type WorkspaceIdentity,
} from "./workspaceIdentity.ts";

/**
 * Canonicalize a path through the nearest existing ancestor. A missing child
 * keeps its name below the canonical ancestor, so removed worktrees still
 * conflict with their symlink aliases.
 */
export const canonicalizeHostPath = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
): Effect.Effect<string> => {
  const canonicalize = (candidate: string): Effect.Effect<string> =>
    fileSystem.realPath(candidate).pipe(
      Effect.map((realPath) => normalizeHostPath(path, realPath)),
      Effect.catchReason("PlatformError", "NotFound", () => {
        const parent = path.dirname(candidate);
        return parent === candidate
          ? Effect.succeed(candidate)
          : canonicalize(parent).pipe(
              Effect.map((resolved) =>
                normalizeHostPath(path, path.join(resolved, path.basename(candidate))),
              ),
            );
      }),
      Effect.orElseSucceed(() => candidate),
    );
  return canonicalize(normalizeHostPath(path, target));
};

const EXCLUSIVE = Number.MAX_SAFE_INTEGER;

const makeKeyedLease = () => {
  const leases = new Map<string, { semaphore: Semaphore.Semaphore; users: number }>();
  return <A, E, R>(
    cwd: string,
    permits: number,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      const lease = leases.get(cwd) ?? { semaphore: Semaphore.makeUnsafe(EXCLUSIVE), users: 0 };
      leases.set(cwd, lease);
      lease.users++;
      return lease.semaphore
        .withPermits(permits)(effect)
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              lease.users--;
              if (lease.users === 0) leases.delete(cwd);
            }),
          ),
        );
    });
};

const workspaceLease = makeKeyedLease();
const checkoutLease = makeKeyedLease();
const terminalLease = makeKeyedLease();
const turnStartLease = makeKeyedLease();

/** Exclusive over the folder: for work that removes, recreates or rewrites it. */
export const withWorkspaceLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => workspaceLease(cwd, EXCLUSIVE, effect);

/** Waits out exclusive holders of the folder; shared holders never wait on each other. */
const withSharedWorkspaceLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => workspaceLease(cwd, 1, effect);

// Turn startup can recreate the checkout. Keep it apart from terminal startup
// and local Git changes, but let it overlap publishing an already prepared branch.
export const withTurnStartLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => withSharedWorkspaceLease(cwd, turnStartLease(cwd, EXCLUSIVE, effect));

export type WithLocalChanges = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

// Keep the branch stable and the directory alive through push and PR creation.
export const withGitActionLease = <A, E, R>(
  cwd: string,
  run: (local: WithLocalChanges) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  withSharedWorkspaceLease(
    cwd,
    checkoutLease(
      cwd,
      EXCLUSIVE,
      run((effect) => turnStartLease(cwd, 1, effect)),
    ),
  );

// A branch switch may already have passed its idle check. Reserve it before
// waiting for a push, so a later turn cannot start on the outgoing branch.
export const withGitCheckoutLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  withSharedWorkspaceLease(cwd, turnStartLease(cwd, 1, checkoutLease(cwd, EXCLUSIVE, effect)));

// Terminal startup can recreate a removed worktree, so opens on one path exclude
// each other; they hold the folder shared so they do not wait for Git work.
export const withTerminalLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  terminalLease(cwd, EXCLUSIVE, withSharedWorkspaceLease(cwd, turnStartLease(cwd, 1, effect)));

// A restore rewrites files under its directory, so it must exclude provider
// startup in any overlapping workspace: symlink aliases, parents, and children.
// Kept apart from withWorkspaceLease because that lease is non-reentrant and
// restores call Git work that leases the project root.
type Reservation = {
  readonly kind: "restore" | "checkout-mutation" | "turn-start";
  readonly workspace: WorkspaceIdentity;
};

const reservations = new Set<Reservation>();
let reservationReleased = Deferred.makeUnsafe<void>();

const conflicts = (path: Path.Path, a: Reservation, b: Reservation) => {
  if (a.kind === "turn-start" && b.kind === "turn-start") return false;
  if (a.kind === "checkout-mutation" && b.kind === "turn-start") {
    return checkoutOverlapsWorkspace(path, a.workspace, b.workspace);
  }
  if (b.kind === "checkout-mutation" && a.kind === "turn-start") {
    return checkoutOverlapsWorkspace(path, b.workspace, a.workspace);
  }
  return workspaceIdentitiesOverlap(path, a.workspace, b.workspace);
};

const reserve = (
  path: Path.Path,
  reservation: Reservation,
  tracker: Quiescence.QuiescenceTracker,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    for (const held of reservations) {
      if (conflicts(path, held, reservation)) {
        return tracker
          .waiting(Deferred.await(reservationReleased))
          .pipe(Effect.andThen(reserve(path, reservation, tracker)));
      }
    }
    reservations.add(reservation);
    return Effect.void;
  });

const release = (reservation: Reservation) =>
  Effect.sync(() => {
    if (!reservations.delete(reservation)) return;
    const released = reservationReleased;
    reservationReleased = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(released, Effect.void);
  });

const withCanonicalReservation = <A, E, R>(
  path: Path.Path,
  candidate: Reservation,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.suspend(() => {
    const reservation = { ...candidate };
    return Quiescence.Quiescence.pipe(
      Effect.flatMap((tracker) => reserve(path, reservation, tracker)),
      Effect.andThen(effect),
      Effect.ensuring(release(reservation)),
    );
  });

/** Exclusive over every overlapping workspace while checkpoint files are restored. */
export const withCheckpointRestoreReservation = <A, E, R>(
  fs: FileSystem.FileSystem,
  path: Path.Path,
  cwd: string,
  effect: Effect.Effect<A, E, R>,
) =>
  resolveWorkspaceIdentity(fs, path, cwd, { allowMissing: true }).pipe(
    Effect.catch(() =>
      canonicalizeHostPath(fs, path, cwd).pipe(
        Effect.map((canonical) => ({
          cwd: canonical,
          requestedPath: cwd,
          id: null,
          ancestors: [],
          linkParents: [],
        })),
      ),
    ),
    Effect.flatMap((workspace) =>
      withCanonicalReservation(path, { kind: "restore", workspace }, effect),
    ),
  );

export const reserveTurnStart = Effect.fn("workspace.reserveTurnStart")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  cwd: string,
) {
  const inspect = resolveWorkspaceIdentity(fs, path, cwd, { allowMissing: true, trackLinks: true });
  const workspace = yield* inspect;
  const reservation = { kind: "turn-start", workspace } as const;
  const tracker = yield* Quiescence.Quiescence;
  yield* Effect.acquireRelease(reserve(path, reservation, tracker), () => release(reservation), {
    interruptible: true,
  });
  return {
    workspace,
    verify: (allowRemoved = false) =>
      inspect.pipe(
        Effect.filterOrFail(
          (current) =>
            hostPathsEqual(path, workspace.cwd, current.cwd) &&
            (workspace.id !== null && !(allowRemoved && current.id === null)
              ? sameWorkspaceDirectory(path, workspace, current)
              : workspace.ancestors[0] === undefined ||
                current.ancestors.includes(workspace.ancestors[0])) &&
            current.linkParents.length === workspace.linkParents.length &&
            current.linkParents.every((parent, index) =>
              sameWorkspaceDirectory(path, workspace.linkParents[index]!, parent),
            ),
          () =>
            PlatformError.badArgument({
              module: "FileSystem",
              method: "realPath",
              description: "The workspace path changed while startup was waiting.",
            }),
        ),
      ),
  };
});

/** Reserves the exact canonical root that the checkout mutation will use. */
export const withCheckoutMutationReservation = <A, E, R>(
  path: Path.Path,
  workspace: WorkspaceIdentity,
  effect: Effect.Effect<A, E, R>,
) => withCanonicalReservation(path, { kind: "checkout-mutation", workspace }, effect);
