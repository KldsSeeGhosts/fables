import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import {
  createDuetWarmCache,
  type DuetThreadWarmCache,
} from "@t3tools/client-runtime/state/duet-warm-cache";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isCaptainThreadId,
  type CaptainSnapshot,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { useLayoutEffect, useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { useStableCallback } from "../../hooks/useStableCallback";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import {
  environmentThreadDetails,
  environmentThreadShells,
  environmentThreadStateAtom,
} from "../../state/threads";

type CaptainsLiveAtom = Atom.Atom<AsyncResult.AsyncResult<CaptainSnapshot | null, unknown>>;

const DUET_WARM_CACHE_MAILBOX_SCOPE = "duet-warm-cache";

export interface WebDuetWarmCacheOptions {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly connectionPhase: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  readonly captainsLive: (environmentId: EnvironmentId) => CaptainsLiveAtom;
  readonly threadShell: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<Pick<EnvironmentThreadShell, "deletedAt" | "archivedAt"> | null>;
  readonly mount: (ref: ScopedThreadRef) => () => void;
  readonly maxEntries?: number;
  readonly idleTtlMs?: number;
}

export interface WebDuetWarmCache extends DuetThreadWarmCache {
  readonly dispose: () => void;
}

export function createWebDuetWarmCache(options: WebDuetWarmCacheOptions): WebDuetWarmCache {
  const { registry } = options;
  const warmableAtom = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    const { environmentId, threadId } = ref;
    return Atom.make((get) => {
      const { isReady, entries } = get(options.catalogValueAtom);
      const entry = entries.get(environmentId);
      if (
        !isReady ||
        entry?.enabled !== true ||
        entry.unsupportedReason !== undefined ||
        get(options.connectionPhase(environmentId)) !== "connected"
      ) {
        return false;
      }
      const shell = get(options.threadShell(ref));
      if (shell?.deletedAt != null || shell?.archivedAt != null) return false;
      const result = get(options.captainsLive(environmentId));
      return (
        AsyncResult.isSuccess(result) &&
        result.value?.captains.some(
          (captain) =>
            captain.kind === "duet" &&
            captain.archivedAt === null &&
            captain.primaryThreadId === threadId,
        ) === true
      );
    }).pipe(Atom.setIdleTTL(0));
  });
  let disposed = false;
  const cache = createDuetWarmCache({
    ...(options.maxEntries === undefined ? {} : { maxEntries: options.maxEntries }),
    ...(options.idleTtlMs === undefined ? {} : { idleTtlMs: options.idleTtlMs }),
    shouldWarm: (ref) =>
      !disposed && isCaptainThreadId(ref.threadId) && registry.get(warmableAtom(threadKey(ref))),
    mount: (ref) => {
      const releaseAtoms = options.mount(ref);
      // shouldWarm already read this atom, so its dependencies are known before subscribing.
      const releaseWatch = registry.subscribe(warmableAtom(threadKey(ref)), (warmable) => {
        if (!warmable) cache.evict(ref);
      });
      return () => {
        releaseWatch();
        releaseAtoms();
      };
    },
  });

  return {
    ...cache,
    get size() {
      return cache.size;
    },
    dispose: () => {
      disposed = true;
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
    appAtomRegistry.mount(
      serverEnvironment.captainPeerMailbox(
        { environmentId: ref.environmentId, input: { threadId: ref.threadId } },
        DUET_WARM_CACHE_MAILBOX_SCOPE,
      ),
    ),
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
      connectionPhase: environmentPresentations.connectionPhaseAtom,
      captainsLive: (environmentId) => serverEnvironment.captainsLive({ environmentId, input: {} }),
      threadShell: environmentThreadShells.quietThreadShellAtom,
      mount: mountDuetThreadAtoms,
    });
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", disposeWebDuetWarmCache);
    }
  }
  return activeWebDuetWarmCache;
}

export function warmDuetVisit(ref: ScopedThreadRef): () => void {
  const cache = webDuetWarmCache();
  cache.touch(ref);
  return () => {
    cache.touch(ref);
  };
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

export function useDuetPrewarm(ref: ScopedThreadRef | null) {
  const environmentId = ref?.environmentId;
  const threadId = ref?.threadId;
  const touchLatest = useStableCallback(() => {
    if (environmentId !== undefined && threadId !== undefined) {
      webDuetWarmCache().touch({ environmentId, threadId });
    }
  });
  const [intent] = useState(() =>
    createDuetPrewarmIntent({
      touch: () => touchLatest(),
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the prior row's hover or focus timer before it can warm a replacement
  useLayoutEffect(
    () => () => intent.cancel(),
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Retargeting must cancel pending intent, even when the handlers are reused.
    [intent, environmentId, threadId],
  );
  return ref === null ? undefined : intent.handlers;
}
