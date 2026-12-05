import { describe, expect, it } from "vite-plus/test";

import {
  cachedThreadFeedAverageItemSize,
  measuredThreadFeedAverageItemSize,
  rememberThreadFeedAverageItemSize,
  resolveThreadFeedDrawDistance,
  THREAD_FEED_DRAW_DISTANCE,
  THREAD_FEED_SETTLING_DRAW_DISTANCE,
  threadFeedAverageItemSizeKey,
  touchThreadFeedAverageItemSize,
} from "./thread-feed-item-size";

describe("thread feed draw distance", () => {
  it("stays tight only while an ordinary open is settling", () => {
    expect(resolveThreadFeedDrawDistance(true, false)).toBe(THREAD_FEED_SETTLING_DRAW_DISTANCE);
    expect(resolveThreadFeedDrawDistance(false, false)).toBe(THREAD_FEED_DRAW_DISTANCE);
  });

  it("keeps full lookahead for a message jump even while it is settling", () => {
    expect(resolveThreadFeedDrawDistance(true, true)).toBe(THREAD_FEED_DRAW_DISTANCE);
    expect(resolveThreadFeedDrawDistance(false, true)).toBe(THREAD_FEED_DRAW_DISTANCE);
  });
});

describe("thread feed average item size cache", () => {
  it("keys sizes by thread, rounded content width, and font scale", () => {
    expect(threadFeedAverageItemSizeKey("env:thread", 390.4, 1.004)).toBe("env:thread:390:100");
    expect(threadFeedAverageItemSizeKey("env:thread", 390.5, 1.006)).toBe("env:thread:391:101");
  });

  it("weights measured row types by their measurement counts", () => {
    expect(
      measuredThreadFeedAverageItemSize({
        "message:user": { average: 100, count: 3 },
        "message:assistant": { average: 300, count: 1 },
      }),
    ).toBe(150);
  });

  it("evicts the least recently used entry beyond 32 entries", () => {
    for (let index = 0; index < 32; index += 1) {
      rememberThreadFeedAverageItemSize(`lru:${index}`, 100 + index);
    }
    touchThreadFeedAverageItemSize("lru:0");
    rememberThreadFeedAverageItemSize("lru:evict", 200);

    expect(cachedThreadFeedAverageItemSize("lru:0")).toBe(100);
    expect(cachedThreadFeedAverageItemSize("lru:1")).toBeNull();
    expect(cachedThreadFeedAverageItemSize("lru:evict")).toBe(200);
  });

  it("clamps stored sizes into the dynamic row range", () => {
    rememberThreadFeedAverageItemSize("clamp:low", 10);
    rememberThreadFeedAverageItemSize("clamp:high", 1000);
    expect(cachedThreadFeedAverageItemSize("clamp:low")).toBe(48);
    expect(cachedThreadFeedAverageItemSize("clamp:high")).toBe(800);
  });

  it("does not store invalid measurements", () => {
    rememberThreadFeedAverageItemSize("invalid:zero", 0);
    rememberThreadFeedAverageItemSize("invalid:nan", Number.NaN);
    expect(cachedThreadFeedAverageItemSize("invalid:zero")).toBeNull();
    expect(cachedThreadFeedAverageItemSize("invalid:nan")).toBeNull();
  });
});
