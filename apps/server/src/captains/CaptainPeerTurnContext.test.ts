import { assert, it } from "@effect/vitest";
import {
  CaptainId,
  EnvironmentId,
  ThreadId,
  type Captain,
  type CaptainPeerMessage,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as CaptainStore from "./CaptainStore.ts";
import { makeReadCaptainTurnContext } from "./captainTurnContext.ts";

const here = EnvironmentId.make("here");
const captain: Captain = {
  id: CaptainId.make("maria"),
  primaryThreadId: ThreadId.make("captain:maria:0"),
  earlierThreadIds: [],
  name: "Maria",
  role: "Coordinator",
  instructions: "Keep the release moving.",
  avatar: { preset: "compass", color: "violet" },
  scopedProjectIds: [],
  reportPolicy: "context",
  coordinatorOnly: false,
  inlineEditsEnabled: false,
  kind: "duet",
  createdAt: "2026-11-24T12:00:00.000Z",
  updatedAt: "2026-11-24T12:00:00.000Z",
  archivedAt: null,
};

const note: CaptainPeerMessage = {
  id: "a61096c7-e114-4c49-8354-000000000001",
  status: "delivered",
  origin: "peer-mail",
  sourceEnvironmentId: EnvironmentId.make("there"),
  sourceEnvironmentLabel: "Build Mac",
  sourceThreadId: ThreadId.make("captain:fleet:0"),
  sourceTitle: "Fleet",
  recipientEnvironmentId: here,
  recipientThreadId: captain.primaryThreadId,
  recipientCaptainId: captain.id,
  recipientName: captain.name,
  intent: "note",
  text: "The release build is green.",
  createdAt: "2026-11-24T12:00:00.000Z",
};

const dependencies = Layer.mergeAll(
  CaptainStore.layer,
  Layer.mock(ServerEnvironment.ServerEnvironment)({
    getEnvironmentId: Effect.succeed(here),
  }),
  Layer.mock(ProjectService.ProjectService)({
    getById: () => Effect.succeedNone,
  }),
).pipe(Layer.provideMerge(Sqlite.layerMemory));

const insertNote = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO captain_peer_messages
    (id, source_environment_id, source_thread_id, recipient_environment_id, recipient_thread_id,
     recipient_captain_id, link_session_id, status, created_at, message_json)
    VALUES (${note.id}, ${note.sourceEnvironmentId}, ${note.sourceThreadId}, ${note.recipientEnvironmentId},
      ${note.recipientThreadId}, ${note.recipientCaptainId}, ${null}, 'delivered', ${note.createdAt}, ${JSON.stringify(note)})`;
});

const status = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly status: string }>`
    SELECT status FROM captain_peer_messages WHERE id = ${note.id}
  `;
  return row?.status;
});

it.effect(
  "injects unread peer notes, acknowledges complete delivery, and preserves byte-capped notes",
  () =>
    Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      yield* store.save(captain);
      yield* insertNote;
      const readContext = yield* makeReadCaptainTurnContext;
      const thread = {
        id: captain.primaryThreadId,
        lineage: { parentThreadId: null, relationshipToParent: null },
      } as const;

      const full = yield* readContext(thread, {
        providerThreadId: "provider-full",
        usedTokens: 1_000,
      });
      assert.include(full.text, "Unread peer notes:");
      assert.include(full.text, "The release build is green.");
      assert.equal(yield* status, "delivered");
      yield* full.delivered;
      assert.equal(yield* status, "read");

      yield* (yield* SqlClient.SqlClient)`UPDATE captain_peer_messages SET status = 'delivered' WHERE id = ${note.id}`;
      const capped = yield* readContext(thread, {
        providerThreadId: "provider-capped",
        usedTokens: 1_000,
        maxBytes: 500,
      });
      assert.notInclude(capped.text, "The release build is green.");
      yield* capped.delivered;
      assert.equal(yield* status, "delivered");
    }).pipe(Effect.provide(dependencies)),
);
