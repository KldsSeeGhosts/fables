import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ThreadHistoryMeta } from "@t3tools/client-runtime/state/thread-history-merge";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import { useGT, useMessages } from "gt-react-native";
import { useMemo } from "react";

import { useStableCallback } from "../../lib/useStableCallback";
import type { ThreadFeedHistoryControls } from "./ThreadFeedPlaceholder";

const EMPTY_GAPS: NonNullable<ThreadHistoryMeta["gaps"]> = [];

type LoadEarlierHistory = (args: {
  readonly environmentId: EnvironmentId;
  readonly input: {
    readonly threadId: ThreadId;
    readonly gapSeamItemId?: string;
    readonly throughEntryId?: string;
    readonly detach?: boolean;
  };
}) => Promise<unknown>;

/**
 * The load-earlier controls above a thread feed. The object identity stays stable while the
 * history flags, error, gaps, and thread ref are unchanged: actions route through stable
 * callbacks, so a control rendered during list settling never invalidates the feed's header.
 */
export function useThreadHistoryControls(input: {
  readonly threadRef: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null;
  readonly isCaptain: boolean;
  readonly history: ThreadHistoryMeta;
  readonly oldestExpanded: {
    readonly ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
    readonly history: ThreadHistoryMeta | null;
  } | null;
  readonly earlier: {
    readonly failed: boolean;
    readonly unexpandedCount: number;
    readonly loading: boolean;
  };
  readonly loadEarlierHistory: LoadEarlierHistory;
  readonly earlierConversationAction: () => void;
}): ThreadFeedHistoryControls | undefined {
  const gt = useGT();
  const m = useMessages();
  const loadEarlierHistory = useStableCallback(input.loadEarlierHistory);
  const earlierConversationAction = useStableCallback(input.earlierConversationAction);
  const environmentId = input.threadRef?.environmentId ?? null;
  const threadId = input.threadRef?.threadId ?? null;
  const history = input.history;
  const gaps = input.isCaptain ? EMPTY_GAPS : (history.gaps ?? EMPTY_GAPS);
  const oldestExpandedEnvironmentId = input.oldestExpanded?.ref.environmentId ?? null;
  const oldestExpandedThreadId = input.oldestExpanded?.ref.threadId ?? null;
  const earlierHistory = input.oldestExpanded?.history ?? null;
  const { failed, unexpandedCount, loading: earlierLoading } = input.earlier;
  return useMemo(() => {
    if (environmentId === null || threadId === null) {
      return undefined;
    }
    // History ordinals restart in each earlier Duet conversation.
    if (history.hasMoreHistory || history.error !== null || gaps.length > 0) {
      return {
        hasMoreHistory: history.hasMoreHistory,
        loading: history.loading,
        error: history.error === null ? null : threadErrorText(history.error, m),
        gaps,
        onLoadGap: (gapSeamItemId: string) =>
          loadEarlierHistory({
            environmentId,
            input: { threadId, gapSeamItemId },
          }),
        onLoadEarlier: () => {
          void loadEarlierHistory({
            environmentId,
            input: { threadId },
          });
        },
        onLoadThrough: (throughEntryId: string) => {
          void loadEarlierHistory({
            environmentId,
            input: {
              threadId,
              throughEntryId,
              ...(input.isCaptain ? {} : { detach: true }),
            },
          });
        },
      };
    }
    if (
      earlierHistory !== null &&
      (earlierHistory.hasMoreHistory || earlierHistory.error !== null) &&
      oldestExpandedEnvironmentId !== null &&
      oldestExpandedThreadId !== null
    ) {
      return {
        hasMoreHistory: earlierHistory.hasMoreHistory,
        loading: earlierHistory.loading,
        error: earlierHistory.error === null ? null : threadErrorText(earlierHistory.error, m),
        onLoadEarlier: () => {
          void loadEarlierHistory({
            environmentId: oldestExpandedEnvironmentId,
            input: { threadId: oldestExpandedThreadId },
          });
        },
        onLoadThrough: (throughEntryId: string) => {
          void loadEarlierHistory({
            environmentId: oldestExpandedEnvironmentId,
            input: { threadId: oldestExpandedThreadId, throughEntryId },
          });
        },
      };
    }
    if (failed || unexpandedCount > 0 || earlierLoading) {
      return {
        hasMoreHistory: true,
        loading: earlierLoading,
        error: failed ? gt`Could not load earlier conversation.` : null,
        label: failed ? gt`Retry` : gt`Show earlier conversation`,
        loadingLabel: gt`Loading earlier conversation…`,
        onLoadEarlier: earlierConversationAction,
        onLoadThrough: earlierConversationAction,
      };
    }
    return undefined;
  }, [
    environmentId,
    threadId,
    history,
    gaps,
    input.isCaptain,
    earlierHistory,
    oldestExpandedEnvironmentId,
    oldestExpandedThreadId,
    failed,
    unexpandedCount,
    earlierLoading,
    loadEarlierHistory,
    earlierConversationAction,
    m,
    gt,
  ]);
}
