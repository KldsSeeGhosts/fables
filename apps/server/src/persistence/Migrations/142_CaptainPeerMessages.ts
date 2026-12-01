import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE captain_peer_messages (
      id TEXT PRIMARY KEY NOT NULL,
      source_environment_id TEXT NOT NULL,
      source_thread_id TEXT NOT NULL,
      recipient_environment_id TEXT NOT NULL,
      recipient_thread_id TEXT NOT NULL,
      link_session_id TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      message_json TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX captain_peer_source ON captain_peer_messages (source_thread_id, created_at DESC)`;
  yield* sql`CREATE INDEX captain_peer_recipient ON captain_peer_messages (recipient_thread_id, created_at DESC)`;
  yield* sql`CREATE INDEX captain_peer_rate ON captain_peer_messages (source_environment_id, created_at DESC)`;
  yield* sql`CREATE INDEX captain_peer_link_rate ON captain_peer_messages (link_session_id, created_at DESC) WHERE link_session_id IS NOT NULL`;
});
