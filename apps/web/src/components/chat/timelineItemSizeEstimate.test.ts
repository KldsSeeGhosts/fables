import { describe, expect, it } from "vite-plus/test";

import {
  TIMELINE_DRAW_DISTANCE,
  TIMELINE_MEASURED_ITEM_SIZE_CACHE_ENTRIES,
  TIMELINE_SETTLING_DRAW_DISTANCE,
  averageMeasuredTimelineItemSize,
  clearMeasuredTimelineItemSizesForTest,
  readMeasuredTimelineItemSize,
  resolveTimelineDrawDistance,
  resolveTimelineEstimatedItemSize,
  timelineItemSizeCacheKey,
  writeMeasuredTimelineItemSize,
} from "./timelineItemSizeEstimate";

describe("timeline item size estimates", () => {
  it("weights measured row types by their measured counts and clamps the result", () => {
    expect(
      averageMeasuredTimelineItemSize({
        short: { average: 100, count: 1 },
        long: { average: 200, count: 3 },
      }),
    ).toBeCloseTo(175);
    expect(
      averageMeasuredTimelineItemSize(
        {
          short: { average: 100, count: 1 },
          long: { average: 200, count: 3 },
        },
        new Set(["long"]),
      ),
    ).toBe(200);
    expect(averageMeasuredTimelineItemSize({ tiny: { average: 12, count: 2 } })).toBe(60);
    expect(averageMeasuredTimelineItemSize({ huge: { average: 1200, count: 2 } })).toBe(600);
    expect(
      averageMeasuredTimelineItemSize({
        empty: { average: 0, count: 0 },
        invalid: { average: Number.NaN, count: 1 },
      }),
    ).toBeNull();
  });

  it("caches measurements by thread identity and rounded viewport width", () => {
    clearMeasuredTimelineItemSizesForTest();
    expect(timelineItemSizeCacheKey("env:thread", 900.49)).toBe("env:thread:900");
    expect(timelineItemSizeCacheKey("env:thread", 900.5)).toBe("env:thread:901");

    expect(
      writeMeasuredTimelineItemSize("env:thread", 900.49, {
        message: { average: 180, count: 4 },
      }),
    ).toBe(180);
    expect(readMeasuredTimelineItemSize("env:thread", 900.49)).toBe(180);
    expect(readMeasuredTimelineItemSize("env:thread", 901.4)).toBeNull();
    expect(readMeasuredTimelineItemSize("env:other", 900.49)).toBeNull();
    expect(readMeasuredTimelineItemSize("env:thread", 0)).toBeNull();
  });

  it("keeps the measured-size cache bounded", () => {
    clearMeasuredTimelineItemSizesForTest();
    for (let index = 0; index <= TIMELINE_MEASURED_ITEM_SIZE_CACHE_ENTRIES; index += 1) {
      writeMeasuredTimelineItemSize(`env:thread-${index}`, 900, {
        message: { average: 100 + index, count: 1 },
      });
    }

    expect(readMeasuredTimelineItemSize("env:thread-0", 900)).toBeNull();
    expect(readMeasuredTimelineItemSize("env:thread-1", 900)).toBe(101);
    expect(
      readMeasuredTimelineItemSize(`env:thread-${TIMELINE_MEASURED_ITEM_SIZE_CACHE_ENTRIES}`, 900),
    ).toBe(100 + TIMELINE_MEASURED_ITEM_SIZE_CACHE_ENTRIES);
  });

  it("uses measured sizes before the Duet and standard fallbacks", () => {
    expect(resolveTimelineEstimatedItemSize(137, true)).toBe(137);
    expect(resolveTimelineEstimatedItemSize(null, true)).toBe(220);
    expect(resolveTimelineEstimatedItemSize(null, false)).toBe(120);
  });

  it("settles with a tight draw distance only outside find and citation jumps", () => {
    expect(
      resolveTimelineDrawDistance({ settling: true, findActive: false, citationPending: false }),
    ).toBe(TIMELINE_SETTLING_DRAW_DISTANCE);
    expect(
      resolveTimelineDrawDistance({ settling: false, findActive: false, citationPending: false }),
    ).toBe(TIMELINE_DRAW_DISTANCE);
    expect(
      resolveTimelineDrawDistance({ settling: true, findActive: true, citationPending: false }),
    ).toBe(TIMELINE_DRAW_DISTANCE);
    expect(
      resolveTimelineDrawDistance({ settling: true, findActive: false, citationPending: true }),
    ).toBe(TIMELINE_DRAW_DISTANCE);
  });
});
