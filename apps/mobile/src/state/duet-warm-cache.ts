import { RegistryContext } from "@effect/atom-react";
import {
  createDuetWarmCache,
  type DuetThreadWarmCache,
} from "@t3tools/client-runtime/state/duet-warm-cache";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import {
  isCaptainThreadId,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { useContext, useEffect } from "react";
import { AppState } from "react-native";

import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentThreads } from "./threads";

export const DUET_WARM_CACHE_MAX_ENTRIES = 6;
export const DUET_WARM_CACHE_IDLE_TTL_MS = 45_000;

type Registry = AtomRegistry.AtomRegistry;

const caches = new WeakMap<Registry, DuetThreadWarmCache>();

const activeDuetThreads = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const host = get(environmentPresentations.presentationAtom(environmentId));
    if (
      host?.entry.enabled !== true ||
      host.connection.phase !== "connected" ||
      host.serverConfig?.environment.capabilities.captains !== true
    ) {
      return null;
    }
    const snapshot = AsyncResult.getOrElse(
      get(serverEnvironment.captainsLive({ environmentId, input: {} })),
      () => null,
    );
    return snapshot === null
      ? null
      : new Set(
          snapshot.captains
            .filter(({ archivedAt }) => archivedAt === null)
            .map(({ primaryThreadId }) => primaryThreadId),
        );
  }).pipe(Atom.setIdleTTL(0)),
);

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
      const release = registry.subscribe(atom, (result) => {
        const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
        if (state.status === "deleted") cache.evict(ref);
      });
      try {
        const unsubscribe = registry.subscribe(activeDuetThreads(ref.environmentId), (threads) => {
          if (!threads?.has(ref.threadId)) cache.evict(ref);
        });
        return () => {
          unsubscribe();
          release();
        };
      } catch (error) {
        release();
        throw error;
      }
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
  if (AppState.currentState !== "active" || !isCaptainThreadId(ref.threadId)) return false;
  try {
    if (!registry.get(activeDuetThreads(ref.environmentId))?.has(ref.threadId)) return false;
    const cache = cacheFor(registry);
    if (!cache.touch(ref)) return false;
    if (threadState(registry, ref).status !== "deleted") return true;
  } catch {
    // A stale press handler can outlive its registry on Fast Refresh.
  }
  evictDuetThread(registry, ref);
  return false;
}

export function evictDuetThread(registry: Registry, ref: ScopedThreadRef): boolean {
  return caches.get(registry)?.evict(ref) ?? false;
}

/** Test reset for an isolated registry; production lifecycle uses evictions instead. */
export function resetDuetWarmCache(registry: Registry): void {
  caches.get(registry)?.clear();
}

export function installDuetWarmCacheLifecycle(registry: Registry): () => void {
  const cache = cacheFor(registry);
  const appState = AppState.addEventListener("change", (nextState) => {
    if (nextState !== "active") cache.clear();
  });

  return () => {
    appState.remove();
    cache.clear();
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retains the route's Duet stream after navigation instead of clearing it on unmount
  useEffect(() => {
    if (!active || !connected || environmentId === null || threadId === null) return;
    const ref = { environmentId, threadId };
    warmDuetThread(registry, ref);
    return () => {
      warmDuetThread(registry, ref);
    };
  }, [registry, environmentId, threadId, active, connected]);
}
