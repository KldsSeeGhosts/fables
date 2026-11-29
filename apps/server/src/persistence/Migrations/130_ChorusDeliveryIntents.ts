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
      retry_key TEXT,
      fingerprint TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      attempt_lease_until TEXT NOT NULL DEFAULT '',
      tracking_expired INTEGER NOT NULL DEFAULT 0,
      failure_state TEXT,
      failure_code TEXT,
      failure_message TEXT,
      settled_at TEXT,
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
      reported_thread_id TEXT,
      UNIQUE (source_captain_id, retry_key)
    )
  `;
  yield* sql`
    CREATE INDEX chorus_delivery_intents_pending_idx
    ON chorus_delivery_intents(checked_at, sent_at)
    WHERE settled_at IS NULL AND tracking_expired = 0 AND attempts > 0
  `;
  yield* sql`
    CREATE INDEX chorus_delivery_intents_tracking_idx
    ON chorus_delivery_intents(sent_at)
    WHERE settled_at IS NULL AND tracking_expired = 0
  `;
  yield* sql`
    CREATE INDEX chorus_delivery_intents_unsettled_idx
    ON chorus_delivery_intents(source_captain_id, fingerprint, sent_at)
    WHERE settled_at IS NULL
  `;
  yield* sql`
    CREATE INDEX chorus_delivery_intents_settled_idx
    ON chorus_delivery_intents(settled_at) WHERE settled_at IS NOT NULL
  `;
});
