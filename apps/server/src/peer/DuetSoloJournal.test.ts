import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as DuetSoloJournal from "./DuetSoloJournal.ts";

const layer = DuetSoloJournal.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(NodeCrypto.layer),
);

const sender = {
  environmentId: EnvironmentId.make("environment-a"),
  threadId: ThreadId.make("captain:a:0"),
};
const other = {
  environmentId: EnvironmentId.make("environment-b"),
  threadId: ThreadId.make("captain:b:0"),
};

it.effect("claim leases conflict, release, and expire", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const journal = yield* DuetSoloJournal.DuetSoloJournal;
      const token = "123e4567-e89b-42d3-a456-426614174000";
      const otherToken = "123e4567-e89b-42d3-a456-426614174001";
      expect(yield* journal.claimPlacement(sender, token, 0)).toEqual({
        accepted: true,
        load: 1,
      });
      expect(yield* journal.claimPlacement(sender, token, 0)).toEqual({
        accepted: true,
        load: 1,
      });
      expect(yield* journal.claimPlacement(other, otherToken, 0)).toEqual({
        accepted: false,
        load: 1,
      });
      yield* TestClock.adjust("36 seconds");
      expect(yield* journal.placementLoad).toBe(0);
      expect(yield* journal.claimPlacement(other, otherToken, 0)).toEqual({
        accepted: true,
        load: 1,
      });
      expect(yield* journal.claimPlacement(other, otherToken, null)).toEqual({
        accepted: false,
        load: 0,
      });
      expect(yield* journal.placementLoad).toBe(0);
    }),
  ).pipe(Effect.provide(layer)),
);
