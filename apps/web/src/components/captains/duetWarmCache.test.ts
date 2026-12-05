import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import {
  EnvironmentId,
  ThreadId,
  type CaptainSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { afterEach, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  createDuetPrewarmIntent,
  createWebDuetWarmCache,
  resetDuetWarmCacheForTests,
} from "./duetWarmCache";

const environmentId = EnvironmentId.make("duet-host");
const otherEnvironmentId = EnvironmentId.make("other-host");

const captainRef = (name: string, environment = environmentId): ScopedThreadRef => ({
  environmentId: environment,
  threadId: ThreadId.make(`captain:${name}:0`),
});

const catalogWith = (
  entries: ReadonlyArray<readonly [EnvironmentId, boolean]>,
): EnvironmentCatalogState => ({
  isReady: true,
  entries: new Map(
    entries.map(([id, enabled]) => [id, { enabled, unsupportedReason: undefined } as never]),
  ),
});

const captainsWith = (threadIds: ReadonlyArray<ScopedThreadRef["threadId"]>) =>
  ({
    captains: threadIds.map((threadId) => ({ primaryThreadId: threadId, earlierThreadIds: [] })),
  }) as unknown as CaptainSnapshot;

afterEach(() => {
  resetDuetWarmCacheForTests();
  vi.useRealTimers();
});

function setup(input?: {
  readonly catalog?: EnvironmentCatalogState;
  readonly maxEntries?: number;
  readonly idleTtlMs?: number;
}) {
  vi.useFakeTimers();
  const registry = AtomRegistry.make({ timeoutResolution: 1 });
  const catalog = Atom.make(input?.catalog ?? catalogWith([[environmentId, true]]));
  const first = captainRef("release");
  const captains = Atom.make(AsyncResult.success(captainsWith([first.threadId])));
  const mounted: ScopedThreadRef[] = [];
  const unmounted: ScopedThreadRef[] = [];
  const cache = createWebDuetWarmCache({
    registry,
    catalogValueAtom: catalog,
    captainsLive: () => captains,
    mount: (ref) => {
      mounted.push(ref);
      return () => {
        unmounted.push(ref);
      };
    },
    maxEntries: input?.maxEntries ?? 2,
    idleTtlMs: input?.idleTtlMs ?? 1_000,
  });
  onTestFinished(() => {
    cache.dispose();
    registry.dispose();
  });
  return { cache, registry, catalog, captains, mounted, unmounted, first };
}

it("touches captain atoms once, caps them by recency, and releases them after the idle TTL", () => {
  const { cache, mounted, unmounted, first } = setup();
  const scout = captainRef("scout");
  const review = captainRef("review");

  expect(cache.touch(first)).toBe(true);
  expect(cache.touch({ ...first })).toBe(true);
  expect(mounted).toEqual([first]);
  cache.touch(scout);
  cache.touch(first);
  cache.touch(review);

  expect(mounted).toEqual([first, scout, review]);
  expect(unmounted).toEqual([scout]);
  expect(cache.size).toBe(2);

  vi.advanceTimersByTime(999);
  expect(unmounted).toEqual([scout]);
  cache.touch(review);
  vi.advanceTimersByTime(999);
  expect(unmounted).toEqual([scout, first]);
  expect(cache.size).toBe(1);
});

it("rejects and evicts threads whose environment leaves the enabled catalog", () => {
  const initial = catalogWith([
    [environmentId, true],
    [otherEnvironmentId, true],
  ]);
  const { cache, registry, catalog, mounted, unmounted, first } = setup({ catalog: initial });
  const remote = captainRef("remote", otherEnvironmentId);

  expect(cache.touch(first)).toBe(true);
  expect(cache.touch(remote)).toBe(true);
  expect(mounted).toEqual([first, remote]);

  registry.set(catalog, catalogWith([[environmentId, true]]));
  expect(unmounted).toEqual([remote]);
  expect(cache.touch(remote)).toBe(false);

  registry.set(catalog, catalogWith([[environmentId, false]]));
  expect(unmounted).toEqual([remote, first]);
  expect(cache.size).toBe(0);
});

it("evicts a thread when the captain snapshot stops owning it", () => {
  const { cache, registry, captains, unmounted, first } = setup();

  expect(cache.touch(first)).toBe(true);
  registry.set(captains, AsyncResult.success(captainsWith([])));

  expect(unmounted).toEqual([first]);
  expect(cache.size).toBe(0);
});

it("dispose unmounts warm atoms and test cleanup is repeatable", () => {
  const { cache, unmounted, first } = setup();

  expect(cache.touch(first)).toBe(true);
  cache.dispose();
  cache.dispose();

  expect(unmounted).toEqual([first]);
  expect(cache.size).toBe(0);
});

it("debounces hover and focus intent and cancels it on leave", () => {
  vi.useFakeTimers();
  const touches: string[] = [];
  const intent = createDuetPrewarmIntent({
    delayMs: 100,
    touch: () => touches.push("touch"),
  });

  intent.handlers.onPointerEnter();
  vi.advanceTimersByTime(99);
  intent.handlers.onPointerLeave();
  vi.advanceTimersByTime(200);
  expect(touches).toEqual([]);

  intent.handlers.onFocus();
  vi.advanceTimersByTime(100);
  expect(touches).toEqual(["touch"]);

  intent.handlers.onPointerEnter();
  intent.handlers.onBlur();
  vi.advanceTimersByTime(200);
  expect(touches).toEqual(["touch"]);
});
