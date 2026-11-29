import { ProjectId, ThreadId } from "@t3tools/contracts";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitManager from "./GitManager.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { withCheckoutMutationGuard } from "./sharedCheckoutGuard.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "../vcs/VcsProjectConfig.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("GitWorkflowService", (it) => {
  it.effect("finds a name among the refs of every namespace", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ref-named-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
        ["update-ref", "refs/remotes/upstream/feature/topic", "HEAD"],
        ["symbolic-ref", "refs/remotes/origin/alias", "refs/heads/main"],
        ["update-ref", "refs/mirror/origin/mirrored", "HEAD"],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }
      const found = yield* Effect.forEach(
        ["main", "feature/topic", "alias", "mirrored", "t3/renamed", "feature/*"],
        (refName) => workflow.hasRefNamed({ cwd, refName }),
      );
      assert.deepEqual(found, [true, true, true, true, false, false]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(
            Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
              resolve: () => Effect.succeed({ kind: "git" } as VcsDriverRegistry.VcsDriverHandle),
            }),
          ),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(VcsProcess.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-ref-named-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("reads no HEAD path from a removed worktree without spawning Git", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-removed-wt-" });
      const removed = `${parent}/removed`;
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      assert.strictEqual(yield* workflow.headPath(removed), null);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({})),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provide(
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              execute: (input) => Effect.die(`spawned Git in ${input.cwd}`),
            }),
          ),
        ),
      ),
    ),
  );

  it.effect("blocks a native checkout switch when Git and project path spellings differ", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-native-guard-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
        ["branch", "other"],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }
      const root = yield* workflow.repositoryRoot(cwd);
      assert.isNotNull(root);
      if (root === null) return;
      const projectId = ProjectId.make("project-native-root");
      const nestedProjectId = ProjectId.make("project-native-nested");
      // Native Windows Git reports forward slashes while a project commonly
      // stores the host's backslash spelling. Keep that exact mismatch here.
      const nestedRoot =
        path.sep === "\\" ? `${root.replaceAll("/", "\\")}\\packages\\app` : `${root}/packages/app`;
      yield* fileSystem.makeDirectory(nestedRoot, { recursive: true });
      const busyThread = {
        id: ThreadId.make("thread-native-nested"),
        title: "native nested running",
        projectId: nestedProjectId,
        worktreePath: null,
        activityRunStatus: "running",
      };
      const guardServices = Layer.mergeAll(
        Layer.succeed(GitWorkflowService.GitWorkflowService, workflow),
        Layer.mock(ProjectService.ProjectService)({
          listShells: (options) => {
            const requested = new Set(options?.projectIds ?? []);
            return Effect.succeed(
              [
                { id: projectId, workspaceRoot: root },
                { id: nestedProjectId, workspaceRoot: nestedRoot },
              ].filter((project) => requested.has(project.id)) as never,
            );
          },
          snapshot: Effect.succeed({
            projects: [
              { id: projectId, workspaceRoot: root },
              { id: nestedProjectId, workspaceRoot: nestedRoot },
            ],
          } as never),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          listWorkspaceOccupants: () => Effect.succeed([busyThread] as never),
        }),
      );
      const exit = yield* withCheckoutMutationGuard(
        "GitWorkflowService.switchRef",
        cwd,
        (checkoutCwd) => workflow.switchRef({ cwd: checkoutCwd, refName: "other" }),
      ).pipe(Effect.exit, Effect.provide(guardServices));
      assert.isTrue(Exit.isFailure(exit));
      const current = yield* driver.execute({
        operation: "test.currentBranch",
        cwd,
        args: ["branch", "--show-current"],
      });
      assert.equal(current.stdout.trim(), "main");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(
            VcsDriverRegistry.layer.pipe(
              Layer.provide(VcsProjectConfig.layer),
              Layer.provide(VcsProcess.layer),
            ),
          ),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(VcsProcess.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-native-guard-config-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("preserves a tracked file shared with an active separately rooted nested repo", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-nested-checkout-guard-",
      });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const git = (args: ReadonlyArray<string>, repo = cwd) =>
        driver
          .execute({ operation: "test.nestedCheckout", cwd: repo, args })
          .pipe(Effect.map((result) => result.stdout.trim()));
      const nestedRoot = path.join(cwd, "packages", "app");
      const tracked = path.join(nestedRoot, "tracked.txt");
      const commit = ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m"];
      yield* git(["init", "-b", "main"]);
      yield* fileSystem.makeDirectory(nestedRoot, { recursive: true });
      yield* fileSystem.writeFileString(tracked, "main\n");
      yield* git(["add", "packages/app/tracked.txt"]);
      yield* git([...commit, "main"]);
      yield* git(["checkout", "-b", "other"]);
      yield* fileSystem.writeFileString(tracked, "other\n");
      yield* git(["add", "packages/app/tracked.txt"]);
      yield* git([...commit, "other"]);
      yield* git(["checkout", "main"]);
      yield* git(["init", "-b", "nested"], nestedRoot);
      yield* git(["add", "tracked.txt"], nestedRoot);
      yield* git([...commit, "nested"], nestedRoot);
      assert.notEqual(
        yield* workflow.repositoryRoot(cwd),
        yield* workflow.repositoryRoot(nestedRoot),
      );

      const nestedProjectId = ProjectId.make("project-nested-checkout");
      const busyThread = {
        id: ThreadId.make("thread-nested-checkout"),
        title: "nested checkout running",
        projectId: nestedProjectId,
        worktreePath: null,
        activityRunStatus: "running",
      } as const;
      let occupants: ReadonlyArray<typeof busyThread> = [busyThread];
      const guardServices = Layer.mergeAll(
        Layer.succeed(GitWorkflowService.GitWorkflowService, workflow),
        Layer.mock(ProjectService.ProjectService)({
          listShells: () =>
            Effect.succeed([{ id: nestedProjectId, workspaceRoot: nestedRoot }] as never),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          listWorkspaceOccupants: () => Effect.succeed(occupants),
        }),
      );
      const switchRef = withCheckoutMutationGuard(
        "GitWorkflowService.switchRef",
        cwd,
        (checkoutCwd) => workflow.switchRef({ cwd: checkoutCwd, refName: "other" }),
      ).pipe(Effect.exit, Effect.provide(guardServices));
      const beforeHead = yield* git(["rev-parse", "HEAD"]);
      const beforeRefs = yield* git(["show-ref"]);

      const blocked = yield* switchRef;
      assert.deepEqual(
        {
          refused: Exit.isFailure(blocked),
          branch: yield* git(["branch", "--show-current"]),
          head: yield* git(["rev-parse", "HEAD"]),
          refs: yield* git(["show-ref"]),
          tracked: yield* fileSystem.readFileString(tracked),
          nestedStatus: yield* git(["status", "--porcelain"], nestedRoot),
        },
        {
          refused: true,
          branch: "main",
          head: beforeHead,
          refs: beforeRefs,
          tracked: "main\n",
          nestedStatus: "",
        },
      );

      occupants = [];
      assert.isTrue(Exit.isSuccess(yield* switchRef));
      assert.equal(yield* fileSystem.readFileString(tracked), "other\n");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(
            VcsDriverRegistry.layer.pipe(
              Layer.provide(VcsProjectConfig.layer),
              Layer.provide(VcsProcess.layer),
            ),
          ),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(VcsProcess.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-nested-probe-config-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect.skipIf(!symlinksSupported)(
    "blocks a real checkout switch through either spelling of a symlink alias",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-alias-guard-" });
        const physical = path.join(parent, "physical");
        const alias = path.join(parent, "alias");
        yield* fileSystem.makeDirectory(physical);
        const workflow = yield* GitWorkflowService.GitWorkflowService;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const git = (args: ReadonlyArray<string>) =>
          driver.execute({ operation: "test.setupRepo", cwd: physical, args });
        yield* git(["init", "-b", "main"]);
        yield* fileSystem.writeFileString(path.join(physical, "tracked.txt"), "main\n");
        yield* git(["add", "tracked.txt"]);
        yield* git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "main"]);
        yield* git(["branch", "other"]);
        yield* git(["checkout", "other"]);
        yield* fileSystem.writeFileString(path.join(physical, "tracked.txt"), "other\n");
        yield* git(["add", "tracked.txt"]);
        yield* git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "other"]);
        yield* git(["checkout", "main"]);
        yield* fileSystem.symlink(physical, alias);

        for (const fixture of [
          {
            name: "stored alias, mutation physical",
            storedWorktreePath: alias,
            mutationCwd: physical,
          },
          {
            name: "stored physical, mutation alias",
            storedWorktreePath: physical,
            mutationCwd: alias,
          },
        ]) {
          const busyThread = {
            archived: true,
            id: ThreadId.make(`thread-native-alias-${fixture.name}`),
            title: `archived aliased worktree running: ${fixture.name}`,
            projectId: ProjectId.make("project-native-alias"),
            worktreePath: fixture.storedWorktreePath,
            activityRunStatus: "running",
          };
          const guardServices = Layer.mergeAll(
            Layer.succeed(GitWorkflowService.GitWorkflowService, workflow),
            Layer.mock(ProjectService.ProjectService)({
              listShells: () => Effect.succeed([] as never),
              snapshot: Effect.succeed({ projects: [] } as never),
            }),
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              listWorkspaceOccupants: () => Effect.succeed([busyThread] as never),
            }),
          );
          const exit = yield* withCheckoutMutationGuard(
            "GitWorkflowService.switchRef",
            fixture.mutationCwd,
            (checkoutCwd) => workflow.switchRef({ cwd: checkoutCwd, refName: "other" }),
          ).pipe(Effect.exit, Effect.provide(guardServices));
          assert.isTrue(Exit.isFailure(exit), fixture.name);
          const current = yield* driver.execute({
            operation: "test.currentBranch",
            cwd: physical,
            args: ["branch", "--show-current"],
          });
          assert.equal(current.stdout.trim(), "main", fixture.name);
          assert.equal(
            yield* fileSystem.readFileString(path.join(physical, "tracked.txt")),
            "main\n",
            fixture.name,
          );
          assert.equal(
            yield* fileSystem.readFileString(path.join(alias, "tracked.txt")),
            "main\n",
            fixture.name,
          );
        }
      }).pipe(
        Effect.scoped,
        Effect.provide(
          GitWorkflowService.layer.pipe(
            Layer.provide(
              VcsDriverRegistry.layer.pipe(
                Layer.provide(VcsProjectConfig.layer),
                Layer.provide(VcsProcess.layer),
              ),
            ),
            Layer.provide(Layer.mock(GitManager.GitManager)({})),
            Layer.provideMerge(GitVcsDriver.layer),
            Layer.provideMerge(VcsProcess.layer),
            Layer.provideMerge(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3-alias-guard-config-" }).pipe(
                Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
              ),
            ),
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
});
