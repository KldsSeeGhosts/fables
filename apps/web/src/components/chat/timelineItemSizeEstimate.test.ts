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
  it("averages valid measured rows and clamps the result", () => {
    expect(averageMeasuredTimelineItemSize([100, 200, 200, 200, Infinity])).toBe(175);
    expect(averageMeasuredTimelineItemSize([12])).toBe(60);
    expect(averageMeasuredTimelineItemSize([1200])).toBe(600);
    expect(averageMeasuredTimelineItemSize([0, Number.NaN])).toBeNull();
  });

  it("caches measurements by thread identity and rounded viewport width", () => {
    clearMeasuredTimelineItemSizesForTest();
    expect(timelineItemSizeCacheKey("env:thread", 900.49)).toBe("env:thread:900");
    expect(timelineItemSizeCacheKey("env:thread", 900.5)).toBe("env:thread:901");

    expect(writeMeasuredTimelineItemSize("env:thread", 900.49, [170, 190])).toBe(180);
    expect(readMeasuredTimelineItemSize("env:thread", 900.49)).toBe(180);
    expect(readMeasuredTimelineItemSize("env:thread", 901.4)).toBeNull();
    expect(readMeasuredTimelineItemSize("env:other", 900.49)).toBeNull();
    expect(readMeasuredTimelineItemSize("env:thread", 0)).toBeNull();
  });

  it("keeps the measured-size cache bounded", () => {
    clearMeasuredTimelineItemSizesForTest();
    for (let index = 0; index < TIMELINE_MEASURED_ITEM_SIZE_CACHE_ENTRIES; index += 1) {
      writeMeasuredTimelineItemSize(`env:thread-${index}`, 900, [100 + index]);
    }

    expect(readMeasuredTimelineItemSize("env:thread-0", 900)).toBe(100);
    writeMeasuredTimelineItemSize("env:new", 900, [210]);
    expect(readMeasuredTimelineItemSize("env:thread-1", 900)).toBeNull();
    expect(readMeasuredTimelineItemSize("env:thread-0", 900)).toBe(100);
    expect(readMeasuredTimelineItemSize("env:new", 900)).toBe(210);
  });

  it("uses measured sizes before the Duet and standard fallbacks", () => {
    expect(resolveTimelineEstimatedItemSize(137, true)).toBe(137);
    expect(resolveTimelineEstimatedItemSize(null, true)).toBe(220);
    expect(resolveTimelineEstimatedItemSize(null, false)).toBe(120);
  });

  it("settles with a tight draw distance only outside find, citations and reading restores", () => {
    const settling = {
      settling: true,
      findActive: false,
      citationPending: false,
      restoringReadingPosition: false,
    };
    expect(resolveTimelineDrawDistance(settling)).toBe(TIMELINE_SETTLING_DRAW_DISTANCE);
    expect(resolveTimelineDrawDistance({ ...settling, settling: false })).toBe(
      TIMELINE_DRAW_DISTANCE,
    );
    expect(resolveTimelineDrawDistance({ ...settling, findActive: true })).toBe(
      TIMELINE_DRAW_DISTANCE,
    );
    expect(resolveTimelineDrawDistance({ ...settling, citationPending: true })).toBe(
      TIMELINE_DRAW_DISTANCE,
    );
    expect(resolveTimelineDrawDistance({ ...settling, restoringReadingPosition: true })).toBe(
      TIMELINE_DRAW_DISTANCE,
    );
  });
});
