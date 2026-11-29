import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE chorus_delivery_intents ADD COLUMN source_thread_id TEXT`;
  yield* sql`
    CREATE TABLE captain_assignment_results (
      run_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL,
      result_json TEXT NOT NULL,
      review TEXT,
      integration_json TEXT,
      revision INTEGER NOT NULL CHECK (revision > 0),
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX captain_assignment_delegated_runs_idx
    ON orchestration_v2_projection_runs(thread_id, json_extract(payload_json, '$.delegatedTaskId'), ordinal DESC)
    WHERE json_extract(payload_json, '$.delegatedTaskId') IS NOT NULL
  `;
});
