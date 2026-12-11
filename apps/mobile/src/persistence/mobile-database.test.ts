import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import { onTestFinished, vi } from "vite-plus/test";

const openDatabaseAsync = vi.hoisted(() => vi.fn());
const offlineFiles = vi.hoisted(() => new Map<string, string>());

vi.mock("expo-sqlite", () => ({ openDatabaseAsync }));

vi.mock("expo-file-system", () => {
  class Directory {
    readonly path: string;

    constructor(...parts: [string] | [Directory, string]) {
      this.path = parts.length === 1 ? parts[0] : `${parts[0].path}/${parts[1]}`;
    }

    create() {}

    list() {
      const prefix = `${this.path}/`;
      return [...offlineFiles.keys()]
        .filter((filePath) => filePath.startsWith(prefix))
        .map((filePath) => new File(filePath));
    }
  }

  class File {
    readonly name: string;
    readonly path: string;
    readonly parentDirectory: Directory;

    constructor(...parts: [string] | [Directory, string]) {
      if (parts.length === 1) {
        this.path = parts[0];
        this.name = parts[0].split("/").at(-1) ?? parts[0];
        this.parentDirectory = new Directory(parts[0].split("/").slice(0, -1).join("/"));
      } else {
        this.parentDirectory = parts[0];
        this.name = parts[1];
        this.path = `${parts[0].path}/${parts[1]}`;
      }
    }

    get exists() {
      return offlineFiles.has(this.path);
    }

    create() {
      offlineFiles.set(this.path, "");
    }

    write(contents: string) {
      offlineFiles.set(this.path, contents);
    }

    moveSync(file: File) {
      const contents = offlineFiles.get(this.path);
      if (contents === undefined) throw new Error("Missing file");
      offlineFiles.set(file.path, contents);
      offlineFiles.delete(this.path);
    }

    delete() {
      offlineFiles.delete(this.path);
    }

    async text(): Promise<string> {
      const contents = offlineFiles.get(this.path);
      if (contents === undefined) throw new Error("Missing file");
      return contents;
    }
  }

  return { File, Directory, Paths: { document: "/documents" } };
});

import { CommandId, MessageId, ThreadId } from "@t3tools/contracts";

import { writeFileAtomically } from "../lib/atomic-file";
import { expoThreadOutboxStorage } from "../state/thread-outbox-storage";
import * as MobileDatabase from "./mobile-database";

const environmentId = "cached-environment" as import("@t3tools/contracts").EnvironmentId;
const otherEnvironment = "other-environment" as import("@t3tools/contracts").EnvironmentId;

function wrapSqlite(sqlite: import("node:sqlite").DatabaseSync) {
  const database = {
    execAsync: async (sql: string) => {
      sqlite.exec(sql);
    },
    runAsync: async (sql: string, ...args: Array<string | number>) =>
      sqlite.prepare(sql).run(...args),
    getFirstAsync: async (sql: string, ...args: Array<string | number>) =>
      sqlite.prepare(sql).get(...args),
    getAllAsync: async (sql: string, ...args: Array<string | number>) =>
      sqlite.prepare(sql).all(...args),
    withExclusiveTransactionAsync: async (run: (transaction: unknown) => Promise<void>) => {
      sqlite.exec("BEGIN");
      try {
        await run(database);
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    closeAsync: async () => {
      sqlite.close();
    },
  };
  return database;
}

async function sqliteDatabase(
  setup?: (sqlite: import("node:sqlite").DatabaseSync) => void,
  databasePath = ":memory:",
) {
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(databasePath);
  setup?.(sqlite);
  openDatabaseAsync.mockResolvedValueOnce(wrapSqlite(sqlite));
  return sqlite;
}

function createVersion1Schema(sqlite: import("node:sqlite").DatabaseSync) {
  sqlite.exec(`
    PRAGMA user_version = 1;
    CREATE TABLE client_cache (
      environment_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      cache_key TEXT NOT NULL,
      schema_version INTEGER NOT NULL,
      payload TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (environment_id, kind, cache_key)
    ) WITHOUT ROWID;
    CREATE INDEX client_cache_environment_updated
      ON client_cache (environment_id, updated_at DESC);
    CREATE TABLE client_preferences (
      singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
      payload TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
}

function payload(bytes: number): string {
  return "x".repeat(bytes);
}

function threadCacheOptions(overrides?: Partial<MobileDatabase.ThreadCacheBudgetConfig>) {
  return {
    threadCache: {
      budgetBytes: 100,
      writeBatchBytes: 10,
      hysteresisBytes: 10,
      recentPinCount: 0,
      ...overrides,
    },
  } satisfies MobileDatabase.MobileDatabaseOptions;
}

describe("offline pull request cache", () => {
  it.effect("restores saved records and clears them with the environment", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => sqliteDatabase());
      const database = yield* MobileDatabase.make;
      yield* database.saveCache(environmentId, "pull-request", "v1:list", 1, '{"entries":[]}');
      yield* database.saveCache(otherEnvironment, "pull-request", "v1:list", 1, "other");
      expect(yield* database.loadCache(environmentId, "pull-request", "v1:list")).toEqual(
        Option.some('{"entries":[]}'),
      );
      yield* database.clearEnvironmentCache(environmentId);
      expect((yield* database.loadCache(environmentId, "pull-request", "v1:list"))._tag).toBe(
        "None",
      );
      expect((yield* database.loadCache(otherEnvironment, "pull-request", "v1:list"))._tag).toBe(
        "Some",
      );
    }),
  );

  it.effect(
    "trims pull-request caches by expiry, count, and UTF-8 bytes without touching other scopes",
    () =>
      Effect.gen(function* () {
        const sqlite = yield* Effect.promise(() => sqliteDatabase());
        const database = yield* MobileDatabase.make;
        const now = 1_700_000_000_000;
        yield* TestClock.setTime(now);

        const insert = sqlite.prepare(
          `INSERT INTO client_cache (environment_id, kind, cache_key, schema_version, payload, updated_at)
         VALUES (?, ?, ?, 1, ?, ?)`,
        );
        // 30-day expired entry and other environment / kind entries that must be untouched.
        insert.run(
          environmentId,
          "pull-request",
          "expired",
          "old",
          now - 30 * 24 * 60 * 60_000 - 1,
        );
        insert.run(
          otherEnvironment,
          "pull-request",
          "other-env",
          "x".repeat(1024),
          now - 40 * 24 * 60 * 60_000,
        );
        insert.run(environmentId, "other-kind", "other-kind", "keep", now - 40 * 24 * 60 * 60_000);

        // Fill 8 entries of 4 MiB each using 4-byte UTF-8 emojis (1,048,576 code points = 4 MiB)
        // plus tied timestamps to exercise deterministic `ORDER BY updated_at DESC, cache_key` eviction.
        const fourMibUtf8 = "😀".repeat(1024 * 1024);
        for (let index = 0; index < 8; index += 1) {
          insert.run(environmentId, "pull-request", `patch-${index}`, fourMibUtf8, now - 1_000);
        }

        // Adding a newest entry pushes total over 32 MiB, evicting the expired entry and `patch-7` (highest key on tie).
        yield* database.saveCache(environmentId, "pull-request", "newest", 1, "ok");

        const remaining = (
          sqlite
            .prepare(
              "SELECT cache_key FROM client_cache WHERE environment_id = ? AND kind = 'pull-request' ORDER BY cache_key",
            )
            .all(environmentId) as Array<{ readonly cache_key: string }>
        ).map((row) => row.cache_key);

        expect(remaining).toEqual([
          "newest",
          "patch-0",
          "patch-1",
          "patch-2",
          "patch-3",
          "patch-4",
          "patch-5",
          "patch-6",
        ]);

        // Verify other environment and other kind rows survived intact.
        const untouched = sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM client_cache WHERE environment_id = ? OR kind = ?",
          )
          .get(otherEnvironment, "other-kind") as { readonly count: number };
        expect(untouched.count).toBe(2);

        // Verify 256-row cap with small entries.
        sqlite.exec(
          `DELETE FROM client_cache WHERE environment_id = '${environmentId}' AND kind = 'pull-request'`,
        );
        for (let index = 0; index < 257; index += 1) {
          insert.run(
            environmentId,
            "pull-request",
            `row-${String(index).padStart(3, "0")}`,
            "x",
            now - 1_000,
          );
        }
        yield* database.saveCache(environmentId, "pull-request", "row-top", 1, "x");
        const countRow = sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM client_cache WHERE environment_id = ? AND kind = 'pull-request'",
          )
          .get(environmentId) as { readonly count: number };
        expect(countRow.count).toBe(256);
      }),
  );

  it.effect("skips schema migration on reopen once user_version is current", () =>
    Effect.gen(function* () {
      const { DatabaseSync } = yield* Effect.promise(() => import("node:sqlite"));
      const sqlite = new DatabaseSync(":memory:");
      sqlite.exec("PRAGMA user_version = 1");
      const withExclusiveTransactionAsync = vi.fn(
        async (run: (transaction: unknown) => Promise<void>) => {
          await run(database);
        },
      );
      const database = {
        execAsync: async (sql: string) => {
          sqlite.exec(sql);
        },
        runAsync: async (sql: string, ...args: Array<string | number>) =>
          sqlite.prepare(sql).run(...args),
        getFirstAsync: async (sql: string, ...args: Array<string | number>) =>
          sqlite.prepare(sql).get(...args),
        getAllAsync: async (sql: string, ...args: Array<string | number>) =>
          sqlite.prepare(sql).all(...args),
        withExclusiveTransactionAsync,
        closeAsync: async () => undefined,
      };
      openDatabaseAsync.mockResolvedValueOnce(database).mockResolvedValueOnce(database);

      const first = yield* MobileDatabase.make;
      yield* first.savePreferencesJson('{"ok":true}', 100);
      expect(withExclusiveTransactionAsync).toHaveBeenCalledTimes(1);

      const reopened = yield* MobileDatabase.make;
      expect(withExclusiveTransactionAsync).toHaveBeenCalledTimes(1);
      expect(yield* reopened.loadPreferencesJson).toEqual(
        Option.some({ payload: '{"ok":true}', updatedAt: 100 }),
      );
      sqlite.close();
    }),
  );
});

describe("mobile thread cache budget", () => {
  it.effect("evicts the least recently used snapshots in batches and keeps the shell entry", () =>
    Effect.gen(function* () {
      const sqlite = yield* Effect.promise(() => sqliteDatabase());
      const database = yield* MobileDatabase.makeWithOptions(threadCacheOptions());
      yield* database.saveCache(environmentId, "shell", "snapshot", 1, "thread-list");
      for (const threadId of ["thread-1", "thread-2", "thread-3", "thread-4"]) {
        yield* database.saveCache(environmentId, "thread", threadId, 6, payload(30));
      }

      expect((yield* database.loadCache(environmentId, "thread", "thread-1"))._tag).toBe("None");
      expect((yield* database.loadCache(environmentId, "thread", "thread-2"))._tag).toBe("Some");
      expect((yield* database.loadCache(environmentId, "shell", "snapshot"))._tag).toBe("Some");

      // Opening a thread makes it more recent even after it is no longer visible.
      yield* Effect.scoped(database.retainThreadCache(environmentId, "thread-2"));
      yield* database.saveCache(environmentId, "thread", "thread-5", 6, payload(30));
      expect((yield* database.loadCache(environmentId, "thread", "thread-2"))._tag).toBe("Some");
      expect((yield* database.loadCache(environmentId, "thread", "thread-3"))._tag).toBe("None");

      const summary = yield* database.inspectCaches;
      expect(summary.find((row) => row.kind === "thread")?.payloadBytes).toBe(90);
      const rows = sqlite
        .prepare(
          "SELECT cache_key, payload_bytes, recency_key FROM client_cache WHERE kind = 'thread' ORDER BY recency_key",
        )
        .all() as unknown as ReadonlyArray<{ cache_key: string; payload_bytes: number }>;
      expect(rows.map((row) => row.cache_key).sort()).toEqual(["thread-2", "thread-4", "thread-5"]);
      expect(rows.every((row) => row.payload_bytes === 30)).toBe(true);
    }),
  );

  it.effect("never evicts explicit pins or the pinned recent set", () =>
    Effect.gen(function* () {
      const sqlite = yield* Effect.promise(() => sqliteDatabase());
      const database = yield* MobileDatabase.makeWithOptions(
        threadCacheOptions({ recentPinCount: 1 }),
      );
      yield* database.saveCache(environmentId, "thread", "pinned-thread", 6, payload(30), [
        { threadId: "pinned-thread", pinned: true, observedAt: 1 },
      ]);
      for (const threadId of ["old-1", "old-2", "old-3", "old-4", "old-5"]) {
        yield* database.saveCache(environmentId, "thread", threadId, 6, payload(30));
      }

      // Pinned and current bytes are outside the disposable budget. Only old-1 crosses the low-water mark.
      expect((yield* database.loadCache(environmentId, "thread", "pinned-thread"))._tag).toBe(
        "Some",
      );
      expect((yield* database.loadCache(environmentId, "thread", "old-1"))._tag).toBe("None");
      expect((yield* database.loadCache(environmentId, "thread", "old-5"))._tag).toBe("Some");
      expect(
        sqlite.prepare("SELECT COUNT(*) AS count FROM client_thread_cache_pins WHERE pinned").get(),
      ).toMatchObject({ count: 1 });

      // A large newest row is part of the pinned recent set, so it does not force older rows out.
      yield* database.saveCache(environmentId, "thread", "large-current", 6, payload(200));
      expect((yield* database.loadCache(environmentId, "thread", "large-current"))._tag).toBe(
        "Some",
      );
    }),
  );

  it.effect("evicts on unpin, preserving the focused thread and ignoring stale pin updates", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => sqliteDatabase());
      const database = yield* MobileDatabase.makeWithOptions(threadCacheOptions());
      yield* database.saveCache(environmentId, "thread", "explicit-pin", 6, payload(80), [
        { threadId: "explicit-pin", pinned: true, observedAt: 1 },
      ]);
      yield* database.saveCache(environmentId, "thread", "focused", 6, payload(100));
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* database.retainThreadCache(environmentId, "focused");
          yield* database.saveCache(otherEnvironment, "thread", "other", 6, payload(40));
          const evicted = yield* database.saveCache(
            environmentId,
            "shell",
            "snapshot",
            3,
            "shell",
            [{ threadId: "explicit-pin", pinned: false, observedAt: 3 }],
          );
          expect(evicted).toEqual([{ environment_id: environmentId, cache_key: "explicit-pin" }]);
          expect(yield* database.loadCache(environmentId, "thread", "focused")).toEqual(
            Option.some(payload(100)),
          );
          yield* database.saveCache(environmentId, "shell", "snapshot", 3, "shell", [
            { threadId: "other-pin", pinned: false, observedAt: 3 },
          ]);
          yield* database.saveCache(environmentId, "thread", "other-pin", 6, payload(80), [
            { threadId: "other-pin", pinned: true, observedAt: 2 },
          ]);
          expect(yield* database.loadCache(otherEnvironment, "thread", "other")).toEqual(
            Option.none(),
          );
        }),
      );
      yield* database.awaitThreadCacheSweep;
      expect(yield* database.sweepThreadCache).toEqual([
        { environment_id: environmentId, cache_key: "focused" },
      ]);
    }),
  );

  it.effect("rolls back a cache save when its eviction fails", () =>
    Effect.gen(function* () {
      const sqlite = yield* Effect.promise(() => sqliteDatabase());
      const database = yield* MobileDatabase.makeWithOptions(threadCacheOptions());
      yield* database.saveCache(environmentId, "shell", "snapshot", 3, "shell");
      yield* database.saveCache(environmentId, "thread", "existing", 6, payload(90));
      sqlite.exec(`
        CREATE TRIGGER fail_eviction BEFORE DELETE ON client_cache
        WHEN OLD.kind = 'thread' BEGIN SELECT RAISE(ABORT, 'eviction failed'); END;
      `);
      const result = yield* database
        .saveCache(environmentId, "thread", "new", 6, payload(40), [
          { threadId: "new", pinned: false, observedAt: 1 },
        ])
        .pipe(Effect.result);
      expect(result._tag).toBe("Failure");
      expect(yield* database.loadCache(environmentId, "thread", "new")).toEqual(Option.none());
      expect(yield* database.loadCache(environmentId, "thread", "existing")).toEqual(
        Option.some(payload(90)),
      );
      expect(yield* database.loadCache(environmentId, "shell", "snapshot")).toEqual(
        Option.some("shell"),
      );
      expect(
        sqlite.prepare("SELECT COUNT(*) AS count FROM client_thread_cache_pins").get(),
      ).toMatchObject({ count: 0 });
    }),
  );

  it.effect("an evicted thread reads as a cache miss and can be refetched", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => sqliteDatabase());
      const database = yield* MobileDatabase.makeWithOptions(threadCacheOptions());
      for (const threadId of ["thread-1", "thread-2", "thread-3", "thread-4"]) {
        yield* database.saveCache(environmentId, "thread", threadId, 6, payload(30));
      }
      expect(yield* database.loadCache(environmentId, "thread", "thread-1")).toEqual(Option.none());

      yield* database.saveCache(environmentId, "thread", "thread-1", 6, payload(31));
      expect(yield* database.loadCache(environmentId, "thread", "thread-1")).toEqual(
        Option.some(payload(31)),
      );
    }),
  );

  it.effect("does not touch draft or outbox files while evicting thread cache rows", () =>
    Effect.gen(function* () {
      offlineFiles.clear();
      yield* Effect.promise(() => sqliteDatabase());
      const database = yield* MobileDatabase.makeWithOptions(threadCacheOptions());
      const { Directory, File, Paths } = yield* Effect.promise(() => import("expo-file-system"));
      const draftsDirectory = new Directory(Paths.document, "composer-drafts");
      draftsDirectory.create({ idempotent: true, intermediates: true });
      const draftsFile = new File(draftsDirectory, "drafts.json");
      const draftsJson = '{"schemaVersion":4,"drafts":{"thread-1":{"text":"draft"}}}';
      yield* Effect.promise(() => writeFileAtomically(draftsFile, draftsJson));
      yield* Effect.promise(() =>
        expoThreadOutboxStorage.write({
          environmentId,
          threadId: ThreadId.make("thread-1"),
          messageId: MessageId.make("queued-1"),
          commandId: CommandId.make("command-queued-1"),
          text: "queued draft",
          attachments: [],
          createdAt: "2026-07-29T12:00:00.000Z",
        }),
      );

      for (const threadId of ["thread-1", "thread-2", "thread-3", "thread-4"]) {
        yield* database.saveCache(environmentId, "thread", threadId, 6, payload(30));
      }
      expect((yield* database.loadCache(environmentId, "thread", "thread-1"))._tag).toBe("None");

      expect(yield* Effect.promise(() => draftsFile.text())).toBe(draftsJson);
      const outbox = yield* Effect.promise(() => expoThreadOutboxStorage.load());
      expect(outbox.errors).toEqual([]);
      expect(outbox.messages.map((message) => message.text)).toEqual(["queued draft"]);
    }),
  );

  it.effect("loads legacy rows before sweeping and preserves pins from shell and detail", () =>
    Effect.gen(function* () {
      const sqlite = yield* Effect.promise(() => sqliteDatabase(createVersion1Schema));
      const insert = sqlite.prepare(
        `INSERT INTO client_cache
           (environment_id, kind, cache_key, schema_version, payload, updated_at)
         VALUES (?, 'thread', ?, 6, ?, ?)`,
      );
      for (let index = 1; index <= 5; index += 1) {
        insert.run(environmentId, `legacy-${index}`, payload(30), index);
      }
      insert.run(
        environmentId,
        "detail-pin",
        JSON.stringify({
          snapshot: { projection: { thread: { pinnedAt: "2026-07-29T12:00:00.000Z" } } },
        }),
        1,
      );
      sqlite
        .prepare(
          `INSERT INTO client_cache
             (environment_id, kind, cache_key, schema_version, payload, updated_at)
           VALUES (?, 'shell', 'snapshot', 3, ?, ?)`,
        )
        .run(
          environmentId,
          JSON.stringify({
            schemaVersion: 3,
            environmentId,
            snapshot: {
              threads: [{ id: "legacy-1", pinnedAt: "2026-07-29T12:00:00.000Z" }],
              archivedThreads: [],
            },
          }),
          10,
        );

      const database = yield* MobileDatabase.makeWithOptions(threadCacheOptions());
      expect((yield* database.loadCache(environmentId, "shell", "snapshot"))._tag).toBe("Some");
      expect(
        (yield* database.inspectCaches).find((row) => row.kind === "thread")?.recordCount,
      ).toBe(6);
      yield* database.sweepThreadCache;
      expect((yield* database.loadCache(environmentId, "thread", "detail-pin"))._tag).toBe("Some");
      expect((yield* database.loadCache(environmentId, "thread", "legacy-1"))._tag).toBe("Some");
      expect((yield* database.loadCache(environmentId, "thread", "legacy-2"))._tag).toBe("None");
      expect((yield* database.loadCache(environmentId, "thread", "legacy-3"))._tag).toBe("Some");
      expect((yield* database.loadCache(environmentId, "thread", "legacy-5"))._tag).toBe("Some");
    }),
  );

  it.effect("migrates a v1 cache and meters writes from a downgraded app", () =>
    Effect.gen(function* () {
      const sqlite = yield* Effect.promise(() => sqliteDatabase(createVersion1Schema));
      sqlite
        .prepare(
          `INSERT INTO client_cache
             (environment_id, kind, cache_key, schema_version, payload, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(environmentId, "thread", "legacy-thread", 6, "legacy-payload", 1_234);
      const database = yield* MobileDatabase.make;

      expect(sqlite.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 3 });
      expect(
        sqlite
          .prepare(
            `SELECT payload_bytes, recency_key
             FROM client_cache
             WHERE kind = 'thread' AND cache_key = 'legacy-thread'`,
          )
          .get(),
      ).toMatchObject({ payload_bytes: 14, recency_key: 0 });
      expect(yield* database.loadCache(environmentId, "thread", "legacy-thread")).toEqual(
        Option.some("legacy-payload"),
      );
      sqlite
        .prepare(
          `INSERT INTO client_cache (environment_id, kind, cache_key, schema_version, payload, updated_at)
         VALUES (?, 'thread', 'legacy-thread', 6, 'é', 2000)
         ON CONFLICT (environment_id, kind, cache_key) DO UPDATE SET
           schema_version = excluded.schema_version, payload = excluded.payload, updated_at = excluded.updated_at`,
        )
        .run(environmentId);
      expect((yield* database.inspectCaches)[0]?.payloadBytes).toBe(2);
    }),
  );

  it.effect("adds the extended cache schema to an upstream v2 cache", () =>
    Effect.gen(function* () {
      const sqlite = yield* Effect.promise(() => sqliteDatabase(createVersion1Schema));
      sqlite.exec("PRAGMA user_version = 2");
      sqlite
        .prepare(
          `INSERT INTO client_cache
             (environment_id, kind, cache_key, schema_version, payload, updated_at)
           VALUES (?, 'thread', 'upstream-thread', 6, 'upstream-payload', 1_234)`,
        )
        .run(environmentId);

      const database = yield* MobileDatabase.make;

      expect(sqlite.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 3 });
      expect(
        sqlite
          .prepare(
            `SELECT payload_bytes, recency_key
             FROM client_cache
             WHERE kind = 'thread' AND cache_key = 'upstream-thread'`,
          )
          .get(),
      ).toMatchObject({ payload_bytes: 16, recency_key: 0 });
      expect(yield* database.sweepThreadCache).toEqual([]);
    }),
  );

  it.effect("keeps pins, recency and preferences from the shipped Fables v2 schema", () =>
    Effect.gen(function* () {
      const sqlite = yield* Effect.promise(() =>
        sqliteDatabase((database) => {
          createVersion1Schema(database);
          database.exec(`
            PRAGMA user_version = 2;
            ALTER TABLE client_cache ADD COLUMN payload_bytes INTEGER
              GENERATED ALWAYS AS (octet_length(payload)) VIRTUAL;
            ALTER TABLE client_cache ADD COLUMN recency_key INTEGER NOT NULL DEFAULT 0;
            CREATE INDEX client_cache_thread_recency
              ON client_cache (MAX(recency_key, updated_at) DESC, environment_id, cache_key, payload_bytes)
              WHERE kind = 'thread';
            CREATE TABLE client_thread_cache_pins (
              environment_id TEXT NOT NULL,
              thread_id TEXT NOT NULL,
              observed_at INTEGER NOT NULL,
              pinned INTEGER NOT NULL,
              detail_indexed INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY (environment_id, thread_id)
            ) WITHOUT ROWID;
            CREATE TRIGGER client_cache_thread_legacy_update
            AFTER UPDATE OF payload ON client_cache
            WHEN NEW.kind = 'thread' AND NEW.recency_key = OLD.recency_key
            BEGIN
              UPDATE client_thread_cache_pins SET detail_indexed = 0
                WHERE environment_id = NEW.environment_id AND thread_id = NEW.cache_key;
            END;
          `);
        }),
      );
      sqlite
        .prepare(
          `INSERT INTO client_cache
           (environment_id, kind, cache_key, schema_version, payload, updated_at, recency_key)
         VALUES (?, 'thread', 'pinned-v2', 6, 'ksg-payload', 1000, 1400)`,
        )
        .run(environmentId);
      sqlite
        .prepare("INSERT INTO client_thread_cache_pins VALUES (?, 'pinned-v2', 1250, 1, 1)")
        .run(environmentId);
      sqlite.exec("INSERT INTO client_preferences VALUES (1, '{}', 900)");

      const database = yield* MobileDatabase.makeWithOptions(
        threadCacheOptions({ budgetBytes: 0 }),
      );
      expect(sqlite.prepare("PRAGMA user_version").get()).toEqual({ user_version: 3 });
      expect(yield* database.sweepThreadCache).toEqual([]);
      expect(yield* database.loadPreferencesJson).toEqual(
        Option.some({ payload: "{}", updatedAt: 900 }),
      );
      expect(
        sqlite
          .prepare(
            `SELECT payload_bytes, recency_key, observed_at, pinned, detail_indexed
           FROM client_cache JOIN client_thread_cache_pins USING (environment_id)
           WHERE cache_key = 'pinned-v2' AND thread_id = cache_key`,
          )
          .get(),
      ).toMatchObject({
        payload_bytes: 11,
        recency_key: 1400,
        observed_at: 1250,
        pinned: 1,
        detail_indexed: 1,
      });
    }),
  );

  it.effect("rolls back an interrupted schema upgrade with its shell intact", () =>
    Effect.gen(function* () {
      const sqlite = yield* Effect.promise(() => sqliteDatabase(createVersion1Schema));
      sqlite
        .prepare("INSERT INTO client_cache VALUES (?, 'shell', 'snapshot', 3, 'shell', 1)")
        .run(environmentId);
      sqlite.exec("CREATE TABLE client_cache_thread_recency (conflict INTEGER)");
      const database = yield* MobileDatabase.make;
      expect((yield* database.inspectCaches.pipe(Effect.result))._tag).toBe("Failure");
      expect(sqlite.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
      expect(sqlite.prepare("PRAGMA table_xinfo(client_cache)").all()).toHaveLength(6);
      expect(sqlite.prepare("SELECT payload FROM client_cache WHERE kind = 'shell'").get()).toEqual(
        { payload: "shell" },
      );
    }),
  );

  it.live.runIf(process.env.T3_MOBILE_CACHE_BENCHMARK === "1")(
    "measures open and sweep cost for a synthetic 500 MiB cache",
    () =>
      Effect.gen(function* () {
        const output = new URL("../../../../.t3/", import.meta.url);
        NodeFS.mkdirSync(output, { recursive: true });
        const directory = NodeFS.mkdtempSync(
          NodeURL.fileURLToPath(new URL("t3-cache-benchmark-", output)),
        );
        onTestFinished(() => NodeFS.rmSync(directory, { recursive: true, force: true }));
        const databasePath = `${directory}/cache.db`;
        const { DatabaseSync } = yield* Effect.promise(() => import("node:sqlite"));
        const seed = new DatabaseSync(databasePath);
        createVersion1Schema(seed);
        seed.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; BEGIN;");
        const insert = seed.prepare(
          `INSERT INTO client_cache
             (environment_id, kind, cache_key, schema_version, payload, updated_at)
           VALUES (?, 'thread', ?, 6, ?, ?)`,
        );
        const snapshot = JSON.stringify({
          snapshot: { projection: { thread: { pinnedAt: null }, padding: payload(262_075) } },
        });
        for (let index = 0; index < 2_000; index += 1) {
          insert.run(environmentId, `thread-${index}`, snapshot, 1_000 + index);
        }
        seed.exec("COMMIT");
        seed.close();

        openDatabaseAsync.mockReset();
        openDatabaseAsync.mockImplementation(async () =>
          wrapSqlite(new DatabaseSync(databasePath)),
        );
        const openOnce = Effect.timed(Effect.scoped(MobileDatabase.make));
        const [firstOpen] = yield* openOnce;
        const [restart] = yield* openOnce;
        const database = yield* MobileDatabase.make;
        const [sweep, evicted] = yield* Effect.timed(database.sweepThreadCache);
        const after = yield* database.inspectCaches;
        const firstOpenMs = Duration.toMillis(firstOpen);
        const restartMs = Duration.toMillis(restart);
        const result = {
          firstOpenMs,
          restartMs,
          sweepMs: Duration.toMillis(sweep),
          logicalPayloadBytes: snapshot.length * 2_000,
          remainingPayloadBytes: after[0]?.payloadBytes,
          evictedThreads: evicted.length,
          threadCount: 2_000,
          snapshotBytes: snapshot.length,
        };
        NodeFS.writeFileSync(
          new URL("mobile-cache-review-metrics.json", output),
          JSON.stringify(result),
        );
        expect(result.remainingPayloadBytes).toBe(456 * snapshot.length);
      }),
  );
});
