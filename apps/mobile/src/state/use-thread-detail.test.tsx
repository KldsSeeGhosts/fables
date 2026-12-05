import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, AtomRegistry, type Atom } from "effect/reactivity";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  DUET_WARM_CACHE_IDLE_TTL_MS,
  installDuetWarmCacheLifecycle,
  resetDuetWarmCache,
  useDuetThreadWarmCache,
  warmDuetThread,
} from "./duet-warm-cache";
import * as threads from "./threads";

const liveThreads = vi.hoisted(() => new Set<string>());
const openCounts = vi.hoisted(() => new Map<string, number>());
const appStateListeners = vi.hoisted(() => new Set<(state: string) => void>());
const appState = vi.hoisted(() => ({ current: "active" }));
const { presentation, directory } = await vi.hoisted(async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    presentation: Atom.family((_env: EnvironmentId) =>
      Atom.make<{
        entry: { enabled: boolean };
        connection: { phase: string };
        serverConfig: { environment: { capabilities: { captains: boolean } } };
      } | null>(null),
    ),
    directory: Atom.family((_env: EnvironmentId) =>
      Atom.make(
        AsyncResult.success({
          captains: [] as ReadonlyArray<{ primaryThreadId: ThreadId; archivedAt: string | null }>,
        }),
      ),
    ),
  };
});

vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return appState.current;
    },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      appStateListeners.add(listener);
      return { remove: () => appStateListeners.delete(listener) };
    },
  },
}));

vi.mock("./presentation", () => ({
  environmentPresentations: { presentationAtom: presentation },
}));

vi.mock("./server", () => ({
  serverEnvironment: {
    captainsLive: ({ environmentId }: { environmentId: EnvironmentId }) => directory(environmentId),
  },
}));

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
  appState.current = state;
  for (const listener of appStateListeners) listener(state);
}

function setConnected(
  registry: AtomRegistry.AtomRegistry,
  env: EnvironmentId,
  ids: ReadonlyArray<ThreadId>,
) {
  registry.set(presentation(env), {
    entry: { enabled: true },
    connection: { phase: "connected" },
    serverConfig: { environment: { capabilities: { captains: true } } },
  });
  registry.set(
    directory(env),
    AsyncResult.success({
      captains: ids.map((primaryThreadId) => ({ primaryThreadId, archivedAt: null })),
    }),
  );
}

beforeEach(() => {
  liveThreads.clear();
  openCounts.clear();
  appStateListeners.clear();
  appState.current = "active";
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => vi.unstubAllGlobals());

it("preserves the warm Duet stream across route unmount and remount", async () => {
  const registry = AtomRegistry.make();
  const thread = threadId("route");
  const key = keyFor(environmentId, thread);
  setConnected(registry, environmentId, [thread]);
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
    resetDuetWarmCache(registry);
    registry.dispose();
  }
});

it("caps the cache at six entries and evicts the least recently touched Duet", async () => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  try {
    setConnected(registry, environmentId, [1, 2, 3, 4, 5, 6, 7].map(threadId));
    for (const id of [1, 2, 3, 4, 5, 6]) {
      expect(warmDuetThread(registry, { environmentId, threadId: threadId(id) })).toBe(true);
      vi.advanceTimersByTime(1);
    }
    warmDuetThread(registry, { environmentId, threadId: threadId(1) });
    vi.advanceTimersByTime(1);
    warmDuetThread(registry, { environmentId, threadId: threadId(7) });
    await vi.advanceTimersByTimeAsync(0);

    expect(warmListenerCount(registry, environmentId, threadId(1))).toBe(1);
    expect(warmListenerCount(registry, environmentId, threadId(2))).toBe(0);
    for (const id of [3, 4, 5, 6, 7]) {
      expect(warmListenerCount(registry, environmentId, threadId(id))).toBe(1);
    }
    expect(openCounts.get(keyFor(environmentId, threadId(1)))).toBe(1);
  } finally {
    resetDuetWarmCache(registry);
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
    setConnected(registry, environmentId, [thread]);
    warmDuetThread(registry, { environmentId, threadId: thread });
    expect(liveThreads.has(key)).toBe(true);
    vi.advanceTimersByTime(DUET_WARM_CACHE_IDLE_TTL_MS - 1);
    expect(liveThreads.has(key)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(warmListenerCount(registry, environmentId, thread)).toBe(0);
    expect(openCounts.get(key)).toBe(1);
  } finally {
    resetDuetWarmCache(registry);
    registry.dispose();
    vi.useRealTimers();
  }
});

it("clears every warm Duet when the app backgrounds or its lifecycle ends", () => {
  const registry = AtomRegistry.make();
  const dispose = installDuetWarmCacheLifecycle(registry);
  const first = { environmentId, threadId: threadId("background-a") };
  const second = { environmentId: otherEnvironmentId, threadId: threadId("background-b") };
  try {
    setConnected(registry, first.environmentId, [first.threadId]);
    setConnected(registry, second.environmentId, [second.threadId]);
    warmDuetThread(registry, first);
    warmDuetThread(registry, second);
    expect(liveThreads.size).toBe(2);
    emitAppState("background");
    expect(warmListenerCount(registry, first.environmentId, first.threadId)).toBe(0);
    expect(warmListenerCount(registry, second.environmentId, second.threadId)).toBe(0);
    expect(warmDuetThread(registry, first)).toBe(false);

    emitAppState("active");
    expect(warmDuetThread(registry, first)).toBe(true);
    dispose();
    expect(warmListenerCount(registry, first.environmentId, first.threadId)).toBe(0);
    expect(appStateListeners.size).toBe(0);
  } finally {
    dispose();
    resetDuetWarmCache(registry);
    registry.dispose();
  }
});

it("evicts only the environment that disconnects", () => {
  const registry = AtomRegistry.make();
  try {
    setConnected(registry, environmentId, [threadId("disconnect-a")]);
    setConnected(registry, otherEnvironmentId, [threadId("disconnect-b")]);
    warmDuetThread(registry, { environmentId, threadId: threadId("disconnect-a") });
    warmDuetThread(registry, {
      environmentId: otherEnvironmentId,
      threadId: threadId("disconnect-b"),
    });
    registry.update(presentation(environmentId), (host) =>
      host === null ? null : { ...host, connection: { phase: "connecting" } },
    );
    expect(warmListenerCount(registry, environmentId, threadId("disconnect-a"))).toBe(0);
    expect(warmListenerCount(registry, otherEnvironmentId, threadId("disconnect-b"))).toBe(1);
  } finally {
    resetDuetWarmCache(registry);
    registry.dispose();
  }
});

it("evicts a warm Duet when its detail state reports deletion", async () => {
  const registry = AtomRegistry.make();
  const thread = threadId("deleted");
  const key = keyFor(environmentId, thread);
  try {
    setConnected(registry, environmentId, [thread]);
    warmDuetThread(registry, { environmentId, threadId: thread });
    expect(liveThreads.has(key)).toBe(true);
    registry.set(threadControl(environmentId, thread), AsyncResult.success({ status: "deleted" }));
    expect(warmListenerCount(registry, environmentId, thread)).toBe(0);
  } finally {
    resetDuetWarmCache(registry);
    registry.dispose();
  }
});

it("resets only the cache belonging to the provided registry", async () => {
  const first = AtomRegistry.make();
  const second = AtomRegistry.make();
  const thread = threadId("reset");
  try {
    setConnected(first, environmentId, [thread]);
    setConnected(second, environmentId, [thread]);
    warmDuetThread(first, { environmentId, threadId: thread });
    warmDuetThread(second, { environmentId, threadId: thread });
    resetDuetWarmCache(first);
    expect(warmListenerCount(first, environmentId, thread)).toBe(0);
    expect(warmListenerCount(second, environmentId, thread)).toBe(1);
  } finally {
    resetDuetWarmCache(first);
    resetDuetWarmCache(second);
    first.dispose();
    second.dispose();
  }
});

it("does not recreate a warm stream when the route unmounts after the app becomes inactive", async () => {
  const registry = AtomRegistry.make();
  const thread = threadId("inactive");
  setConnected(registry, environmentId, [thread]);
  const dispose = installDuetWarmCacheLifecycle(registry);
  const root = createRoot(document.createElement("div"));
  function Route() {
    useDuetThreadWarmCache(environmentId, thread);
    return null;
  }
  try {
    await act(() =>
      root.render(
        createElement(RegistryContext.Provider, { value: registry }, createElement(Route)),
      ),
    );
    expect(warmListenerCount(registry, environmentId, thread)).toBeGreaterThan(0);
    emitAppState("inactive");
    await act(() => root.render(null));
    expect(warmListenerCount(registry, environmentId, thread)).toBe(0);
  } finally {
    await act(() => root.unmount());
    dispose();
    resetDuetWarmCache(registry);
    registry.dispose();
  }
});

it("evicts the former primary on rollover and the replacement on Duet deletion", () => {
  const registry = AtomRegistry.make();
  const thread = threadId("former");
  const replacement = threadId("replacement");
  try {
    setConnected(registry, environmentId, [thread]);
    const former = { environmentId, threadId: thread };
    expect(warmDuetThread(registry, former)).toBe(true);
    setConnected(registry, environmentId, [replacement]);
    expect(warmListenerCount(registry, environmentId, thread)).toBe(0);
    expect(warmDuetThread(registry, former)).toBe(false);
    expect(warmDuetThread(registry, { environmentId, threadId: replacement })).toBe(true);
    setConnected(registry, environmentId, []);
    expect(warmListenerCount(registry, environmentId, replacement)).toBe(0);
  } finally {
    resetDuetWarmCache(registry);
    registry.dispose();
  }
});

it("rejects non-Duet refs and evicts a disabled or removed host without waiting for disconnect", () => {
  const registry = AtomRegistry.make();
  const thread = threadId("host");
  const ref = { environmentId, threadId: thread };
  try {
    expect(warmDuetThread(registry, ref)).toBe(false);
    setConnected(registry, environmentId, [thread]);
    expect(warmDuetThread(registry, { ...ref, threadId: ThreadId.make("ordinary") })).toBe(false);
    expect(warmDuetThread(registry, { ...ref, threadId: threadId("not-in-directory") })).toBe(
      false,
    );
    expect(warmDuetThread(registry, ref)).toBe(true);
    registry.update(presentation(environmentId), (host) =>
      host === null ? null : { ...host, entry: { enabled: false } },
    );
    expect(warmListenerCount(registry, environmentId, thread)).toBe(0);
    expect(warmDuetThread(registry, ref)).toBe(false);
    setConnected(registry, environmentId, [thread]);
    expect(warmDuetThread(registry, ref)).toBe(true);
    registry.set(presentation(environmentId), null);
    expect(warmListenerCount(registry, environmentId, thread)).toBe(0);
  } finally {
    resetDuetWarmCache(registry);
    registry.dispose();
  }
  expect(warmDuetThread(registry, ref)).toBe(false);
});
