import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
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

      // Loading a thread makes it more recent than the rows written before it.
      yield* database.loadCache(environmentId, "thread", "thread-2");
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
      yield* database.syncThreadCachePins(environmentId, [
        { threadId: "pinned-thread", pinned: true },
      ]);
      yield* database.saveCache(environmentId, "thread", "pinned-thread", 6, payload(30));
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
        sqlite.prepare("SELECT COUNT(*) AS count FROM client_thread_cache_pins").get(),
      ).toMatchObject({ count: 1 });

      // A large newest row is part of the pinned recent set, so it does not force older rows out.
      yield* database.saveCache(environmentId, "thread", "large-current", 6, payload(200));
      expect((yield* database.loadCache(environmentId, "thread", "large-current"))._tag).toBe(
        "Some",
      );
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

  it.effect("evicts over-budget legacy rows while migrating", () =>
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
      expect((yield* database.loadCache(environmentId, "thread", "legacy-1"))._tag).toBe("Some");
      expect((yield* database.loadCache(environmentId, "thread", "legacy-2"))._tag).toBe("None");
      expect((yield* database.loadCache(environmentId, "thread", "legacy-3"))._tag).toBe("Some");
      expect((yield* database.loadCache(environmentId, "thread", "legacy-5"))._tag).toBe("Some");
    }),
  );

  it.effect("migrates a 0.2.23 cache and preserves its records", () =>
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

      expect(sqlite.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 2 });
      expect(
        sqlite
          .prepare(
            `SELECT payload_bytes, accessed_at, recency_key
             FROM client_cache
             WHERE kind = 'thread' AND cache_key = 'legacy-thread'`,
          )
          .get(),
      ).toMatchObject({ payload_bytes: 14, accessed_at: 1_234, recency_key: 1_234 });
      expect(yield* database.loadCache(environmentId, "thread", "legacy-thread")).toEqual(
        Option.some("legacy-payload"),
      );
    }),
  );

  it.live.runIf(process.env.T3_MOBILE_CACHE_BENCHMARK === "1")(
    "measures migration and restart cost for a synthetic 500 MB cache",
    () =>
      Effect.gen(function* () {
        const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-cache-benchmark-"));
        onTestFinished(() => NodeFS.rmSync(directory, { recursive: true, force: true }));
        const databasePath = NodePath.join(directory, "cache.db");
        const { DatabaseSync } = yield* Effect.promise(() => import("node:sqlite"));
        const seed = new DatabaseSync(databasePath);
        createVersion1Schema(seed);
        seed.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; BEGIN;");
        const insert = seed.prepare(
          `INSERT INTO client_cache
             (environment_id, kind, cache_key, schema_version, payload, updated_at)
           VALUES (?, 'thread', ?, 6, zeroblob(?), ?)`,
        );
        for (let index = 0; index < 2_000; index += 1) {
          insert.run(environmentId, `thread-${index}`, 256 * 1024, 1_000 + index);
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
        const firstOpenMs = Duration.toMillis(firstOpen);
        const restartMs = Duration.toMillis(restart);
        const result = {
          firstOpenMs,
          restartMs,
          logicalPayloadBytes: 512_000_000,
          threadCount: 2_000,
          snapshotBytes: 256 * 1024,
        };
        NodeFS.writeFileSync(
          "/tmp/t3-mobile-cache-benchmark.json",
          `${JSON.stringify(result)}
`,
        );
        expect(firstOpenMs).toBeLessThan(10_000);
        expect(restartMs).toBeLessThan(1_000);
      }),
  );
});
