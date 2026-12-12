export function workspaceInspectorPresentation(input: {
  readonly hasColumn: boolean;
  readonly visible: boolean;
  readonly routeKey: string | undefined;
  readonly requestRouteKey: string | null;
  readonly adaptsInNativeSplit?: boolean;
}): "native" | "column" | "sheet" | "closed" {
  if (!input.visible) return "closed";
  const requested = input.routeKey !== undefined && input.routeKey === input.requestRouteKey;
  // UIKit can move the inspector into a modal before the window metrics reach JS.
  if (input.adaptsInNativeSplit) return requested ? "native" : "closed";
  if (input.hasColumn) return "column";
  return requested ? "sheet" : "closed";
}

export function workspaceInspectorSwipeAction(input: {
  readonly presentation: ReturnType<typeof workspaceInspectorPresentation>;
  readonly hasColumn: boolean;
  readonly canSwipeOpen: boolean;
}): "open" | undefined {
  return input.hasColumn && input.canSwipeOpen && input.presentation === "closed"
    ? "open"
    : undefined;
}
