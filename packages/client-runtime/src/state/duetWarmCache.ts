import { isCaptainThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";

export interface DuetWarmCacheOptions {
  readonly mount: (ref: ScopedThreadRef) => () => void;
  readonly maxEntries?: number;
  readonly idleTtlMs?: number;
  readonly shouldWarm?: (ref: ScopedThreadRef) => boolean;
}

export interface DuetThreadWarmCache {
  readonly size: number;
  readonly touch: (ref: ScopedThreadRef) => boolean;
  readonly evict: (ref: ScopedThreadRef) => boolean;
  readonly evictEnvironment: (environmentId: EnvironmentId) => void;
  readonly clear: () => void;
}

const threadKey = ({ environmentId, threadId }: ScopedThreadRef) =>
  JSON.stringify([environmentId, threadId]);

export function createDuetWarmCache(options: DuetWarmCacheOptions): DuetThreadWarmCache {
  const entryLimit = options.maxEntries ?? 6;
  const idleTime = options.idleTtlMs ?? 45_000;
  const maxEntries = Number.isFinite(entryLimit) ? Math.max(0, Math.floor(entryLimit)) : 6;
  const idleTtlMs = Number.isFinite(idleTime)
    ? Math.max(0, Math.min(idleTime, 2 ** 31 - 1))
    : 45_000;
  const shouldWarm =
    options.shouldWarm ?? ((ref: ScopedThreadRef) => isCaptainThreadId(ref.threadId));
  type Entry = {
    readonly key: string;
    readonly ref: ScopedThreadRef;
    readonly unmount: () => void;
    timer: ReturnType<typeof setTimeout> | null;
  };
  const entries = new Map<string, Entry>();

  const release = (key: string) => {
    const entry = entries.get(key);
    if (entry === undefined) return false;
    entries.delete(key);
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.unmount();
    return true;
  };
  const resetIdleTimer = (entry: Entry) => {
    if (entry.timer !== null) clearTimeout(entry.timer);
    // oxlint-disable-next-line effecttsgo/global-timers -- Framework-agnostic cache lifetime, outside an Effect runtime.
    entry.timer = setTimeout(() => release(entry.key), idleTtlMs);
  };

  return {
    get size() {
      return entries.size;
    },
    touch: (ref) => {
      if (maxEntries === 0 || !shouldWarm(ref)) return false;
      const key = threadKey(ref);
      let entry = entries.get(key);
      if (entry !== undefined) {
        entries.delete(key);
        entries.set(key, entry);
      } else {
        const stableRef = { environmentId: ref.environmentId, threadId: ref.threadId };
        entry = {
          key,
          ref: stableRef,
          unmount: options.mount(stableRef),
          timer: null,
        };
        entries.set(key, entry);
      }
      resetIdleTimer(entry);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        release(oldest);
      }
      return true;
    },
    evict: (ref) => release(threadKey(ref)),
    evictEnvironment: (environmentId) => {
      for (const entry of Array.from(entries.values())) {
        if (entry.ref.environmentId === environmentId) release(entry.key);
      }
    },
    clear: () => {
      for (const key of Array.from(entries.keys())) release(key);
    },
  };
}
