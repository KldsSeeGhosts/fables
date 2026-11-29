import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { CaptainId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ScratchLineage from "./ScratchLineage.ts";

it.effect("keeps reconciling an unconfirmed Scratch launch after fifteen minutes", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const calls = yield* Ref.make(0);
    const layer = ScratchLineage.layer.pipe(
      Layer.provideMerge(Sqlite.layerMemory),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(
        Layer.mock(PeerMcpClient.PeerMcpClient)({
          call: () => Ref.update(calls, (count) => count + 1).pipe(Effect.as({ receipt: null })),
        }),
      ),
      Layer.provide(
        Layer.mock(PeerLinks.PeerLinks)({
          enabled: Effect.succeed(true),
          get: () => Effect.succeedNone,
        }),
      ),
    );

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const lineage = yield* ScratchLineage.ScratchLineage;
      yield* sql`
        INSERT INTO captain_scratch_launches (
          request_id, source_environment_id, source_captain_id, source_thread_id,
          source_kind, source_title, destination_environment_id, destination_label,
          retry_key, fingerprint, attempts, first_attempt_at, checked_at
        ) VALUES (
          '00000000-0000-4000-8000-000000000001', ${EnvironmentId.make("source")},
          ${CaptainId.make("chorus")}, ${ThreadId.make("captain:chorus:0")}, 'chorus', 'Chorus',
          ${EnvironmentId.make("destination")}, 'Destination', 'retry', 'fingerprint', 1,
          '2026-11-01T07:00:00.000Z', '2026-11-01T07:00:00.000Z'
        )
      `;

      yield* lineage.refresh();
      assert.equal(yield* Ref.get(calls), 1);
      yield* TestClock.adjust("16 minutes");
      yield* lineage.refresh();
      assert.equal(yield* Ref.get(calls), 2);
      yield* lineage.refresh();
      assert.equal(yield* Ref.get(calls), 2);
      yield* TestClock.adjust("61 seconds");
      yield* lineage.refresh();
      assert.equal(yield* Ref.get(calls), 3);
    }).pipe(Effect.provide(layer));
  }),
);
