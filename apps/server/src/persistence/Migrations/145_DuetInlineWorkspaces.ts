import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE captains ADD COLUMN inline_edits_enabled INTEGER NOT NULL DEFAULT 0
    CHECK (inline_edits_enabled IN (0, 1))
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS duet_inline_workspaces (
      thread_id TEXT PRIMARY KEY,
      captain_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      repository_root TEXT NOT NULL,
      worktree_path TEXT NOT NULL UNIQUE,
      git_dir_identity TEXT NOT NULL,
      branch TEXT NOT NULL,
      base_commit TEXT NOT NULL,
      continuation_message_id TEXT
    )
  `;
});
