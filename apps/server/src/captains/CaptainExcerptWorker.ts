import { isCaptainThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import { forkParked } from "../serverActivation.ts";
import * as CaptainStore from "./CaptainStore.ts";

/**
 * Captain snapshots carry the primary thread's latest assistant excerpt, and clients show it
 * instead of reading the thread. A settled turn therefore republishes its Captain's snapshot.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const eventSink = yield* EventSink.EventSinkV2;
    const afterSequence = yield* eventSink.latestSequence().pipe(Effect.orElseSucceed(() => 0));
    yield* forkParked(
      eventSink.stream({ afterSequence, eventType: "provider-turn.updated" }).pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "provider-turn.updated" &&
            event.payload.status !== "pending" &&
            event.payload.status !== "running" &&
            isCaptainThreadId(event.threadId),
        ),
        Stream.runForEach(({ event }) =>
          store.findPrimary(event.threadId).pipe(
            Effect.flatMap((captain) =>
              captain === undefined ? Effect.void : store.notify(captain.id),
            ),
            Effect.catch(() => Effect.logWarning("Could not refresh a Captain excerpt.")),
          ),
        ),
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => Effect.logWarning("Captain excerpt updates stopped.", { cause }),
        ),
      ),
    );
  }),
);
