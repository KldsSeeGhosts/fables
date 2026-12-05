import { HeaderHeightContext } from "@react-navigation/elements";
import { use, useEffect, useState } from "react";
import { Platform, useWindowDimensions } from "react-native";

import { useAdaptiveWorkspaceLayout } from "../../features/layout/adaptive-workspace-context";
import { NATIVE_MAIL_SEARCH_TOOLBAR_CONTENT_INSET } from "../../features/layout/native-mail-search-toolbar";
import { useNativeMailSearchToolbar } from "../../native/use-native-mail-search-toolbar";
import type { AppBarSearch } from "./AppBar.types";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { IOS_NAV_BAR_HEIGHT } from "../../lib/layoutMetrics";
import {
  useNativeColumnLayoutMetrics,
  useWindowSafeAreaInsets,
} from "../../native/native-layout-metrics";
import { useToolbarLayout } from "./useToolbarLayout";

/**
 * How far below the screen's top edge its AppBar ends: where content that scrolls under a
 * translucent bar starts, and where an overlay pinned under the bar goes. Measured by the native
 * column or stack on iOS; Android draws the bar in-tree from the toolbar geometry.
 */
export function useBarInset(): number {
  const headerHeight = use(HeaderHeightContext);
  const columnMetrics = useNativeColumnLayoutMetrics();
  const insets = useSafeAreaInsets();
  const toolbar = useToolbarLayout();
  if (Platform.OS === "android") {
    return toolbar.paddingTop + toolbar.height + toolbar.paddingBottom;
  }
  return headerHeight ?? columnMetrics?.safeArea.top ?? insets.top + IOS_NAV_BAR_HEIGHT;
}

/**
 * How far the bar covers the top of the body below it: the bar inset where the body runs under
 * the iOS bar, 0 on Android, where the bar sits above the body in flow.
 */
export function useBarOverlap(): number {
  const barInset = useBarInset();
  return Platform.OS === "android" ? 0 : barInset;
}

const EXPANDED_BAR_OVERLAP_CACHE_LIMIT = 8;
const expandedBarOverlapCache = new Map<string, number>();

function rememberExpandedBarOverlap(key: string, overlap: number): void {
  const cached = expandedBarOverlapCache.get(key) ?? 0;
  if (overlap <= cached) return;
  expandedBarOverlapCache.delete(key);
  expandedBarOverlapCache.set(key, overlap);
  if (expandedBarOverlapCache.size > EXPANDED_BAR_OVERLAP_CACHE_LIMIT) {
    const oldest = expandedBarOverlapCache.keys().next().value;
    if (oldest !== undefined) expandedBarOverlapCache.delete(oldest);
  }
}

/**
 * Reserve the expanded bar's space even while UIKit minimizes it during a scroll. The measured
 * overlap is cached per window size across remounts, so a warm-opened screen starts at the
 * expanded measurement instead of jumping when the bar finishes laying out.
 */
export function useExpandedBarOverlap(overlap: number, scope: string | null): number {
  const { width, height } = useWindowDimensions();
  const safeAreaTop = useWindowSafeAreaInsets()?.top ?? 0;
  const key =
    Platform.OS === "ios" && scope !== null
      ? `${scope}:${Math.round(width)}x${Math.round(height)}:${safeAreaTop}`
      : null;
  const [expanded, setExpanded] = useState(() => ({
    key,
    observed: overlap,
    peak: key === null ? 0 : Math.max(expandedBarOverlapCache.get(key) ?? 0, overlap),
  }));
  let peak = expanded.peak;
  if (expanded.key !== key) {
    // UIKit can keep reporting the old height for the first render after a resize.
    peak =
      key === null
        ? 0
        : Math.max(
            expandedBarOverlapCache.get(key) ?? 0,
            overlap === expanded.observed ? 0 : overlap,
          );
    setExpanded({ key, observed: overlap, peak });
  } else if (key !== null && overlap !== expanded.observed) {
    peak = Math.max(peak, overlap);
    setExpanded({ key, observed: overlap, peak });
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the module-level overlap cache in step with the measured bar so later remounts seed from it
  useEffect(() => {
    if (key !== null) rememberExpandedBarOverlap(key, peak);
  }, [key, peak]);
  return peak || overlap;
}

/**
 * The content's top safe area under the AppBar: the height of the iOS bar its column lays content
 * under, glass or solid, and zero on Android, where the bar sits in flow. For manual scroll
 * content insets.
 */
export function useContentTopInset(): number {
  const insets = useSafeAreaInsets();
  const columnMetrics = useNativeColumnLayoutMetrics();
  return Platform.OS === "ios" ? (columnMetrics?.safeArea.top ?? insets.top) : 0;
}

/** The content's bottom safe area on iOS, which a list with manual insets must add itself. */
export function useContentBottomInset(): number {
  const insets = useSafeAreaInsets();
  const columnMetrics = useNativeColumnLayoutMetrics();
  return Platform.OS === "ios" ? (columnMetrics?.safeArea.bottom ?? insets.bottom) : 0;
}

/** How much of the screen's bottom edge an AppBar `search` covers: iOS's bottom search toolbar. */
export function useSearchToolbarInset(search: AppBarSearch | undefined): number {
  const { layout } = useAdaptiveWorkspaceLayout();
  const usesNativeMailSearchToolbar = useNativeMailSearchToolbar();
  return search !== undefined &&
    (search.compactToolbar ?? !layout.usesSplitView) &&
    usesNativeMailSearchToolbar
    ? NATIVE_MAIL_SEARCH_TOOLBAR_CONTENT_INSET
    : 0;
}

/** Where a sheet's scrolling content ends: clear of the bottom safe area, with a little room. */
export function useSheetContentBottomInset(): number {
  const insets = useSafeAreaInsets();
  const columnMetrics = useNativeColumnLayoutMetrics();
  return Platform.OS === "ios"
    ? (columnMetrics?.safeArea.bottom ?? insets.bottom) + 8
    : Math.max(insets.bottom, 18) + 18;
}

/** The bottom safe area a list in a sheet pads itself: Android's, which its sheets don't adjust for. */
export function useUnadjustedBottomInset(): number {
  const insets = useSafeAreaInsets();
  return Platform.OS === "android" ? insets.bottom : 0;
}
