import { RegistryContext } from "@effect/atom-react";
import {
  createDuetWarmCache,
  type DuetThreadWarmCache,
} from "@t3tools/client-runtime/state/duet-warm-cache";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { AsyncResult, type AtomRegistry } from "effect/reactivity";
import { useContext, useEffect, useEffectEvent } from "react";
import { AppState } from "react-native";

import { connectedEnvironmentIdsAtom } from "./presentation";
import { environmentThreads } from "./threads";

export const DUET_WARM_CACHE_MAX_ENTRIES = 6;
export const DUET_WARM_CACHE_IDLE_TTL_MS = 45_000;

type Registry = AtomRegistry.AtomRegistry;

const caches = new WeakMap<Registry, DuetThreadWarmCache>();

function threadState(registry: Registry, ref: ScopedThreadRef) {
  return AsyncResult.getOrElse(
    registry.get(environmentThreads.stateAtom(ref.environmentId, ref.threadId)),
    () => EMPTY_ENVIRONMENT_THREAD_STATE,
  );
}

function cacheFor(registry: Registry): DuetThreadWarmCache {
  const existing = caches.get(registry);
  if (existing !== undefined) return existing;

  let cache: DuetThreadWarmCache;
  cache = createDuetWarmCache({
    maxEntries: DUET_WARM_CACHE_MAX_ENTRIES,
    idleTtlMs: DUET_WARM_CACHE_IDLE_TTL_MS,
    mount: (ref) => {
      const atom = environmentThreads.stateAtom(ref.environmentId, ref.threadId);
      const release = registry.mount(atom);
      const unsubscribe = registry.subscribe(atom, (result) => {
        const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
        if (state.status === "deleted") cache.evict(ref);
      });
      return () => {
        unsubscribe();
        release();
      };
    },
  });
  caches.set(registry, cache);
  return cache;
}

/**
 * Holds a Duet's detail stream before and after its screen is open. Derived detail atoms stay
 * lazy on purpose: React reads them synchronously from this mounted state atom on the opening
 * render, while keeping them warm here would recompute timelines for every background stream tick.
 */
export function warmDuetThread(registry: Registry, ref: ScopedThreadRef): boolean {
  const cache = cacheFor(registry);
  if (!cache.touch(ref)) return false;
  // An already-deleted thread cannot emit the deletion that would evict it later.
  if (threadState(registry, ref).status === "deleted") cache.evict(ref);
  return true;
}

export function evictDuetThread(registry: Registry, ref: ScopedThreadRef): boolean {
  return caches.get(registry)?.evict(ref) ?? false;
}

/** Test reset for an isolated registry; production lifecycle uses evictions instead. */
export function resetDuetWarmCache(registry: Registry): void {
  caches.get(registry)?.clear();
}

/** App-lifetime cache cleanup: backgrounding and lost environment connections stop warm streams. */
export function installDuetWarmCacheLifecycle(registry: Registry): () => void {
  const cache = cacheFor(registry);
  const appState = AppState.addEventListener("change", (nextState) => {
    if (nextState !== "active") cache.clear();
  });

  let connected = new Set(registry.get(connectedEnvironmentIdsAtom));
  const unsubscribe = registry.subscribe(
    connectedEnvironmentIdsAtom,
    (environmentIds) => {
      const next = new Set(environmentIds);
      for (const environmentId of connected) {
        if (!next.has(environmentId)) cache.evictEnvironment(environmentId);
      }
      connected = next;
    },
    { immediate: true },
  );

  return () => {
    appState.remove();
    unsubscribe();
  };
}

/**
 * Warms the open Duet route without owning the cache away again on blur or unmount. Ending the
 * route touches the entry first, so its 45 second idle lifetime starts when the user leaves.
 */
export function useDuetThreadWarmCache(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
  options?: {
    readonly active?: boolean;
    readonly connected?: boolean;
  },
) {
  const registry = useContext(RegistryContext);
  const active = options?.active ?? true;
  const connected = options?.connected ?? true;
  const refreshOnRouteEnd = useEffectEvent((ref: ScopedThreadRef) => {
    // A disconnect lifecycle eviction must win. A blur or unmount refreshes the idle timer.
    if (connected) warmDuetThread(registry, ref);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retains the route's Duet stream after navigation instead of clearing it on unmount
  useEffect(() => {
    if (!active || !connected || environmentId === null || threadId === null) return;
    const ref = { environmentId, threadId };
    warmDuetThread(registry, ref);
    return () => refreshOnRouteEnd(ref);
  }, [registry, environmentId, threadId, active, connected]);
}
