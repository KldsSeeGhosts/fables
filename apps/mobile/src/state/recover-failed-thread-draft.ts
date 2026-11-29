import type { QueuedThreadMessage } from "./thread-outbox-model";
import { scopedThreadKey } from "../lib/scopedEntities";
import { abortComposerDraftOperations } from "./composerDraftOperations";
import { restoredNewTaskDraftKey } from "./new-task-draft-key";
import { transferComposerDraftContent } from "./use-composer-drafts";

const recoveriesBySourceKey = new Map<string, Promise<void>>();

/**
 * Moves edits made on a failed new task's screen into its restored new-task draft. Resolves
 * false when another recovery of the same draft was already running; that one owns navigation.
 */
export function recoverFailedThreadDraft(message: QueuedThreadMessage): Promise<boolean> {
  const sourceKey = scopedThreadKey(message.environmentId, message.threadId);
  const running = recoveriesBySourceKey.get(sourceKey);
  if (running) {
    return running.then(
      () => false,
      () => false,
    );
  }
  const recovery = (async () => {
    try {
      await transferComposerDraftContent(sourceKey, restoredNewTaskDraftKey(message.messageId));
      // A paste still preparing would otherwise land in the draft the user is leaving.
      abortComposerDraftOperations(sourceKey);
    } finally {
      recoveriesBySourceKey.delete(sourceKey);
    }
  })();
  recoveriesBySourceKey.set(sourceKey, recovery);
  return recovery.then(() => true);
}
