import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, AtomRegistry, type Atom } from "effect/reactivity";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import {
  DUET_WARM_CACHE_IDLE_TTL_MS,
  installDuetWarmCacheLifecycle,
  resetDuetWarmCache,
  useDuetThreadWarmCache,
  warmDuetThread,
} from "./duet-warm-cache";
import { connectedEnvironmentIdsAtom } from "./presentation";
import * as threads from "./threads";

const liveThreads = vi.hoisted(() => new Set<string>());
const openCounts = vi.hoisted(() => new Map<string, number>());
const appStateListeners = vi.hoisted(() => new Set<(state: string) => void>());

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      appStateListeners.add(listener);
      return { remove: () => appStateListeners.delete(listener) };
    },
  },
}));

vi.mock("./presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return { connectedEnvironmentIdsAtom: Atom.make([]) };
});

vi.mock("./threads", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const keyFor = (environmentId: string, threadId: string) =>
    JSON.stringify([environmentId, threadId]);
  const controls = new Map<
    string,
    Atom.Writable<
      AsyncResult.AsyncResult<{ status: string }, never>,
      AsyncResult.AsyncResult<{ status: string }, never>
    >
  >();
  const control = (key: string) => {
    const existing = controls.get(key);
    if (existing !== undefined) return existing;
    const created = Atom.make<AsyncResult.AsyncResult<{ status: string }, never>>(
      AsyncResult.success({ status: "streaming" }),
    );
    controls.set(key, created);
    return created;
  };
  const states = Atom.family((key: string) =>
    Atom.make((get) => {
      openCounts.set(key, (openCounts.get(key) ?? 0) + 1);
      liveThreads.add(key);
      get.addFinalizer(() => liveThreads.delete(key));
      return get(control(key));
    }).pipe(Atom.setIdleTTL(0)),
  );
  return {
    environmentThreads: {
      stateAtom: (environmentId: EnvironmentId, threadId: ThreadId) =>
        states(keyFor(environmentId, threadId)),
    },
    __threadStateControl: (environmentId: EnvironmentId, threadId: ThreadId) =>
      control(keyFor(environmentId, threadId)),
  };
});

const environmentId = EnvironmentId.make("home");
const otherEnvironmentId = EnvironmentId.make("other");
const threadId = (name: string | number) => ThreadId.make(`captain:${name}`);
const keyFor = (env: EnvironmentId, thread: ThreadId) => JSON.stringify([env, thread]);

type ThreadControl = Atom.Writable<
  AsyncResult.AsyncResult<{ status: string }, never>,
  AsyncResult.AsyncResult<{ status: string }, never>
>;
type ConnectedIds = Atom.Writable<ReadonlyArray<EnvironmentId>, ReadonlyArray<EnvironmentId>>;

function threadControl(env: EnvironmentId, thread: ThreadId): ThreadControl {
  return (
    threads as unknown as {
      __threadStateControl: (env: EnvironmentId, thread: ThreadId) => ThreadControl;
    }
  ).__threadStateControl(env, thread);
}

function warmListenerCount(
  registry: AtomRegistry.AtomRegistry,
  env: EnvironmentId,
  thread: ThreadId,
) {
  return (
    registry.getNodes().get(threads.environmentThreads.stateAtom(env, thread))?.listeners.size ?? 0
  );
}

function emitAppState(state: string) {
  for (const listener of appStateListeners) listener(state);
}

beforeEach(() => {
  liveThreads.clear();
  openCounts.clear();
  appStateListeners.clear();
});

it("preserves the warm Duet stream across route unmount and remount", async () => {
  const registry = AtomRegistry.make();
  const thread = threadId("route");
  const key = keyFor(environmentId, thread);
  const container = document.createElement("div");
  const root = createRoot(container);

  function Harness() {
    useDuetThreadWarmCache(environmentId, thread);
    useAtomValue(environmentThreadsState(environmentId, thread));
    return null;
  }
  function environmentThreadsState(env: EnvironmentId, id: ThreadId) {
    return threads.environmentThreads.stateAtom(env, id);
  }
  const render = (open: boolean) =>
    act(() =>
      root.render(
        createElement(
          RegistryContext.Provider,
          { value: registry },
          open ? createElement(Harness) : null,
        ),
      ),
    );

  try {
    await render(true);
    expect(liveThreads.has(key)).toBe(true);
    expect(openCounts.get(key)).toBe(1);

    await render(false);
    expect(liveThreads.has(key)).toBe(true);
    expect(openCounts.get(key)).toBe(1);

    await render(true);
    expect(liveThreads.has(key)).toBe(true);
    expect(openCounts.get(key)).toBe(1);
  } finally {
    await act(() => root.unmount());
    registry.dispose();
  }
});

it("caps the cache at six entries and evicts the least recently touched Duet", async () => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  try {
    for (const id of [1, 2, 3, 4, 5, 6]) {
      expect(warmDuetThread(registry, { environmentId, threadId: threadId(id) })).toBe(true);
      vi.advanceTimersByTime(1);
    }
    warmDuetThread(registry, { environmentId, threadId: threadId(1) });
    vi.advanceTimersByTime(1);
    warmDuetThread(registry, { environmentId, threadId: threadId(7) });
    await vi.advanceTimersByTimeAsync(0);

    expect(warmListenerCount(registry, environmentId, threadId(1))).toBe(2);
    expect(warmListenerCount(registry, environmentId, threadId(2))).toBe(0);
    for (const id of [3, 4, 5, 6, 7]) {
      expect(warmListenerCount(registry, environmentId, threadId(id))).toBe(2);
    }
    expect(openCounts.get(keyFor(environmentId, threadId(1)))).toBe(1);
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});

it("evicts a warm Duet after 45 seconds idle without remounting it", async () => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  const thread = threadId("ttl");
  const key = keyFor(environmentId, thread);
  try {
    warmDuetThread(registry, { environmentId, threadId: thread });
    expect(liveThreads.has(key)).toBe(true);
    vi.advanceTimersByTime(DUET_WARM_CACHE_IDLE_TTL_MS - 1);
    expect(liveThreads.has(key)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(warmListenerCount(registry, environmentId, thread)).toBe(0);
    expect(openCounts.get(key)).toBe(1);
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});

it("clears every warm Duet when the app backgrounds", async () => {
  const registry = AtomRegistry.make();
  const dispose = installDuetWarmCacheLifecycle(registry);
  try {
    warmDuetThread(registry, { environmentId, threadId: threadId("background-a") });
    warmDuetThread(registry, {
      environmentId: otherEnvironmentId,
      threadId: threadId("background-b"),
    });
    expect(liveThreads.size).toBe(2);
    emitAppState("background");
    expect(warmListenerCount(registry, environmentId, threadId("background-a"))).toBe(0);
    expect(warmListenerCount(registry, otherEnvironmentId, threadId("background-b"))).toBe(0);
  } finally {
    dispose();
    registry.dispose();
  }
});

it("evicts only the environment that leaves the connected set", async () => {
  const registry = AtomRegistry.make();
  registry.set(connectedEnvironmentIdsAtom as unknown as ConnectedIds, [
    environmentId,
    otherEnvironmentId,
  ]);
  const dispose = installDuetWarmCacheLifecycle(registry);
  try {
    warmDuetThread(registry, { environmentId, threadId: threadId("disconnect-a") });
    warmDuetThread(registry, {
      environmentId: otherEnvironmentId,
      threadId: threadId("disconnect-b"),
    });
    registry.set(connectedEnvironmentIdsAtom as unknown as ConnectedIds, [otherEnvironmentId]);
    expect(warmListenerCount(registry, environmentId, threadId("disconnect-a"))).toBe(0);
    expect(warmListenerCount(registry, otherEnvironmentId, threadId("disconnect-b"))).toBe(2);
  } finally {
    dispose();
    registry.dispose();
  }
});

it("evicts a warm Duet when its detail state reports deletion", async () => {
  const registry = AtomRegistry.make();
  const thread = threadId("deleted");
  const key = keyFor(environmentId, thread);
  try {
    warmDuetThread(registry, { environmentId, threadId: thread });
    expect(liveThreads.has(key)).toBe(true);
    registry.set(threadControl(environmentId, thread), AsyncResult.success({ status: "deleted" }));
    expect(warmListenerCount(registry, environmentId, thread)).toBe(0);
  } finally {
    registry.dispose();
  }
});

it("resets only the cache belonging to the provided registry", async () => {
  const first = AtomRegistry.make();
  const second = AtomRegistry.make();
  const thread = threadId("reset");
  try {
    warmDuetThread(first, { environmentId, threadId: thread });
    warmDuetThread(second, { environmentId: otherEnvironmentId, threadId: thread });
    resetDuetWarmCache(first);
    expect(warmListenerCount(first, environmentId, thread)).toBe(0);
    expect(warmListenerCount(second, otherEnvironmentId, thread)).toBe(2);
  } finally {
    resetDuetWarmCache(second);
    first.dispose();
    second.dispose();
  }
});
