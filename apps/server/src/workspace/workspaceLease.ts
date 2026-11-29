import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

const WINDOWS_DRIVE_PATH = /^[a-zA-Z]:[/\\]/;
const WINDOWS_EXTENDED_UNC_PATH = /^\\\\\?\\UNC\\/i;
const WINDOWS_EXTENDED_DRIVE_PATH = /^\\\\\?\\[a-zA-Z]:\\/i;

/**
 * The spelling a Windows host resolves for identity checks. Node's native
 * realpath returns extended `\\?\` paths there, while Git returns ordinary
 * drive or UNC paths. POSIX paths stay untouched: a backslash is a name
 * character there, never a separator.
 */
const normalizeHostPath = (path: Path.Path, target: string): string => {
  if (path.sep !== "\\") return target;
  let resolved = path.resolve(target);
  if (WINDOWS_EXTENDED_UNC_PATH.test(resolved)) {
    resolved = `\\\\${resolved.slice(8)}`;
  } else if (WINDOWS_EXTENDED_DRIVE_PATH.test(resolved)) {
    resolved = resolved.slice(4);
  }
  return WINDOWS_DRIVE_PATH.test(resolved)
    ? `${resolved[0]!.toUpperCase()}${resolved.slice(1)}`
    : resolved;
};

/** Host-aware equality: win32 folds separators and case; POSIX remains exact. */
export const hostPathsEqual = (path: Path.Path, left: string, right: string) =>
  path.relative(normalizeHostPath(path, left), normalizeHostPath(path, right)) === "";

/** True when `child` is `parent` or below it, using the host's path semantics. */
const hostPathContains = (path: Path.Path, parent: string, child: string) => {
  const relative = path.relative(normalizeHostPath(path, parent), normalizeHostPath(path, child));
  return (
    relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))
  );
};

export const hostPathsOverlap = (path: Path.Path, first: string, second: string) =>
  hostPathContains(path, first, second) || hostPathContains(path, second, first);

/** Checkout safety needs a real identity, or a verified missing suffix below a real ancestor. */
export const resolveHostPathForCheckout = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
  options?: { readonly allowMissing?: boolean },
) => {
  const resolve = (candidate: string): ReturnType<FileSystem.FileSystem["realPath"]> =>
    fileSystem.realPath(candidate).pipe(
      Effect.map((realPath) => normalizeHostPath(path, realPath)),
      Effect.catchReason("PlatformError", "NotFound", (_, error) => {
        const parent = path.dirname(candidate);
        if (options?.allowMissing !== true || parent === candidate) return Effect.fail(error);
        // realpath also reports ENOENT for a dangling link. Only climb past an absent entry.
        return fileSystem.lstat(candidate).pipe(
          Effect.as(true),
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
          Effect.flatMap((exists) =>
            exists
              ? Effect.fail(error)
              : resolve(parent).pipe(
                  Effect.map((resolved) => path.join(resolved, path.basename(candidate))),
                ),
          ),
        );
      }),
    );
  return resolve(normalizeHostPath(path, target));
};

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

const leases = new Map<string, { semaphore: Semaphore.Semaphore; users: number }>();

export const withWorkspaceLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const lease = leases.get(cwd) ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 };
    leases.set(cwd, lease);
    lease.users++;
    return lease.semaphore.withPermit(effect).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          lease.users--;
          if (lease.users === 0) leases.delete(cwd);
        }),
      ),
    );
  });

// A restore rewrites files under its directory, so it must exclude provider
// startup in any overlapping workspace: symlink aliases, parents, and children.
// Kept apart from withWorkspaceLease because that lease is non-reentrant and
// restores call Git work that leases the project root.
type Reservation = { readonly cwd: string } & (
  | { readonly kind: "restore" | "checkout-mutation" }
  | { readonly kind: "turn-start"; readonly requestedPath: string }
);

const reservations = new Set<Reservation>();
let reservationReleased = Deferred.makeUnsafe<void>();

// Turn startups may overlap one another. A restore or checkout rewrite waits
// for every overlapping startup or rewrite, in either nesting direction.
const rewritesWorkspace = (kind: Reservation["kind"]) => kind !== "turn-start";

const conflicts = (path: Path.Path, a: Reservation, b: Reservation) =>
  (rewritesWorkspace(a.kind) || rewritesWorkspace(b.kind)) &&
  (hostPathsOverlap(path, a.cwd, b.cwd) ||
    // A checkout can replace the link a startup uses, even if its destination is disjoint.
    (a.kind === "checkout-mutation" &&
      b.kind === "turn-start" &&
      hostPathsOverlap(path, a.cwd, b.requestedPath)) ||
    (b.kind === "checkout-mutation" &&
      a.kind === "turn-start" &&
      hostPathsOverlap(path, b.cwd, a.requestedPath)));

const reserve = (path: Path.Path, reservation: Reservation): Effect.Effect<void> =>
  Effect.suspend(() => {
    for (const held of reservations) {
      if (conflicts(path, held, reservation)) {
        return Deferred.await(reservationReleased).pipe(Effect.andThen(reserve(path, reservation)));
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
    return reserve(path, reservation).pipe(
      Effect.andThen(effect),
      Effect.ensuring(release(reservation)),
    );
  });

const withReservation =
  (kind: "restore" | "turn-start") =>
  <A, E, R>(
    fileSystem: FileSystem.FileSystem,
    path: Path.Path,
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    canonicalizeHostPath(fileSystem, path, cwd).pipe(
      Effect.flatMap((canonical) =>
        withCanonicalReservation(
          path,
          kind === "restore"
            ? { kind, cwd: canonical }
            : { kind, cwd: canonical, requestedPath: cwd },
          effect,
        ),
      ),
    );

/** Exclusive over every overlapping workspace while checkpoint files are restored. */
export const withCheckpointRestoreReservation = withReservation("restore");

/** Waits out overlapping restores; turn startups never wait on each other. */
export const withTurnStartReservation = withReservation("turn-start");

/** Reserves the exact canonical root that the checkout mutation will use. */
export const withCheckoutMutationReservation = <A, E, R>(
  path: Path.Path,
  canonicalCwd: string,
  effect: Effect.Effect<A, E, R>,
) => withCanonicalReservation(path, { kind: "checkout-mutation", cwd: canonicalCwd }, effect);
