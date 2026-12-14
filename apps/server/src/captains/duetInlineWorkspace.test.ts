import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CaptainId,
  MessageId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  type Captain,
  type Project,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import {
  makeCheckDuetWorkspaceReservation,
  makeDuetInlineWorkspace,
  type DuetInlineThread,
} from "./duetInlineWorkspace.ts";

const layer = Layer.mergeAll(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "duet-git-" })),
    Layer.provide(VcsProcess.layer),
  ),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

it.live("verifies only the dedicated checkout and baseline of the active Duet thread", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const workspace = yield* makeDuetInlineWorkspace;
    const isReserved = yield* makeCheckDuetWorkspaceReservation;
    if (workspace === undefined) return yield* Effect.die("Missing test workspace services");
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "duet-inline-edit-" });
    const root = path.join(parent, "main");
    const checkout = path.join(parent, "dedicated");
    const run = (cwd: string, ...args: string[]) =>
      git.execute({ operation: "DuetInlineWorkspace.test", cwd, args, timeoutMs: 10_000 });
    yield* fs.makeDirectory(root);
    yield* run(root, "init", "-b", "main");
    yield* fs.writeFileString(path.join(root, "label.txt"), "Place order");
    yield* run(root, "add", "label.txt");
    yield* run(
      root,
      "-c",
      "user.name=Acme",
      "-c",
      "user.email=dev@acme.test",
      "commit",
      "-m",
      "Base",
    );
    const legacyPath = path.join(parent, "legacy");
    yield* run(root, "worktree", "add", "-b", "legacy", legacyPath);
    yield* run(
      root,
      "-c",
      "user.name=Acme",
      "-c",
      "user.email=dev@acme.test",
      "commit",
      "--allow-empty",
      "-m",
      "Current",
    );
    const { commitSha } = yield* git.resolveCommit({ cwd: root, revision: "HEAD" });
    yield* run(root, "worktree", "add", "-b", "duet/checkout", checkout, commitSha);
    yield* runMigrations();
    const projectId = ProjectId.make("acme-web");
    const threadId = ThreadId.make("captain:maria:0");
    const captainId = CaptainId.make("maria");
    const timestamp = "2026-11-27T00:00:00.000Z";
    yield* sql`
      INSERT INTO captains (id, name, role, instructions, avatar, primary_thread_id,
        scoped_project_ids, report_policy, created_at, updated_at, coordinator_only)
      VALUES (${captainId}, 'Maria', '', '', '{}', ${threadId}, '["acme-web"]', 'context',
        ${timestamp}, ${timestamp}, 1)
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES (${threadId}, ${projectId}, 'Maria', 'codex', 'full-access', 'default',
        ${timestamp}, ${timestamp}, '{}')
    `;
    const setBinding = (worktreePath: string | null) => sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.worktreePath', ${worktreePath})
      WHERE thread_id = ${threadId}
    `;
    const emit = (type: string, version: number, payload: object = {}) => sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
        actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (${"event-" + version}, 'thread', ${threadId}, ${version}, ${type}, ${timestamp},
        'server', ${JSON.stringify(payload)}, '{}', 2)
    `;
    const captain = {
      id: captainId,
      primaryThreadId: threadId,
      earlierThreadIds: [],
      kind: "duet",
      name: "Maria",
      role: "",
      instructions: "",
      avatar: { preset: "compass", color: "violet" },
      scopedProjectIds: [projectId],
      reportPolicy: "context",
      coordinatorOnly: true,
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt: null,
    } satisfies Captain;
    const project = {
      id: projectId,
      title: "Acme Web",
      workspaceRoot: root,
      defaultModelSelection: null,
      scripts: [],
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
    } satisfies Project;
    const thread = {
      id: threadId,
      projectId,
      worktreePath: checkout,
      branch: "duet/checkout",
      archivedAt: null,
      interactionMode: "default",
    } satisfies DuetInlineThread;
    const message = {
      id: MessageId.make("fictional-direct"),
      createdBy: "user",
      creationSource: "web",
    } as const;
    const continuationId = MessageId.make("fictional-handoff");
    const receipt = {
      captain,
      project,
      thread: { ...thread, worktreePath: null },
      worktreePath: checkout,
      branch: thread.branch,
      baseCommit: commitSha,
      continuationId,
    };
    expect(yield* workspace.verify(captain, thread, project, message)).toMatchObject({
      state: "unavailable",
    });
    expect(yield* workspace.register({ ...receipt, worktreePath: root, branch: "main" })).toBe(
      false,
    );
    expect(yield* workspace.register({ ...receipt, baseCommit: "wrong" })).toBe(false);
    expect(
      yield* workspace.verify(captain, { ...thread, worktreePath: null }, project, message),
    ).toEqual({ state: "prepare" });
    const legacy = { ...thread, worktreePath: legacyPath, branch: "legacy" };
    yield* setBinding(legacyPath);
    yield* sql`
      WITH RECURSIVE peers(n) AS (
        SELECT 1 UNION ALL SELECT n + 1 FROM peers WHERE n < 43
      )
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      )
      SELECT 'shared-' || n, project_id, 'Other', default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      FROM orchestration_v2_projection_threads CROSS JOIN peers WHERE thread_id = ${threadId}
    `;
    const movePeer = (worktreePath: string) => sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.worktreePath', ${worktreePath})
      WHERE thread_id = 'shared-1'
    `;
    const prepare = () => workspace.verify(captain, legacy, project, message);
    const ready = yield* workspace.prepare(captain, legacy, project);
    if (ready.state !== "prepare") return yield* Effect.die(ready.reason);
    const replacement = { ...receipt, thread: legacy, legacyIdentity: ready.legacyIdentity };
    expect(yield* prepare()).toEqual({ state: "prepare" });
    expect(yield* isReserved(legacyPath)).toBe(false);
    expect(
      yield* workspace.verify(captain, legacy, project, {
        id: continuationId,
        createdBy: "agent",
        creationSource: "mcp",
      }),
    ).toMatchObject({ state: "unavailable" });
    expect(yield* workspace.register({ ...replacement, legacyIdentity: "stale" })).toBe(false);
    expect(
      yield* workspace.verify(captain, legacy, project, {
        ...message,
        scheduledTaskId: ScheduledTaskId.make("routine:review"),
      }),
    ).toMatchObject({ state: "unavailable" });
    expect(
      yield* workspace.verify(captain, { ...legacy, branch: "other" }, project, message),
    ).toMatchObject({ state: "unavailable" });
    const oldHead = yield* workspace.resolveBase(legacyPath, "HEAD");
    expect(oldHead).not.toBe(commitSha);
    expect(
      yield* workspace.register({
        ...replacement,
        worktreePath: legacyPath,
        branch: "legacy",
        baseCommit: oldHead,
      }),
    ).toBe(false);
    const draft = path.join(legacyPath, "draft.txt");
    yield* fs.writeFileString(draft, "pending");
    expect(yield* prepare()).toMatchObject({ state: "unavailable" });
    expect(yield* workspace.register(replacement)).toBe(false);
    expect(yield* fs.readFileString(draft)).toBe("pending");
    yield* fs.remove(draft);
    yield* setBinding(null);
    expect(yield* workspace.register(replacement)).toBe(false);
    yield* setBinding(legacyPath);
    yield* fs.writeFileString(path.join(checkout, "draft.txt"), "new work");
    expect(yield* workspace.register(replacement)).toBe(false);
    yield* fs.remove(path.join(checkout, "draft.txt"));
    yield* movePeer(checkout);
    expect(yield* workspace.register(replacement)).toBe(false);
    yield* movePeer(legacyPath);
    expect(yield* workspace.register(replacement)).toBe(true);
    yield* workspace.release(threadId, legacyPath);
    expect(yield* isReserved(checkout)).toBe(true);
    expect(yield* prepare()).toMatchObject({ state: "unavailable" });
    expect(yield* workspace.register(replacement)).toBe(false);
    yield* emit("thread.metadata-updated", 1, { worktreePath: checkout });
    expect(yield* workspace.resolveBase(legacyPath, "HEAD")).toBe(oldHead);
    yield* setBinding(checkout);
    expect(yield* isReserved(checkout)).toBe(true);
    expect(yield* isReserved(root)).toBe(false);
    const verified = {
      state: "verified",
      path: yield* fs.realPath(checkout),
      branch: thread.branch,
      baseCommit: commitSha,
    };
    expect(
      yield* workspace.verify(captain, thread, project, {
        id: continuationId,
        createdBy: "agent",
        creationSource: "mcp",
      }),
    ).toEqual(verified);
    expect(
      yield* workspace.verify(captain, thread, project, {
        ...message,
        id: MessageId.make("next-direct"),
        creationSource: "mobile",
      }),
    ).toEqual(verified);
    expect(yield* isReserved(legacyPath)).toBe(false);
    const [peers] = yield* sql`
      SELECT count(*) AS remaining FROM orchestration_v2_projection_threads
      WHERE thread_id LIKE 'shared-%' AND json_extract(payload_json, '$.worktreePath') = ${legacyPath}
    `;
    expect(peers?.remaining).toBe(43);
    yield* movePeer(checkout);
    expect(yield* workspace.verify(captain, thread, project, message)).toMatchObject({
      state: "unavailable",
    });
    yield* movePeer(legacyPath);
    yield* run(checkout, "switch", "-c", "duet/checkout-v2");
    const verifiedOnNewBranch = { ...verified, branch: "duet/checkout-v2" };
    expect(yield* workspace.verify(captain, thread, project, message)).toEqual(verifiedOnNewBranch);
    expect(
      yield* workspace.verify(captain, thread, project, {
        id: continuationId,
        createdBy: "agent",
        creationSource: "mcp",
      }),
    ).toEqual(verifiedOnNewBranch);
    for (const untrusted of [
      { ...message, createdBy: "agent" as const },
      { ...message, senderThreadId: ThreadId.make("captain:chorus:0") },
      { ...message, scheduledTaskId: ScheduledTaskId.make("routine:review") },
    ]) {
      expect(yield* workspace.verify(captain, thread, project, untrusted)).toMatchObject({
        state: "unavailable",
      });
    }
    expect(
      yield* workspace.verify(captain, { ...thread, interactionMode: "plan" }, project, message),
    ).toMatchObject({ state: "unavailable" });
    expect(
      yield* workspace.verify({ ...captain, coordinatorOnly: false }, thread, project, message),
    ).toEqual({ state: "disabled" });
    expect(
      yield* workspace.verify(
        { ...captain, primaryThreadId: ThreadId.make("captain:maria:1") },
        thread,
        project,
        message,
      ),
    ).toMatchObject({ state: "unavailable" });
    yield* fs.writeFileString(path.join(checkout, "label.txt"), "Review order");
    yield* run(checkout, "add", "label.txt");
    expect((yield* run(root, "diff", "--cached", "--name-only")).stdout).toBe("");
    expect(yield* fs.readFileString(path.join(root, "label.txt"))).toBe("Place order");

    yield* emit("thread.archived", 2);
    yield* sql`
      UPDATE orchestration_v2_projection_threads SET archived_at = ${timestamp}
      WHERE thread_id = ${threadId}
    `;
    expect(yield* isReserved(checkout)).toBe(false);
    expect(yield* workspace.verify(captain, thread, project, message)).toMatchObject({
      state: "unavailable",
    });
    yield* sql`
      UPDATE orchestration_v2_projection_threads SET archived_at = NULL WHERE thread_id = ${threadId}
    `;
    expect(yield* isReserved(checkout)).toBe(false);
    expect(
      yield* workspace.verify(captain, thread, project, {
        id: continuationId,
        createdBy: "agent",
        creationSource: "mcp",
      }),
    ).toMatchObject({ state: "unavailable" });
    const occupant = ThreadId.make("fictional-occupant");
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      )
      SELECT ${occupant}, project_id, 'Occupant', default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
    `;
    expect(yield* workspace.verify(captain, thread, project, message)).toEqual({
      state: "unavailable",
      reason: "another active thread is attached to the Duet checkout",
    });
    expect(yield* isReserved(checkout)).toBe(false);
    yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = ${occupant}`;
    expect(yield* workspace.verify(captain, thread, project, message)).toEqual(verifiedOnNewBranch);

    for (const disable of [
      sql`UPDATE captains SET archived_at = ${timestamp} WHERE id = ${captainId}`,
      sql`UPDATE captains SET coordinator_only = 0 WHERE id = ${captainId}`,
    ]) {
      yield* disable;
      expect(yield* isReserved(checkout)).toBe(false);
      expect(yield* workspace.verify(captain, thread, project, message)).toMatchObject({
        state: "unavailable",
      });
      yield* setBinding(null);
      expect(yield* workspace.register({ ...receipt, branch: "duet/checkout-v2" })).toBe(false);
      yield* setBinding(checkout);
      yield* sql`
        UPDATE captains SET archived_at = NULL, coordinator_only = 1
        WHERE id = ${captainId}
      `;
      expect(yield* isReserved(checkout)).toBe(false);
      expect(yield* workspace.verify(captain, thread, project, message)).toEqual(
        verifiedOnNewBranch,
      );
      expect(yield* isReserved(checkout)).toBe(true);
    }

    yield* run(checkout, "reset", "--hard", "HEAD");
    yield* run(checkout, "switch", "--orphan", "duet/unrelated");
    yield* run(
      checkout,
      "-c",
      "user.name=Acme",
      "-c",
      "user.email=dev@acme.test",
      "commit",
      "--allow-empty",
      "-m",
      "Unrelated",
    );
    expect(yield* workspace.verify(captain, thread, project, message)).toEqual({
      state: "unavailable",
      reason: "the checkout no longer contains its recorded baseline",
    });
    yield* run(checkout, "switch", "duet/checkout");
    yield* emit("thread.metadata-updated", 3, { worktreePath: checkout });
    expect(yield* isReserved(checkout)).toBe(true);
    yield* emit("thread.metadata-updated", 4, { worktreePath: null });
    expect(yield* isReserved(checkout)).toBe(false);
    yield* setBinding(null);
    expect(yield* workspace.register(receipt)).toBe(true);
    yield* setBinding(checkout);
    yield* emit("thread.deleted", 5);
    yield* sql`
      UPDATE orchestration_v2_projection_threads SET deleted_at = ${timestamp}
      WHERE thread_id = ${threadId}
    `;
    expect(yield* isReserved(checkout)).toBe(false);
    yield* setBinding(null);
    expect(yield* workspace.register(receipt)).toBe(false);
    yield* sql`
      UPDATE orchestration_v2_projection_threads SET deleted_at = NULL WHERE thread_id = ${threadId}
    `;
    expect(yield* workspace.register(receipt)).toBe(true);
    yield* setBinding(checkout);
    yield* sql`UPDATE captains SET primary_thread_id = 'captain:maria:1' WHERE id = ${captainId}`;
    expect(yield* isReserved(checkout)).toBe(false);
    yield* sql`UPDATE captains SET primary_thread_id = ${threadId} WHERE id = ${captainId}`;

    yield* setBinding(null);
    expect(yield* workspace.register(receipt)).toBe(true);
    yield* setBinding(checkout);
    yield* run(root, "worktree", "remove", "--force", checkout);
    expect(yield* workspace.verify(captain, thread, project, message)).toMatchObject({
      state: "unavailable",
    });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
