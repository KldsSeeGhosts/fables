import { describe, expect, it } from "vite-plus/test";

import { measuredSvgDimensions, nextSvgCanvasSize } from "./measuredSvgSize";

describe("measuredSvgDimensions", () => {
  it("uses percentage dimensions until the host's first layout", () => {
    expect(measuredSvgDimensions(null)).toEqual({ width: "100%", height: "100%" });
  });

  it("uses numeric dimensions after layout and updates them on every resize", () => {
    const narrow = nextSvgCanvasSize(null, { width: 494, height: 28 });
    expect(measuredSvgDimensions(narrow)).toEqual({ width: 494, height: 28 });
    const wide = nextSvgCanvasSize(narrow, { width: 1065, height: 28 });
    expect(measuredSvgDimensions(wide)).toEqual({ width: 1065, height: 28 });
    expect(wide).not.toBe(narrow);
  });

  it("keeps the previous object when a repeated layout changes nothing", () => {
    const narrow = nextSvgCanvasSize(null, { width: 494, height: 28 });
    expect(nextSvgCanvasSize(narrow, { width: 494, height: 28 })).toBe(narrow);
  });
});
