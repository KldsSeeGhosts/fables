import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TRIGGER duet_inline_workspaces_captain_updated`;
  yield* sql`ALTER TABLE captains DROP COLUMN inline_edits_enabled`;
  yield* sql`
    CREATE TRIGGER duet_inline_workspaces_captain_updated
    AFTER UPDATE OF primary_thread_id, archived_at, coordinator_only ON captains
    BEGIN
      DELETE FROM duet_inline_workspaces
      WHERE captain_id = NEW.id AND thread_id <> NEW.primary_thread_id;
      UPDATE duet_inline_workspaces SET reserved = 0, continuation_message_id = NULL
      WHERE captain_id = NEW.id
        AND (NEW.archived_at IS NOT NULL OR NEW.coordinator_only = 0);
    END
  `;
});
