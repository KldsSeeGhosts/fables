// @effect-diagnostics nodeBuiltinImport:off -- Create the disposable database that the profiler explains.
import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { profileDatabase } from "./profile.ts";

const encodeLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const ndjson = (rows: ReadonlyArray<unknown>) => rows.map((row) => encodeLine(row)).join("\n");

it.effect(
  "explains the exact multiline statement and only charges descendant SQL to a receipt",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const db = path.join(home, "fixture.sqlite");
      const sqlLog = path.join(home, "sqlite.ndjson");
      const traceLog = path.join(home, "trace.ndjson");
      const sql = "SELECT id -- keep the line break\nFROM sample WHERE id = ?";
      yield* Effect.sync(() => {
        using dbFile = new NodeSqlite.DatabaseSync(db);
        dbFile.exec("CREATE TABLE sample (id TEXT PRIMARY KEY)");
      });
      const row = { worker: 1, sql, operation: "get", ms: 0.2, rows: 1 };
      yield* fs.writeFileString(
        sqlLog,
        ndjson([
          { ...row, unixMs: 10 },
          { ...row, unixMs: 20 },
        ]),
      );
      yield* fs.writeFileString(
        traceLog,
        ndjson([
          {
            name: "orchestrationV2.dispatch.withReceipt",
            spanId: "receipt",
            attributes: {
              "orchestration_v2.command_id": "fleet-meta-1-0-0",
            },
          },
          {
            name: "sql.transaction",
            spanId: "tx",
            parentSpanId: "receipt",
            durationMs: 3,
            attributes: {},
          },
          { name: "sqlite", spanId: "commit", parentSpanId: "tx", durationMs: 1, attributes: {} },
          {
            name: "sqlite",
            spanId: "background",
            parentSpanId: "other",
            durationMs: 7,
            attributes: {},
          },
        ]),
      );
      const result = yield* profileDatabase({
        db,
        sqlLog,
        traceLogs: [traceLog],
        workloadStart: 15,
        workloadEnd: 25,
      });
      assert.equal(result.queries[0]?.durationMs.count, 1);
      const plan = result.plans[0];
      assert.isDefined(plan);
      assert.isTrue("plan" in plan!);
      assert.match(JSON.stringify(plan), /SEARCH sample USING COVERING INDEX/);
      assert.deepEqual(result.commandSql, [
        {
          command: "fleet-meta-1-0-0",
          statements: 1,
          sqlMs: 1,
          transactionMs: 3,
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
