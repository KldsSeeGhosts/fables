import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

const WINDOWS_DRIVE_PATH = /^[a-zA-Z]:[/\\]/;
const WINDOWS_EXTENDED_UNC_PATH = /^\\\\\?\\UNC\\/i;
const WINDOWS_EXTENDED_DRIVE_PATH = /^\\\\\?\\[a-zA-Z]:\\/i;

/**
 * The spelling a Windows host resolves for identity checks. Node's native
 * realpath returns extended `\\?\` paths there, while Git returns ordinary
 * drive or UNC paths. POSIX paths stay untouched: a backslash is a name
 * character there, never a separator.
 */
export const normalizeHostPath = (path: Path.Path, target: string): string => {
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

const hostPathsOverlap = (path: Path.Path, first: string, second: string) =>
  hostPathContains(path, first, second) || hostPathContains(path, second, first);

/** Checkout safety needs a real identity, or a verified missing suffix below a real ancestor. */
const resolveHostPathForCheckout = (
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

type Directory = {
  readonly cwd: string;
  readonly id: string | null;
  readonly ancestors: ReadonlyArray<string>;
};

export type WorkspaceIdentity = Directory & {
  readonly requestedPath: string;
  readonly linkParents: ReadonlyArray<Directory>;
};

export const readDirectoryId = (fs: FileSystem.FileSystem, cwd: string) =>
  fs.stat(cwd).pipe(
    Effect.flatMap((stat) => {
      if (stat.type !== "Directory") {
        return Effect.fail(
          PlatformError.badArgument({
            module: "FileSystem",
            method: "stat",
            description: "Workspace path is not a directory.",
          }),
        );
      }
      return Effect.succeed(
        Option.isSome(stat.ino) && stat.ino.value !== 0n ? `${stat.dev}:${stat.ino.value}` : null,
      );
    }),
  );

const describeDirectory = Effect.fnUntraced(function* (
  path: Path.Path,
  cwd: string,
  readId: (target: string) => ReturnType<typeof readDirectoryId>,
) {
  const id = yield* readId(cwd);
  const ancestors: string[] = [];
  for (let directory = cwd; ;) {
    const parent = path.dirname(directory);
    if (parent === directory) break;
    const parentId = yield* readId(parent);
    if (parentId !== null) ancestors.push(parentId);
    directory = parent;
  }
  return { cwd, id, ancestors } satisfies Directory;
});

// realPath supplies the destination but discards the intermediate links Git could remove.
const readLinkParents = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  requested: string,
) {
  const components = (target: string) => {
    const root = path.parse(target).root;
    return {
      root,
      parts: target
        .slice(root.length)
        .split(path.sep === "\\" ? /[/\\]+/ : /\/+/)
        .filter(Boolean),
    };
  };
  const original = components(requested);
  let directory = original.root;
  const pending = original.parts.reverse();
  const parents = new Set<string>();
  let traversedLinks = 0;
  while (pending.length > 0) {
    const component = pending.pop()!;
    if (component === ".") continue;
    if (component === "..") {
      directory = path.dirname(directory);
      continue;
    }
    const entry = path.join(directory, component);
    const stat = yield* fs
      .lstat(entry)
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
    if (stat === null) break; // A missing suffix has no more links.
    if (stat.type !== "SymbolicLink") {
      directory = entry;
      continue;
    }
    if (++traversedLinks > 40) {
      return yield* PlatformError.badArgument({
        module: "FileSystem",
        method: "readLink",
        description: "Too many symbolic links in workspace path.",
      });
    }
    parents.add(directory);
    const link = yield* fs.readLink(entry);
    const absolute = path.isAbsolute(link);
    const target = components(
      absolute && path.sep === "\\" ? normalizeHostPath(path, path.resolve(directory, link)) : link,
    );
    if (absolute) directory = target.root;
    pending.push(...target.parts.reverse());
  }
  return [...parents];
});

// Each call visits only the path components and link targets of one requested workspace.
export const resolveWorkspaceIdentity = Effect.fn("workspace.resolveIdentity")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  requestedPath: string,
  options?: { readonly allowMissing?: boolean; readonly trackLinks?: boolean },
) {
  requestedPath = normalizeHostPath(path, requestedPath);
  const cwd = yield* resolveHostPathForCheckout(fs, path, requestedPath, options);
  const ids = new Map<string, string | null>();
  const readId = (directory: string) =>
    ids.has(directory)
      ? Effect.succeed(ids.get(directory) ?? null)
      : readDirectoryId(fs, directory).pipe(
          Effect.catchReason("PlatformError", "NotFound", (_, error) =>
            options?.allowMissing === true ? Effect.succeed(null) : Effect.fail(error),
          ),
          Effect.tap((id) => Effect.sync(() => ids.set(directory, id))),
        );
  const directory = yield* describeDirectory(path, cwd, readId);
  const parents =
    options?.trackLinks === true && !hostPathsEqual(path, cwd, requestedPath)
      ? yield* readLinkParents(fs, path, requestedPath)
      : [];
  const linkParents = yield* Effect.forEach(parents, (parent) =>
    describeDirectory(path, parent, readId),
  );
  return { ...directory, requestedPath, linkParents } satisfies WorkspaceIdentity;
});

const directoryContains = (path: Path.Path, parent: Directory, child: Directory) =>
  hostPathContains(path, parent.cwd, child.cwd) ||
  (parent.id !== null && (parent.id === child.id || child.ancestors.includes(parent.id)));

export const workspaceIdentitiesOverlap = (path: Path.Path, first: Directory, second: Directory) =>
  directoryContains(path, first, second) || directoryContains(path, second, first);

export const checkoutOverlapsWorkspace = (
  path: Path.Path,
  checkout: WorkspaceIdentity,
  workspace: WorkspaceIdentity,
) =>
  workspaceIdentitiesOverlap(path, checkout, workspace) ||
  hostPathsOverlap(path, checkout.cwd, workspace.requestedPath) ||
  workspace.linkParents.some((parent) => directoryContains(path, checkout, parent));

export const sameWorkspaceDirectory = (path: Path.Path, first: Directory, second: Directory) =>
  first.id === null
    ? second.id === null && hostPathsEqual(path, first.cwd, second.cwd)
    : first.id === second.id;
