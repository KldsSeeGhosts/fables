import {
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  TurnItemId,
} from "@t3tools/contracts";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import {
  v2MessageRow,
  v2Now,
  v2Projection,
} from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import { duetCompactionState, duetContextWindow, hasQueuedCompactCommand } from "./duetContext";

const environmentId = EnvironmentId.make("duet-environment");
const threadId = v2Projection.thread.id;
const runId = RunId.make("duet-run");

type Structure = EnvironmentThreadStructure;
type VisibleTurnItem = Structure["projection"]["visibleTurnItems"][number];

function structure(projection: Structure["projection"]): Structure {
  return { environmentId, projection };
}

/** A run in flight, so the thread is active and `runId` is its active run. */
function runningProjection(
  visibleTurnItems: ReadonlyArray<VisibleTurnItem>,
): Structure["projection"] {
  return {
    ...v2Projection,
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: v2Projection.thread.providerInstanceId,
        modelSelection: v2Projection.thread.modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("duet-run-message"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "running",
        requestedAt: v2Now,
        startedAt: v2Now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    visibleTurnItems,
  };
}

function compactionItem(options: {
  readonly status: "pending" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
  readonly ordinal: number;
  readonly beforeTokenCount?: number;
  readonly afterTokenCount?: number;
}): VisibleTurnItem {
  const itemId = TurnItemId.make(`compaction-${options.ordinal}`);
  return {
    position: options.ordinal,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: itemId,
    item: {
      id: itemId,
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: options.ordinal,
      status: options.status,
      title: null,
      startedAt: v2Now,
      completedAt: options.status === "completed" ? v2Now : null,
      updatedAt: v2Now,
      type: "compaction",
      driver: null,
      beforeTokenCount: options.beforeTokenCount,
      afterTokenCount: options.afterTokenCount,
    },
  };
}

function compactUserMessage(ordinal: number): VisibleTurnItem {
  const base = v2MessageRow("/compact", ordinal);
  return { ...base, item: { ...base.item, runId } };
}

function queuedCompact(): QueuedThreadMessage {
  return {
    environmentId,
    threadId,
    messageId: MessageId.make("queued-compact"),
    commandId: CommandId.make("queued-compact-command"),
    text: "/compact",
    attachments: [],
    createdAt: "2026-06-20T00:00:00.000Z",
  };
}

describe("duetContextWindow", () => {
  it("reports nothing without a structure", () => {
    expect(duetContextWindow(null)).toBeNull();
  });

  it("reports nothing while the provider has said nothing", () => {
    expect(duetContextWindow(structure(v2Projection))).toBeNull();
  });

  it("reads the newest completed compaction", () => {
    const snapshot = duetContextWindow(
      structure({
        ...v2Projection,
        visibleTurnItems: [
          v2MessageRow("Fix the failing test", 0),
          compactionItem({
            status: "completed",
            ordinal: 1,
            beforeTokenCount: 50_000,
            afterTokenCount: 12_000,
          }),
        ],
      }),
    );
    expect(snapshot).toMatchObject({
      usedTokens: 12_000,
      totalProcessedTokens: 50_000,
      maxTokens: null,
    });
  });

  it("reads the provider's live token usage", () => {
    const snapshot = duetContextWindow(
      structure({
        ...v2Projection,
        providerTurns: [
          {
            id: ProviderTurnId.make("turn-1"),
            providerThreadId: ProviderThreadId.make("provider-thread-1"),
            nodeId: NodeId.make("node-1"),
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1,
            status: "running",
            startedAt: v2Now,
            completedAt: null,
            tokenUsage: {
              usedTokens: 30_000,
              maxTokens: 200_000,
              updatedAt: "2026-06-20T00:00:00.000Z",
            },
          },
        ],
      }),
    );
    expect(snapshot).toMatchObject({
      usedTokens: 30_000,
      maxTokens: 200_000,
      usedPercentage: 15,
      remainingTokens: 170_000,
      remainingPercentage: 85,
    });
  });
});

describe("duetCompactionState", () => {
  it("is idle when nothing is queued and no run is active", () => {
    expect(
      duetCompactionState({
        structure: structure(v2Projection),
        queuedMessages: [],
        dispatchingMessageId: null,
      }),
    ).toEqual({ isCompacting: false, hasCompactableConversation: false });
  });

  it("compacts while a queued /compact is delivering now", () => {
    const message = queuedCompact();
    expect(
      duetCompactionState({
        structure: structure(v2Projection),
        queuedMessages: [message],
        dispatchingMessageId: message.messageId,
      }).isCompacting,
    ).toBe(true);
  });

  it("does not compact for a /compact queued behind the delivering message", () => {
    expect(
      duetCompactionState({
        structure: structure(v2Projection),
        queuedMessages: [queuedCompact()],
        dispatchingMessageId: null,
      }).isCompacting,
    ).toBe(false);
  });

  it("compacts while the active run answers its /compact", () => {
    expect(
      duetCompactionState({
        structure: structure(runningProjection([compactUserMessage(0)])),
        queuedMessages: [],
        dispatchingMessageId: null,
      }).isCompacting,
    ).toBe(true);
  });

  it("compacts while the active run's compaction item runs", () => {
    expect(
      duetCompactionState({
        structure: structure(
          runningProjection([compactionItem({ status: "running", ordinal: 1 })]),
        ),
        queuedMessages: [],
        dispatchingMessageId: null,
      }).isCompacting,
    ).toBe(true);
  });

  it("stops reporting compaction once the active run's compaction settles", () => {
    expect(
      duetCompactionState({
        structure: structure(
          runningProjection([
            compactUserMessage(0),
            compactionItem({ status: "completed", ordinal: 1 }),
          ]),
        ),
        queuedMessages: [],
        dispatchingMessageId: null,
      }).isCompacting,
    ).toBe(false);
  });

  it("finds something to summarize beyond bare /compact messages", () => {
    expect(
      duetCompactionState({
        structure: structure({
          ...v2Projection,
          visibleTurnItems: [v2MessageRow("Fix the failing test", 0)],
        }),
        queuedMessages: [],
        dispatchingMessageId: null,
      }).hasCompactableConversation,
    ).toBe(true);
  });

  it("counts bare /compact messages as nothing to summarize", () => {
    expect(
      duetCompactionState({
        structure: structure({
          ...v2Projection,
          visibleTurnItems: [v2MessageRow("/COMPACT ", 0)],
        }),
        queuedMessages: [],
        dispatchingMessageId: null,
      }).hasCompactableConversation,
    ).toBe(false);
  });
});

describe("hasQueuedCompactCommand", () => {
  it("holds a /compact waiting its turn, wherever it sits in the queue", () => {
    const compact = queuedCompact();
    const other: QueuedThreadMessage = { ...compact, messageId: MessageId.make("queued-other") };
    expect(hasQueuedCompactCommand([compact])).toBe(true);
    expect(hasQueuedCompactCommand([{ ...other, text: "Fix the failing test" }, compact])).toBe(
      true,
    );
    expect(hasQueuedCompactCommand([compact, { ...other, text: "Then ship it" }])).toBe(true);
  });

  it("holds a /compact only while the queue holds a bare one", () => {
    expect(hasQueuedCompactCommand([])).toBe(false);
    expect(
      hasQueuedCompactCommand([
        { ...queuedCompact(), messageId: MessageId.make("queued-typed"), text: "/compact now" },
      ]),
    ).toBe(false);
    expect(
      hasQueuedCompactCommand([
        { ...queuedCompact(), messageId: MessageId.make("queued-chat"), text: "Fix the test" },
      ]),
    ).toBe(false);
  });
});
