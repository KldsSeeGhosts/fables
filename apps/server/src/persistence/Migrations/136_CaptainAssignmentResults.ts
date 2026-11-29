import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE chorus_delivery_intents ADD COLUMN source_thread_id TEXT`;
  yield* sql`ALTER TABLE chorus_delivery_intents ADD COLUMN expected_message_id TEXT`;
  yield* sql`ALTER TABLE captain_scratch_launches ADD COLUMN expected_thread_id TEXT`;
  yield* sql`ALTER TABLE chorus_incoming_routes ADD COLUMN source_environment_id TEXT`;
  yield* sql`ALTER TABLE chorus_incoming_routes ADD COLUMN source_thread_id TEXT`;
  yield* sql`
    UPDATE chorus_incoming_routes AS route
    SET (source_environment_id, source_thread_id) = (
      SELECT json_extract(message.payload_json, '$.linkedSender.environmentId'),
        json_extract(message.payload_json, '$.linkedSender.threadId')
      FROM orchestration_v2_projection_messages message
      WHERE message.message_id = route.message_id AND json_valid(message.payload_json)
    )
  `;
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
    WHERE json_valid(payload_json) AND json_extract(payload_json, '$.delegatedTaskId') IS NOT NULL
  `;
});
