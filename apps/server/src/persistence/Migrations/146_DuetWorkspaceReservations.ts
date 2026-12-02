import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE duet_inline_workspaces RENAME TO duet_inline_workspaces_legacy`;
  yield* sql`
    CREATE TABLE duet_inline_workspaces (
      thread_id TEXT PRIMARY KEY,
      captain_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      repository_root TEXT NOT NULL,
      worktree_path TEXT NOT NULL,
      bound_worktree_path TEXT NOT NULL,
      git_dir_identity TEXT NOT NULL,
      base_commit TEXT NOT NULL,
      continuation_message_id TEXT,
      reserved INTEGER NOT NULL CHECK (reserved IN (0, 1))
    )
  `;
  yield* sql`
    INSERT INTO duet_inline_workspaces
    SELECT w.thread_id, w.captain_id, w.project_id, w.repository_root, w.worktree_path,
      json_extract(t.payload_json, '$.worktreePath'), w.git_dir_identity, w.base_commit,
      w.continuation_message_id,
      (c.inline_edits_enabled = 1 AND c.coordinator_only = 1
        AND c.archived_at IS NULL AND t.archived_at IS NULL
        AND json_extract(t.payload_json, '$.worktreePath') = w.worktree_path)
    FROM duet_inline_workspaces_legacy w
    JOIN captains c ON c.id = w.captain_id AND c.kind = 'duet'
      AND c.primary_thread_id = w.thread_id
    JOIN orchestration_v2_projection_threads t ON t.thread_id = w.thread_id
      AND t.project_id = w.project_id AND t.deleted_at IS NULL
      AND json_extract(t.payload_json, '$.worktreePath') IS NOT NULL
  `;
  yield* sql`DROP TABLE duet_inline_workspaces_legacy`;
  yield* sql`
    CREATE UNIQUE INDEX duet_inline_workspaces_reserved_path
    ON duet_inline_workspaces (worktree_path) WHERE reserved = 1
  `;
  yield* sql`
    CREATE TRIGGER duet_inline_workspaces_captain_updated
    AFTER UPDATE OF primary_thread_id, archived_at, inline_edits_enabled, coordinator_only ON captains
    BEGIN
      DELETE FROM duet_inline_workspaces
      WHERE captain_id = NEW.id AND thread_id <> NEW.primary_thread_id;
      UPDATE duet_inline_workspaces SET reserved = 0, continuation_message_id = NULL
      WHERE captain_id = NEW.id
        AND (NEW.archived_at IS NOT NULL OR NEW.inline_edits_enabled = 0 OR NEW.coordinator_only = 0);
    END
  `;
  yield* sql`
    CREATE TRIGGER duet_inline_workspaces_captain_deleted AFTER DELETE ON captains
    BEGIN
      DELETE FROM duet_inline_workspaces WHERE captain_id = OLD.id;
    END
  `;
  // Apply releases on live events so rebuilding the thread projection cannot release a workspace.
  yield* sql`
    CREATE TRIGGER duet_inline_workspaces_thread_changed AFTER INSERT ON orchestration_events
    WHEN NEW.application_event_version = 2 AND NEW.aggregate_kind = 'thread'
      AND NEW.event_type IN ('thread.archived', 'thread.deleted', 'thread.metadata-updated')
    BEGIN
      UPDATE duet_inline_workspaces SET reserved = 0, continuation_message_id = NULL
      WHERE thread_id = NEW.stream_id AND NEW.event_type = 'thread.archived';
      DELETE FROM duet_inline_workspaces WHERE thread_id = NEW.stream_id AND (
        NEW.event_type = 'thread.deleted' OR (
          NEW.event_type = 'thread.metadata-updated'
          AND json_extract(NEW.payload_json, '$.worktreePath') IS NOT bound_worktree_path
          AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_threads
            WHERE thread_id = NEW.stream_id
              AND json_extract(payload_json, '$.worktreePath') IS NOT NULL
          )
        )
      );
    END
  `;
});
