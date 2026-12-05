import { describe, expect, it } from "vite-plus/test";

import type { NativeLayoutMetrics } from "../../lib/reserved-regions";
import {
  cachedNativeLayoutMetrics,
  cachedRestingComposerHeight,
  composerHeightWithinNoise,
  nativeLayoutMetricsEqual,
  rememberNativeLayoutMetrics,
  rememberRestingComposerHeight,
} from "./thread-detail-layout-cache";

function metrics(width: number, height: number, regionX = 0): NativeLayoutMetrics {
  return {
    width,
    height,
    hasHinge: false,
    horizontalSizeClass: "compact",
    verticalBarEdge: "none",
    safeArea: { top: 59, bottom: 34, left: 0, right: 0 },
    reservedRegions:
      regionX === 0 ? [] : [{ kind: "occlusion", x: regionX, y: 0, width: 40, height: 59 }],
    bottomBarInset: 0,
  };
}

describe("thread detail native layout metrics cache", () => {
  it("returns the cached object for a structurally identical report", () => {
    const first = metrics(393, 852);
    expect(rememberNativeLayoutMetrics(393, 852, first)).toBe(first);

    const copy = metrics(393, 852);
    expect(copy).not.toBe(first);
    expect(nativeLayoutMetricsEqual(first, copy)).toBe(true);
    expect(rememberNativeLayoutMetrics(393, 852, copy)).toBe(first);
    expect(cachedNativeLayoutMetrics(393, 852)).toBe(first);
  });

  it("updates when reserved geometry changes and separates window sizes", () => {
    const portrait = metrics(401, 854);
    const changed = metrics(401, 854, 300);
    expect(rememberNativeLayoutMetrics(401, 854, portrait)).toBe(portrait);
    expect(rememberNativeLayoutMetrics(401, 854, changed)).toBe(changed);
    expect(cachedNativeLayoutMetrics(401, 854)).toBe(changed);

    const landscape = metrics(854, 401);
    expect(cachedNativeLayoutMetrics(854, 401)).toBeNull();
    expect(rememberNativeLayoutMetrics(854, 401, landscape)).toBe(landscape);
    expect(cachedNativeLayoutMetrics(401, 854)).toBe(changed);
    expect(cachedNativeLayoutMetrics(854, 401)).toBe(landscape);
  });

  it("detects nested safe area and region differences", () => {
    const base = metrics(402, 856, 120);
    expect(nativeLayoutMetricsEqual(base, { ...base, bottomBarInset: 12 })).toBe(false);
    expect(
      nativeLayoutMetricsEqual(base, {
        ...base,
        safeArea: { ...base.safeArea, bottom: 20 },
      }),
    ).toBe(false);
    expect(
      nativeLayoutMetricsEqual(base, {
        ...base,
        reservedRegions: [{ ...base.reservedRegions[0]!, width: 41 }],
      }),
    ).toBe(false);
  });
});

describe("resting composer height cache", () => {
  it("keys heights by layout and width", () => {
    rememberRestingComposerHeight(true, 393, 91.5);
    rememberRestingComposerHeight(false, 393, 84);

    expect(cachedRestingComposerHeight(true, 393)).toBe(91.5);
    expect(cachedRestingComposerHeight(false, 393)).toBe(84);
    expect(cachedRestingComposerHeight(true, 834)).toBeNull();
  });

  it("treats one point or less as measurement noise", () => {
    expect(composerHeightWithinNoise(91, 92)).toBe(true);
    expect(composerHeightWithinNoise(91, 92.01)).toBe(false);
  });
});
