import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

// Stored queue positions only order runs within one of these lanes; nothing keeps them comparable
// across lanes, so each lane is ordered by itself.
const LANES = ["completion", "notification", "message"] as const;

function queueLane(
  message: Pick<OrchestrationV2ConversationMessage, "delegatedCompletion" | "notification">,
): (typeof LANES)[number] {
  if (message.delegatedCompletion !== undefined) return "completion";
  return message.notification === undefined ? "message" : "notification";
}

/** A delegated completion or wake notification: delivered in request order, never moved by hand. */
export function isAutomaticCompletionRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  run: OrchestrationV2Run,
): boolean {
  return projection.messages.some(
    (message) => message.id === run.userMessageId && queueLane(message) !== "message",
  );
}

export function queuedRunsInDeliveryOrder(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
): ReadonlyArray<OrchestrationV2Run> {
  const laneByMessageId = new Map(
    projection.messages.map((message) => [message.id, queueLane(message)]),
  );
  const queued = projection.runs
    .filter((run) => run.status === "queued")
    .toSorted(
      (left, right) =>
        (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal) ||
        left.ordinal - right.ordinal,
    );
  const lanes = LANES.map((lane) => ({
    runs: queued.filter((run) => (laneByMessageId.get(run.userMessageId) ?? "message") === lane),
    index: 0,
  }));
  // Each lane keeps its queue order and the lanes interleave by request time, so no kind can
  // hold another back while more of it keeps arriving.
  const ordered: Array<OrchestrationV2Run> = [];
  for (;;) {
    let next:
      | { readonly lane: (typeof lanes)[number]; readonly run: OrchestrationV2Run }
      | undefined;
    for (const lane of lanes) {
      const run = lane.runs[lane.index];
      if (
        run !== undefined &&
        (next === undefined ||
          DateTime.toEpochMillis(run.requestedAt) < DateTime.toEpochMillis(next.run.requestedAt))
      ) {
        next = { lane, run };
      }
    }
    if (next === undefined) return ordered;
    ordered.push(next.run);
    next.lane.index += 1;
  }
}

type WithoutEventId<Event> = Event extends OrchestrationV2DomainEvent ? Omit<Event, "id"> : never;
type QueueCancellationEvent = WithoutEventId<
  Extract<
    OrchestrationV2DomainEvent,
    { type: "run.updated" | "run-attempt.updated" | "node.updated" }
  >
>;

export function queuedRunCancellationEvents(
  projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">,
  run: OrchestrationV2Run,
  now: DateTime.Utc,
): ReadonlyArray<QueueCancellationEvent> {
  const rootNode = projection.nodes.find((node) => node.id === run.rootNodeId);
  const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
  const events: Array<QueueCancellationEvent> = [
    {
      type: "run.updated",
      threadId: run.threadId,
      runId: run.id,
      ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...run, status: "cancelled", queuePosition: null, completedAt: now },
    },
  ];
  if (attempt !== undefined && rootNode !== undefined) {
    events.push({
      type: "run-attempt.updated",
      threadId: run.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...attempt, status: "cancelled", completedAt: now },
    });
  }
  if (rootNode !== undefined) {
    events.push({
      type: "node.updated",
      threadId: run.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...rootNode, status: "cancelled", completedAt: now },
    });
  }
  return events;
}
