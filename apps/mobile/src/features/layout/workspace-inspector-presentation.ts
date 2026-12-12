export function workspaceInspectorPresentation(input: {
  readonly hasColumn: boolean;
  readonly visible: boolean;
  readonly routeKey: string | undefined;
  readonly sheetRouteKey: string | null;
}): "column" | "sheet" | "closed" {
  if (!input.visible) return "closed";
  if (input.hasColumn) return "column";
  return input.routeKey !== undefined && input.routeKey === input.sheetRouteKey
    ? "sheet"
    : "closed";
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
