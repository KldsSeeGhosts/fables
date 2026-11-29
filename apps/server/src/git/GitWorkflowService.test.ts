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
          snapshot: Effect.succeed({
            projects: [
              { id: projectId, workspaceRoot: root },
              { id: nestedProjectId, workspaceRoot: nestedRoot },
            ],
          } as never),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getShellSnapshot: (options) =>
            Effect.succeed({
              threads: options?.projectId === nestedProjectId ? [busyThread] : [],
              archivedThreads: [],
            } as never),
        }),
      );
      const exit = yield* withCheckoutMutationGuard(
        "GitWorkflowService.switchRef",
        cwd,
        workflow.switchRef({ cwd, refName: "other" }),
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
              snapshot: Effect.succeed({ projects: [] } as never),
            }),
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getShellSnapshot: (options) =>
                Effect.succeed(
                  (() => {
                    const matches =
                      options?.worktreePath === busyThread.worktreePath ? [busyThread] : [];
                    return {
                      threads: [],
                      archivedThreads: matches,
                    } as never;
                  })(),
                ),
            }),
          );
          const exit = yield* withCheckoutMutationGuard(
            "GitWorkflowService.switchRef",
            fixture.mutationCwd,
            workflow.switchRef({ cwd: fixture.mutationCwd, refName: "other" }),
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
