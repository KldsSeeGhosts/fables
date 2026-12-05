import type { LegendListAverageItemSize } from "@legendapp/list/react";

import { LRUCache } from "~/lib/lruCache";

export const TIMELINE_DRAW_DISTANCE = 250;
export const TIMELINE_SETTLING_DRAW_DISTANCE = 60;
export const TIMELINE_MEASURED_ITEM_SIZE_CACHE_ENTRIES = 32;

const MIN_MEASURED_ITEM_SIZE = 60;
const MAX_MEASURED_ITEM_SIZE = 600;

const measuredItemSizes = new LRUCache<number>(
  TIMELINE_MEASURED_ITEM_SIZE_CACHE_ENTRIES,
  TIMELINE_MEASURED_ITEM_SIZE_CACHE_ENTRIES * 8,
);

export function timelineItemSizeCacheKey(identityKey: string, viewportWidth: number): string {
  return `${identityKey}:${Math.round(viewportWidth)}`;
}

export function averageMeasuredTimelineItemSize(
  sizes: Record<string, LegendListAverageItemSize>,
  itemTypes?: ReadonlySet<string>,
): number | null {
  let totalSize = 0;
  let totalCount = 0;
  for (const [itemType, size] of Object.entries(sizes)) {
    if (itemTypes !== undefined && !itemTypes.has(itemType)) continue;
    if (!Number.isFinite(size.average) || size.average <= 0 || size.count <= 0) continue;
    totalSize += size.average * size.count;
    totalCount += size.count;
  }
  if (totalCount === 0) return null;
  return Math.min(MAX_MEASURED_ITEM_SIZE, Math.max(MIN_MEASURED_ITEM_SIZE, totalSize / totalCount));
}

export function readMeasuredTimelineItemSize(
  identityKey: string,
  viewportWidth: number,
): number | null {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return null;
  return measuredItemSizes.get(timelineItemSizeCacheKey(identityKey, viewportWidth));
}

export function writeMeasuredTimelineItemSize(
  identityKey: string,
  viewportWidth: number,
  sizes: Record<string, LegendListAverageItemSize>,
  itemTypes?: ReadonlySet<string>,
): number | null {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return null;
  const average = averageMeasuredTimelineItemSize(sizes, itemTypes);
  if (average === null) return null;
  measuredItemSizes.set(timelineItemSizeCacheKey(identityKey, viewportWidth), average, 8);
  return average;
}

export function resolveTimelineEstimatedItemSize(
  measuredSize: number | null,
  isDuet: boolean,
): number {
  return measuredSize ?? (isDuet ? 220 : 120);
}

export function resolveTimelineDrawDistance(input: {
  readonly settling: boolean;
  readonly findActive: boolean;
  readonly citationPending: boolean;
}): number {
  return input.settling && !input.findActive && !input.citationPending
    ? TIMELINE_SETTLING_DRAW_DISTANCE
    : TIMELINE_DRAW_DISTANCE;
}

export function clearMeasuredTimelineItemSizesForTest(): void {
  measuredItemSizes.clear();
}
