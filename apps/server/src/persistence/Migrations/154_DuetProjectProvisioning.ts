import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE duet_project_provisioning (
      id TEXT PRIMARY KEY,
      captain_id TEXT NOT NULL,
      request_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      approved_plan TEXT NOT NULL,
      directory_identity TEXT,
      forge_started INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      UNIQUE (captain_id, request_key)
    )
  `;
});
