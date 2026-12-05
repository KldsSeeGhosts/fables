import type { ThreadId } from "@t3tools/contracts";

const DUET_WARM_CACHE_LIMIT = 3;
export const DUET_WARM_CACHE_TTL_MS = 30_000;

export function createDuetThreadWarmCache(hold: (threadId: ThreadId) => () => void) {
  const entries = new Map<
    ThreadId,
    { readonly release: () => void; readonly timer: ReturnType<typeof setTimeout> }
  >();

  function remove(threadId: ThreadId) {
    const entry = entries.get(threadId);
    if (entry === undefined) return;
    entries.delete(threadId);
    clearTimeout(entry.timer);
    entry.release();
  }

  return {
    visit(threadId: ThreadId) {
      const previous = entries.get(threadId);
      if (previous !== undefined) {
        clearTimeout(previous.timer);
        entries.delete(threadId);
      } else if (entries.size === DUET_WARM_CACHE_LIMIT) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) remove(oldest);
      }
      entries.set(threadId, {
        release: previous?.release ?? hold(threadId),
        timer: setTimeout(() => remove(threadId), DUET_WARM_CACHE_TTL_MS),
      });
    },
    clear() {
      for (const threadId of entries.keys()) remove(threadId);
    },
  };
}
