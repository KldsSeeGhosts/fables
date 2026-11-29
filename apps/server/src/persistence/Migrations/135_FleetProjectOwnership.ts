import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fleet_project_ownership (
      project_id TEXT PRIMARY KEY,
      fleet_project_id TEXT NOT NULL,
      authority_environment_id TEXT,
      authority_project_id TEXT,
      owner_environment_id TEXT,
      owner_captain_id TEXT,
      revision INTEGER NOT NULL CHECK (revision >= 0),
      updated_at TEXT NOT NULL,
      CHECK ((authority_environment_id IS NULL) = (authority_project_id IS NULL)),
      CHECK ((owner_environment_id IS NULL) = (owner_captain_id IS NULL)),
      CHECK (authority_environment_id IS NULL OR owner_environment_id IS NULL)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fleet_project_ownership_receipts (
      project_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      transfer_json TEXT NOT NULL,
      PRIMARY KEY (project_id, revision)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_fleet_project_ownership_project
    ON fleet_project_ownership(fleet_project_id)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fleet_environment_capabilities (
      environment_id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      capabilities_json TEXT NOT NULL,
      observed_at TEXT NOT NULL
    )
  `;
});
