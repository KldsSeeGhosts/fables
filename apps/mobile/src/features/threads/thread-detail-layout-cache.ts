import type { NativeLayoutMetrics, ReservedRegion } from "../../lib/reserved-regions";

const LAYOUT_CACHE_LIMIT = 8;
const COMPOSER_HEIGHT_CACHE_LIMIT = 16;

function windowKey(windowWidth: number, windowHeight: number): string {
  return `${Math.round(windowWidth)}x${Math.round(windowHeight)}`;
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
  const key = windowKey(windowWidth, windowHeight);
  const cached = nativeLayoutMetricsCache.get(key);
  if (!cached) return null;
  touchBounded(nativeLayoutMetricsCache, key, cached, LAYOUT_CACHE_LIMIT);
  return cached;
}

/** Returns the already-cached object for an identical report, so state updates can be strict no-ops. */
export function rememberNativeLayoutMetrics(
  windowWidth: number,
  windowHeight: number,
  metrics: NativeLayoutMetrics,
): NativeLayoutMetrics {
  const key = windowKey(windowWidth, windowHeight);
  const cached = nativeLayoutMetricsCache.get(key);
  if (cached && nativeLayoutMetricsEqual(cached, metrics)) {
    touchBounded(nativeLayoutMetricsCache, key, cached, LAYOUT_CACHE_LIMIT);
    return cached;
  }
  touchBounded(nativeLayoutMetricsCache, key, metrics, LAYOUT_CACHE_LIMIT);
  return metrics;
}

function composerHeightKey(duetLayout: boolean, windowWidth: number): string {
  return `${duetLayout ? "duet" : "thread"}:${Math.round(windowWidth)}`;
}

const restingComposerHeightCache = new Map<string, number>();

export function cachedRestingComposerHeight(
  duetLayout: boolean,
  windowWidth: number,
): number | null {
  const key = composerHeightKey(duetLayout, windowWidth);
  const cached = restingComposerHeightCache.get(key);
  if (cached === undefined) return null;
  touchBounded(restingComposerHeightCache, key, cached, COMPOSER_HEIGHT_CACHE_LIMIT);
  return cached;
}

export function rememberRestingComposerHeight(
  duetLayout: boolean,
  windowWidth: number,
  height: number,
): void {
  if (!Number.isFinite(height) || height <= 0) return;
  const key = composerHeightKey(duetLayout, windowWidth);
  touchBounded(restingComposerHeightCache, key, height, COMPOSER_HEIGHT_CACHE_LIMIT);
}

export function composerHeightWithinNoise(left: number, right: number): boolean {
  return Math.abs(left - right) <= 1;
}
