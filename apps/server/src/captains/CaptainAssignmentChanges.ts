import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import type * as SqlClient from "effect/sql/SqlClient";

const AssignmentChanges = Context.Reference<PubSub.PubSub<void> | undefined>(
  "t3/captains/AssignmentChanges",
  { defaultValue: () => undefined },
);

export const layer = Layer.effect(AssignmentChanges, PubSub.sliding<void>(1));

export const makeSubscription = Effect.gen(function* () {
  const changes = yield* AssignmentChanges;
  return changes === undefined
    ? Effect.succeed(Stream.never)
    : PubSub.subscribe(changes).pipe(Effect.map(Stream.fromSubscription));
});

export const makeInvalidator = (sql: SqlClient.SqlClient) =>
  AssignmentChanges.pipe(
    Effect.map((changes) =>
      changes === undefined
        ? Effect.void
        : sql.afterCommit(PubSub.publish(changes, undefined).pipe(Effect.asVoid)),
    ),
  );
