import { assert, it } from "@effect/vitest";
import {
  CaptainId,
  EventId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  type Captain,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2StoredEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as CaptainExcerptWorker from "./CaptainExcerptWorker.ts";
import * as CaptainStore from "./CaptainStore.ts";

const timestamp = "2026-11-24T12:00:00.000Z";
const now = DateTime.makeUnsafe(timestamp);
const captain = {
  id: CaptainId.make("maria"),
  primaryThreadId: ThreadId.make("captain:maria:0"),
  name: "Maria",
  role: "",
  instructions: "",
  reportPolicy: "context",
  coordinatorOnly: false,
  kind: "duet",
  avatar: { preset: "compass", color: "violet" },
  earlierThreadIds: [],
  scopedProjectIds: [],
  createdAt: timestamp,
  updatedAt: timestamp,
  archivedAt: null,
} satisfies Captain;
const secondCaptain = {
  ...captain,
  id: CaptainId.make("jordan"),
  primaryThreadId: ThreadId.make("captain:jordan:0"),
} satisfies Captain;

const turnEvent = (
  sequence: number,
  threadId: ThreadId,
  status: OrchestrationV2ProviderTurn["status"],
): OrchestrationV2StoredEvent => ({
  sequence,
  commandId: null,
  event: {
    id: EventId.make(`turn:${sequence}`),
    type: "provider-turn.updated",
    threadId,
    occurredAt: now,
    payload: {
      id: ProviderTurnId.make(`turn:${sequence}`),
      providerThreadId: ProviderThreadId.make("provider-thread"),
      nodeId: NodeId.make("node"),
      runAttemptId: null,
      nativeTurnRef: null,
      ordinal: 1,
      status,
      startedAt: now,
      completedAt: status === "running" ? null : now,
    },
  },
});

it.effect("republishes a Captain snapshot when its primary thread settles a turn", () =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const notified = yield* Queue.unbounded<CaptainId>();
    const layer = CaptainExcerptWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(EventSink.EventSinkV2)({
            latestSequence: () => Effect.succeed(0),
            stream: () => Stream.fromQueue(events),
          }),
          Layer.mock(CaptainStore.CaptainStore)({
            findPrimary: (threadId) =>
              Effect.succeed(
                [captain, secondCaptain].find((duet) => duet.primaryThreadId === threadId),
              ),
            notify: (captainId) => Queue.offer(notified, captainId).pipe(Effect.asVoid),
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      yield* Queue.offerAll(events, [
        turnEvent(1, captain.primaryThreadId, "completed"),
        turnEvent(2, captain.primaryThreadId, "running"),
        turnEvent(3, ThreadId.make("plain-thread"), "completed"),
        turnEvent(4, ThreadId.make("captain:earlier:0"), "completed"),
        turnEvent(5, secondCaptain.primaryThreadId, "interrupted"),
      ]);
      assert.deepEqual(
        [yield* Queue.take(notified), yield* Queue.take(notified)],
        [captain.id, secondCaptain.id],
      );
    }).pipe(Effect.provide(layer));
  }),
);
