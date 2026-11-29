import type { EnvironmentId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SQLiteDatabase } from "expo-sqlite";

const DATABASE_NAME = "t3code-client.db";
const DATABASE_SCHEMA_VERSION = 2;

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

const MobileDatabaseOperation = Schema.Literals([
  "open",
  "close",
  "migrate",
  "load-cache",
  "list-cache",
  "save-cache",
  "sync-thread-cache-pins",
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
    ) => Effect.Effect<ReadonlyArray<string>, MobileDatabaseError>;
    readonly syncThreadCachePins: (
      environmentId: EnvironmentId,
      pins: ReadonlyArray<ThreadCachePin>,
    ) => Effect.Effect<void, MobileDatabaseError>;
    readonly removeCache: (
      environmentId: EnvironmentId,
      kind: ClientCacheKind,
      cacheKey: string,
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

const textEncoder = new TextEncoder();

function payloadBytes(payload: string): number {
  return textEncoder.encode(payload).length;
}

function extractShellCachePins(payload: string): Array<string> {
  try {
    const value: unknown = JSON.parse(payload);
    if (typeof value !== "object" || value === null || !("snapshot" in value)) return [];
    const snapshot = value.snapshot;
    if (typeof snapshot !== "object" || snapshot === null) return [];
    const threads = [
      ...("threads" in snapshot && Array.isArray(snapshot.threads) ? snapshot.threads : []),
      ...("archivedThreads" in snapshot && Array.isArray(snapshot.archivedThreads)
        ? snapshot.archivedThreads
        : []),
    ];
    return threads.flatMap((thread) => {
      if (typeof thread !== "object" || thread === null) return [];
      if (!("id" in thread) || typeof thread.id !== "string") return [];
      return "pinnedAt" in thread && thread.pinnedAt !== null && thread.pinnedAt !== undefined
        ? [thread.id]
        : [];
    });
  } catch {
    return [];
  }
}

const NEXT_THREAD_RECENCY_KEY_SQL = `(
  SELECT COALESCE(MAX(recency_key), 0) + 1
  FROM client_cache
  WHERE kind = 'thread'
)`;

const EVICT_THREAD_CACHE_SQL = `
WITH ranked AS (
  SELECT
    environment_id,
    cache_key,
    payload_bytes,
    recency_key,
    ROW_NUMBER() OVER (ORDER BY recency_key DESC, cache_key) AS recent_rank,
    EXISTS (
      SELECT 1
      FROM client_thread_cache_pins
      WHERE client_thread_cache_pins.environment_id = client_cache.environment_id
        AND client_thread_cache_pins.thread_id = client_cache.cache_key
    ) AS offline_pinned
  FROM client_cache
  WHERE kind = 'thread'
), metered AS (
  SELECT
    ranked.*,
    CASE WHEN offline_pinned = 0 AND recent_rank > ?
      THEN payload_bytes
      ELSE 0
    END AS disposable_bytes
  FROM ranked
), totals AS (
  SELECT
    metered.*,
    SUM(disposable_bytes) OVER () AS total_disposable_bytes,
    SUM(disposable_bytes) OVER (ORDER BY recency_key ASC, cache_key) AS eviction_prefix_bytes
  FROM metered
)
DELETE FROM client_cache
WHERE kind = 'thread'
  AND EXISTS (
    SELECT 1
    FROM totals
    WHERE totals.environment_id = client_cache.environment_id
      AND totals.cache_key = client_cache.cache_key
      AND totals.total_disposable_bytes > ?
      AND totals.disposable_bytes > 0
      AND totals.eviction_prefix_bytes - totals.disposable_bytes <
        totals.total_disposable_bytes - ?
  )
RETURNING cache_key;
`;

const makeAvailableWithOptions = Effect.fn("MobileDatabase.makeAvailable")(function* (
  options?: MobileDatabaseOptions,
) {
  const budget = threadCacheBudget(options);
  const database = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const SQLite = await import("expo-sqlite");
        return SQLite.openDatabaseAsync(DATABASE_NAME);
      },
      catch: databaseError("open"),
    }),
    (openDatabase) =>
      Effect.tryPromise({
        try: () => openDatabase.closeAsync(),
        catch: databaseError("close"),
      }).pipe(Effect.ignore),
  );

  yield* Effect.tryPromise({
    try: async () => {
      await database.execAsync("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
      const schema = await database.getFirstAsync<{ readonly user_version: number }>(
        "PRAGMA user_version",
      );
      await database.withExclusiveTransactionAsync(async (transaction) => {
        await transaction.execAsync(`
                CREATE TABLE IF NOT EXISTS client_cache (
                  environment_id TEXT NOT NULL,
                  kind TEXT NOT NULL,
                  cache_key TEXT NOT NULL,
                  schema_version INTEGER NOT NULL,
                  payload TEXT NOT NULL,
                  updated_at INTEGER NOT NULL,
                  payload_bytes INTEGER NOT NULL DEFAULT 0,
                  accessed_at INTEGER NOT NULL DEFAULT 0,
                  recency_key INTEGER NOT NULL DEFAULT 0,
                  PRIMARY KEY (environment_id, kind, cache_key)
                ) WITHOUT ROWID;

                CREATE INDEX IF NOT EXISTS client_cache_environment_updated
                  ON client_cache (environment_id, updated_at DESC);

                CREATE TABLE IF NOT EXISTS client_thread_cache_pins (
                  environment_id TEXT NOT NULL,
                  thread_id TEXT NOT NULL,
                  pinned_at INTEGER NOT NULL,
                  PRIMARY KEY (environment_id, thread_id)
                ) WITHOUT ROWID;

                CREATE TABLE IF NOT EXISTS client_preferences (
                  singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
                  payload TEXT NOT NULL,
                  updated_at INTEGER NOT NULL
                );
              `);
        const columns = await transaction.getAllAsync<{ readonly name: string }>(
          "PRAGMA table_info(client_cache)",
        );
        const columnNames = new Set(columns.map((column) => column.name));
        if (!columnNames.has("payload_bytes")) {
          await transaction.execAsync(
            "ALTER TABLE client_cache ADD COLUMN payload_bytes INTEGER NOT NULL DEFAULT 0;",
          );
        }
        if (!columnNames.has("accessed_at")) {
          await transaction.execAsync(
            "ALTER TABLE client_cache ADD COLUMN accessed_at INTEGER NOT NULL DEFAULT 0;",
          );
        }
        if (!columnNames.has("recency_key")) {
          await transaction.execAsync(
            "ALTER TABLE client_cache ADD COLUMN recency_key INTEGER NOT NULL DEFAULT 0;",
          );
        }
        const upgrading = (schema?.user_version ?? 0) < DATABASE_SCHEMA_VERSION;
        if (upgrading) {
          await transaction.execAsync(`
                UPDATE client_cache
                SET
                  payload_bytes = CASE WHEN payload_bytes = 0
                    THEN LENGTH(CAST(payload AS BLOB))
                    ELSE payload_bytes
                  END,
                  accessed_at = CASE WHEN accessed_at = 0
                    THEN updated_at
                    ELSE accessed_at
                  END,
                  recency_key = CASE WHEN recency_key = 0 AND kind = 'thread'
                    THEN updated_at
                    ELSE recency_key
                  END
                WHERE payload_bytes = 0 OR accessed_at = 0 OR recency_key = 0;
              `);
        }
        await transaction.execAsync(`
                CREATE INDEX IF NOT EXISTS client_cache_thread_recency
                  ON client_cache (kind, recency_key DESC, cache_key);
              `);
        if (upgrading) {
          const shellRows = await transaction.getAllAsync<{
            readonly environment_id: string;
            readonly payload: string;
          }>("SELECT environment_id, payload FROM client_cache WHERE kind = 'shell'");
          for (const row of shellRows) {
            for (const threadId of extractShellCachePins(row.payload)) {
              await transaction.runAsync(
                `INSERT OR IGNORE INTO client_thread_cache_pins (environment_id, thread_id, pinned_at)
                 VALUES (?, ?, 0)`,
                row.environment_id,
                threadId,
              );
            }
          }
          await transaction.execAsync(`PRAGMA user_version = ${DATABASE_SCHEMA_VERSION};`);
        }
      });
      if ((schema?.user_version ?? DATABASE_SCHEMA_VERSION) < DATABASE_SCHEMA_VERSION) {
        await database.getAllAsync(
          EVICT_THREAD_CACHE_SQL,
          budget.recentPinCount,
          budget.budgetBytes + budget.writeBatchBytes,
          Math.max(0, budget.budgetBytes - budget.hysteresisBytes),
        );
      }
    },
    catch: databaseError("migrate"),
  });

  return MobileDatabase.of({
    loadCache: Effect.fn("MobileDatabase.loadCache")(function* (environmentId, kind, cacheKey) {
      const now = yield* Clock.currentTimeMillis;
      const row = yield* Effect.tryPromise({
        try: async () => {
          const row = await database.getFirstAsync<{ readonly payload: string }>(
            `SELECT payload
                       FROM client_cache
                       WHERE environment_id = ? AND kind = ? AND cache_key = ?
                         AND (kind != 'pull-request' OR updated_at >= ?)`,
            environmentId,
            kind,
            cacheKey,
            now - 30 * 24 * 60 * 60_000,
          );
          if (row !== null && kind === "thread") {
            await database.runAsync(
              `UPDATE client_cache
                 SET accessed_at = ?, recency_key = ${NEXT_THREAD_RECENCY_KEY_SQL}
                 WHERE environment_id = ? AND kind = ? AND cache_key = ?
                   AND recency_key < (
                     SELECT COALESCE(MAX(recency_key), 0)
                     FROM client_cache
                     WHERE kind = 'thread'
                   )`,
              now,
              environmentId,
              kind,
              cacheKey,
            );
          }
          return row;
        },
        catch: databaseError("load-cache"),
      });
      return Option.fromNullishOr(row?.payload);
    }),
    listCache: Effect.fn("MobileDatabase.listCache")((kind) =>
      Effect.tryPromise({
        try: () =>
          database.getAllAsync<{ readonly payload: string }>(
            "SELECT payload FROM client_cache WHERE kind = ? ORDER BY updated_at",
            kind,
          ),
        catch: databaseError("list-cache"),
      }).pipe(Effect.map((rows) => rows.map((row) => row.payload))),
    ),
    saveCache: Effect.fn("MobileDatabase.saveCache")(
      (environmentId, kind, cacheKey, schemaVersion, payload) => {
        const bytes = payloadBytes(payload);
        return Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          return yield* Effect.tryPromise({
            try: async () => {
              // Bound offline PR caches to 32 MiB and 256 responses per environment; reject huge diffs that would evict everything.
              if (kind === "pull-request" && bytes > 4 * 1024 * 1024) return [];
              const save = async (transaction: SQLiteDatabase) => {
                await transaction.runAsync(
                  `INSERT INTO client_cache
                      (environment_id, kind, cache_key, schema_version, payload, updated_at,
                       payload_bytes, accessed_at, recency_key)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?,
                       CASE WHEN ? = 'thread' THEN ${NEXT_THREAD_RECENCY_KEY_SQL} ELSE 0 END)
                     ON CONFLICT (environment_id, kind, cache_key) DO UPDATE SET
                       schema_version = excluded.schema_version,
                       payload = excluded.payload,
                       updated_at = excluded.updated_at,
                       payload_bytes = excluded.payload_bytes,
                       accessed_at = excluded.accessed_at,
                       recency_key = CASE WHEN excluded.kind = 'thread'
                         THEN ${NEXT_THREAD_RECENCY_KEY_SQL}
                         ELSE 0
                       END`,
                  environmentId,
                  kind,
                  cacheKey,
                  schemaVersion,
                  payload,
                  now,
                  bytes,
                  now,
                  kind,
                );
                if (kind === "pull-request") {
                  await transaction.runAsync(
                    `DELETE FROM client_cache WHERE environment_id = ? AND kind = 'pull-request'
                       AND cache_key IN (
                         SELECT cache_key FROM (
                           SELECT cache_key, updated_at,
                             ROW_NUMBER() OVER (ORDER BY updated_at DESC, cache_key) AS position,
                             SUM(LENGTH(CAST(payload AS BLOB))) OVER (
                               ORDER BY updated_at DESC, cache_key
                             ) AS total_bytes
                           FROM client_cache WHERE environment_id = ? AND kind = 'pull-request'
                         ) WHERE position > 256 OR total_bytes > 33554432 OR updated_at < ?
                       )`,
                    environmentId,
                    environmentId,
                    now - 30 * 24 * 60 * 60_000,
                  );
                }
                if (kind === "thread") {
                  const evicted = await transaction.getAllAsync<{ readonly cache_key: string }>(
                    EVICT_THREAD_CACHE_SQL,
                    budget.recentPinCount,
                    budget.budgetBytes + budget.writeBatchBytes,
                    Math.max(0, budget.budgetBytes - budget.hysteresisBytes),
                  );
                  return evicted.map((row) => row.cache_key);
                }
                return [];
              };
              return await save(database);
            },
            catch: databaseError("save-cache"),
          });
        });
      },
    ),
    syncThreadCachePins: Effect.fn("MobileDatabase.syncThreadCachePins")((environmentId, pins) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        yield* Effect.tryPromise({
          try: async () => {
            const requested = new Map<string, boolean>();
            for (const pin of pins) requested.set(pin.threadId, pin.pinned);
            if (requested.size === 0) return;
            await database.withExclusiveTransactionAsync(async (transaction) => {
              const existingRows = await transaction.getAllAsync<{
                readonly thread_id: string;
              }>(
                "SELECT thread_id FROM client_thread_cache_pins WHERE environment_id = ?",
                environmentId,
              );
              const existing = new Set(existingRows.map((row) => row.thread_id));
              for (const [threadId, pinned] of requested) {
                if (pinned && !existing.has(threadId)) {
                  await transaction.runAsync(
                    `INSERT INTO client_thread_cache_pins (environment_id, thread_id, pinned_at)
                         VALUES (?, ?, ?)`,
                    environmentId,
                    threadId,
                    now,
                  );
                } else if (!pinned && existing.has(threadId)) {
                  await transaction.runAsync(
                    `DELETE FROM client_thread_cache_pins
                         WHERE environment_id = ? AND thread_id = ?`,
                    environmentId,
                    threadId,
                  );
                }
              }
            });
          },
          catch: databaseError("sync-thread-cache-pins"),
        });
      }).pipe(Effect.asVoid),
    ),
    removeCache: Effect.fn("MobileDatabase.removeCache")((environmentId, kind, cacheKey) =>
      Effect.tryPromise({
        try: () =>
          database.runAsync(
            `DELETE FROM client_cache
                       WHERE environment_id = ? AND kind = ? AND cache_key = ?`,
            environmentId,
            kind,
            cacheKey,
          ),
        catch: databaseError("remove-cache"),
      }).pipe(Effect.asVoid),
    ),
    clearCacheKind: Effect.fn("MobileDatabase.clearCacheKind")((environmentId, kind) =>
      Effect.tryPromise({
        try: async () => {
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
        },
        catch: databaseError("clear-cache-kind"),
      }).pipe(Effect.asVoid),
    ),
    clearEnvironmentCache: Effect.fn("MobileDatabase.clearEnvironmentCache")((environmentId) =>
      Effect.tryPromise({
        try: async () => {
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
        },
        catch: databaseError("clear-environment-cache"),
      }).pipe(Effect.asVoid),
    ),
    clearAllCaches: Effect.tryPromise({
      try: async () => {
        await database.withExclusiveTransactionAsync(async (transaction) => {
          await transaction.runAsync("DELETE FROM client_cache");
          await transaction.runAsync("DELETE FROM client_thread_cache_pins");
        });
      },
      catch: databaseError("clear-all-caches"),
    }).pipe(Effect.asVoid),
    inspectCaches: Effect.tryPromise({
      try: () =>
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
      catch: databaseError("inspect-caches"),
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(ClientCacheSummaryRows)),
      Effect.mapError(databaseError("inspect-caches")),
      Effect.map((rows): ReadonlyArray<ClientCacheSummaryRow> =>
        rows.map((row) => ({
          environmentId: row.environmentId as EnvironmentId,
          kind: row.kind,
          recordCount: row.recordCount,
          payloadBytes: row.payloadBytes,
        })),
      ),
    ),
    loadPreferencesJson: Effect.tryPromise({
      try: () =>
        database.getFirstAsync<StoredPreferencesJson>(
          `SELECT payload, updated_at AS updatedAt
                   FROM client_preferences
                   WHERE singleton = 1`,
        ),
      catch: databaseError("load-preferences"),
    }).pipe(Effect.map(Option.fromNullishOr)),
    savePreferencesJson: Effect.fn("MobileDatabase.savePreferencesJson")((payload, updatedAt) =>
      Effect.tryPromise({
        try: () =>
          database.runAsync(
            `INSERT INTO client_preferences (singleton, payload, updated_at)
                     VALUES (1, ?, ?)
                     ON CONFLICT (singleton) DO UPDATE SET
                       payload = excluded.payload,
                       updated_at = excluded.updated_at`,
            payload,
            updatedAt,
          ),
        catch: databaseError("save-preferences"),
      }).pipe(Effect.asVoid),
    ),
  });
});

function makeUnavailable(error: MobileDatabaseError): MobileDatabase["Service"] {
  const fail = Effect.fail(error);
  return MobileDatabase.of({
    loadCache: Effect.fn("MobileDatabase.loadCache")(() => fail),
    listCache: Effect.fn("MobileDatabase.listCache")(() => fail),
    saveCache: Effect.fn("MobileDatabase.saveCache")(() => fail),
    syncThreadCachePins: Effect.fn("MobileDatabase.syncThreadCachePins")(() => fail),
    removeCache: Effect.fn("MobileDatabase.removeCache")(() => fail),
    clearCacheKind: Effect.fn("MobileDatabase.clearCacheKind")(() => fail),
    clearEnvironmentCache: Effect.fn("MobileDatabase.clearEnvironmentCache")(() => fail),
    clearAllCaches: fail,
    inspectCaches: fail,
    loadPreferencesJson: fail,
    savePreferencesJson: Effect.fn("MobileDatabase.savePreferencesJson")(() => fail),
  });
}

export const makeWithOptions = (options?: MobileDatabaseOptions) =>
  Effect.result(makeAvailableWithOptions(options)).pipe(
    Effect.map((result) =>
      result._tag === "Success" ? result.success : makeUnavailable(result.failure),
    ),
  );

export const make = makeWithOptions();

export const layer = Layer.effect(MobileDatabase, make);
