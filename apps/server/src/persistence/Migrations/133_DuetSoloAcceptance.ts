import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE duet_solo_launch_intents (
      command_id TEXT PRIMARY KEY,
      captain_id TEXT NOT NULL,
      retry_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      intent_json TEXT NOT NULL,
      receipt_json TEXT,
      checked_at TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      UNIQUE (captain_id, retry_key)
    )
  `;
  yield* sql`
    CREATE INDEX duet_solo_launch_pending_idx ON duet_solo_launch_intents(checked_at)
    WHERE status = 'pending'
  `;
  yield* sql`
    CREATE TABLE duet_solo_launch_receipts (
      command_id TEXT PRIMARY KEY,
      source_environment_id TEXT NOT NULL,
      source_thread_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      receipt_id TEXT,
      launch_json TEXT
    )
  `;
});
