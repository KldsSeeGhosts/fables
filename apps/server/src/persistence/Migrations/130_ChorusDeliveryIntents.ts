import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE chorus_incoming_routes ADD COLUMN delivery_key TEXT`;
  yield* sql`
    CREATE UNIQUE INDEX chorus_incoming_routes_delivery_key_idx
    ON chorus_incoming_routes(delivery_key) WHERE delivery_key IS NOT NULL
  `;
  yield* sql`
    CREATE TABLE chorus_delivery_intents (
      request_id TEXT PRIMARY KEY NOT NULL,
      source_captain_id TEXT NOT NULL REFERENCES captains(id) ON DELETE CASCADE,
      source_environment_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      duet_id TEXT NOT NULL,
      retry_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      attempted INTEGER NOT NULL DEFAULT 0,
      message_id TEXT,
      thread_id TEXT,
      run_id TEXT,
      duet_name TEXT,
      status TEXT,
      delivery TEXT,
      terminal INTEGER NOT NULL DEFAULT 0,
      result TEXT,
      status_unavailable INTEGER NOT NULL DEFAULT 0,
      checked_at TEXT NOT NULL DEFAULT '',
      last_confirmed_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      reported_revision INTEGER NOT NULL DEFAULT 0,
      UNIQUE (source_captain_id, retry_key)
    )
  `;
  yield* sql`
    CREATE INDEX chorus_delivery_intents_pending_idx
    ON chorus_delivery_intents(checked_at, sent_at) WHERE terminal = 0 AND attempted = 1
  `;
});
