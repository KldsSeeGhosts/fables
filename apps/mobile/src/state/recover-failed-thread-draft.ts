import type { QueuedThreadMessage } from "./thread-outbox-model";
import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "./atom-registry";
import { restoredNewTaskDraftKey } from "./new-task-draft-key";
import { composerDraftsAtom, transferComposerDraftContent } from "./use-composer-drafts";

interface Recovery {
  readonly targetKey: string;
  running: Promise<void> | null;
  rerun: boolean;
  forwarding: (() => void) | null;
}

const recoveriesBySourceKey = new Map<string, Recovery>();

function runTransfer(sourceKey: string, recovery: Recovery): Promise<void> {
  if (recovery.running) {
    recovery.rerun = true;
    return recovery.running;
  }
  const running = (async () => {
    try {
      do {
        recovery.rerun = false;
        await transferComposerDraftContent(sourceKey, recovery.targetKey);
      } while (recovery.rerun);
    } finally {
      recovery.running = null;
    }
  })();
  recovery.running = running;
  return running;
}

/**
 * A keyboard commit or paste can reach the failed task's hidden composer after its content moved.
 * Keep moving such input into the restored draft, where the user now sees it, until that draft is
 * sent or discarded.
 */
function forwardLateInput(sourceKey: string, recovery: Recovery): void {
  if (recovery.forwarding) return;
  recovery.forwarding = appAtomRegistry.subscribe(
    composerDraftsAtom,
    (drafts) => {
      if (drafts[recovery.targetKey] === undefined) {
        recovery.forwarding?.();
        recovery.forwarding = null;
        if (recoveriesBySourceKey.get(sourceKey) === recovery && !recovery.running) {
          recoveriesBySourceKey.delete(sourceKey);
        }
        return;
      }
      const source = drafts[sourceKey];
      if (source === undefined || (source.text.length === 0 && source.attachments.length === 0)) {
        return;
      }
      void runTransfer(sourceKey, recovery).catch((error: unknown) => {
        // The input stays in the source draft and on disk; the next change retries the move.
        console.warn("[composer-drafts] could not move late input into the restored draft", error);
      });
    },
    { immediate: true },
  );
}

/**
 * Moves edits made on a failed new task's screen into its restored new-task draft. Resolves
 * false when another recovery of the same draft was already running; that one owns navigation.
 */
export async function recoverFailedThreadDraft(message: QueuedThreadMessage): Promise<boolean> {
  const sourceKey = scopedThreadKey(message.environmentId, message.threadId);
  const targetKey = restoredNewTaskDraftKey(message.messageId);
  let recovery = recoveriesBySourceKey.get(sourceKey);
  if (recovery?.running) {
    return recovery.running.then(
      () => false,
      () => false,
    );
  }
  if (recovery === undefined || recovery.targetKey !== targetKey) {
    recovery?.forwarding?.();
    recovery = { targetKey, running: null, rerun: false, forwarding: null };
    recoveriesBySourceKey.set(sourceKey, recovery);
  }
  await runTransfer(sourceKey, recovery);
  forwardLateInput(sourceKey, recovery);
  return true;
}
