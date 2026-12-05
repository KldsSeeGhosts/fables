import type { NativeLayoutMetrics, ReservedRegion } from "../../lib/reserved-regions";
import type { LayoutVariant } from "../../lib/layout";

const LAYOUT_CACHE_LIMIT = 8;
const COMPOSER_HEIGHT_CACHE_LIMIT = 16;

export function nativeLayoutWindowKey(windowWidth: number, windowHeight: number): string {
  return `${windowWidth}x${windowHeight}`;
}

function touchBounded<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  if (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function reservedRegionEqual(left: ReservedRegion, right: ReservedRegion): boolean {
  return (
    left.kind === right.kind &&
    Object.is(left.x, right.x) &&
    Object.is(left.y, right.y) &&
    Object.is(left.width, right.width) &&
    Object.is(left.height, right.height)
  );
}

export function nativeLayoutMetricsEqual(
  left: NativeLayoutMetrics,
  right: NativeLayoutMetrics,
): boolean {
  return (
    Object.is(left.width, right.width) &&
    Object.is(left.height, right.height) &&
    Object.is(left.hasHinge, right.hasHinge) &&
    left.horizontalSizeClass === right.horizontalSizeClass &&
    left.verticalBarEdge === right.verticalBarEdge &&
    Object.is(left.safeArea.top, right.safeArea.top) &&
    Object.is(left.safeArea.bottom, right.safeArea.bottom) &&
    Object.is(left.safeArea.left, right.safeArea.left) &&
    Object.is(left.safeArea.right, right.safeArea.right) &&
    left.reservedRegions.length === right.reservedRegions.length &&
    left.reservedRegions.every((region, index) =>
      reservedRegionEqual(region, right.reservedRegions[index]!),
    ) &&
    Object.is(left.bottomBarInset, right.bottomBarInset)
  );
}

const nativeLayoutMetricsCache = new Map<string, NativeLayoutMetrics>();

export function cachedNativeLayoutMetrics(
  windowWidth: number,
  windowHeight: number,
): NativeLayoutMetrics | null {
  return nativeLayoutMetricsCache.get(nativeLayoutWindowKey(windowWidth, windowHeight)) ?? null;
}

/** Returns the already-cached object for an identical report, so state updates can be strict no-ops. */
export function rememberNativeLayoutMetrics(
  windowWidth: number,
  windowHeight: number,
  metrics: NativeLayoutMetrics,
): NativeLayoutMetrics {
  const key = nativeLayoutWindowKey(windowWidth, windowHeight);
  const cached = nativeLayoutMetricsCache.get(key);
  if (cached && nativeLayoutMetricsEqual(cached, metrics)) {
    touchBounded(nativeLayoutMetricsCache, key, cached, LAYOUT_CACHE_LIMIT);
    return cached;
  }
  touchBounded(nativeLayoutMetricsCache, key, metrics, LAYOUT_CACHE_LIMIT);
  return metrics;
}

export function restingComposerHeightKey(context: {
  readonly duetLayout: boolean;
  readonly layout: LayoutVariant;
  readonly deviceType: string;
  readonly windowWidth: number;
  readonly windowHeight: number;
  readonly paneWidth: number | null;
  readonly bottomInset: number;
  readonly baseFontSize: number;
  readonly fontScale: number;
  readonly fontFamily: string;
}): string {
  return JSON.stringify([
    context.duetLayout,
    context.layout,
    context.deviceType,
    context.windowWidth,
    context.windowHeight,
    context.paneWidth,
    context.bottomInset,
    context.baseFontSize,
    context.fontScale,
    context.fontFamily,
  ]);
}

const restingComposerHeightCache = new Map<string, number>();

export function cachedRestingComposerHeight(key: string): number | null {
  return restingComposerHeightCache.get(key) ?? null;
}

export function rememberRestingComposerHeight(key: string, height: number): void {
  if (!Number.isFinite(height) || height <= 0) return;
  const cached = restingComposerHeightCache.get(key);
  if (cached !== undefined && composerHeightWithinNoise(cached, height)) return;
  touchBounded(restingComposerHeightCache, key, height, COMPOSER_HEIGHT_CACHE_LIMIT);
}

export function composerHeightWithinNoise(left: number, right: number): boolean {
  return Math.abs(left - right) <= 1;
}
