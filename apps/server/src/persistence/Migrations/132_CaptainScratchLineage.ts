import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE captain_scratch_launch_receipts (
      command_id TEXT PRIMARY KEY,
      source_environment_id TEXT NOT NULL,
      source_thread_id TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      accepted_at TEXT NOT NULL,
      launch_json TEXT NOT NULL,
      title TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE captain_scratch_launches (
      request_id TEXT PRIMARY KEY,
      source_environment_id TEXT NOT NULL,
      source_captain_id TEXT NOT NULL,
      source_thread_id TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      source_title TEXT NOT NULL,
      destination_environment_id TEXT NOT NULL,
      destination_label TEXT NOT NULL,
      retry_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      refused INTEGER NOT NULL DEFAULT 0,
      receipt_json TEXT,
      first_attempt_at TEXT,
      checked_at TEXT,
      confirmed_at TEXT,
      status_available INTEGER NOT NULL DEFAULT 0
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX captain_scratch_launch_retry_idx
    ON captain_scratch_launches(source_captain_id, retry_key)
  `;
  yield* sql`
    CREATE INDEX captain_scratch_launch_conversation_idx
    ON captain_scratch_launches(source_captain_id, source_thread_id)
  `;
  yield* sql`
    CREATE INDEX captain_scratch_launch_refresh_idx ON captain_scratch_launches(checked_at)
    WHERE attempts > 0 AND refused = 0
  `;
});
