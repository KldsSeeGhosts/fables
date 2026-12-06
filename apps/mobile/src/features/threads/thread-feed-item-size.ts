import type { LegendListAverageItemSize } from "@legendapp/list/react-native";

import { THREAD_WORK_ROW_MIN_HEIGHT } from "../../lib/layout";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";

// Content-driven rows must be measured by LegendList: returning a fixed size
// makes the list skip native measurement entirely.
const TURN_FOLD_HEIGHT = 42;
const WORK_GROUP_TOGGLE_HEIGHT = THREAD_WORK_ROW_MIN_HEIGHT;

export function resolveThreadFeedFixedItemSize(
  entryType: ThreadFeedEntry["type"],
): number | undefined {
  switch (entryType) {
    case "run-fold":
      return TURN_FOLD_HEIGHT;
    case "work-toggle":
      return WORK_GROUP_TOGGLE_HEIGHT;
    case "activity-group":
    case "message":
      return undefined;
  }
}

export const THREAD_FEED_DRAW_DISTANCE = 500;
export const THREAD_FEED_SETTLING_DRAW_DISTANCE = 50;

/** Keep a jump's full lookahead; a normal warm open only needs the rows that land at the end. */
export function resolveThreadFeedDrawDistance(settling: boolean, jumping: boolean): number {
  return settling && !jumping ? THREAD_FEED_SETTLING_DRAW_DISTANCE : THREAD_FEED_DRAW_DISTANCE;
}

const AVERAGE_ITEM_SIZE_CACHE_LIMIT = 32;
const MIN_AVERAGE_ITEM_SIZE = 48;
const MAX_AVERAGE_ITEM_SIZE = 800;

export function threadFeedAverageItemSizeKey(
  feedThreadKey: string,
  contentWidth: number,
  fontScale: number,
): string {
  return `${feedThreadKey}:${Math.round(contentWidth)}:${Math.round(fontScale * 100)}`;
}

function clampAverageItemSize(size: number): number {
  return Math.min(MAX_AVERAGE_ITEM_SIZE, Math.max(MIN_AVERAGE_ITEM_SIZE, size));
}

/** Weighted across the dynamic row types whose native measurements LegendList averages. */
export function measuredThreadFeedAverageItemSize(
  sizes: Readonly<Record<string, LegendListAverageItemSize>>,
): number | null {
  let total = 0;
  let count = 0;
  for (const size of Object.values(sizes)) {
    if (
      !Number.isFinite(size.average) ||
      !Number.isFinite(size.count) ||
      size.average <= 0 ||
      size.count <= 0
    ) {
      continue;
    }
    total += size.average * size.count;
    count += size.count;
  }
  return count === 0 ? null : clampAverageItemSize(total / count);
}

const averageItemSizeCache = new Map<string, number>();

function touchAverageItemSize(key: string, size: number): void {
  if (averageItemSizeCache.has(key)) averageItemSizeCache.delete(key);
  averageItemSizeCache.set(key, size);
  if (averageItemSizeCache.size > AVERAGE_ITEM_SIZE_CACHE_LIMIT) {
    const oldest = averageItemSizeCache.keys().next().value;
    if (oldest !== undefined) averageItemSizeCache.delete(oldest);
  }
}

export function cachedThreadFeedAverageItemSize(key: string): number | null {
  return averageItemSizeCache.get(key) ?? null;
}

export function touchThreadFeedAverageItemSize(key: string): void {
  const size = averageItemSizeCache.get(key);
  if (size !== undefined) touchAverageItemSize(key, size);
}

export function rememberThreadFeedAverageItemSize(key: string, size: number): void {
  if (!Number.isFinite(size) || size <= 0) return;
  touchAverageItemSize(key, clampAverageItemSize(size));
}
