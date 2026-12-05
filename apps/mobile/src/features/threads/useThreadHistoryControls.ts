import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ThreadHistoryMeta } from "@t3tools/client-runtime/state/thread-history-merge";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import { useGT, useMessages } from "gt-react-native";
import { useInsertionEffect, useMemo, useRef } from "react";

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
  const { isCaptain } = input;
  const environmentId = input.threadRef?.environmentId ?? null;
  const threadId = input.threadRef?.threadId ?? null;
  const history = input.history;
  const gaps = isCaptain ? EMPTY_GAPS : (history.gaps ?? EMPTY_GAPS);
  const oldestExpandedEnvironmentId = input.oldestExpanded?.ref.environmentId ?? null;
  const oldestExpandedThreadId = input.oldestExpanded?.ref.threadId ?? null;
  const earlierHistory = input.oldestExpanded?.history ?? null;
  const { failed, unexpandedCount, loading: earlierLoading } = input.earlier;
  // History ordinals restart in each earlier Duet conversation.
  const localHistoryAvailable = history.hasMoreHistory || history.error !== null || gaps.length > 0;
  const expandedHistoryAvailable =
    earlierHistory !== null &&
    (earlierHistory.hasMoreHistory || earlierHistory.error !== null) &&
    oldestExpandedEnvironmentId !== null &&
    oldestExpandedThreadId !== null;
  const historySource = localHistoryAvailable
    ? "thread"
    : expandedHistoryAvailable
      ? "expanded"
      : failed || unexpandedCount > 0 || earlierLoading
        ? "conversation"
        : null;
  const actionKey = JSON.stringify([
    environmentId,
    threadId,
    isCaptain,
    historySource,
    ...(historySource === "expanded" ? [oldestExpandedEnvironmentId, oldestExpandedThreadId] : []),
  ]);
  const committedActionKey = useRef<string | null>(null);
  // Native presses can outlive the controls that scheduled them. Drop old row arguments on a
  // switch instead of sending them to either the old thread or the new one.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates the active target before child layout effects and drops it on unmount
  useInsertionEffect(() => {
    committedActionKey.current = actionKey;
    return () => {
      committedActionKey.current = null;
    };
  }, [actionKey]);
  const loadEarlierHistory = useStableCallback(
    (key: string, args: Parameters<LoadEarlierHistory>[0]) =>
      key === committedActionKey.current ? input.loadEarlierHistory(args) : Promise.resolve(),
  );
  const earlierConversationAction = useStableCallback((key: string) => {
    if (key === committedActionKey.current) input.earlierConversationAction();
  });
  return useMemo(() => {
    if (environmentId === null || threadId === null) {
      return undefined;
    }
    if (historySource === "thread") {
      return {
        hasMoreHistory: history.hasMoreHistory,
        loading: history.loading,
        error: history.error === null ? null : threadErrorText(history.error, m),
        gaps,
        onLoadGap: (gapSeamItemId: string) =>
          loadEarlierHistory(actionKey, {
            environmentId,
            input: { threadId, gapSeamItemId },
          }),
        onLoadEarlier: () => {
          void loadEarlierHistory(actionKey, {
            environmentId,
            input: { threadId },
          });
        },
        onLoadThrough: (throughEntryId: string) => {
          void loadEarlierHistory(actionKey, {
            environmentId,
            input: {
              threadId,
              throughEntryId,
              ...(isCaptain ? {} : { detach: true }),
            },
          });
        },
      };
    }
    if (
      historySource === "expanded" &&
      earlierHistory !== null &&
      oldestExpandedEnvironmentId !== null &&
      oldestExpandedThreadId !== null
    ) {
      return {
        hasMoreHistory: earlierHistory.hasMoreHistory,
        loading: earlierHistory.loading,
        error: earlierHistory.error === null ? null : threadErrorText(earlierHistory.error, m),
        onLoadEarlier: () => {
          void loadEarlierHistory(actionKey, {
            environmentId: oldestExpandedEnvironmentId,
            input: { threadId: oldestExpandedThreadId },
          });
        },
        onLoadThrough: (throughEntryId: string) => {
          void loadEarlierHistory(actionKey, {
            environmentId: oldestExpandedEnvironmentId,
            input: { threadId: oldestExpandedThreadId, throughEntryId },
          });
        },
      };
    }
    if (historySource === "conversation") {
      const onLoadEarlier = () => earlierConversationAction(actionKey);
      return {
        hasMoreHistory: true,
        loading: earlierLoading,
        error: failed ? gt`Could not load earlier conversation.` : null,
        label: failed ? gt`Retry` : gt`Show earlier conversation`,
        loadingLabel: gt`Loading earlier conversation…`,
        onLoadEarlier,
        onLoadThrough: onLoadEarlier,
      };
    }
    return undefined;
  }, [
    environmentId,
    threadId,
    history,
    gaps,
    isCaptain,
    historySource,
    actionKey,
    earlierHistory,
    oldestExpandedEnvironmentId,
    oldestExpandedThreadId,
    failed,
    earlierLoading,
    loadEarlierHistory,
    earlierConversationAction,
    m,
    gt,
  ]);
}
