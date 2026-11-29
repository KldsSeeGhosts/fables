// @effect-diagnostics nodeBuiltinImport:off -- Inspect query plans on the closed disposable database.
import * as NodeSqlite from "node:sqlite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { percentile } from "../../../../scripts/metrics/core/report.ts";
import type { EffectTraceRecord } from "@t3tools/shared/observability";

export function fleetReceiptCounts(filename: string) {
  using db = new NodeSqlite.DatabaseSync(filename, { readOnly: true });
  return {
    metadata: Number(
      db
        .prepare(`
      SELECT COUNT(*) AS count FROM orchestration_command_receipts
      WHERE status = 'accepted' AND command_id GLOB 'fleet-meta-*'
    `)
        .get()?.count,
    ),
    turns: Number(
      db
        .prepare(`
      SELECT COUNT(*) AS count FROM orchestration_command_receipts
      WHERE status = 'accepted' AND command_id GLOB 'fleet-turn-*'
    `)
        .get()?.count,
    ),
  };
}

const SqlSample = Schema.Struct({
  worker: Schema.Number,
  unixMs: Schema.Number,
  sql: Schema.String,
  operation: Schema.String,
  ms: Schema.Number,
  rows: Schema.Number,
});
const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(SqlSample));

const summarize = (values: ReadonlyArray<number>) => ({
  count: values.length,
  total: values.reduce((sum, value) => sum + value, 0),
  p50: percentile(values, 50),
  p95: percentile(values, 95),
  p99: percentile(values, 99),
});

function commandSql(spans: ReadonlyArray<EffectTraceRecord>) {
  const dispatches = new Map<string, string>();
  const spanById = new Map<string, EffectTraceRecord>();
  for (const span of spans) {
    spanById.set(span.spanId, span);
    const command = span.attributes["orchestration_v2.command_id"];
    if (
      span.name === "orchestrationV2.dispatch.withReceipt" &&
      typeof command === "string" &&
      command.startsWith("fleet-")
    ) {
      dispatches.set(span.spanId, command);
    }
  }
  const groups = new Map<
    string,
    { command: string; statements: number; sqlMs: number; transactionMs: number }
  >();
  for (const id of dispatches.values()) {
    groups.set(id, { command: id, statements: 0, sqlMs: 0, transactionMs: 0 });
  }
  for (const span of spans) {
    if (span.name !== "sqlite" && span.name !== "sql.transaction") continue;
    let parent = span.parentSpanId;
    while (parent) {
      const command = dispatches.get(parent);
      if (command !== undefined) {
        const row = groups.get(command)!;
        if (span.name === "sqlite") {
          row.statements++;
          row.sqlMs += span.durationMs;
        } else {
          row.transactionMs += span.durationMs;
        }
        break;
      }
      parent = spanById.get(parent)?.parentSpanId;
    }
  }
  return [...groups.values()];
}

export const profileDatabase = Effect.fn("FleetBaseline.profileDatabase")(function* (input: {
  readonly db: string;
  readonly sqlLog: string;
  readonly traceLogs: ReadonlyArray<string>;
  readonly workloadStart: number;
  readonly workloadEnd: number;
}) {
  const fs = yield* FileSystem.FileSystem;
  const samples = yield* fs.stream(input.sqlLog).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line.length > 0),
    Stream.mapEffect((line) => decodeLine(line)),
    Stream.filter((row) => row.unixMs >= input.workloadStart && row.unixMs <= input.workloadEnd),
    Stream.runCollect,
  );
  const traces = yield* Effect.forEach(input.traceLogs, (file) =>
    fs.stream(file).pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.length > 0),
      Stream.map((line) => JSON.parse(line) as EffectTraceRecord),
      Stream.runCollect,
    ),
  );
  const groups = new Map<string, (typeof SqlSample.Type)[]>();
  for (const row of samples) {
    const key = `${row.operation} ${row.sql}`;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const queries = [...groups.values()]
    .map((group) => ({
      sql: group[0]!.sql,
      operation: group[0]!.operation,
      durationMs: summarize(group.map((row) => row.ms)),
      rows: summarize(group.map((row) => row.rows)),
    }))
    .sort((a, b) => b.durationMs.total - a.durationMs.total);
  const plans = yield* Effect.sync(() => {
    using db = new NodeSqlite.DatabaseSync(input.db, { readOnly: true });
    return queries
      .filter((item) => /^(SELECT|WITH) /i.test(item.sql))
      .slice(0, 8)
      .map(({ sql }) => {
        try {
          const statement = db.prepare(`EXPLAIN QUERY PLAN ${sql}`);
          const plan = statement.all();
          return { sql, plan };
        } catch (error) {
          return { sql, error: String(error) };
        }
      });
  });
  return {
    queries,
    plans,
    commandSql: commandSql(traces.flat()),
    passiveCheckpointMs: summarize(
      samples.filter((row) => /wal_checkpoint\(passive\)/i.test(row.sql)).map((row) => row.ms),
    ),
    workers: [...new Set(samples.map((row) => row.worker))],
  };
});
