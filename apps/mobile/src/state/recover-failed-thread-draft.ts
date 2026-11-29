import type { QueuedThreadMessage } from "./thread-outbox-model";
import { scopedThreadKey } from "../lib/scopedEntities";
import { restoredNewTaskDraftKey } from "./new-task-draft-key";
import { endComposerDraftEditorSession, transferComposerDraftContent } from "./use-composer-drafts";

const runningBySourceKey = new Map<string, Promise<boolean>>();

export function failedThreadDraftSourceKey(message: QueuedThreadMessage): string {
  return scopedThreadKey(message.environmentId, message.threadId);
}

/**
 * Moves edits made on a failed new task's screen into its restored new-task draft and hands the
 * screen's later input over to it (see `transferComposerDraftContent`). Resolves false when a
 * recovery of the same draft was already running, which owns navigation, or when the restored
 * draft was discarded meanwhile, leaving the screen's edits where they were.
 */
export async function recoverFailedThreadDraft(message: QueuedThreadMessage): Promise<boolean> {
  const sourceKey = failedThreadDraftSourceKey(message);
  const running = runningBySourceKey.get(sourceKey);
  if (running) {
    return running.then(
      () => false,
      () => false,
    );
  }
  const recovery = transferComposerDraftContent(
    sourceKey,
    restoredNewTaskDraftKey(message.messageId),
  ).finally(() => runningBySourceKey.delete(sourceKey));
  runningBySourceKey.set(sourceKey, recovery);
  return recovery;
}

/** The failed screen is no longer in use, so it stops mirroring the restored draft. */
export function releaseFailedThreadDraftEditor(message: QueuedThreadMessage): void {
  endComposerDraftEditorSession(failedThreadDraftSourceKey(message));
}
