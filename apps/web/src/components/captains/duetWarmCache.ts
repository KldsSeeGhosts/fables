import {
  enabledEnvironmentIds,
  type EnvironmentCatalogState,
} from "@t3tools/client-runtime/state/connections";
import {
  createDuetWarmCache,
  type DuetThreadWarmCache,
} from "@t3tools/client-runtime/state/duet-warm-cache";
import {
  isCaptainThreadId,
  type CaptainSnapshot,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { useEffect, useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { useStableCallback } from "../../hooks/useStableCallback";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails, environmentThreadStateAtom } from "../../state/threads";

type CaptainsLiveAtom = Atom.Atom<AsyncResult.AsyncResult<CaptainSnapshot | null, unknown>>;

export interface WebDuetWarmCacheOptions {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly captainsLive: (environmentId: EnvironmentId) => CaptainsLiveAtom;
  readonly mount: (ref: ScopedThreadRef) => () => void;
  readonly maxEntries?: number;
  readonly idleTtlMs?: number;
}

export interface WebDuetWarmCache extends DuetThreadWarmCache {
  readonly dispose: () => void;
}

function subscribeAtomChangesWithRegistry<A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A>,
  listener: (value: A) => void,
): () => void {
  let current = true;
  return registry.subscribe(
    atom,
    (value) => {
      if (current) {
        current = false;
        return;
      }
      listener(value);
    },
    { immediate: true },
  );
}

const captainOwnsThread = (snapshot: CaptainSnapshot | null, ref: ScopedThreadRef) =>
  snapshot?.captains.some(
    (captain) =>
      captain.primaryThreadId === ref.threadId || captain.earlierThreadIds.includes(ref.threadId),
  ) === true;

export function createWebDuetWarmCache(options: WebDuetWarmCacheOptions): WebDuetWarmCache {
  const { registry } = options;
  const readCatalog = () => registry.get(options.catalogValueAtom);
  const environmentIsWarmable = (environmentId: EnvironmentId) => {
    const catalog = readCatalog();
    if (!catalog.isReady) return false;
    const entry = catalog.entries.get(environmentId);
    return entry?.enabled === true && entry.unsupportedReason === undefined;
  };

  let cache: DuetThreadWarmCache;
  cache = createDuetWarmCache({
    maxEntries: options.maxEntries ?? 4,
    idleTtlMs: options.idleTtlMs ?? 45_000,
    shouldWarm: (ref) =>
      isCaptainThreadId(ref.threadId) && environmentIsWarmable(ref.environmentId),
    mount: (ref) => {
      const releaseAtoms = options.mount(ref);
      const releaseCaptainWatch = subscribeAtomChangesWithRegistry(
        registry,
        options.captainsLive(ref.environmentId),
        (result) => {
          if (AsyncResult.isSuccess(result) && !captainOwnsThread(result.value, ref)) {
            cache.evict(ref);
          }
        },
      );
      return () => {
        releaseCaptainWatch();
        releaseAtoms();
      };
    },
  });

  let enabledEnvironments = new Set(enabledEnvironmentIds(readCatalog()));
  const releaseEnvironmentWatch = subscribeAtomChangesWithRegistry(
    registry,
    options.catalogValueAtom,
    (catalog) => {
      const nextEnabled = new Set(enabledEnvironmentIds(catalog));
      for (const environmentId of enabledEnvironments) {
        if (!nextEnabled.has(environmentId)) cache.evictEnvironment(environmentId);
      }
      enabledEnvironments = nextEnabled;
    },
  );

  let disposed = false;
  return {
    get size() {
      return cache.size;
    },
    touch: (ref) => cache.touch(ref),
    evict: (ref) => cache.evict(ref),
    evictEnvironment: (environmentId) => cache.evictEnvironment(environmentId),
    clear: () => cache.clear(),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      releaseEnvironmentWatch();
      cache.clear();
    },
  };
}

function mountDuetThreadAtoms(ref: ScopedThreadRef): () => void {
  const releases = [
    appAtomRegistry.mount(environmentThreadStateAtom(ref.environmentId, ref.threadId)),
    appAtomRegistry.mount(environmentThreadDetails.quietThreadAtom(ref)),
    appAtomRegistry.mount(environmentThreadDetails.quietVisibleTurnItemsAtom(ref)),
    appAtomRegistry.mount(environmentThreadDetails.timelineVisibleTurnItemsAtom(ref)),
    appAtomRegistry.mount(environmentThreadDetails.statusAtom(ref)),
    appAtomRegistry.mount(environmentThreadDetails.historyAtom(ref)),
  ];
  return () => {
    for (const release of releases) release();
  };
}

let activeWebDuetWarmCache: WebDuetWarmCache | null = null;

function disposeWebDuetWarmCache() {
  activeWebDuetWarmCache?.dispose();
  activeWebDuetWarmCache = null;
  if (typeof window !== "undefined") {
    window.removeEventListener("pagehide", disposeWebDuetWarmCache);
  }
}

function webDuetWarmCache() {
  if (activeWebDuetWarmCache === null) {
    activeWebDuetWarmCache = createWebDuetWarmCache({
      registry: appAtomRegistry,
      catalogValueAtom: environmentCatalog.catalogValueAtom,
      captainsLive: (environmentId) => serverEnvironment.captainsLive({ environmentId, input: {} }),
      mount: mountDuetThreadAtoms,
      maxEntries: 4,
      idleTtlMs: 45_000,
    });
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", disposeWebDuetWarmCache);
    }
  }
  return activeWebDuetWarmCache;
}

export function touchDuetWarmCache(ref: ScopedThreadRef): boolean {
  if (!isCaptainThreadId(ref.threadId)) return false;
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  const entry = catalog.entries.get(ref.environmentId);
  if (!catalog.isReady || entry?.enabled !== true || entry.unsupportedReason !== undefined) {
    return false;
  }
  return webDuetWarmCache().touch(ref);
}

export function resetDuetWarmCacheForTests(): void {
  disposeWebDuetWarmCache();
}

export function createDuetPrewarmIntent(input: {
  readonly touch: () => void;
  readonly delayMs?: number;
}) {
  const delayMs = input.delayMs ?? 100;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    cancel();
    timer = setTimeout(() => {
      timer = null;
      input.touch();
    }, delayMs);
  };
  return {
    cancel,
    handlers: {
      onPointerEnter: schedule,
      onFocus: schedule,
      onPointerLeave: cancel,
      onBlur: cancel,
    },
  };
}

export function useDuetWarmPrewarm(ref: ScopedThreadRef) {
  const touchLatest = useStableCallback(() => touchDuetWarmCache(ref));
  const [intent] = useState(() =>
    createDuetPrewarmIntent({
      touch: () => touchLatest(),
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the debounced external cache timer when the row leaves or retargets
  useEffect(() => () => intent.cancel(), [intent]);
  return intent.handlers;
}
