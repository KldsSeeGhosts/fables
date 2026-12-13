import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.effect("drops the stored inline-edit setting and keeps coordinator release rules", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 162 });
    const at = "2026-12-01T12:00:00.000Z";
    yield* sql`
      INSERT INTO captains (id, name, role, instructions, avatar, primary_thread_id,
        scoped_project_ids, report_policy, created_at, updated_at, coordinator_only, inline_edits_enabled)
      VALUES ('maria', 'Maria', '', '', '{}', 'captain:maria:0', '["acme-web"]', 'context',
        ${at}, ${at}, 1, 0)
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES ('captain:maria:0', 'acme-web', 'Maria', 'codex', 'full-access', 'default',
        ${at}, ${at}, '{}')
    `;
    yield* sql`
      INSERT INTO duet_inline_workspaces (
        thread_id, captain_id, project_id, repository_root, worktree_path, bound_worktree_path,
        git_dir_identity, base_commit, continuation_message_id, reserved
      ) VALUES ('captain:maria:0', 'maria', 'acme-web', '/repo/acme', '/repo/acme-duet',
        '/repo/acme-duet', '/repo/acme/.git:1:1', 'abc123', NULL, 1)
    `;

    yield* runMigrations({ toMigrationInclusive: 163 });

    const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(captains)`;
    assert.notInclude(
      columns.map(({ name }) => name),
      "inline_edits_enabled",
    );
    const [trigger] = yield* sql<{ readonly sql: string }>`
      SELECT sql FROM sqlite_master
      WHERE type = 'trigger' AND name = 'duet_inline_workspaces_captain_updated'
    `;
    assert.isDefined(trigger);
    assert.notInclude(trigger.sql, "inline_edits_enabled");
    assert.include(trigger.sql, "NEW.coordinator_only = 0");
    const [reserved] = yield* sql<{ readonly reserved: number }>`
      SELECT reserved FROM duet_inline_workspaces WHERE thread_id = 'captain:maria:0'
    `;
    assert.equal(reserved?.reserved, 1);
    yield* sql`UPDATE captains SET coordinator_only = 0 WHERE id = 'maria'`;
    const [released] = yield* sql<{
      readonly reserved: number;
      readonly continuation: string | null;
    }>`
      SELECT reserved, continuation_message_id AS continuation
      FROM duet_inline_workspaces WHERE thread_id = 'captain:maria:0'
    `;
    assert.deepEqual(released, { reserved: 0, continuation: null });
    assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 163 }), []);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
