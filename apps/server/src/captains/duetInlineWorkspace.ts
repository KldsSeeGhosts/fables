import type {
  Captain,
  GitCommandError,
  MessageId,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  Project,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

export type DuetInlineThread = Pick<
  OrchestrationV2AppThread,
  "id" | "projectId" | "worktreePath" | "branch" | "archivedAt" | "interactionMode" | "linkOrigin"
>;

export type DuetInlineMessage = Pick<
  OrchestrationV2ConversationMessage,
  "id" | "createdBy" | "creationSource" | "senderThreadId" | "linkedSender" | "scheduledTaskId"
>;

export type DuetInlineState =
  | { readonly state: "disabled" | "prepare" }
  | { readonly state: "unavailable"; readonly reason: string }
  | {
      readonly state: "verified";
      readonly path: string;
      readonly branch: string;
      readonly baseCommit: string;
    };

export const isDirectDuetUserMessage = (message: DuetInlineMessage | undefined) =>
  message?.createdBy === "user" &&
  (message.creationSource === "web" || message.creationSource === "mobile") &&
  message.senderThreadId === undefined &&
  message.linkedSender === undefined &&
  message.scheduledTaskId === undefined;

interface WorkspaceReceipt {
  readonly captainId: Captain["id"];
  readonly projectId: Project["id"];
  readonly repositoryRoot: string;
  readonly path: string;
  readonly gitIdentity: string;
  readonly baseCommit: string;
  readonly reserved: 0 | 1;
  readonly continuationId: MessageId | null;
}

export const makeCheckDuetWorkspaceReservation = Effect.gen(function* () {
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const fs = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));
  return Effect.fn("DuetInlineWorkspace.isReserved")(function* (
    cwd: string,
    owner?: DuetInlineThread["id"],
  ) {
    if (sql === undefined || fs === undefined || path === undefined) return false;
    const rows = yield* sql<{
      readonly path: string;
    }>`
      SELECT worktree_path AS path FROM duet_inline_workspaces
      WHERE reserved = 1 ${owner === undefined ? sql`` : sql`AND thread_id <> ${owner}`}
    `;
    if (rows.length === 0) return false;
    const candidate = yield* fs.realPath(cwd).pipe(Effect.orElseSucceed(() => path.resolve(cwd)));
    return rows.some((row) => isWithinRoot(path, candidate, row.path));
  });
});

export const makeDuetInlineWorkspace = Effect.gen(function* () {
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const git = Option.getOrUndefined(yield* Effect.serviceOption(GitVcsDriver));
  const fs = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));
  const environment = Option.getOrUndefined(yield* Effect.serviceOption(ServerEnvironment));
  if (!sql || !git || !fs || !path) return undefined;

  const unavailable = (reason: string) => ({
    state: "unavailable" as const,
    reason,
  });
  const runGit = (cwd: string, args: ReadonlyArray<string>) =>
    git.execute({ operation: "DuetInlineWorkspace.verify", cwd, args, timeoutMs: 5_000 });
  const resolveBase = (cwd: string, revision: string) =>
    git.resolveCommit({ cwd, revision }).pipe(Effect.map(({ commitSha }) => commitSha));
  const gitPath = (cwd: string, option: string) =>
    runGit(cwd, ["rev-parse", "--path-format=absolute", option]).pipe(
      Effect.flatMap(({ stdout }) => fs.realPath(stdout.replace(/\r?\n$/u, ""))),
    );
  const gitIdentity = Effect.fn("DuetInlineWorkspace.gitIdentity")(function* (cwd: string) {
    const dir = yield* gitPath(cwd, "--git-dir");
    const stat = yield* fs.stat(dir);
    const inode = Option.getOrUndefined(stat.ino);
    return inode === undefined ? undefined : `${dir}:${stat.dev}:${inode}`;
  });
  const readReceipt = (threadId: DuetInlineThread["id"]) =>
    sql<WorkspaceReceipt>`
      SELECT captain_id AS captainId, project_id AS projectId, repository_root AS repositoryRoot,
        worktree_path AS path, git_dir_identity AS gitIdentity, base_commit AS baseCommit,
        reserved, continuation_message_id AS continuationId
      FROM duet_inline_workspaces WHERE thread_id = ${threadId}
    `.pipe(Effect.map(([row]) => row));

  const projectAllowsInline = Effect.fn("DuetInlineWorkspace.projectAllowsInline")(function* (
    captain: Captain,
    thread: DuetInlineThread,
    project: Project,
  ) {
    if (
      captain.kind !== "duet" ||
      !captain.coordinatorOnly ||
      captain.primaryThreadId !== thread.id ||
      captain.archivedAt !== null ||
      thread.archivedAt !== null ||
      thread.linkOrigin !== undefined ||
      captain.scopedProjectIds.length !== 1 ||
      captain.scopedProjectIds[0] !== project.id ||
      thread.projectId !== project.id ||
      project.deletedAt !== null ||
      project.archivedAt != null ||
      (project.trackedFolders?.length ?? 0) > 0
    )
      return false;
    const [ownership] = yield* sql<{
      readonly owner: string | null;
      readonly ownerEnvironment: string | null;
      readonly replica: string | null;
      readonly revision: number;
    }>`
      SELECT owner_captain_id AS owner, owner_environment_id AS ownerEnvironment,
        authority_environment_id AS replica, revision
      FROM fleet_project_ownership WHERE project_id = ${project.id}
    `;
    if (ownership !== undefined && ownership.revision > 0) {
      const environmentId =
        environment === undefined ? undefined : yield* environment.getEnvironmentId;
      return (
        ownership.replica === null &&
        ownership.owner === captain.id &&
        ownership.ownerEnvironment === environmentId
      );
    }
    const [scope] = yield* sql<{ readonly owners: number; readonly captainId: string | null }>`
      SELECT count(*) AS owners, min(id) AS captainId FROM captains c
      WHERE c.kind = 'duet' AND c.archived_at IS NULL AND EXISTS (
        SELECT 1 FROM json_each(c.scoped_project_ids) WHERE value = ${project.id}
      )
    `;
    return scope?.owners === 1 && scope.captainId === captain.id && ownership?.replica == null;
  });

  const inspect = Effect.fn("DuetInlineWorkspace.inspect")(function* (
    repositoryRoot: string,
    worktreePath: string,
  ) {
    const [root, worktree] = yield* Effect.all([
      fs.realPath(repositoryRoot),
      fs.realPath(worktreePath),
    ]);
    if (
      root === worktree ||
      isWithinRoot(path, worktree, root) ||
      isWithinRoot(path, root, worktree)
    ) {
      return undefined;
    }
    const [projectTop, checkoutTop, common, checkoutCommon, checkoutBranch, identity] =
      yield* Effect.all(
        [
          gitPath(root, "--show-toplevel"),
          gitPath(worktree, "--show-toplevel"),
          gitPath(root, "--git-common-dir"),
          gitPath(worktree, "--git-common-dir"),
          git.readCurrentBranch(worktree),
          gitIdentity(worktree),
        ],
        { concurrency: 3 },
      );
    if (
      projectTop !== root ||
      checkoutTop !== worktree ||
      common !== checkoutCommon ||
      !checkoutBranch ||
      identity === undefined
    )
      return undefined;
    const worktrees = yield* git.listWorktreePaths(root);
    const linked = yield* Effect.forEach(worktrees.slice(1), (entry) =>
      fs.realPath(entry).pipe(Effect.orElseSucceed(() => entry)),
    );
    return linked.includes(worktree)
      ? { root, worktree, identity, branch: checkoutBranch }
      : undefined;
  });

  const liveBinding = (captain: Captain, thread: DuetInlineThread, project: Project) => sql`
    SELECT 1 FROM captains c
    JOIN orchestration_v2_projection_threads t ON t.thread_id = c.primary_thread_id
    WHERE c.id = ${captain.id} AND c.kind = 'duet' AND c.archived_at IS NULL
      AND c.coordinator_only = 1
      AND json_array_length(c.scoped_project_ids) = 1
      AND json_extract(c.scoped_project_ids, '$[0]') = ${project.id}
      AND t.thread_id = ${thread.id} AND t.project_id = ${project.id}
      AND t.archived_at IS NULL AND t.deleted_at IS NULL AND t.interaction_mode <> 'plan'
      AND json_extract(t.payload_json, '$.linkOrigin') IS NULL
      AND json_extract(t.payload_json, '$.worktreePath') IS ${thread.worktreePath}
  `;

  const occupiedByOther = Effect.fn("DuetInlineWorkspace.occupiedByOther")(function* (
    thread: DuetInlineThread,
    checkout: string,
  ) {
    const others = yield* sql<{ readonly path: string }>`
      SELECT json_extract(payload_json, '$.worktreePath') AS path
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND archived_at IS NULL AND thread_id <> ${thread.id}
        AND json_extract(payload_json, '$.worktreePath') IS NOT NULL
    `;
    const occupied = yield* Effect.findFirst(others, ({ path: other }) =>
      fs.realPath(other).pipe(
        Effect.map((candidate) => isWithinRoot(path, candidate, checkout)),
        Effect.orElseSucceed(() => false),
      ),
    );
    return Option.isSome(occupied);
  });

  const isClean = (cwd: string) =>
    runGit(cwd, [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "status",
      "--porcelain",
      "--untracked-files=normal",
      "--ignore-submodules=none",
    ]).pipe(Effect.map(({ stdout, stdoutTruncated }) => !stdoutTruncated && stdout === ""));

  const prepare = Effect.fn("DuetInlineWorkspace.prepare")(function* (
    captain: Captain,
    thread: DuetInlineThread,
    project: Project,
  ) {
    if (
      thread.interactionMode === "plan" ||
      !(yield* projectAllowsInline(captain, thread, project)) ||
      (yield* liveBinding(captain, thread, project)).length === 0 ||
      (yield* readReceipt(thread.id)) !== undefined
    )
      return unavailable(
        "the Duet binding or workspace record changed. Retry from a direct working turn",
      );
    if (thread.worktreePath === null) {
      const root = yield* fs.realPath(project.workspaceRoot);
      return (yield* gitPath(root, "--show-toplevel")) === root
        ? { state: "prepare" as const, legacyIdentity: undefined }
        : unavailable("the project folder is not the Git root");
    }
    const old = yield* inspect(project.workspaceRoot, thread.worktreePath);
    if (!old || old.branch !== thread.branch)
      return unavailable(
        "the old checkout does not match the project and branch. Check the thread's worktree binding before retrying",
      );
    if (yield* occupiedByOther(thread, old.worktree))
      return unavailable(
        "another active thread uses the old checkout. Move it to its own workspace before retrying",
      );
    if (!(yield* isClean(old.worktree)))
      return unavailable(
        "the old checkout has pending changes. Save them in Git there and retry the direct request",
      );
    return { state: "prepare" as const, legacyIdentity: old.identity };
  });

  const register = Effect.fn("DuetInlineWorkspace.register")(function* (input: {
    readonly captain: Captain;
    readonly thread: DuetInlineThread;
    readonly project: Project;
    readonly worktreePath: string;
    readonly branch: string;
    readonly baseCommit: string;
    readonly continuationId: MessageId | null;
    readonly legacyIdentity?: string | undefined;
  }) {
    const { captain, thread, project } = input;
    const ready = yield* prepare(captain, thread, project);
    if (ready.state !== "prepare" || ready.legacyIdentity !== input.legacyIdentity) return false;
    const workspace = yield* inspect(project.workspaceRoot, input.worktreePath);
    if (
      workspace?.branch !== input.branch ||
      workspace.identity === input.legacyIdentity ||
      (yield* occupiedByOther(thread, workspace.worktree)) ||
      !(yield* isClean(workspace.worktree)) ||
      (thread.worktreePath !== null &&
        input.baseCommit !== (yield* resolveBase(workspace.root, "HEAD")))
    )
      return false;
    const { commitSha } = yield* git.resolveCommit({ cwd: workspace.worktree, revision: "HEAD" });
    if (input.baseCommit !== commitSha) return false;
    const rows = yield* sql`
      INSERT INTO duet_inline_workspaces (
        thread_id, captain_id, project_id, repository_root, worktree_path, bound_worktree_path,
        git_dir_identity, base_commit, continuation_message_id, reserved
      )
      SELECT ${thread.id}, ${captain.id}, ${project.id}, ${workspace.root}, ${workspace.worktree},
        ${input.worktreePath}, ${workspace.identity}, ${input.baseCommit}, ${input.continuationId}, 1
      WHERE EXISTS (${liveBinding(captain, thread, project)})
      ON CONFLICT DO NOTHING
      RETURNING thread_id
    `;
    return rows.length > 0;
  });

  const verify = Effect.fn("DuetInlineWorkspace.verify")(
    function* (
      captain: Captain,
      thread: DuetInlineThread | undefined,
      project: Project | undefined,
      message: DuetInlineMessage | undefined,
    ): Effect.fn.Return<DuetInlineState, GitCommandError | PlatformError | SqlError> {
      if (!captain.coordinatorOnly) return { state: "disabled" };
      if (thread?.interactionMode === "plan") return unavailable("this turn is in Plan mode");
      if (
        thread === undefined ||
        project === undefined ||
        !(yield* projectAllowsInline(captain, thread, project))
      ) {
        return unavailable(
          "the Duet does not own a single active local Git project for this thread",
        );
      }
      const receipt = yield* readReceipt(thread.id);
      const direct = isDirectDuetUserMessage(message);
      if (
        !direct &&
        !(
          receipt?.reserved === 1 &&
          message?.createdBy === "agent" &&
          message.id === receipt.continuationId
        )
      ) {
        return unavailable("this is not a direct user turn or its verified workspace continuation");
      }
      if (receipt === undefined && direct) {
        const ready = yield* prepare(captain, thread, project);
        return ready.state === "prepare" ? { state: "prepare" } : ready;
      }
      if (
        thread.worktreePath === null ||
        receipt === undefined ||
        receipt.captainId !== captain.id ||
        receipt.projectId !== project.id
      ) {
        return unavailable("this thread's checkout has no matching Duet workspace record");
      }
      const workspace = yield* inspect(project.workspaceRoot, thread.worktreePath);
      if (
        workspace === undefined ||
        workspace.root !== receipt.repositoryRoot ||
        workspace.worktree !== receipt.path ||
        workspace.identity !== receipt.gitIdentity
      ) {
        return unavailable("the dedicated Duet checkout is missing or has changed");
      }
      const ancestor = yield* git.execute({
        operation: "DuetInlineWorkspace.baseline",
        cwd: workspace.worktree,
        args: ["merge-base", "--is-ancestor", receipt.baseCommit, "HEAD"],
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      });
      if (ancestor.exitCode !== 0)
        return unavailable("the checkout no longer contains its recorded baseline");
      if (yield* occupiedByOther(thread, workspace.worktree))
        return unavailable("another active thread is attached to the Duet checkout");
      const reservation = yield* sql`
        UPDATE duet_inline_workspaces SET reserved = 1
        WHERE thread_id = ${thread.id} AND git_dir_identity = ${workspace.identity}
          AND base_commit = ${receipt.baseCommit} AND bound_worktree_path = ${thread.worktreePath}
          AND (${direct ? 1 : 0} = 1 OR (reserved = 1 AND continuation_message_id = ${message?.id ?? null}))
          AND EXISTS (${liveBinding(captain, thread, project)})
          AND NOT EXISTS (
            SELECT 1 FROM duet_inline_workspaces
            WHERE reserved = 1 AND worktree_path = ${workspace.worktree} AND thread_id <> ${thread.id}
          )
        RETURNING thread_id
      `;
      if (reservation.length === 0)
        return unavailable("the thread or Duet no longer holds this workspace");
      return {
        state: "verified",
        path: workspace.worktree,
        branch: workspace.branch,
        baseCommit: receipt.baseCommit,
      };
    },
    Effect.orElseSucceed(() =>
      unavailable("the server could not verify the dedicated Duet checkout"),
    ),
  );

  const release = (threadId: DuetInlineThread["id"], worktreePath: string) =>
    sql`DELETE FROM duet_inline_workspaces WHERE thread_id = ${threadId} AND bound_worktree_path = ${worktreePath}`;

  return { register, verify, prepare, resolveBase, release };
});
