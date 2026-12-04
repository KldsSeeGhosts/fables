import { assert, it } from "@effect/vitest";
import { CaptainId, CaptainMemoryId, ThreadId, type Captain } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as CaptainStore from "./CaptainStore.ts";

const layer = CaptainStore.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));
const mariaId = CaptainId.make("maria");
const jordanId = CaptainId.make("jordan");
const createdAt = "2026-11-24T10:00:00.000Z";

const captain = (id: CaptainId): Captain => ({
  id,
  primaryThreadId: ThreadId.make(`captain:${id}:0`),
  earlierThreadIds: [],
  name: id,
  role: "Coordinator",
  instructions: "",
  avatar: { preset: "compass", color: "violet" },
  scopedProjectIds: [],
  reportPolicy: "react",
  coordinatorOnly: true,
  kind: "duet",
  createdAt,
  updatedAt: createdAt,
  archivedAt: null,
});

const insertMemory = (input: {
  readonly captainId?: CaptainId;
  readonly id: string;
  readonly text: string;
  readonly essential: boolean;
  readonly updatedAt: string;
}) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
    INSERT INTO captain_memories (
      captain_id, id, text, essential, user_controlled, created_at, updated_at
    ) VALUES (
      ${input.captainId ?? mariaId}, ${CaptainMemoryId.make(input.id)}, ${input.text},
      ${Number(input.essential)}, 0, ${createdAt}, ${input.updatedAt}
    )
  `,
  );

const ids = (rows: ReadonlyArray<{ readonly id: string }>) => rows.map(({ id }) => id);

it.effect("matches multi-word queries by individual terms in any order", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    yield* store.save(captain(mariaId));
    yield* insertMemory({
      id: "partial",
      text: "User's time zone is EST",
      essential: false,
      updatedAt: "2026-11-24T10:04:00.000Z",
    });
    yield* insertMemory({
      id: "all-out-of-order",
      text: "Preference notes: zone values use local time",
      essential: false,
      updatedAt: "2026-11-24T10:01:00.000Z",
    });
    yield* insertMemory({
      id: "unrelated",
      text: "Dark mode uses less battery",
      essential: false,
      updatedAt: "2026-11-24T10:05:00.000Z",
    });

    for (const query of ["  TiMe\t ZONE   preference  ", "“TiMe,” (ZONE) preference?"]) {
      const rows = yield* store.listMemories(mariaId, { query, limit: 10 });
      assert.deepEqual(ids(rows), ["all-out-of-order", "partial"]);
    }
  }).pipe(Effect.provide(layer)),
);

it.effect("ranks by matched terms, then essential, recency, and id", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    yield* store.save(captain(mariaId));
    for (const memory of [
      {
        id: "tie-b",
        text: "alpha beta gamma",
        essential: false,
        updatedAt: "2026-11-24T10:03:00.000Z",
      },
      {
        id: "tie-a",
        text: "alpha beta gamma",
        essential: false,
        updatedAt: "2026-11-24T10:03:00.000Z",
      },
      {
        id: "full-nonessential-newer",
        text: "alpha beta gamma",
        essential: false,
        updatedAt: "2026-11-24T10:05:00.000Z",
      },
      {
        id: "full-essential-older",
        text: "alpha beta gamma",
        essential: true,
        updatedAt: "2026-11-24T10:02:00.000Z",
      },
      {
        id: "full-essential-newer",
        text: "gamma beta alpha",
        essential: true,
        updatedAt: "2026-11-24T10:04:00.000Z",
      },
      {
        id: "two-term-essential",
        text: "alpha beta",
        essential: true,
        updatedAt: "2026-11-24T10:06:00.000Z",
      },
      {
        id: "one-term-essential",
        text: "gamma",
        essential: true,
        updatedAt: "2026-11-24T10:07:00.000Z",
      },
    ]) {
      yield* insertMemory(memory);
    }

    const rows = yield* store.listMemories(mariaId, {
      query: "alpha beta gamma GAMMA gamma",
      limit: 10,
    });

    assert.deepEqual(ids(rows), [
      "full-essential-newer",
      "full-essential-older",
      "full-nonessential-newer",
      "tie-a",
      "tie-b",
      "two-term-essential",
      "one-term-essential",
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("treats empty and whitespace queries as unfiltered while preserving filters", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    yield* store.save(captain(mariaId));
    yield* store.save(captain(jordanId));
    yield* insertMemory({
      id: "maria-essential-old",
      text: "Remember the old essential fact",
      essential: true,
      updatedAt: "2026-11-24T10:01:00.000Z",
    });
    yield* insertMemory({
      id: "maria-essential-new",
      text: "Remember the new essential fact",
      essential: true,
      updatedAt: "2026-11-24T10:03:00.000Z",
    });
    yield* insertMemory({
      id: "maria-nonessential",
      text: "Remember the newest nonessential fact",
      essential: false,
      updatedAt: "2026-11-24T10:04:00.000Z",
    });
    yield* insertMemory({
      captainId: jordanId,
      id: "jordan-essential",
      text: "Remember Jordan's essential fact",
      essential: true,
      updatedAt: "2026-11-24T10:05:00.000Z",
    });

    for (const query of ["", "  \t\n  "]) {
      assert.deepEqual(
        ids(yield* store.listMemories(mariaId, { query, essential: true, limit: 10 })),
        ["maria-essential-new", "maria-essential-old"],
      );
      assert.deepEqual(
        ids(yield* store.listMemories(mariaId, { query, essential: true, limit: 1 })),
        ["maria-essential-new"],
      );
      assert.deepEqual(ids(yield* store.listMemories(undefined, { query, limit: 10 })), [
        "jordan-essential",
        "maria-essential-new",
        "maria-essential-old",
        "maria-nonessential",
      ]);
    }
  }).pipe(Effect.provide(layer)),
);

it.effect("matches literal symbols and preserves Unicode text", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    yield* store.save(captain(mariaId));
    yield* insertMemory({
      id: "punctuation",
      text: "Use C++ carefully; 100% coverage isn't everything. ÉTÉ",
      essential: false,
      updatedAt: "2026-11-24T10:01:00.000Z",
    });
    yield* insertMemory({
      id: "plain",
      text: "Coverage is useful",
      essential: false,
      updatedAt: "2026-11-24T10:02:00.000Z",
    });

    assert.deepEqual(ids(yield* store.listMemories(mariaId, { query: "c++ 100%", limit: 10 })), [
      "punctuation",
    ]);
    assert.deepEqual(ids(yield* store.listMemories(mariaId, { query: "%", limit: 10 })), [
      "punctuation",
    ]);
    assert.deepEqual(ids(yield* store.listMemories(mariaId, { query: "ÉTÉ", limit: 10 })), [
      "punctuation",
    ]);

    for (const query of [
      "'; DROP TABLE captain_memories; --",
      "[brackets] (parentheses) {braces} <&>",
      '"quoted" \\slashes/ `backticks`',
      "☃ café",
    ]) {
      yield* store.listMemories(mariaId, { query, limit: 10 });
    }

    assert.lengthOf(yield* store.listMemories(mariaId, { limit: 10 }), 2);
  }).pipe(Effect.provide(layer)),
);
