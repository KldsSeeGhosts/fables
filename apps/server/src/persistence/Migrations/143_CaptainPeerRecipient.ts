import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE captain_peer_messages ADD COLUMN recipient_captain_id TEXT`;
  yield* sql`
    UPDATE captain_peer_messages
    SET recipient_captain_id = substr(
      recipient_thread_id, 9, length(rtrim(recipient_thread_id, '0123456789')) - 9
    )
    WHERE recipient_thread_id LIKE 'captain:%'
  `;
  yield* sql`DROP INDEX captain_peer_recipient`;
  yield* sql`CREATE INDEX captain_peer_recipient ON captain_peer_messages
    (recipient_environment_id, recipient_captain_id, created_at DESC)`;
});
