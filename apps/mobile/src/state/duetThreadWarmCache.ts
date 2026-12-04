import type { ScopedThreadRef } from "@t3tools/contracts";

export const DUET_WARM_CACHE_LIMIT = 3;
export const DUET_WARM_CACHE_TTL_MS = 30_000;

export interface DuetWarmCacheEntry {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly expiresAt: number;
}

export function duetWarmCacheKey(ref: ScopedThreadRef) {
  return `${ref.environmentId}:${ref.threadId}`;
}

export function updateDuetWarmCacheEntries(
  entries: ReadonlyArray<DuetWarmCacheEntry>,
  ref: ScopedThreadRef,
  nowMs: number,
): DuetWarmCacheEntry[] {
  const key = duetWarmCacheKey(ref);
  return [
    { key, ref, expiresAt: nowMs + DUET_WARM_CACHE_TTL_MS },
    ...entries.filter((entry) => entry.key !== key && entry.expiresAt > nowMs),
  ].slice(0, DUET_WARM_CACHE_LIMIT);
}

export function pruneDuetWarmCacheEntries(
  entries: ReadonlyArray<DuetWarmCacheEntry>,
  nowMs: number,
): DuetWarmCacheEntry[] {
  return entries.filter((entry) => entry.expiresAt > nowMs);
}
