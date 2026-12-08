import { useLocale, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import type { MessageId, RunId } from "@t3tools/contracts";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";

import {
  createThreadFeedCache,
  deriveThreadFeedPresentation,
  type ThreadFeedEntry,
  type ThreadFeedLatestRun,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import { appendPendingThreadMessages } from "./pending-thread-feed";

// Keep every cache key scalar or otherwise stable across layout-only ThreadFeed renders. Passing
// the whole props object here makes React Compiler invalidate this derivation on every parent render.
export function useThreadFeedPresentation(
  feed: ReadonlyArray<ThreadFeedEntry>,
  latestRun: ThreadFeedLatestRun | null,
  activeWorkStartedAt: string | null,
  runlessWorkActive: boolean,
  toolCallVisibility: ToolCallVisibility | undefined,
  queuedMessages: ReadonlyArray<QueuedThreadMessage>,
  expandedTurnIds: ReadonlySet<RunId>,
  expandedWorkGroups: Readonly<Record<string, boolean>>,
  revealedMessageId: MessageId | null,
  childNoun?: "subagent" | "solo",
) {
  const [feedCache] = useState(createThreadFeedCache);
  const messages = useMessages();
  const locale = useLocale();
  const expandedWorkGroupIds = useMemo(
    () =>
      new Set(
        Object.entries(expandedWorkGroups)
          .filter(([, expanded]) => expanded)
          .map(([groupId]) => groupId),
      ),
    [expandedWorkGroups],
  );
  const display = useMemo(
    () => ({
      toolCallVisibility: toolCallVisibility ?? "showAll",
      revealedMessageId,
      ...(childNoun !== undefined ? { childNoun } : {}),
    }),
    [toolCallVisibility, revealedMessageId, childNoun],
  );
  return useMemo(
    () =>
      appendPendingThreadMessages(
        deriveThreadFeedPresentation(
          feed,
          latestRun,
          expandedTurnIds,
          expandedWorkGroupIds,
          activeWorkStartedAt,
          runlessWorkActive,
          feedCache,
          display,
          messages,
          locale,
        ),
        feed,
        queuedMessages,
      ),
    [
      feed,
      latestRun,
      expandedTurnIds,
      expandedWorkGroupIds,
      activeWorkStartedAt,
      runlessWorkActive,
      feedCache,
      display,
      messages,
      locale,
      queuedMessages,
    ],
  );
}
