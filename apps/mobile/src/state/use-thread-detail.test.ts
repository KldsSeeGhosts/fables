import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  DUET_WARM_CACHE_TTL_MS,
  pruneDuetWarmCacheEntries,
  updateDuetWarmCacheEntries,
} from "./duetThreadWarmCache";

const ref = (threadId: string) => ({
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make(threadId),
});

it("keeps the three most recent Duet threads and expires them after thirty seconds", () => {
  let entries = updateDuetWarmCacheEntries([], ref("a"), 1_000);
  entries = updateDuetWarmCacheEntries(entries, ref("b"), 2_000);
  entries = updateDuetWarmCacheEntries(entries, ref("c"), 3_000);
  entries = updateDuetWarmCacheEntries(entries, ref("d"), 4_000);

  expect(entries.map((entry) => entry.key)).toEqual(["env:d", "env:c", "env:b"]);
  expect(entries[0]?.expiresAt).toBe(4_000 + DUET_WARM_CACHE_TTL_MS);

  entries = updateDuetWarmCacheEntries(entries, ref("c"), 5_000);
  expect(entries.map((entry) => entry.key)).toEqual(["env:c", "env:d", "env:b"]);
  expect(pruneDuetWarmCacheEntries(entries, 35_001).map((entry) => entry.key)).toEqual([]);
});
