import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE captain_assignment_results ADD COLUMN reviewer_json TEXT`;
  yield* sql`ALTER TABLE duet_solo_launch_receipts ADD COLUMN lineage_json TEXT`;
  yield* sql`
    CREATE TABLE captain_assignment_integrations (
      run_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      receipt_id TEXT,
      integration_json TEXT NOT NULL,
      project_id TEXT,
      repository_key TEXT,
      target_branch TEXT,
      claimed_base TEXT,
      PRIMARY KEY (run_id, revision),
      UNIQUE (run_id, receipt_id),
      UNIQUE (project_id, target_branch, claimed_base),
      UNIQUE (repository_key, target_branch, claimed_base)
    )
  `;
  yield* sql`
    INSERT INTO captain_assignment_integrations (run_id, revision, integration_json)
    SELECT run_id, revision, integration_json
    FROM captain_assignment_results WHERE integration_json IS NOT NULL
  `;
});
