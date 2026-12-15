import type { CaptainInboxItem } from "@t3tools/client-runtime/state/captains";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { useFocusSolo } from "../../state/soloInbox";

export function useReviewSolo(
  item: CaptainInboxItem & { sourceThreadId?: ThreadId | null },
  primaryThreadId: ThreadId | undefined,
  open: (thread: ScopedThreadRef, request: string | null) => void,
) {
  const parent = {
    environmentId: item.environmentId,
    threadId: item.sourceThreadId ?? primaryThreadId ?? item.threadRef.threadId,
  };
  const focus = useFocusSolo(parent);
  const linked = useLinkedThreadOpener(
    parent,
    item.environmentId !== item.threadRef.environmentId && (item.sourceThreadId || primaryThreadId)
      ? { ...item.threadRef, label: item.title }
      : undefined,
    item.title,
    item.decisionTarget
      ? { decisionTarget: item.decisionTarget, requestId: item.decisionTarget.requestId }
      : undefined,
  );
  return () => {
    if (item.sourceThreadId && item.decisionTarget) {
      focus({ target: item.decisionTarget });
      open(parent, null);
    } else if (linked?.mode === "linked") linked.open("main");
    else open(item.threadRef, item.requestId);
  };
}
