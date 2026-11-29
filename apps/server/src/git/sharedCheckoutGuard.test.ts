import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { reserveTurnStart } from "../workspace/workspaceLease.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import { withCheckoutMutationGuard } from "./sharedCheckoutGuard.ts";

const projectId = ProjectId.make("project-a");
const otherProjectId = ProjectId.make("project-b");
const nestedProjectId = ProjectId.make("project-nested");
const childRepositoryProjectId = ProjectId.make("project-child-repository");
const siblingProjectId = ProjectId.make("project-sibling");
const posixBackslashProjectId = ProjectId.make("project-posix-backslash");

const thread = (
  title: string,
  overrides: {
    readonly projectId?: ProjectId;
    readonly worktreePath?: string | null;
    readonly activityRunStatus?: "preparing" | "starting" | "running" | "waiting" | null;
    readonly archived?: boolean;
  } = {},
) => ({
  archived: overrides.archived ?? false,
  id: ThreadId.make(title),
  title,
  projectId: overrides.projectId ?? projectId,
  worktreePath: overrides.worktreePath ?? null,
  activityRunStatus:
    overrides.activityRunStatus === undefined ? "running" : overrides.activityRunStatus,
});

const defaultProjects = [
  { id: projectId, workspaceRoot: "/repo" },
  { id: nestedProjectId, workspaceRoot: "/repo/packages/app" },
  { id: childRepositoryProjectId, workspaceRoot: "/repo/child" },
  { id: siblingProjectId, workspaceRoot: "/repo2" },
  { id: posixBackslashProjectId, workspaceRoot: "/repo\\packages\\app" },
  { id: otherProjectId, workspaceRoot: "/other" },
];

const checkCheckout = (operation: string, cwd: string) =>
  withCheckoutMutationGuard(operation, cwd, () => Effect.void);

const withTurnStartReservation = <A, E, R>(
  fs: FileSystem.FileSystem,
  path: Path.Path,
  cwd: string,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    reserveTurnStart(fs, path, cwd).pipe(
      Effect.flatMap(({ verify }) => Effect.andThen(verify(), effect)),
    ),
  );

const guardLayer = (input: {
  readonly repositoryRoot: string | null | ((cwd: string) => Effect.Effect<string | null, never>);
  readonly threads:
    | ReadonlyArray<ReturnType<typeof thread>>
    | (() => ReadonlyArray<ReturnType<typeof thread>>);
  readonly failOccupantLookup?: boolean;
  readonly projects?: ReadonlyArray<{ readonly id: ProjectId; readonly workspaceRoot: string }>;
  readonly windows?: boolean;
  readonly realPaths?: Readonly<Record<string, string>>;
  readonly fileSystem?: FileSystem.FileSystem;
  readonly onShellLookup?: () => void;
}) => {
  const directoryIds = new Map<string, bigint>();
  const stat = (target: string) => {
    const key = input.windows === true ? target.toLowerCase() : target;
    const ino = directoryIds.get(key) ?? BigInt(directoryIds.size + 1);
    directoryIds.set(key, ino);
    return Effect.succeed({
      type: "Directory",
      dev: 1n,
      ino: Option.some(ino),
    } as FileSystem.File.Info);
  };
  const fileSystem = FileSystem.FileSystem.of({
    ...(input.fileSystem ??
      FileSystem.makeNoop({
        realPath: (target) => Effect.succeed(input.realPaths?.[target] ?? target),
      })),
    stat,
  });
  return Layer.mergeAll(
    Layer.mock(GitWorkflowService.GitWorkflowService)({
      repositoryRoot: (cwd) =>
        typeof input.repositoryRoot === "function"
          ? input.repositoryRoot(cwd)
          : Effect.succeed(input.repositoryRoot),
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      listWorkspaceOccupants: () => {
        input.onShellLookup?.();
        const threads = typeof input.threads === "function" ? input.threads() : input.threads;
        const roots = new Map(
          (input.projects ?? defaultProjects).map(({ id, workspaceRoot }) => [id, workspaceRoot]),
        );
        return input.failOccupantLookup
          ? Effect.fail("workspace occupant lookup failed" as never)
          : Effect.succeed(
              threads.flatMap((candidate) => {
                const { activityRunStatus, worktreePath, ...thread } = candidate;
                return activityRunStatus === null
                  ? []
                  : [
                      {
                        ...thread,
                        activityRunStatus,
                        workspacePath: worktreePath ?? roots.get(thread.projectId) ?? null,
                      },
                    ];
              }),
            );
      },
    }),
    Layer.succeed(FileSystem.FileSystem, fileSystem),
    input.windows === true ? NodePath.layerWin32 : NodePath.layerPosix,
  );
};

describe("checkout occupancy", () => {
  it.effect("refuses a switch from a subdirectory of a busy checkout", () =>
    Effect.gen(function* () {
      const error = yield* checkCheckout("test", "/repo/src").pipe(
        Effect.flip,
        Effect.provide(guardLayer({ repositoryRoot: "/repo", threads: [thread("local running")] })),
      );
      expect(error.detail).toContain("'local running'");
    }),
  );

  it.effect("refuses a switch when active thread inspection fails", () =>
    Effect.gen(function* () {
      const error = yield* checkCheckout("test", "/repo").pipe(
        Effect.flip,
        Effect.provide(
          guardLayer({
            repositoryRoot: "/repo",
            threads: [thread("local running")],
            failOccupantLookup: true,
          }),
        ),
      );
      expect(error.detail).toContain("Failed to inspect active threads");
    }),
  );

  it.effect("refuses a switch while a nested project or archived thread is working", () =>
    Effect.gen(function* () {
      const error = yield* checkCheckout("test", "/repo").pipe(
        Effect.flip,
        Effect.provide(
          guardLayer({
            repositoryRoot: "/repo",
            threads: [
              thread("nested running", { projectId: nestedProjectId }),
              thread("archived running", { archived: true }),
              thread("other running", { projectId: otherProjectId }),
            ],
          }),
        ),
      );
      // Exactly these two: a third busy thread would read "and 1 more".
      expect(error.detail).toMatch(
        /^'(nested|archived) running' and '(nested|archived) running' are still working/,
      );
    }),
  );

  it.effect("allows disjoint active workspaces", () =>
    checkCheckout("test", "/repo").pipe(
      Effect.provide(
        guardLayer({
          repositoryRoot: "/repo",
          threads: [
            thread("different worktree running", { worktreePath: "/worktrees/a" }),
            thread("sibling running", { projectId: siblingProjectId }),
            thread("POSIX backslash running", { projectId: posixBackslashProjectId }),
          ],
        }),
      ),
    ),
  );

  it.effect.each([
    { name: "nested project", root: "/repo", occupant: { projectId: childRepositoryProjectId } },
    { name: "explicit nested worktree", root: "/repo", occupant: { worktreePath: "/repo/child" } },
    { name: "enclosing workspace", root: "/repo/child", occupant: { worktreePath: "/repo" } },
  ])("refuses overlap with an active $name", ({ root, occupant }) =>
    Effect.gen(function* () {
      const error = yield* checkCheckout("test", root).pipe(
        Effect.flip,
        Effect.provide(guardLayer({ repositoryRoot: root, threads: [thread("active", occupant)] })),
      );
      expect(error.detail).toContain("'active'");
    }),
  );

  it.effect("refuses an active local thread whose project root is missing", () =>
    Effect.gen(function* () {
      const error = yield* checkCheckout("test", "/repo").pipe(
        Effect.flip,
        Effect.provide(
          guardLayer({
            repositoryRoot: "/repo",
            threads: [thread("unmapped")],
            projects: [],
          }),
        ),
      );
      expect(error.detail).toContain(
        "The project workspace for active thread 'unmapped' is missing",
      );
    }),
  );

  it.effect.each([false, true])(
    "refuses when realPath denies access to an active alias (explicit worktree: %s)",
    (explicit) =>
      Effect.gen(function* () {
        const alias = "/alias/active";
        const denied = PlatformError.systemError({
          _tag: "PermissionDenied",
          module: "FileSystem",
          method: "realPath",
          pathOrDescriptor: alias,
        });
        const error = yield* checkCheckout("test", "/repo").pipe(
          Effect.flip,
          Effect.provide(
            guardLayer({
              repositoryRoot: "/repo",
              threads: [thread("aliased", { worktreePath: explicit ? alias : null })],
              projects: [{ id: projectId, workspaceRoot: alias }],
              fileSystem: FileSystem.makeNoop({
                realPath: (target) =>
                  target === alias ? Effect.fail(denied) : Effect.succeed(target),
                lstat: () =>
                  Effect.die("PermissionDenied must not trigger a missing-path fallback"),
              }),
            }),
          ),
        );
        expect(error.detail).toContain("Failed to resolve an active workspace");
      }),
  );

  it.effect.each([
    { ancestor: "/repo", blocked: true },
    { ancestor: "/disjoint", blocked: false },
  ])("checks a removed workspace against its existing alias ancestor $ancestor", (fixture) =>
    Effect.gen(function* () {
      const target = "/alias/removed";
      const missing = PlatformError.systemError({
        _tag: "NotFound",
        module: "FileSystem",
        method: "realPath",
        pathOrDescriptor: target,
      });
      const result = yield* checkCheckout("test", "/repo").pipe(
        Effect.result,
        Effect.provide(
          guardLayer({
            repositoryRoot: "/repo",
            threads: [thread("removed", { worktreePath: target })],
            fileSystem: FileSystem.makeNoop({
              realPath: (name) =>
                name === target
                  ? Effect.fail(missing)
                  : Effect.succeed(name === "/alias" ? fixture.ancestor : name),
            }),
          }),
        ),
      );
      expect(result._tag === "Failure").toBe(fixture.blocked);
    }),
  );

  it.effect("probes each distinct active path once and never probes occupant Git metadata", () =>
    Effect.gen(function* () {
      const roots: string[] = [];
      const paths: string[] = [];
      yield* checkCheckout("test", "/repo").pipe(
        Effect.provide(
          guardLayer({
            repositoryRoot: (cwd) => {
              roots.push(cwd);
              return Effect.succeed("/repo");
            },
            threads: [
              thread("local active", { projectId: siblingProjectId }),
              thread("same path active", { worktreePath: "/repo2" }),
              thread("nested idle", { projectId: nestedProjectId, activityRunStatus: null }),
            ],
            fileSystem: FileSystem.makeNoop({
              realPath: (target) =>
                Effect.sync(() => {
                  paths.push(target);
                  return target;
                }),
            }),
          }),
        ),
      );
      expect(roots).toEqual(["/repo", "/repo"]);
      expect(paths).toEqual(["/repo", "/repo", "/repo2"]);
    }),
  );

  it.effect("allows a switch when no thread is working", () =>
    checkCheckout("test", "/repo").pipe(
      Effect.provide(
        guardLayer({
          repositoryRoot: "/repo",
          threads: [thread("local idle", { activityRunStatus: null })],
        }),
      ),
    ),
  );

  it.effect.each([
    {
      name: "mixed separators",
      cwd: "C:\\repo",
      root: "C:/repo",
      project: "C:\\repo",
      nested: "C:\\repo\\packages\\app",
    },
    {
      name: "drive-letter case",
      cwd: "c:\\repo",
      root: "C:/repo",
      project: "c:/repo",
      nested: "C:\\REPO\\packages\\app",
    },
    {
      name: "UNC mixed separators and case",
      cwd: "\\\\SERVER\\Share\\repo",
      root: "//server/share/repo",
      project: "\\\\server\\share\\repo",
      nested: "//SERVER/SHARE/repo/packages/app",
    },
    {
      name: "extended local path",
      cwd: "\\\\?\\C:\\repo",
      root: "C:/repo",
      project: "c:/repo",
      nested: "C:\\repo\\packages\\app",
    },
    {
      name: "extended UNC path",
      cwd: "\\\\?\\UNC\\SERVER\\Share\\repo",
      root: "//server/share/repo",
      project: "\\\\server\\share\\repo",
      nested: "//SERVER/SHARE/repo/packages/app",
    },
  ])("refuses a switch while a Windows nested project is working: $name", (fixture) =>
    Effect.gen(function* () {
      const busy = thread("nested Windows running", { projectId: nestedProjectId });
      const result = yield* checkCheckout("test", fixture.cwd).pipe(
        Effect.result,
        Effect.provide(
          guardLayer({
            repositoryRoot: fixture.root,
            threads: [busy],
            projects: [
              { id: projectId, workspaceRoot: fixture.project },
              { id: nestedProjectId, workspaceRoot: fixture.nested },
            ],
            windows: true,
          }),
        ),
      );
      expect(result._tag).toBe("Failure");
    }),
  );

  it.effect("refuses a switch through a symlinked nested project alias", () =>
    Effect.gen(function* () {
      const result = yield* checkCheckout("test", "/repo").pipe(
        Effect.result,
        Effect.provide(
          guardLayer({
            repositoryRoot: "/repo",
            threads: [thread("nested alias running", { projectId: nestedProjectId })],
            projects: [
              { id: projectId, workspaceRoot: "/repo" },
              { id: nestedProjectId, workspaceRoot: "/alias/repo/packages/app" },
            ],
            realPaths: {
              "/alias/repo/packages/app": "/repo/packages/app",
            },
          }),
        ),
      );
      expect(result._tag).toBe("Failure");
    }),
  );

  it.effect("canonicalizes worktree aliases before comparing an active thread", () =>
    Effect.gen(function* () {
      const aliasedThread = thread("aliased worktree running", {
        worktreePath: "/alias/worktree",
      });
      const result = yield* checkCheckout("test", "/alias/worktree").pipe(
        Effect.result,
        Effect.provide(
          guardLayer({
            repositoryRoot: "/worktree",
            threads: [aliasedThread],
            projects: [],
            realPaths: {
              "/alias/worktree": "/worktree",
            },
          }),
        ),
      );
      expect(result._tag).toBe("Failure");
    }),
  );

  it.effect.each([
    {
      name: "stored alias, mutation physical",
      storedWorktreePath: "/alias/worktree",
      mutationCwd: "/worktree",
    },
    {
      name: "stored physical, mutation alias",
      storedWorktreePath: "/worktree",
      mutationCwd: "/alias/worktree",
    },
  ])(
    "finds an archived running worktree thread across symlink spellings: $name",
    ({ storedWorktreePath, mutationCwd }) =>
      Effect.gen(function* () {
        const result = yield* checkCheckout("test", mutationCwd).pipe(
          Effect.result,
          Effect.provide(
            guardLayer({
              repositoryRoot: "/worktree",
              threads: [
                thread("archived aliased worktree running", {
                  worktreePath: storedWorktreePath,
                  archived: true,
                }),
              ],
              projects: [],
              realPaths: {
                "/alias/worktree": "/worktree",
              },
            }),
          ),
        );
        expect(result._tag).toBe("Failure");
      }),
  );
});

describe("withCheckoutMutationGuard", () => {
  it.effect.each([
    { name: "nested path", physical: "/repo/packages/app" },
    { name: "nested alias with a disjoint target", physical: "/other/app" },
  ])("holds a turn start at a $name until checkout finishes", ({ physical }) => {
    const fileSystem = FileSystem.makeNoop({
      realPath: (target) => Effect.succeed(target === "/repo/packages/app" ? physical : target),
    });
    const layer = guardLayer({
      repositoryRoot: "/repo",
      threads: [],
      fileSystem,
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const mutationEntered = yield* Deferred.make<void>();
        const releaseMutation = yield* Deferred.make<void>();
        const events: string[] = [];
        const mutation = yield* withCheckoutMutationGuard("test", "/repo", () =>
          Deferred.succeed(mutationEntered, undefined).pipe(
            Effect.andThen(Deferred.await(releaseMutation)),
            Effect.andThen(Effect.sync(() => events.push("mutation finished"))),
          ),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(mutationEntered);

        const turnStart = yield* withTurnStartReservation(
          fileSystem,
          path,
          "/repo/packages/app",
          Effect.sync(() => events.push("turn started")),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        expect(events).toEqual([]);

        yield* Deferred.succeed(releaseMutation, undefined);
        yield* Fiber.join(mutation);
        yield* Fiber.join(turnStart);
        expect(events).toEqual(["mutation finished", "turn started"]);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect.each([
    { name: "nested path", physical: "/repo/packages/app" },
    { name: "nested alias with a disjoint target", physical: "/other/app" },
  ])("checks again after startup at a $name wins the reservation", ({ physical }) => {
    const fileSystem = FileSystem.makeNoop({
      realPath: (target) => Effect.succeed(target === "/repo/packages/app" ? physical : target),
    });
    let shellLookups = 0;
    let runningThreads: ReadonlyArray<ReturnType<typeof thread>> = [];
    const layer = guardLayer({
      repositoryRoot: "/repo",
      threads: () => runningThreads,
      fileSystem,
      onShellLookup: () => {
        shellLookups++;
      },
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const turnStarted = yield* Deferred.make<void>();
        const releaseTurn = yield* Deferred.make<void>();
        const events: string[] = [];
        const turnStart = yield* withTurnStartReservation(
          fileSystem,
          path,
          "/repo/packages/app",
          Effect.sync(() => {
            runningThreads = [thread("nested running", { projectId: nestedProjectId })];
            events.push("turn started");
          }).pipe(
            Effect.andThen(Deferred.succeed(turnStarted, undefined)),
            Effect.andThen(Deferred.await(releaseTurn)),
          ),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(turnStarted);

        const mutation = yield* withCheckoutMutationGuard("test", "/repo", () =>
          Effect.sync(() => events.push("mutation ran")),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        // A synchronous realPath lets the forked mutation reach the reservation
        // before this assertion, so no shell lookup means it is still waiting.
        expect(shellLookups).toBe(0);

        yield* Deferred.succeed(releaseTurn, undefined);
        yield* Fiber.join(turnStart);
        const mutationExit = yield* Fiber.await(mutation);
        expect(Exit.isFailure(mutationExit)).toBe(true);
        expect(shellLookups).toBeGreaterThan(0);
        expect(events).toEqual(["turn started"]);
      }),
    ).pipe(Effect.provide(layer));
  });
  it.effect("refuses the mutation when the checkout is retargeted under its reservation", () =>
    Effect.gen(function* () {
      let probes = 0;
      const events: string[] = [];
      const result = yield* withCheckoutMutationGuard("test", "/repo", () =>
        Effect.sync(() => events.push("mutation ran")),
      ).pipe(
        Effect.result,
        Effect.provide(
          guardLayer({
            repositoryRoot: () => {
              probes += 1;
              return Effect.succeed(probes === 1 ? "/repo" : "/retargeted");
            },
            threads: [],
            projects: [],
          }),
        ),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.detail).toContain("retargeted");
      }
      expect(events).toEqual([]);
    }),
  );

  it.effect("refuses a directory replaced during occupancy inspection", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-replaced-checkout-" });
      const checkout = path.join(parent, "checkout");
      yield* fs.makeDirectory(checkout);
      let entered = false;
      const result = yield* withCheckoutMutationGuard("test", checkout, () =>
        Effect.sync(() => {
          entered = true;
        }),
      ).pipe(
        Effect.result,
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(GitWorkflowService.GitWorkflowService)({
              repositoryRoot: () => Effect.succeed(checkout),
            }),
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              listWorkspaceOccupants: () =>
                Effect.orDie(
                  fs
                    .rename(checkout, path.join(parent, "old"))
                    .pipe(Effect.andThen(fs.makeDirectory(checkout)), Effect.as([])),
                ),
            }),
          ),
        ),
      );
      expect(result._tag).toBe("Failure");
      expect(entered).toBe(false);
    }).pipe(Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))),
  );

  it.effect("refuses the mutation when the verification repository probe fails", () =>
    Effect.gen(function* () {
      let probes = 0;
      const events: string[] = [];
      const result = yield* withCheckoutMutationGuard("test", "/repo", () =>
        Effect.sync(() => events.push("mutation ran")),
      ).pipe(
        Effect.result,
        Effect.provide(
          guardLayer({
            repositoryRoot: () => {
              probes += 1;
              return probes === 1
                ? Effect.succeed("/repo")
                : Effect.fail("verification probe failed" as never);
            },
            threads: [],
            projects: [],
          }),
        ),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.detail).toContain("Failed to verify the checkout");
      }
      expect(events).toEqual([]);
    }),
  );

  it.effect("releases the checkout reservation when the guard fails", () =>
    Effect.gen(function* () {
      const occupants = [thread("still running", { worktreePath: "/repo" })];
      const events: string[] = [];
      const layer = guardLayer({
        repositoryRoot: "/repo",
        threads: () => occupants,
        projects: [],
      });
      const first = yield* withCheckoutMutationGuard("test", "/repo", () =>
        Effect.sync(() => events.push("first mutation ran")),
      ).pipe(Effect.result, Effect.provide(layer));
      expect(first._tag).toBe("Failure");
      occupants.length = 0;
      const second = yield* withCheckoutMutationGuard("test", "/repo", () =>
        Effect.sync(() => events.push("second mutation ran")),
      ).pipe(Effect.result, Effect.provide(layer));
      expect(second._tag).toBe("Success");
      expect(events).toEqual(["second mutation ran"]);
    }),
  );

  it.effect("releases the checkout reservation when the mutation is cancelled", () => {
    const layer = guardLayer({ repositoryRoot: "/repo", threads: [], projects: [] });
    return Effect.scoped(
      Effect.gen(function* () {
        const mutationStarted = yield* Deferred.make<void>();
        const events: string[] = [];
        const interrupted = yield* withCheckoutMutationGuard("test", "/repo", () =>
          Deferred.succeed(mutationStarted, undefined).pipe(Effect.andThen(Effect.never)),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(mutationStarted);
        yield* Fiber.interrupt(interrupted);
        const second = yield* withCheckoutMutationGuard("test", "/repo", () =>
          Effect.sync(() => events.push("second mutation ran")),
        ).pipe(Effect.result);
        expect(second._tag).toBe("Success");
        expect(events).toEqual(["second mutation ran"]);
      }),
    ).pipe(Effect.provide(layer));
  });
});
