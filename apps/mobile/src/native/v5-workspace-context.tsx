import { createContext, useEffect, useRef } from "react";

import type { InspectorContent } from "../features/layout/inspector-panes";
import type { NativeLayoutMetrics } from "../lib/reserved-regions";

export const NativeWorkspaceModeContext = createContext(false);
/**
 * Each workspace tab slot renders the same routes, so header options a screen sets are kept per
 * slot (by route key) instead of on the shared route: a slot's header then never shows options
 * another slot set, and switching tabs has nothing left to update.
 */
export interface WorkspaceSlotOptions {
  readonly byRoute: ReadonlyMap<string, object>;
  readonly set: (routeKey: string, options: object) => void;
  readonly release: (routeKey: string) => void;
}
export const WorkspaceSlotOptionsContext = createContext<WorkspaceSlotOptions | null>(null);

/**
 * Releases slot entries only after the native stack projection stops retaining their routes.
 * Render cannot mutate the slot store, and an unmount cleanup would fire for the whole retained tab,
 * so the owner compares committed route keys after each commit.
 */
export function useReleaseWorkspaceSlotOptions(
  slot: WorkspaceSlotOptions | null,
  routes: ReadonlyArray<{ readonly key: string }>,
  primaryKey?: string,
): void {
  const rendered = useRef<ReadonlySet<string> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes the external slot store after its native stack stops retaining a route; render cannot write there
  useEffect(() => {
    const current = new Set(routes.map((route) => route.key));
    if (primaryKey !== undefined) current.add(primaryKey);
    const previous = rendered.current;
    rendered.current = current;
    if (!slot || !previous) return;
    for (const key of previous) {
      if (!current.has(key)) slot.release(key);
    }
  }, [slot, routes, primaryKey]);
}

/** A route's options with whatever its screens set within this slot on top. */
export function slotScreenOptions<Options extends object>(
  slot: WorkspaceSlotOptions | null,
  routeKey: string | undefined,
  options: Options,
): Options {
  const own = routeKey === undefined ? undefined : slot?.byRoute.get(routeKey);
  return own ? { ...options, ...own } : options;
}

/** Retained tabs must not update another tab's navigation options. */
export const NativeWorkspaceTabActivityContext = createContext<{
  readonly active: boolean;
  readonly isActive: () => boolean;
  /**
   * A tab not shown yet mounts only its header, so UIKit can put it in the window once before
   * the first visit; it writes header options while inactive and loads nothing.
   */
  readonly headerOnly?: boolean;
} | null>(null);
/**
 * What the shown workspace tab measured per column. UIKit lays out bars and safe areas only for
 * the selected tab, so a tab that hasn't been shown yet starts from these instead.
 */
export const WorkspaceColumnMetricsContext = createContext<{
  readonly byColumn: ReadonlyMap<string, NativeLayoutMetrics>;
  readonly publish: (column: string, metrics: NativeLayoutMetrics) => void;
} | null>(null);
export const NativePrimaryColumnContext = createContext<{
  readonly presented: boolean;
  readonly selectedThreadKey: string | null;
  readonly selectedPullRequestKey: string | null;
  readonly selectedIssueKey: string | null;
} | null>(null);
export const NativeWorkspaceInspectorContext = createContext<{
  readonly content: InspectorContent | undefined;
  readonly visible: boolean;
  readonly resizable?: boolean;
  readonly adaptsInNativeSplit?: boolean;
  readonly onClose?: () => void;
  readonly onSwipeOpen?: (() => void) | undefined;
}>({ content: undefined, visible: false });
