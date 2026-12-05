import {
  PrimaryConnectionTarget,
  type EnvironmentConnectionPhase,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  CaptainId,
  EnvironmentId,
  ThreadId,
  type Captain,
  type CaptainSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { createDuetPrewarmIntent, createWebDuetWarmCache } from "./duetWarmCache";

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
    entries.map(([environmentId, enabled]) => [
      environmentId,
      {
        enabled,
        profile: Option.none(),
        target: new PrimaryConnectionTarget({
          environmentId,
          label: environmentId,
          httpBaseUrl: "http://localhost",
          wsBaseUrl: "ws://localhost",
        }),
      },
    ]),
  ),
});

const captainFor = (ref: ScopedThreadRef, kind: Captain["kind"] = "duet"): Captain => ({
  id: CaptainId.make(ref.threadId),
  primaryThreadId: ref.threadId,
  earlierThreadIds: [],
  name: ref.threadId,
  role: "Coordinator",
  instructions: "",
  avatar: { preset: "compass", color: "violet" },
  scopedProjectIds: [],
  reportPolicy: "context",
  coordinatorOnly: false,
  kind,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
});

const captainsWith = (...captains: Captain[]): CaptainSnapshot => ({
  captains,
  documents: [],
  memories: [],
});

const first = captainRef("release");
const scout = captainRef("scout");
const review = captainRef("review");
const remote = captainRef("remote", otherEnvironmentId);
const chorus = captainRef("chorus");

function setup(input?: {
  readonly catalog?: EnvironmentCatalogState;
  readonly maxEntries?: number;
  readonly idleTtlMs?: number;
}) {
  vi.useFakeTimers();
  const registry = AtomRegistry.make({ timeoutResolution: 1 });
  const catalog = Atom.make(input?.catalog ?? catalogWith([[environmentId, true]]));
  const phases = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<EnvironmentConnectionPhase | undefined>("connected"),
  );
  const captains = Atom.family((id: EnvironmentId) =>
    Atom.make(
      AsyncResult.success(
        id === environmentId
          ? captainsWith(
              captainFor(first),
              captainFor(scout),
              captainFor(review),
              captainFor(chorus, "chorus"),
            )
          : captainsWith(captainFor(remote)),
      ),
    ),
  );
  const threads = Atom.family((_key: string) =>
    Atom.make<{ readonly deletedAt: string | null; readonly archivedAt: string | null } | null>(
      null,
    ),
  );
  const mounted: ScopedThreadRef[] = [];
  const unmounted: ScopedThreadRef[] = [];
  const cache = createWebDuetWarmCache({
    registry,
    catalogValueAtom: catalog,
    connectionPhase: phases,
    captainsLive: captains,
    threadShell: (ref) => threads(threadKey(ref)),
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
    vi.useRealTimers();
  });
  return { cache, registry, catalog, phases, captains, threads, mounted, unmounted };
}

it("touches captain atoms once, caps them by recency, and releases them after the idle TTL", () => {
  const { cache, mounted, unmounted } = setup();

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
  const { cache, registry, catalog, mounted, unmounted } = setup({ catalog: initial });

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

it("keeps only live Duet primaries and evicts on delete, archive, rollover, or disconnect", () => {
  const { cache, registry, phases, captains, threads, mounted, unmounted } = setup({
    maxEntries: 3,
  });
  const timestamp = "2026-01-01T00:00:00.000Z";

  expect(cache.touch(chorus)).toBe(false);
  expect(cache.touch(captainRef("missing"))).toBe(false);
  expect(cache.touch({ ...first, threadId: ThreadId.make("normal-thread") })).toBe(false);
  expect(mounted).toEqual([]);
  expect(cache.touch(scout)).toBe(true);
  expect(cache.touch(first)).toBe(true);
  expect(cache.touch(review)).toBe(true);
  registry.set(threads(threadKey(first)), { deletedAt: timestamp, archivedAt: null });
  expect(unmounted).toEqual([first]);

  const rolled = {
    ...captainFor(scout),
    primaryThreadId: captainRef("scout-next").threadId,
    earlierThreadIds: [scout.threadId],
  };
  registry.set(
    captains(environmentId),
    AsyncResult.success(
      captainsWith(rolled, { ...captainFor(review), archivedAt: timestamp }, captainFor(first)),
    ),
  );
  expect(unmounted).toEqual([first, scout, review]);
  expect(cache.touch(scout)).toBe(false);
  expect(cache.touch(review)).toBe(false);
  const next = { ...scout, threadId: rolled.primaryThreadId };
  expect(cache.touch(next)).toBe(true);
  registry.set(phases(environmentId), "reconnecting");
  expect(cache.touch(next)).toBe(false);
  expect(unmounted).toEqual([first, scout, review, next]);
  expect(cache.size).toBe(0);
});

it("dispose unmounts warm atoms and prevents later touches from recreating them", () => {
  const { cache, unmounted } = setup();

  expect(cache.touch(first)).toBe(true);
  cache.dispose();
  cache.dispose();

  expect(unmounted).toEqual([first]);
  expect(cache.touch(first)).toBe(false);
  expect(cache.size).toBe(0);
});

it("debounces hover and focus intent and cancels it on leave", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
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
  intent.handlers.onFocus();
  intent.cancel();
  vi.advanceTimersByTime(200);
  expect(touches).toEqual(["touch"]);
});
