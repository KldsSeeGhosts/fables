import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

const planDetails = (rows: ReadonlyArray<{ readonly detail: string }>) =>
  rows.map((row) => row.detail).join("\n");

layer("153_DuetHotPathIndexes", (it) => {
  it.effect("creates and uses hot-path indexes when upgrading schema 152", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 152 });
      yield* sql`
        INSERT INTO duet_solo_launch_intents
          (command_id, captain_id, retry_key, fingerprint, intent_json, receipt_json)
        VALUES
          ('bad-intent', 'captain-1', 'key-1', 'hash', '{', '{"threadId":"child"}'),
          ('bad-receipt', 'captain-1', 'key-2', 'hash', '{"environmentId":"home"}', '{'),
          ('pending', 'captain-1', 'key-3', 'hash', '{"environmentId":"home"}', NULL)
      `;
      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 153 }), [
        [153, "DuetHotPathIndexes"],
      ]);
      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 153 }), []);
      const rows = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM duet_solo_launch_intents
      `;
      assert.equal(rows[0]?.count, 3);

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND name IN (
          'orchestration_v2_projection_messages_assistant_latest_idx',
          'captain_peer_messages_mailbox_source_idx',
          'captain_peer_messages_mailbox_recipient_idx',
          'duet_solo_launch_intents_remote_child_idx'
        )
        ORDER BY name
      `;
      assert.deepEqual(
        indexes.map((row) => row.name),
        [
          "captain_peer_messages_mailbox_recipient_idx",
          "captain_peer_messages_mailbox_source_idx",
          "duet_solo_launch_intents_remote_child_idx",
          "orchestration_v2_projection_messages_assistant_latest_idx",
        ],
      );

      const excerptPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT json_extract(m.payload_json, '$.text') AS text
        FROM orchestration_v2_projection_messages AS m
        WHERE m.thread_id = 'thread-1'
          AND m.role = 'assistant'
          AND m.streaming = 0
          AND json_valid(m.payload_json)
          AND trim(COALESCE(json_extract(m.payload_json, '$.text'), '')) <> ''
        ORDER BY m.created_at DESC, m.message_id DESC
        LIMIT 1
      `;
      assert.match(
        planDetails(excerptPlan),
        /orchestration_v2_projection_messages_assistant_latest_idx/,
      );

      const mailboxPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT message_json, status FROM captain_peer_messages
        WHERE (source_thread_id = 'thread-1' AND source_environment_id = 'home')
          OR (recipient_captain_id = 'captain-1' AND recipient_environment_id = 'home'
            AND status IN ('delivered', 'read'))
        ORDER BY created_at DESC, id DESC LIMIT 50
      `;
      assert.match(planDetails(mailboxPlan), /captain_peer_messages_mailbox_source_idx/);
      assert.match(planDetails(mailboxPlan), /captain_peer_messages_mailbox_recipient_idx/);

      const soloJoinPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT solo.command_id
        FROM orchestration_v2_projection_subagents task
        LEFT JOIN duet_solo_launch_intents solo
          ON json_valid(solo.receipt_json) AND json_valid(solo.intent_json)
          AND json_extract(solo.receipt_json, '$.threadId') = json_extract(task.payload_json, '$.remoteChild.threadId')
          AND solo.captain_id = 'captain-1'
          AND json_extract(solo.intent_json, '$.environmentId') = json_extract(task.payload_json, '$.remoteChild.environmentId')
          AND json_extract(solo.receipt_json, '$.runId') IS json_extract(task.payload_json, '$.remoteChild.runId')
        WHERE task.thread_id = 'thread-1'
      `;
      assert.match(planDetails(soloJoinPlan), /duet_solo_launch_intents_remote_child_idx/);

      const soloExistsPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT solo.command_id
        FROM duet_solo_launch_intents solo
        WHERE solo.status <> 'recorded' AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_subagents task
          WHERE task.thread_id = json_extract(solo.intent_json, '$.sender.threadId')
            AND json_extract(task.payload_json, '$.remoteChild.threadId') = json_extract(solo.receipt_json, '$.threadId')
            AND json_extract(task.payload_json, '$.remoteChild.environmentId') = json_extract(solo.intent_json, '$.environmentId')
            AND json_extract(task.payload_json, '$.remoteChild.runId') IS json_extract(solo.receipt_json, '$.runId')
        )
      `;
      assert.match(planDetails(soloExistsPlan), /SEARCH task USING INDEX/);
    }),
  );
});
