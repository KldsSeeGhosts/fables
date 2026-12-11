import type { EnvironmentId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type { Scope } from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type { SQLiteDatabase } from "expo-sqlite";

const DATABASE_NAME = "t3code-client.db";
const DATABASE_SCHEMA_VERSION = 3;

const THREAD_CACHE_BUDGET_BYTES = 128 * 1024 * 1024;
const THREAD_CACHE_WRITE_BATCH_BYTES = 4 * 1024 * 1024;
const THREAD_CACHE_RECENT_PIN_COUNT = 8;

export interface ThreadCacheBudgetConfig {
  readonly budgetBytes: number;
  readonly writeBatchBytes: number;
  readonly hysteresisBytes: number;
  readonly recentPinCount: number;
}

export interface MobileDatabaseOptions {
  readonly threadCache?: Partial<ThreadCacheBudgetConfig>;
}

export interface ThreadCachePin {
  readonly threadId: string;
  readonly pinned: boolean;
  readonly observedAt: number;
}

export interface EvictedThreadCache {
  readonly environment_id: EnvironmentId;
  readonly cache_key: string;
}

function threadCacheBudget(options?: MobileDatabaseOptions): ThreadCacheBudgetConfig {
  const budgetBytes = Math.max(
    0,
    Math.floor(options?.threadCache?.budgetBytes ?? THREAD_CACHE_BUDGET_BYTES),
  );
  return {
    budgetBytes,
    writeBatchBytes: Math.max(
      1,
      Math.floor(options?.threadCache?.writeBatchBytes ?? THREAD_CACHE_WRITE_BATCH_BYTES),
    ),
    hysteresisBytes: Math.max(
      0,
      Math.floor(options?.threadCache?.hysteresisBytes ?? Math.floor(budgetBytes / 8)),
    ),
    recentPinCount: Math.max(
      0,
      Math.floor(options?.threadCache?.recentPinCount ?? THREAD_CACHE_RECENT_PIN_COUNT),
    ),
  };
}

export const ClientCacheKind = Schema.Literals([
  "shell",
  "thread",
  "server-config",
  "vcs-refs",
  "project-favicon",
  "pull-request",
  "captains",
]);
export type ClientCacheKind = typeof ClientCacheKind.Type;

export interface ClientCacheSummaryRow {
  readonly environmentId: EnvironmentId;
  readonly kind: ClientCacheKind;
  readonly recordCount: number;
  readonly payloadBytes: number;
}

export interface StoredPreferencesJson {
  readonly payload: string;
  readonly updatedAt: number;
}

const ClientCacheSummaryRows = Schema.Array(
  Schema.Struct({
    environmentId: Schema.String,
    kind: ClientCacheKind,
    recordCount: Schema.Number,
    payloadBytes: Schema.Number,
  }),
);

const decodeClientCacheSummaryRows = Schema.decodeUnknownEffect(ClientCacheSummaryRows);

const MobileDatabaseOperation = Schema.Literals([
  "open",
  "close",
  "migrate",
  "load-cache",
  "list-cache",
  "save-cache",
  "sweep-thread-cache",
  "touch-thread-cache",
  "remove-cache",
  "clear-cache-kind",
  "clear-environment-cache",
  "clear-all-caches",
  "inspect-caches",
  "load-preferences",
  "save-preferences",
]);

export class MobileDatabaseError extends Schema.TaggedError<MobileDatabaseError>()(
  "MobileDatabaseError",
  {
    operation: MobileDatabaseOperation,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Mobile database operation failed: ${this.operation}.`;
  }
}

function databaseError(operation: typeof MobileDatabaseOperation.Type) {
  return (cause: unknown) => new MobileDatabaseError({ operation, cause });
}

export class MobileDatabase extends Context.Service<
  MobileDatabase,
  {
    readonly loadCache: (
      environmentId: EnvironmentId,
      kind: ClientCacheKind,
      cacheKey: string,
    ) => Effect.Effect<Option.Option<string>, MobileDatabaseError>;
    readonly listCache: (
      kind: ClientCacheKind,
    ) => Effect.Effect<ReadonlyArray<string>, MobileDatabaseError>;
    readonly saveCache: (
      environmentId: EnvironmentId,
      kind: ClientCacheKind,
      cacheKey: string,
      schemaVersion: number,
      payload: string,
      pins?: ReadonlyArray<ThreadCachePin>,
    ) => Effect.Effect<ReadonlyArray<EvictedThreadCache>, MobileDatabaseError>;
    readonly retainThreadCache: (
      environmentId: EnvironmentId,
      threadId: string,
    ) => Effect.Effect<void, MobileDatabaseError, Scope>;
    readonly sweepThreadCache: Effect.Effect<
      ReadonlyArray<EvictedThreadCache>,
      MobileDatabaseError
    >;
    readonly awaitThreadCacheSweep: Effect.Effect<void>;
    readonly removeCache: (
      environmentId: EnvironmentId,
      kind: ClientCacheKind,
      cacheKey: string,
      removeThreadPin?: boolean,
    ) => Effect.Effect<void, MobileDatabaseError>;
    readonly clearCacheKind: (
      environmentId: EnvironmentId,
      kind: ClientCacheKind,
    ) => Effect.Effect<void, MobileDatabaseError>;
    readonly clearEnvironmentCache: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<void, MobileDatabaseError>;
    readonly clearAllCaches: Effect.Effect<void, MobileDatabaseError>;
    readonly inspectCaches: Effect.Effect<
      ReadonlyArray<ClientCacheSummaryRow>,
      MobileDatabaseError
    >;
    readonly loadPreferencesJson: Effect.Effect<
      Option.Option<StoredPreferencesJson>,
      MobileDatabaseError
    >;
    readonly savePreferencesJson: (
      payload: string,
      updatedAt: number,
    ) => Effect.Effect<void, MobileDatabaseError>;
  }
>()("@t3tools/mobile/persistence/mobile-database/MobileDatabase") {}

// New visits have monotonic keys. Legacy writers still change updated_at.
const THREAD_RECENCY_SQL = "MAX(recency_key, updated_at)";
const NEXT_THREAD_RECENCY_KEY_SQL = `(
  SELECT COALESCE(MAX(${THREAD_RECENCY_SQL}), 0) + 1
  FROM client_cache
  WHERE kind = 'thread'
)`;

const EVICT_THREAD_CACHE_SQL = `
WITH recent AS (
  SELECT environment_id, cache_key
  FROM client_cache
  WHERE kind = 'thread'
  ORDER BY ${THREAD_RECENCY_SQL} DESC, environment_id, cache_key
  LIMIT ?
), disposable AS (
  SELECT environment_id, cache_key, payload_bytes,
    SUM(payload_bytes) OVER (
      ORDER BY ${THREAD_RECENCY_SQL}, environment_id, cache_key
      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    ) AS previous_bytes,
    SUM(payload_bytes) OVER () AS total_bytes
  FROM client_cache
  WHERE kind = 'thread'
    AND NOT EXISTS (
      SELECT 1 FROM recent
      WHERE recent.environment_id = client_cache.environment_id AND recent.cache_key = client_cache.cache_key
    )
    AND NOT EXISTS (
      SELECT 1 FROM client_thread_cache_pins AS pin
      WHERE pin.environment_id = client_cache.environment_id AND pin.thread_id = client_cache.cache_key AND pin.pinned
    )
    AND NOT EXISTS (
      SELECT 1 FROM json_each(?)
      WHERE json_extract(value, '$.environmentId') = client_cache.environment_id
        AND json_extract(value, '$.threadId') = client_cache.cache_key
    )
)
DELETE FROM client_cache
WHERE kind = 'thread' AND (environment_id, cache_key) IN (
  SELECT environment_id, cache_key FROM disposable
  WHERE total_bytes > ? AND COALESCE(previous_bytes, 0) < total_bytes - ?
)
RETURNING environment_id, cache_key;
`;

async function saveThreadCachePins(
  transaction: SQLiteDatabase,
  environmentId: EnvironmentId,
  pins: ReadonlyArray<ThreadCachePin>,
  detail: boolean,
) {
  if (pins.length === 0) return false;
  const encoded = JSON.stringify(pins);
  const unpinned =
    !detail &&
    (await transaction.getFirstAsync(
      `SELECT 1
     FROM json_each(?) JOIN client_thread_cache_pins AS pin
       ON pin.environment_id = ? AND pin.thread_id = json_extract(value, '$.threadId')
     WHERE pin.pinned AND NOT json_extract(value, '$.pinned')
       AND json_extract(value, '$.observedAt') >= pin.observed_at
     LIMIT 1`,
      encoded,
      environmentId,
    ));
  await transaction.runAsync(
    `INSERT INTO client_thread_cache_pins (environment_id, thread_id, observed_at, pinned, detail_indexed)
     SELECT ?, json_extract(value, '$.threadId'), json_extract(value, '$.observedAt'),
       json_extract(value, '$.pinned'), ?
     FROM json_each(?)
     WHERE true
     ON CONFLICT (environment_id, thread_id) DO UPDATE SET
       observed_at = MAX(excluded.observed_at, client_thread_cache_pins.observed_at),
       pinned = CASE WHEN excluded.observed_at >= client_thread_cache_pins.observed_at
         THEN excluded.pinned ELSE client_thread_cache_pins.pinned END,
       detail_indexed = MAX(excluded.detail_indexed, client_thread_cache_pins.detail_indexed)
     WHERE excluded.observed_at > client_thread_cache_pins.observed_at
       OR (excluded.observed_at = client_thread_cache_pins.observed_at AND excluded.pinned != client_thread_cache_pins.pinned)
       OR excluded.detail_indexed > client_thread_cache_pins.detail_indexed`,
    environmentId,
    Number(detail),
    encoded,
  );
  return Boolean(unpinned);
}

// Synchronous in Metro/Hermes so native SQLite open starts before App's UI module graph evaluates;
// kept lazy inside a function so Node tests importing this module never load expo-sqlite.
function openSqliteDatabase(): Promise<SQLiteDatabase> {
  try {
    const SQLite = require("expo-sqlite") as typeof import("expo-sqlite");
    return SQLite.openDatabaseAsync(DATABASE_NAME);
  } catch {
    return import("expo-sqlite").then((SQLite) => SQLite.openDatabaseAsync(DATABASE_NAME));
  }
}

type DatabaseReady =
  | { readonly _tag: "Success"; readonly database: SQLiteDatabase }
  | { readonly _tag: "Failure"; readonly error: MobileDatabaseError };

const makeLazyWithOptions = Effect.fn("MobileDatabase.makeLazyWithOptions")(function* (
  options?: MobileDatabaseOptions,
) {
  const budget = threadCacheBudget(options);
  let closed = false;
  let openedDatabase: SQLiteDatabase | null = null;

  const readyPromise: Promise<DatabaseReady> = (async (): Promise<DatabaseReady> => {
    let database: SQLiteDatabase;
    try {
      database = await openSqliteDatabase();
    } catch (cause) {
      return { _tag: "Failure", error: databaseError("open")(cause) };
    }
    if (closed) {
      await database.closeAsync().catch(() => undefined);
      return { _tag: "Failure", error: databaseError("close")(new Error("Database closed.")) };
    }
    openedDatabase = database;
    try {
      const schema = await database.getFirstAsync<{ readonly user_version: number }>(
        "PRAGMA user_version",
      );
      const version = schema?.user_version ?? 0;
      if (version > DATABASE_SCHEMA_VERSION) {
        throw new Error(`Unsupported mobile database version ${version}`);
      }
      if (version < DATABASE_SCHEMA_VERSION) {
        await database.execAsync("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
        await database.withExclusiveTransactionAsync(async (transaction) => {
          await transaction.execAsync(`
              CREATE TABLE IF NOT EXISTS client_cache (
                environment_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                cache_key TEXT NOT NULL,
                schema_version INTEGER NOT NULL,
                payload TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (environment_id, kind, cache_key)
              ) WITHOUT ROWID;

              CREATE INDEX IF NOT EXISTS client_cache_environment_updated
                ON client_cache (environment_id, updated_at DESC);

              CREATE TABLE IF NOT EXISTS client_preferences (
                singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
                payload TEXT NOT NULL,
                updated_at INTEGER NOT NULL
              );
            `);

          const columns = await transaction.getAllAsync<{ readonly name: string }>(
            "PRAGMA table_xinfo(client_cache)",
          );
          const columnNames = new Set(columns.map((column) => column.name));
          if (!columnNames.has("payload_bytes")) {
            await transaction.execAsync(`
                ALTER TABLE client_cache ADD COLUMN payload_bytes INTEGER
                  GENERATED ALWAYS AS (octet_length(payload)) VIRTUAL;
              `);
          }
          if (!columnNames.has("recency_key")) {
            await transaction.execAsync(`
                ALTER TABLE client_cache ADD COLUMN recency_key INTEGER NOT NULL DEFAULT 0;
              `);
          }

          await transaction.execAsync(`
              CREATE INDEX IF NOT EXISTS client_cache_thread_recency
                ON client_cache (${THREAD_RECENCY_SQL} DESC, environment_id, cache_key, payload_bytes)
                WHERE kind = 'thread';

              CREATE TABLE IF NOT EXISTS client_thread_cache_pins (
                environment_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                observed_at INTEGER NOT NULL,
                pinned INTEGER NOT NULL,
                detail_indexed INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (environment_id, thread_id)
              ) WITHOUT ROWID;

              CREATE TRIGGER IF NOT EXISTS client_cache_thread_legacy_update
              AFTER UPDATE OF payload ON client_cache
              WHEN NEW.kind = 'thread' AND NEW.recency_key = OLD.recency_key
              BEGIN
                UPDATE client_thread_cache_pins SET detail_indexed = 0
                  WHERE environment_id = NEW.environment_id AND thread_id = NEW.cache_key;
              END;

              PRAGMA user_version = ${DATABASE_SCHEMA_VERSION};
            `);
        });
      }
      return { _tag: "Success", database };
    } catch (cause) {
      return { _tag: "Failure", error: databaseError("migrate")(cause) };
    }
  })();

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      closed = true;
      const ready = await readyPromise;
      const handle = openedDatabase ?? (ready._tag === "Success" ? ready.database : null);
      if (handle !== null) {
        await handle.closeAsync().catch(() => undefined);
      }
    }),
  );

  const withDatabase = <A>(
    operation: typeof MobileDatabaseOperation.Type,
    run: (database: SQLiteDatabase) => Promise<A>,
  ): Effect.Effect<A, MobileDatabaseError> =>
    Effect.promise(() => readyPromise).pipe(
      Effect.flatMap((ready) =>
        ready._tag === "Failure"
          ? Effect.fail(ready.error)
          : Effect.tryPromise({
              try: () => run(ready.database),
              catch: databaseError(operation),
            }),
      ),
    );

  const writeLock = yield* Semaphore.make(1);
  const write = <A>(
    operation: typeof MobileDatabaseOperation.Type,
    run: (database: SQLiteDatabase) => Promise<A>,
  ) => withDatabase(operation, run).pipe(Effect.uninterruptible, writeLock.withPermit);

  const sweepRequests = yield* Queue.sliding<void>(1);
  const activeThreads = new Set<{
    readonly environmentId: EnvironmentId;
    readonly threadId: string;
  }>();

  const evict = async (transaction: SQLiteDatabase) => {
    const threshold = budget.budgetBytes + budget.writeBatchBytes;
    const size = await transaction.getFirstAsync<{ readonly bytes: number }>(
      "SELECT COALESCE(SUM(payload_bytes), 0) AS bytes FROM client_cache WHERE kind = 'thread'",
    );
    if ((size?.bytes ?? 0) <= threshold) return [];

    // Shells can omit threads. Recover pin metadata from legacy detail rows before evicting.
    await transaction.execAsync(`
        WITH legacy AS MATERIALIZED (
          SELECT environment_id, cache_key,
            CASE WHEN json_valid(payload) THEN json_extract(payload, '$.snapshot.projection.thread') END AS detail
          FROM client_cache AS cache
          WHERE kind = 'thread' AND NOT EXISTS (
            SELECT 1 FROM client_thread_cache_pins AS pin
            WHERE pin.environment_id = cache.environment_id AND pin.thread_id = cache.cache_key AND pin.detail_indexed
          )
        )
        INSERT INTO client_thread_cache_pins (environment_id, thread_id, observed_at, pinned, detail_indexed)
        SELECT environment_id, cache_key,
          CASE WHEN json_type(detail, '$.pinnedAt') IN ('text', 'null')
            THEN COALESCE(ROUND(unixepoch(json_extract(detail, '$.updatedAt'), 'subsec') * 1000), 0)
            ELSE -1 END,
          COALESCE(json_type(detail, '$.pinnedAt') = 'text', 0), 1
        FROM legacy
        WHERE true
        ON CONFLICT (environment_id, thread_id) DO UPDATE SET
          observed_at = MAX(excluded.observed_at, client_thread_cache_pins.observed_at),
          pinned = CASE WHEN excluded.observed_at > client_thread_cache_pins.observed_at
            THEN excluded.pinned ELSE client_thread_cache_pins.pinned END,
          detail_indexed = 1;
      `);
    const evicted = await transaction.getAllAsync<EvictedThreadCache>(
      EVICT_THREAD_CACHE_SQL,
      budget.recentPinCount,
      JSON.stringify([...activeThreads]),
      threshold,
      Math.max(0, budget.budgetBytes - budget.hysteresisBytes),
    );
    if (evicted.length > 0) {
      await transaction.runAsync(
        `DELETE FROM client_thread_cache_pins
           WHERE (environment_id, thread_id) IN (
             SELECT json_extract(value, '$.environment_id'), json_extract(value, '$.cache_key')
             FROM json_each(?)
           )`,
        JSON.stringify(evicted),
      );
    }
    return evicted;
  };

  const restoreShellPins = (transaction: SQLiteDatabase) =>
    transaction.execAsync(`
        INSERT INTO client_thread_cache_pins (environment_id, thread_id, observed_at, pinned)
        SELECT environment_id, json_extract(thread.value, '$.id'),
          COALESCE(ROUND(unixepoch(json_extract(thread.value, '$.updatedAt'), 'subsec') * 1000), 0),
          json_type(thread.value, '$.pinnedAt') = 'text'
        FROM client_cache, json_each(CASE WHEN json_valid(payload) THEN payload END, '$.snapshot') AS list,
          json_each(CASE WHEN list.type = 'array' THEN list.value END) AS thread
        WHERE kind = 'shell' AND list.key IN ('threads', 'archivedThreads') AND thread.type = 'object'
          AND json_type(thread.value, '$.id') = 'text'
          AND json_type(thread.value, '$.pinnedAt') IN ('text', 'null')
        ON CONFLICT (environment_id, thread_id) DO UPDATE SET
          observed_at = excluded.observed_at, pinned = excluded.pinned
        WHERE excluded.observed_at > client_thread_cache_pins.observed_at;
      `);

  let shellPinsRestored = false;
  const saveAndEvict = async (
    database: SQLiteDatabase,
    run?: (transaction: SQLiteDatabase) => Promise<boolean>,
  ) => {
    let evicted: ReadonlyArray<EvictedThreadCache> = [];
    await database.withExclusiveTransactionAsync(async (transaction) => {
      if (!shellPinsRestored) await restoreShellPins(transaction);
      if (run === undefined || (await run(transaction))) evicted = await evict(transaction);
    });
    shellPinsRestored = true;
    return evicted;
  };

  return {
    readyPromise,
    service: MobileDatabase.of({
      loadCache: Effect.fn("MobileDatabase.loadCache")(function* (environmentId, kind, cacheKey) {
        const now = yield* Clock.currentTimeMillis;
        const row = yield* withDatabase("load-cache", (database) =>
          database.getFirstAsync<{ readonly payload: string }>(
            `SELECT payload
                 FROM client_cache
                 WHERE environment_id = ? AND kind = ? AND cache_key = ?
                   AND (kind != 'pull-request' OR updated_at >= ?)`,
            environmentId,
            kind,
            cacheKey,
            now - 30 * 24 * 60 * 60_000,
          ),
        );
        return Option.fromNullishOr(row?.payload);
      }),
      listCache: Effect.fn("MobileDatabase.listCache")((kind) =>
        withDatabase("list-cache", (database) =>
          database.getAllAsync<{ readonly payload: string }>(
            "SELECT payload FROM client_cache WHERE kind = ? ORDER BY updated_at",
            kind,
          ),
        ).pipe(Effect.map((rows) => rows.map((row) => row.payload))),
      ),
      saveCache: Effect.fn("MobileDatabase.saveCache")(function* (
        environmentId,
        kind,
        cacheKey,
        schemaVersion,
        payload,
        pins = [],
      ) {
        const now = yield* Clock.currentTimeMillis;
        return yield* write("save-cache", async (database) => {
          // Bound offline PR caches to 32 MiB and 256 responses per environment; reject huge diffs that would evict everything.
          if (
            kind === "pull-request" &&
            new TextEncoder().encode(payload).length > 4 * 1024 * 1024
          ) {
            return [];
          }
          const save = (transaction: SQLiteDatabase) =>
            transaction.runAsync(
              `INSERT INTO client_cache
                  (environment_id, kind, cache_key, schema_version, payload, updated_at, recency_key)
                 VALUES (?, ?, ?, ?, ?, ?, CASE WHEN ? = 'thread' THEN ${NEXT_THREAD_RECENCY_KEY_SQL} ELSE 0 END)
                 ON CONFLICT (environment_id, kind, cache_key) DO UPDATE SET
                   schema_version = excluded.schema_version,
                   payload = excluded.payload,
                   updated_at = excluded.updated_at,
                   recency_key = excluded.recency_key`,
              environmentId,
              kind,
              cacheKey,
              schemaVersion,
              payload,
              now,
              kind,
            );
          if (kind === "thread" || kind === "shell") {
            return saveAndEvict(database, async (transaction) => {
              await save(transaction);
              const unpinned = await saveThreadCachePins(
                transaction,
                environmentId,
                pins,
                kind === "thread",
              );
              return kind === "thread" || unpinned;
            });
          }

          await save(database);
          if (kind === "pull-request") {
            await database.runAsync(
              `DELETE FROM client_cache WHERE environment_id = ? AND kind = 'pull-request'
                 AND cache_key IN (
                   SELECT cache_key FROM (
                     SELECT cache_key, updated_at,
                       ROW_NUMBER() OVER (ORDER BY updated_at DESC, cache_key) AS position,
                       SUM(payload_bytes) OVER (ORDER BY updated_at DESC, cache_key) AS total_bytes
                     FROM client_cache WHERE environment_id = ? AND kind = 'pull-request'
                   ) WHERE position > 256 OR total_bytes > 33554432 OR updated_at < ?
                 )`,
              environmentId,
              environmentId,
              now - 30 * 24 * 60 * 60_000,
            );
          }
          return [];
        });
      }),
      retainThreadCache: Effect.fn("MobileDatabase.retainThreadCache")(
        function* (environmentId, threadId) {
          const entry = { environmentId, threadId };
          yield* Effect.acquireRelease(
            Effect.sync(() => activeThreads.add(entry)),
            () =>
              Effect.sync(() => activeThreads.delete(entry)).pipe(
                Effect.andThen(Queue.offer(sweepRequests, undefined)),
              ),
          );
          const touched = yield* write("touch-thread-cache", (database) =>
            database.runAsync(
              `UPDATE client_cache
                 SET recency_key = ${NEXT_THREAD_RECENCY_KEY_SQL}
                 WHERE environment_id = ? AND kind = 'thread' AND cache_key = ?
                   AND (recency_key = 0 OR ${THREAD_RECENCY_SQL} < ${NEXT_THREAD_RECENCY_KEY_SQL} - 1)`,
              environmentId,
              threadId,
            ),
          );
          if (touched.changes > 0) yield* Queue.offer(sweepRequests, undefined);
        },
      ),
      sweepThreadCache: write("sweep-thread-cache", (database) => saveAndEvict(database)),
      awaitThreadCacheSweep: Queue.take(sweepRequests),
      removeCache: Effect.fn("MobileDatabase.removeCache")(
        (environmentId, kind, cacheKey, removeThreadPin) =>
          write("remove-cache", async (database) => {
            const remove = (transaction: SQLiteDatabase) =>
              transaction.runAsync(
                "DELETE FROM client_cache WHERE environment_id = ? AND kind = ? AND cache_key = ?",
                environmentId,
                kind,
                cacheKey,
              );
            if (kind === "thread" && removeThreadPin) {
              await database.withExclusiveTransactionAsync(async (transaction) => {
                await remove(transaction);
                await transaction.runAsync(
                  "DELETE FROM client_thread_cache_pins WHERE environment_id = ? AND thread_id = ?",
                  environmentId,
                  cacheKey,
                );
              });
            } else {
              await remove(database);
            }
          }),
      ),
      clearCacheKind: Effect.fn("MobileDatabase.clearCacheKind")((environmentId, kind) =>
        write("clear-cache-kind", async (database) => {
          await database.withExclusiveTransactionAsync(async (transaction) => {
            await transaction.runAsync(
              "DELETE FROM client_cache WHERE environment_id = ? AND kind = ?",
              environmentId,
              kind,
            );
            if (kind === "thread") {
              await transaction.runAsync(
                "DELETE FROM client_thread_cache_pins WHERE environment_id = ?",
                environmentId,
              );
            }
          });
        }),
      ),
      clearEnvironmentCache: Effect.fn("MobileDatabase.clearEnvironmentCache")((environmentId) =>
        write("clear-environment-cache", async (database) => {
          await database.withExclusiveTransactionAsync(async (transaction) => {
            await transaction.runAsync(
              "DELETE FROM client_cache WHERE environment_id = ?",
              environmentId,
            );
            await transaction.runAsync(
              "DELETE FROM client_thread_cache_pins WHERE environment_id = ?",
              environmentId,
            );
          });
        }),
      ),
      clearAllCaches: write("clear-all-caches", async (database) => {
        await database.withExclusiveTransactionAsync(async (transaction) => {
          await transaction.runAsync("DELETE FROM client_cache");
          await transaction.runAsync("DELETE FROM client_thread_cache_pins");
        });
      }),
      inspectCaches: withDatabase("inspect-caches", (database) =>
        database.getAllAsync<unknown>(`
            SELECT
              environment_id AS environmentId,
              kind,
              COUNT(*) AS recordCount,
              COALESCE(SUM(payload_bytes), 0) AS payloadBytes
            FROM client_cache
            GROUP BY environment_id, kind
            ORDER BY environment_id, kind
          `),
      ).pipe(
        Effect.flatMap((rows) =>
          decodeClientCacheSummaryRows(rows).pipe(Effect.mapError(databaseError("inspect-caches"))),
        ),
        Effect.map((rows): ReadonlyArray<ClientCacheSummaryRow> =>
          rows.map((row) => ({
            environmentId: row.environmentId as EnvironmentId,
            kind: row.kind,
            recordCount: row.recordCount,
            payloadBytes: row.payloadBytes,
          })),
        ),
      ),
      loadPreferencesJson: withDatabase("load-preferences", (database) =>
        database.getFirstAsync<StoredPreferencesJson>(
          `SELECT payload, updated_at AS updatedAt
               FROM client_preferences
               WHERE singleton = 1`,
        ),
      ).pipe(Effect.map(Option.fromNullishOr)),
      savePreferencesJson: Effect.fn("MobileDatabase.savePreferencesJson")((payload, updatedAt) =>
        write("save-preferences", (database) =>
          database.runAsync(
            `INSERT INTO client_preferences (singleton, payload, updated_at)
                 VALUES (1, ?, ?)
                 ON CONFLICT (singleton) DO UPDATE SET
                   payload = excluded.payload,
                   updated_at = excluded.updated_at`,
            payload,
            updatedAt,
          ),
        ).pipe(Effect.asVoid),
      ),
    }),
  };
});

export const makeWithOptions = (options?: MobileDatabaseOptions) =>
  makeLazyWithOptions(options).pipe(
    Effect.flatMap(({ readyPromise, service }) =>
      Effect.promise(() => readyPromise).pipe(Effect.as(service)),
    ),
  );

export const make = makeWithOptions();

export const layer = Layer.effect(
  MobileDatabase,
  makeLazyWithOptions().pipe(Effect.map(({ service }) => service)),
);
