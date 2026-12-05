import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { createDuetThreadWarmCache, DUET_WARM_CACHE_TTL_MS } from "./duetThreadWarmCache";
import { useDuetThreadWarmCache } from "./use-thread-detail";

const liveThreads = vi.hoisted(() => new Set<string>());

vi.mock("./threads", () => {
  const threadState = Atom.family((key: string) =>
    Atom.make((get) => {
      liveThreads.add(key);
      get.addFinalizer(() => liveThreads.delete(key));
      return null;
    }).pipe(Atom.setIdleTTL(0)),
  );
  return {
    environmentThreads: {
      stateAtom: (environmentId: EnvironmentId, threadId: ThreadId) =>
        threadState(JSON.stringify([environmentId, threadId])),
    },
  };
});
vi.mock("./use-thread-selection", () => ({}));

it("evicts the oldest Duet stream and gives each visit its own expiry", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
  const streams = new Set<ThreadId>();
  const cache = createDuetThreadWarmCache((threadId) => {
    streams.add(threadId);
    return () => streams.delete(threadId);
  });
  using _cache = { [Symbol.dispose]: () => cache.clear() };
  const a = ThreadId.make("a");
  const b = ThreadId.make("b");
  const c = ThreadId.make("c");
  const d = ThreadId.make("d");

  cache.visit(a);
  cache.visit(b);
  vi.advanceTimersByTime(1);
  cache.visit(c);
  vi.advanceTimersByTime(1);
  cache.visit(b);
  cache.visit(d);
  expect([...streams]).toEqual([b, c, d]);

  vi.advanceTimersByTime(DUET_WARM_CACHE_TTL_MS - 1);
  expect([...streams]).toEqual([b, d]);
  vi.advanceTimersByTime(1);
  expect([...streams]).toEqual([]);
});

it("releases warm streams when changing environments, disconnecting or unmounting", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  liveThreads.clear();
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const root = createRoot(document.createElement("div"));
  await using _root = { [Symbol.asyncDispose]: () => act(() => root.unmount()) };

  function Route(props: {
    readonly environmentId: EnvironmentId | null;
    readonly threadId: ThreadId | null;
  }) {
    useDuetThreadWarmCache(props.environmentId, props.threadId);
    return null;
  }
  const render = (environment: string | null, thread: string | null) =>
    act(() =>
      root.render(
        createElement(
          RegistryContext,
          { value: registry },
          createElement(Route, {
            environmentId: environment === null ? null : EnvironmentId.make(environment),
            threadId: thread === null ? null : ThreadId.make(thread),
          }),
        ),
      ),
    );

  await render("one", "a");
  await render("one", "b");
  await render("one", null);
  expect([...liveThreads]).toEqual(['["one","a"]', '["one","b"]']);

  await render("two", "a");
  expect([...liveThreads]).toEqual(['["two","a"]']);

  await render(null, "a");
  expect(liveThreads.size).toBe(0);

  await render("two", "a");
  await act(() => root.render(null));
  expect(liveThreads.size).toBe(0);
});
