import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
  type ContextWindowSnapshot,
} from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { deriveThreadStructureRuntime } from "@t3tools/client-runtime/state/thread-execution";

import type { QueuedThreadMessage } from "../../state/thread-outbox-model";

/**
 * The Duet conversation's context window, derived the way the chat's details card reads it:
 * the newest compaction, the provider's live usage, or the provider thread's own report.
 */
export function duetContextWindow(
  structure: EnvironmentThreadStructure | null,
): ContextWindowSnapshot | null {
  if (structure === null) return null;
  const projection = structure.projection;
  const providerThread = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  const liveUsage = latestProviderTurnTokenUsage(
    projection.providerTurns,
    projection,
    providerThread,
  );
  return deriveLatestContextWindowSnapshot(projection.visibleTurnItems, liveUsage, providerThread);
}

export interface DuetCompactionState {
  /** A `/compact` is dispatching for this thread, or its compaction item is running. */
  readonly isCompacting: boolean;
  /** The conversation holds something a compaction could summarize. */
  readonly hasCompactableConversation: boolean;
}

const isBareCompactCommand = (text: string) => text.trim().toLowerCase() === "/compact";

/**
 * Whether the thread's queue already holds a bare `/compact`, wherever it sits. A thread sends
 * one message at a time, so a tap while one waits would only queue a duplicate of it.
 */
export function hasQueuedCompactCommand(
  queuedMessages: ReadonlyArray<QueuedThreadMessage>,
): boolean {
  return queuedMessages.some(
    (message) => isBareCompactCommand(message.text) && message.attachments.length === 0,
  );
}

/**
 * The compaction state the composer tracks for the thread it shows, read here for the Duet's
 * own conversation so the brief's Compact action can reflect it from anywhere.
 */
export function duetCompactionState(input: {
  readonly structure: EnvironmentThreadStructure | null;
  /** The thread's outbox queue, creation messages already filtered out. */
  readonly queuedMessages: ReadonlyArray<QueuedThreadMessage>;
  /** The queued message being delivered now, if any; a thread sends one at a time. */
  readonly dispatchingMessageId: QueuedThreadMessage["messageId"] | null;
}): DuetCompactionState {
  const { structure, queuedMessages, dispatchingMessageId } = input;
  const projection = structure?.projection ?? null;
  const visibleTurnItems = projection?.visibleTurnItems ?? [];
  const runtime = projection === null ? null : deriveThreadStructureRuntime(projection);
  const activeRunId =
    runtime !== null && threadRuntimeIsActive(runtime) ? runtime.activeRunId : null;
  const queuedCompact = queuedMessages.some(
    (message) =>
      message.messageId === dispatchingMessageId &&
      isBareCompactCommand(message.text) &&
      message.attachments.length === 0,
  );
  let compactCommandIsActive = queuedCompact;
  if (!compactCommandIsActive && activeRunId !== null) {
    const compactMessage = visibleTurnItems.findLast(
      ({ item }) =>
        item.runId === activeRunId &&
        item.type === "user_message" &&
        isBareCompactCommand(item.text) &&
        item.attachments.length === 0,
    );
    if (compactMessage !== undefined) {
      compactCommandIsActive = !visibleTurnItems.some(
        ({ item }) =>
          item.runId === activeRunId &&
          item.type === "compaction" &&
          (item.status === "completed" ||
            item.status === "failed" ||
            item.status === "interrupted" ||
            item.status === "cancelled"),
      );
    }
  }
  const compactionRunning =
    activeRunId !== null &&
    visibleTurnItems.some(
      ({ item }) =>
        item.runId === activeRunId && item.type === "compaction" && item.status === "running",
    );
  const hasCompactableConversation = visibleTurnItems.some(
    ({ item }) =>
      item.type === "user_message" &&
      (item.attachments.length > 0 || !isBareCompactCommand(item.text)),
  );
  return {
    isCompacting: compactCommandIsActive || compactionRunning,
    hasCompactableConversation,
  };
}
