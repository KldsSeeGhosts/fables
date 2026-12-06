import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@t3tools/contracts";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import { migrationManifest, runMigrations } from "./Migrations.ts";

const nightlyMigrations = [
  [147, "WorkflowRunTagIndex"],
  [148, "PullRequestThreadIndex"],
  [149, "WorkflowRunReferenceLookup"],
  [150, "ScheduledTaskPendingOutcome"],
  [151, "CaptainPeerBriefingReads"],
  [152, "ScheduledRunPromptIndex"],
  [153, "DuetHotPathIndexes"],
  [154, "DuetProjectProvisioning"],
] as const;

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = Math.max(...migrationManifest.map(([id]) => id)) + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("upgrades an existing KSG Captain database without rerunning its migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 115 });
      yield* sql`
        INSERT INTO captains (id, name, role, instructions, avatar, primary_thread_id, report_policy, created_at, updated_at, coordinator_only)
        VALUES ('captain', 'Lead', 'Maintainer', '', '', 'thread', 'context', '2026-11-23', '2026-11-23', 1)
      `;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id > 115),
      );
      assert.deepStrictEqual(yield* sql`SELECT name, coordinator_only FROM captains`, [
        { name: "Lead", coordinator_only: 1 },
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("applies only Chorus delivery migration 130 after shipped migration 128", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 128 });
      const shipped = yield* history;
      assert.deepEqual(shipped.at(-1), [128, "PeerLinkChorusHome"]);
      yield* sql`
        INSERT INTO chorus_incoming_routes
          (receipt_message_id, sender_session_id, message_id, run_id, thread_id)
        VALUES ('legacy-receipt', 'legacy-link', 'legacy-message', 'legacy-run', 'legacy-thread')
      `;

      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 130 }), [
        [130, "ChorusDeliveryIntents"],
      ]);
      assert.deepEqual(yield* history, [...shipped, [130, "ChorusDeliveryIntents"]]);
      assert.deepEqual(yield* sql`SELECT * FROM chorus_incoming_routes`, [
        {
          receipt_message_id: "legacy-receipt",
          sender_session_id: "legacy-link",
          message_id: "legacy-message",
          run_id: "legacy-run",
          thread_id: "legacy-thread",
          settled_run_id: null,
          delivery_key: null,
        },
      ]);
      assert.deepEqual(yield* sql`SELECT * FROM chorus_delivery_intents`, []);
      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 130 }), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades shipped schema 135 and backfills incoming route senders", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 135 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages
          (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
        VALUES ('linked', 'thread', 'user', 0, '2026-11-23', '2026-11-23',
          '{"linkedSender":{"environmentId":"home","threadId":"captain:chorus:1"}}')
      `;
      yield* sql`
        INSERT INTO chorus_incoming_routes
          (receipt_message_id, sender_session_id, message_id, run_id, thread_id)
        VALUES ('linked', 'link', 'linked', 'run', 'thread'),
          ('orphan', 'link', 'orphan', 'run', 'thread')
      `;

      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 136 }), [
        [136, "CaptainAssignmentResults"],
      ]);
      assert.deepEqual(
        yield* sql`
          SELECT message_id, source_environment_id, source_thread_id
          FROM chorus_incoming_routes ORDER BY message_id
        `,
        [
          {
            message_id: "linked",
            source_environment_id: "home",
            source_thread_id: "captain:chorus:1",
          },
          { message_id: "orphan", source_environment_id: null, source_thread_id: null },
        ],
      );
      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 136 }), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades schema 136 through peer reachability and reviewer receipts", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 136 });
      yield* sql`
        INSERT INTO captain_assignment_results
          (run_id, thread_id, result_json, review, integration_json, revision, updated_at)
        VALUES (
          'legacy-run', 'legacy-thread',
          '{"evidence":[{"kind":"diff","id":"checkpoint","content":"diff"}],"tests":[],"limitations":[],"push":"unknown"}',
          'approved', '{"commit":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}', 2, '2026-11-23'
        )
      `;

      yield* sql`
        INSERT INTO peer_environment_links
          (environment_id, secret_name, label, urls_json, access, linked_at, expires_at, last_error)
        VALUES
          ('offline', 'offline', 'Offline', '[]', 'agent', '2026-11-23', '2026-12-23', 'Transport: offline'),
          ('refused', 'refused', 'Refused', '[]', 'agent', '2026-11-23', '2026-12-23', 'Access refused')
      `;
      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 137 }), [
        [137, "PeerLinkReachabilityErrors"],
      ]);
      assert.deepEqual(yield* runMigrations(), [
        [140, "CaptainAssignmentReviewers"],
        [141, "AgentFeedbackErrorCode"],
        [142, "CaptainPeerMessages"],
        [143, "CaptainPeerRecipient"],
        [144, "WorkflowOpenedRunReceipts"],
        [145, "DuetInlineWorkspaces"],
        [146, "DuetWorkspaceReservations"],
        ...nightlyMigrations,
      ]);
      assert.deepEqual(
        yield* sql`SELECT environment_id, last_error FROM peer_environment_links ORDER BY environment_id`,
        [
          { environment_id: "offline", last_error: null },
          { environment_id: "refused", last_error: "Access refused" },
        ],
      );
      assert.deepEqual(
        yield* sql`
          SELECT run_id, review, integration_json, reviewer_json, revision
          FROM captain_assignment_results
        `,
        [
          {
            run_id: "legacy-run",
            review: "approved",
            integration_json: '{"commit":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}',
            reviewer_json: null,
            revision: 2,
          },
        ],
      );
      assert.deepEqual(
        yield* sql`SELECT run_id, revision, integration_json FROM captain_assignment_integrations`,
        [
          {
            run_id: "legacy-run",
            revision: 2,
            integration_json: '{"commit":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}',
          },
        ],
      );
      assert.deepEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("backfills peer mail addressed to an earlier captain thread", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 142 });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO captain_peer_messages
          (id, source_environment_id, source_thread_id, recipient_environment_id,
            recipient_thread_id, status, created_at, message_json)
        VALUES ('peer-mail', 'sender', 'captain:sender:0', 'recipient',
          'captain:release:qa:12', 'delivered', '2026-11-24', '{}')
      `;
      assert.deepEqual(yield* runMigrations(), [
        [143, "CaptainPeerRecipient"],
        [144, "WorkflowOpenedRunReceipts"],
        [145, "DuetInlineWorkspaces"],
        [146, "DuetWorkspaceReservations"],
        ...nightlyMigrations,
      ]);
      assert.deepEqual(
        yield* sql`SELECT recipient_captain_id, recipient_thread_id FROM captain_peer_messages`,
        [{ recipient_captain_id: "release:qa", recipient_thread_id: "captain:release:qa:12" }],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades shipped schema 130 through Captain handoff recovery", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-migration-131-" });
      const filename = path.join(directory, "statev2.sqlite");

      yield* Effect.gen(function* () {
        yield* runMigrations({ toMigrationInclusive: 130 });
        assert.deepEqual(
          (yield* history).filter(([id]) => id >= 128),
          [
            [128, "PeerLinkChorusHome"],
            [130, "ChorusDeliveryIntents"],
          ],
        );
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));

      const upgradedHistory = yield* Effect.gen(function* () {
        const executed = yield* runMigrations();
        assert.deepEqual(
          executed.filter(([id]) => id >= 131),
          [
            [131, "ActiveWorkspaceRunIndex"],
            [132, "CaptainScratchLineage"],
            [133, "DuetSoloAcceptance"],
            [134, "CaptainHandoffs"],
            [135, "FleetProjectOwnership"],
            [136, "CaptainAssignmentResults"],
            [137, "PeerLinkReachabilityErrors"],
            [140, "CaptainAssignmentReviewers"],
            [141, "AgentFeedbackErrorCode"],
            [142, "CaptainPeerMessages"],
            [143, "CaptainPeerRecipient"],
            [144, "WorkflowOpenedRunReceipts"],
            [145, "DuetInlineWorkspaces"],
            [146, "DuetWorkspaceReservations"],
            ...nightlyMigrations,
          ],
        );
        const sql = yield* SqlClient.SqlClient;
        const currentHistory = yield* history;
        assert.deepEqual(
          currentHistory.filter(([id]) => id >= 128),
          [
            [128, "PeerLinkChorusHome"],
            [130, "ChorusDeliveryIntents"],
            [131, "ActiveWorkspaceRunIndex"],
            [132, "CaptainScratchLineage"],
            [133, "DuetSoloAcceptance"],
            [134, "CaptainHandoffs"],
            [135, "FleetProjectOwnership"],
            [136, "CaptainAssignmentResults"],
            [137, "PeerLinkReachabilityErrors"],
            [140, "CaptainAssignmentReviewers"],
            [141, "AgentFeedbackErrorCode"],
            [142, "CaptainPeerMessages"],
            [143, "CaptainPeerRecipient"],
            [144, "WorkflowOpenedRunReceipts"],
            [145, "DuetInlineWorkspaces"],
            [146, "DuetWorkspaceReservations"],
            ...nightlyMigrations,
          ],
        );

        const workspaceIndexes = yield* sql<{
          readonly name: string;
          readonly tbl_name: string;
          readonly sql: string;
        }>`
            SELECT name, tbl_name, sql FROM sqlite_master
            WHERE type = 'index' AND name = 'orchestration_v2_projection_runs_active_workspace_idx'
          `;
        assert.deepEqual(
          workspaceIndexes.map(({ name, tbl_name }) => ({ name, table: tbl_name })),
          [
            {
              name: "orchestration_v2_projection_runs_active_workspace_idx",
              table: "orchestration_v2_projection_runs",
            },
          ],
        );
        assert.include(
          workspaceIndexes[0]?.sql ?? "",
          "ON orchestration_v2_projection_runs(status, thread_id, ordinal, run_id)",
        );
        assert.include(
          workspaceIndexes[0]?.sql ?? "",
          "WHERE status IN ('preparing', 'starting', 'running', 'waiting')",
        );

        const lineageTables = yield* sql<{ readonly name: string }>`
            SELECT name FROM sqlite_master
            WHERE type = 'table' AND name IN (
              'captain_scratch_launch_receipts', 'captain_scratch_launches',
              'duet_solo_launch_intents', 'duet_solo_launch_receipts', 'captain_handoffs'
            )
            ORDER BY name
          `;
        assert.deepEqual(
          lineageTables.map(({ name }) => name),
          [
            "captain_handoffs",
            "captain_scratch_launch_receipts",
            "captain_scratch_launches",
            "duet_solo_launch_intents",
            "duet_solo_launch_receipts",
          ],
        );
        assert.deepEqual(yield* sql`SELECT * FROM captain_scratch_launch_receipts`, []);
        assert.deepEqual(yield* sql`SELECT * FROM duet_solo_launch_receipts`, []);
        assert.deepEqual(yield* sql`SELECT * FROM captain_handoffs`, []);
        return currentHistory;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));

      yield* Effect.gen(function* () {
        assert.deepEqual(yield* runMigrations(), []);
        assert.deepEqual(yield* history, upgradedHistory);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["fresh", "shipped"] as const)(
    "installs the nightly indexes on a %s database",
    (database) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (database === "shipped") {
          yield* runMigrations({ toMigrationInclusive: 146 });
          assert.deepStrictEqual((yield* history).at(-1), [146, "DuetWorkspaceReservations"]);
        }
        const historicLedger =
          database === "shipped"
            ? yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`
            : [];

        const applied = yield* runMigrations();
        assert.deepStrictEqual(
          applied,
          database === "shipped" ? [...nightlyMigrations] : migrationManifest,
        );
        assert.deepStrictEqual(yield* history, migrationManifest);
        if (database === "shipped") {
          assert.deepStrictEqual(
            yield* sql`SELECT * FROM effect_sql_migrations WHERE migration_id <= 146 ORDER BY migration_id`,
            historicLedger,
          );
        }
        assert.deepStrictEqual(
          yield* sql`
            SELECT name, tbl_name FROM sqlite_master
            WHERE type = 'index' AND name IN (
              'orchestration_v2_projection_threads_pull_requests_idx',
              'workflow_run_references_key',
              'workflow_run_references_url',
              'workflow_runs_status_tags'
            )
            ORDER BY name
          `,
          [
            {
              name: "orchestration_v2_projection_threads_pull_requests_idx",
              tbl_name: "orchestration_v2_projection_threads",
            },
            { name: "workflow_run_references_key", tbl_name: "workflow_run_references" },
            { name: "workflow_run_references_url", tbl_name: "workflow_run_references" },
            { name: "workflow_runs_status_tags", tbl_name: "workflow_runs" },
          ],
        );
        yield* sql`PRAGMA query_only = ON`;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.deepStrictEqual(yield* history, migrationManifest);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when a later id would skip V2 migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'FutureMainMigration')
      `;
      const before = yield* history;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      for (const [id, name] of v2Migrations) {
        assert.include(String(exit), `${id}_${name} (recorded: nothing)`);
      }
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (...args) => {
              output += `${NodeUtil.format(...args)}\n`;
            },
          }),
        ),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps,
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("drops the unused correlation index and keeps correlation values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
        )
        VALUES (
          'event-1', 'thread', 'thread-1', 0, 'thread.created', '2026-01-01T00:00:00.000Z',
          'command-1', NULL, 'correlation-1', 'client', '{}', '{}'
        )
      `;

      yield* runMigrations();

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'orchestration_events' AND sql IS NOT NULL
      `;
      const indexNames = indexes.map((row) => row.name);
      assert.notInclude(indexNames, "idx_orch_events_correlation_id");
      for (const kept of [
        "idx_orch_events_stream_version",
        "idx_orch_events_stream_sequence",
        "idx_orch_events_command_id",
        "idx_orchestration_events_agent_stream_sequence",
      ]) {
        assert.include(indexNames, kept);
      }
      const events = yield* sql<{ readonly correlation_id: string | null }>`
        SELECT correlation_id FROM orchestration_events WHERE event_id = 'event-1'
      `;
      assert.deepStrictEqual(events, [{ correlation_id: "correlation-1" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([30, 54])("still starts with a site-local migration at id %s", (id) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        UPDATE effect_sql_migrations SET name = 'SiteLocalMigration' WHERE migration_id = ${id}
      `;

      assert.deepStrictEqual(yield* runMigrations(), v2Migrations);
      assert.isAbove(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("only checks V2 migrations within the requested limit", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 55 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (56, 'SiteLocalMigration'), (${newerMigrationId}, 'NewerV2Migration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      const exit = yield* Effect.exit(runMigrations({ toMigrationInclusive: 56 }));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(exit),
        "56_RemoveRedundantProjectionIndexes (recorded: SiteLocalMigration)",
      );
      assert.notInclude(String(exit), "57_ScheduledTaskWebhooks");
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 84),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("reapplies peer link migrations whose ledger rows are missing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 72 });
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id BETWEEN 70 AND 72`;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 70),
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("still starts after a newer build recorded a later V2 migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
