// oxlint-disable effecttsgo/node-builtin-import -- Runs in the bundled server and SQLite workers before Effect loads.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePerfHooks from "node:perf_hooks";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimers from "node:timers";
import * as NodeURL from "node:url";
import * as NodeWorkerThreads from "node:worker_threads";

const observation = process.env.FLEET_BENCH_OBSERVATION;
if (observation && NodeWorkerThreads.isMainThread) {
  const resolutionMs = 5;
  const delay = NodePerfHooks.monitorEventLoopDelay({ resolution: resolutionMs });
  delay.enable();
  process.once("exit", () => {
    delay.disable();
    const lag = (ns: number) => Math.max(0, ns / 1e6 - resolutionMs);
    NodeFS.writeFileSync(
      observation,
      JSON.stringify({
        resolutionMs,
        samples: delay.count,
        eventLoopOvershootMs: {
          p50: lag(delay.percentile(50)),
          p95: lag(delay.percentile(95)),
          p99: lag(delay.percentile(99)),
          max: lag(delay.max),
        },
        peakRssKiB: process.resourceUsage().maxRSS,
      }),
    );
  });
}

const sqlLog = process.env.FLEET_BENCH_SQL;
if (sqlLog) {
  instrumentSqlite(sqlLog);
  if (NodeWorkerThreads.isMainThread) {
    // Node skips --import in eval workers. Instrument only the scoped database workers.
    const require = NodeModule.createRequire(import.meta.url);
    const workers = require("node:worker_threads") as { Worker: typeof NodeWorkerThreads.Worker };
    const preload = NodeURL.fileURLToPath(import.meta.url);
    workers.Worker = class extends workers.Worker {
      constructor(source: string | URL, options?: NodeWorkerThreads.WorkerOptions) {
        const db = options?.workerData?.filename as unknown;
        super(
          options?.eval && typeof db === "string" && db.endsWith("/userdata/statev2.sqlite")
            ? `require(${JSON.stringify(preload)});\n${source}`
            : source,
          options,
        );
      }
    };
    NodeModule.syncBuiltinESMExports();
  }
}

function instrumentSqlite(file: string) {
  const lines: string[] = [];
  const flush = () => {
    if (lines.length > 0) NodeFS.appendFileSync(file, `${lines.splice(0).join("\n")}\n`);
  };
  // oxlint-disable-next-line effecttsgo/global-timers -- The SQLite workers do not load an Effect runtime.
  NodeTimers.setInterval(flush, 250).unref();
  process.once("exit", flush);
  const record = (sql: string, operation: string, ms: number, rows: number) => {
    lines.push(
      JSON.stringify({
        worker: NodeWorkerThreads.threadId,
        unixMs: performance.timeOrigin + performance.now(),
        sql: sql.trim(),
        operation,
        ms,
        rows,
      }),
    );
    if (lines.length >= 512) flush();
  };
  const table = new NodeSqlite.DatabaseSync(":memory:");
  const statement = Object.getPrototypeOf(table.prepare("SELECT 1")) as NodeSqlite.StatementSync;
  table.close();
  const wrap = <R, A extends unknown[]>(
    operation: string,
    method: (this: NodeSqlite.StatementSync, ...args: A) => R,
    rows: (result: R) => number,
  ) =>
    new Proxy(method, {
      apply(target, statement: NodeSqlite.StatementSync, args: A) {
        const start = performance.now();
        const result = target.apply(statement, args);
        record(statement.sourceSQL, operation, performance.now() - start, rows(result));
        return result;
      },
    });
  const statementType = <K extends "all" | "get" | "run">(key: K) =>
    statement[key] as (
      this: NodeSqlite.StatementSync,
      ...args: (NodeSqlite.SQLInputValue | Record<string, NodeSqlite.SQLInputValue>)[]
    ) => ReturnType<NodeSqlite.StatementSync[K]>;
  statement.all = wrap("all", statementType("all"), (rows) => rows.length);
  statement.get = wrap("get", statementType("get"), (row) => (row === undefined ? 0 : 1));
  statement.run = wrap("run", statementType("run"), (result) => Number(result.changes));
  const iterate = statement.iterate;
  statement.iterate = new Proxy(iterate, {
    apply(_target, statement: NodeSqlite.StatementSync, args: Parameters<typeof iterate>) {
      const start = performance.now();
      const cursor = iterate.apply(statement, args);
      let duration = performance.now() - start;
      let rows = 0;
      const next = cursor.next.bind(cursor);
      const finish = cursor.return?.bind(cursor);
      const source = statement.sourceSQL;
      let ended = false;
      const end = () => {
        if (!ended) record(source, "iterate", duration, rows);
        ended = true;
      };
      cursor.next = () => {
        const start = performance.now();
        const item = next();
        duration += performance.now() - start;
        if (item.done) end();
        else rows++;
        return item;
      };
      if (finish)
        cursor.return = () => {
          const start = performance.now();
          const item = finish();
          duration += performance.now() - start;
          end();
          return item;
        };
      return cursor;
    },
  });
  const exec = NodeSqlite.DatabaseSync.prototype.exec;
  NodeSqlite.DatabaseSync.prototype.exec = function (this: NodeSqlite.DatabaseSync, sql) {
    const start = performance.now();
    exec.call(this, sql);
    record(sql, "exec", performance.now() - start, 0);
  };
}
