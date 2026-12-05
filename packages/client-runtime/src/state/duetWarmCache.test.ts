import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { createDuetWarmCache, type DuetWarmCacheOptions } from "./duetWarmCache.ts";

const environmentId = EnvironmentId.make("duet-host");
const otherEnvironmentId = EnvironmentId.make("other-host");

const captainRef = (name: string, environment = environmentId): ScopedThreadRef => ({
  environmentId: environment,
  threadId: ThreadId.make(`captain:${name}:0`),
});
const threadIds = (refs: ReadonlyArray<ScopedThreadRef>) => refs.map(({ threadId }) => threadId);

afterEach(() => vi.useRealTimers());

function setup(options: Omit<DuetWarmCacheOptions, "mount">) {
  vi.useFakeTimers();
  const mounted: ScopedThreadRef[] = [];
  const unmounted: ScopedThreadRef[] = [];
  const cache = createDuetWarmCache({
    ...options,
    mount: (ref) => {
      mounted.push(ref);
      return () => {
        unmounted.push(ref);
      };
    },
  });
  return { cache, mounted, unmounted };
}

it("evicts the least recently touched captain at maxEntries without remounting an existing entry", () => {
  const { cache, mounted, unmounted } = setup({ maxEntries: 2, idleTtlMs: 45_000 });
  const release = captainRef("release");
  const scout = captainRef("scout");
  const review = captainRef("review");

  cache.touch(release);
  cache.touch(scout);
  cache.touch({ ...release });
  cache.touch(review);

  expect(threadIds(mounted)).toEqual(threadIds([release, scout, review]));
  expect(threadIds(unmounted)).toEqual([scout.threadId]);
  expect(cache.size).toBe(2);
});

it("expires an idle entry and restarts its timer on each touch", () => {
  const { cache, mounted, unmounted } = setup({ maxEntries: 4, idleTtlMs: 1_000 });
  const release = captainRef("release");

  cache.touch(release);
  vi.advanceTimersByTime(999);
  expect(unmounted).toEqual([]);

  cache.touch(release);
  vi.advanceTimersByTime(999);
  expect(unmounted).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(threadIds(unmounted)).toEqual([release.threadId]);
  expect(cache.size).toBe(0);

  cache.touch(release);
  expect(threadIds(mounted)).toEqual([release.threadId, release.threadId]);
});

it("evicts one thread, one environment, or everything without double-unmounting", () => {
  const { cache, unmounted } = setup({ maxEntries: 4, idleTtlMs: 45_000 });
  const release = captainRef("release");
  const scout = captainRef("scout");
  const remote = captainRef("remote", otherEnvironmentId);

  cache.touch(release);
  cache.touch(scout);
  cache.touch(remote);
  expect(cache.evict(release)).toBe(true);
  expect(cache.evict(release)).toBe(false);
  expect(threadIds(unmounted)).toEqual([release.threadId]);

  cache.evictEnvironment(environmentId);
  expect(threadIds(unmounted)).toEqual([release.threadId, scout.threadId]);
  expect(cache.size).toBe(1);

  cache.clear();
  expect(threadIds(unmounted)).toEqual([release.threadId, scout.threadId, remote.threadId]);
  expect(cache.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  cache.clear();
  expect(unmounted).toHaveLength(3);
});

it("keeps distinct scoped threads with delimiter characters separate", () => {
  const { cache, mounted, unmounted } = setup({});
  const first = captainRef("first\0captain:second");
  const second = captainRef("second", EnvironmentId.make(`${environmentId}\0captain:first`));

  cache.touch(first);
  cache.touch(second);

  expect(mounted).toEqual([first, second]);
  expect(cache.evict(first)).toBe(true);
  expect(unmounted).toEqual([first]);
  expect(cache.size).toBe(1);
  cache.clear();
});

it("keeps the default bound when given a non-finite entry limit", () => {
  const { cache, unmounted } = setup({ maxEntries: Number.NaN });
  const refs = ["one", "two", "three", "four", "five", "six", "seven"].map((name) =>
    captainRef(name),
  );

  for (const ref of refs) cache.touch(ref);

  expect(cache.size).toBe(6);
  expect(unmounted).toEqual(refs.slice(0, 1));
  cache.clear();
});

it("warms only captain threads unless the guard is configured otherwise", () => {
  const regular = { environmentId, threadId: ThreadId.make("ordinary-thread") };
  const locked = setup({ maxEntries: 4, idleTtlMs: 45_000 });

  expect(locked.cache.touch(regular)).toBe(false);
  expect(locked.mounted).toEqual([]);
  expect(locked.cache.size).toBe(0);

  const open = setup({
    maxEntries: 4,
    idleTtlMs: 45_000,
    shouldWarm: () => true,
  });
  expect(open.cache.touch(regular)).toBe(true);
  expect(threadIds(open.mounted)).toEqual([regular.threadId]);
});
