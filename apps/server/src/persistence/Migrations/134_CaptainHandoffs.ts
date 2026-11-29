import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE captain_handoffs (
      captain_id TEXT NOT NULL REFERENCES captains(id) ON DELETE CASCADE,
      previous_thread_id TEXT NOT NULL,
      primary_thread_id TEXT NOT NULL UNIQUE,
      reset_reason TEXT NOT NULL CHECK (
        reset_reason IN ('manual', 'context_overflow', 'compaction_failed', 'threshold')
      ),
      status TEXT NOT NULL CHECK (status IN ('pending', 'written', 'failed', 'abandoned')),
      facts_json TEXT,
      facts_generated_at TEXT,
      failure_code TEXT CHECK (
        failure_code IN ('preparation_failed', 'notes_full', 'write_failed')
      ),
      failure_message TEXT,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      notes_revision INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      written_at TEXT,
      PRIMARY KEY (captain_id, previous_thread_id)
    )
  `;
  yield* sql`
    CREATE INDEX captain_handoffs_recovery_idx
    ON captain_handoffs(status, updated_at)
    WHERE status IN ('pending', 'failed')
  `;
});
