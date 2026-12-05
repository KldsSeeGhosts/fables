import { describe, expect, it } from "vite-plus/test";

import type { NativeLayoutMetrics } from "../../lib/reserved-regions";
import {
  cachedNativeLayoutMetrics,
  cachedRestingComposerHeight,
  composerHeightWithinNoise,
  nativeLayoutMetricsEqual,
  rememberNativeLayoutMetrics,
  rememberRestingComposerHeight,
  restingComposerHeightKey,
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
  it("does not reuse a height across layout, inset, or typography changes", () => {
    const context = {
      duetLayout: true,
      layout: "expanded",
      deviceType: "duo-unfolded",
      windowWidth: 880,
      windowHeight: 830,
      paneWidth: 540,
      bottomInset: 34,
      baseFontSize: 14,
      fontScale: 1,
      fontFamily: "System",
    } as const;
    const key = restingComposerHeightKey(context);
    rememberRestingComposerHeight(key, 91.5);

    expect(cachedRestingComposerHeight(key)).toBe(91.5);
    for (const changed of [
      { ...context, duetLayout: false },
      { ...context, layout: "medium" as const },
      { ...context, deviceType: "duo-folded" },
      { ...context, windowWidth: 834 },
      { ...context, paneWidth: 510 },
      { ...context, bottomInset: 20 },
      { ...context, fontScale: 1.3 },
      { ...context, baseFontSize: 16 },
    ]) {
      expect(cachedRestingComposerHeight(restingComposerHeightKey(changed))).toBeNull();
    }

    rememberRestingComposerHeight(key, 92.5);
    expect(cachedRestingComposerHeight(key)).toBe(91.5);
    rememberRestingComposerHeight(key, 93);
    expect(cachedRestingComposerHeight(key)).toBe(93);
  });

  it("treats one point or less as measurement noise", () => {
    expect(composerHeightWithinNoise(91, 92)).toBe(true);
    expect(composerHeightWithinNoise(91, 92.01)).toBe(false);
  });
});
