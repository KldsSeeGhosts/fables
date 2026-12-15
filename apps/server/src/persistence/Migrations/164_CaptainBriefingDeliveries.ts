import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS captain_briefing_deliveries (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_key TEXT NOT NULL UNIQUE,
      attempt_id TEXT,
      run_id TEXT,
      thread_id TEXT NOT NULL,
      provider_thread_id TEXT NOT NULL,
      native_thread_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      offered_at TEXT NOT NULL,
      status TEXT NOT NULL,
      mode TEXT NOT NULL,
      has_baseline INTEGER NOT NULL,
      incomplete INTEGER NOT NULL,
      retry_open_loops INTEGER NOT NULL,
      section_hashes_json TEXT NOT NULL,
      retry_sections_json TEXT NOT NULL,
      report_hashes_json TEXT,
      compaction_item_id TEXT,
      model TEXT,
      used_tokens INTEGER
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS captain_briefing_deliveries_lookup_idx
      ON captain_briefing_deliveries (
        thread_id,
        provider_thread_id,
        scope,
        status,
        offered_at DESC,
        seq DESC
      )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS captain_briefing_deliveries_attempt_idx
      ON captain_briefing_deliveries (attempt_id)
      WHERE attempt_id IS NOT NULL
  `;
});
