import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // CaptainStore.snapshot reads the newest settled assistant message for each captain thread.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_messages_assistant_latest_idx
    ON orchestration_v2_projection_messages(thread_id, created_at DESC, message_id DESC)
    WHERE role = 'assistant' AND streaming = 0
  `;

  // CaptainPeerMessages.mailbox ORs a source branch with a recipient branch, then sorts newest first.
  yield* sql`
    CREATE INDEX IF NOT EXISTS captain_peer_messages_mailbox_source_idx
    ON captain_peer_messages(source_thread_id, source_environment_id, created_at DESC, id DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS captain_peer_messages_mailbox_recipient_idx
    ON captain_peer_messages(recipient_captain_id, recipient_environment_id, created_at DESC, id DESC)
    WHERE status IN ('delivered', 'read')
  `;

  // captainAssignments joins Solo intents and app-owned task records by their remote child identity.
  yield* sql`
    CREATE INDEX IF NOT EXISTS duet_solo_launch_intents_remote_child_idx
    ON duet_solo_launch_intents(
      captain_id,
      (json_extract(receipt_json, '$.threadId')),
      (json_extract(intent_json, '$.environmentId')),
      (json_extract(receipt_json, '$.runId'))
    )
    WHERE json_valid(receipt_json) AND json_valid(intent_json)
  `;
});
