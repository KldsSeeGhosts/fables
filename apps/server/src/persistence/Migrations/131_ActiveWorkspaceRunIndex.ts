import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Workspace guards read active runs across projects. Keep this partial index aligned with
  // ProjectionStore.listWorkspaceOccupants so checkout mutations inspect only live execution rows.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_runs_active_workspace_idx
    ON orchestration_v2_projection_runs(status, thread_id, ordinal, run_id)
    WHERE status IN ('preparing', 'starting', 'running', 'waiting')
  `;
});
