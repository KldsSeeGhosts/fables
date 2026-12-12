import { expect, it } from "vite-plus/test";

import { deriveFileInspectorPaneLayout, deriveLayout } from "../../lib/layout";
import type { NativeLayoutMetrics } from "../../lib/reserved-regions";
import {
  workspaceInspectorPresentation,
  workspaceInspectorSwipeAction,
} from "./workspace-inspector-presentation";

it("keeps the same native inspector through fold and unfold, including mismatched metrics", () => {
  const wide = { width: 951, height: 669, horizontalSizeClass: "regular" } as const;
  const folded = { width: 466, height: 678, horizontalSizeClass: "compact" } as const;
  const open = {
    visible: true,
    routeKey: "duet",
    requestRouteKey: "duet",
    adaptsInNativeSplit: true,
  };
  const present = (
    geometry: Pick<NativeLayoutMetrics, "width" | "height" | "horizontalSizeClass">,
    request = open,
  ) => {
    const nativeMetrics = {
      ...geometry,
      hasHinge: true,
      verticalBarEdge: "right" as const,
      safeArea: { top: 0, bottom: 34, left: 0, right: 84 },
      reservedRegions: [],
    };
    const layout = deriveLayout({ ...geometry, nativeMetrics, nativeWorkspace: true });
    const column = deriveFileInspectorPaneLayout({ layout, viewportWidth: geometry.width });
    return workspaceInspectorPresentation({ ...request, hasColumn: column.supported });
  };

  expect([
    present(wide),
    present({ ...wide, horizontalSizeClass: "compact" }),
    present(folded),
    present({ ...folded, horizontalSizeClass: "regular" }),
    present({ ...wide, width: 669, height: 951 }),
    present(wide),
  ]).toEqual(["native", "native", "native", "native", "native", "native"]);
  expect(present(folded, { ...open, visible: false })).toBe("closed");
  expect(present(folded, { ...open, routeKey: "other" })).toBe("closed");
  expect(present(folded, { ...open, adaptsInNativeSplit: false })).toBe("sheet");
});

it("lets a wide Duet thread reveal its inspector before either button has been pressed", () => {
  const initial = workspaceInspectorPresentation({
    hasColumn: true,
    visible: false,
    routeKey: "duet",
    requestRouteKey: null,
  });
  expect(initial).toBe("closed");
  expect(
    workspaceInspectorSwipeAction({
      presentation: initial,
      hasColumn: true,
      canSwipeOpen: true,
    }),
  ).toBe("open");

  const opened = workspaceInspectorPresentation({
    hasColumn: true,
    visible: true,
    routeKey: "duet",
    requestRouteKey: "duet",
    adaptsInNativeSplit: true,
  });
  expect(opened).toBe("native");
  expect(
    workspaceInspectorSwipeAction({
      presentation: opened,
      hasColumn: true,
      canSwipeOpen: true,
    }),
  ).toBeUndefined();
});

it("moves a requested panel between the compact sheet and wide column for the same thread", () => {
  const opened = { visible: true, routeKey: "duet", requestRouteKey: "duet" };
  const compact = workspaceInspectorPresentation({ ...opened, hasColumn: false });
  expect(compact).toBe("sheet");
  expect(
    workspaceInspectorSwipeAction({
      presentation: compact,
      hasColumn: false,
      canSwipeOpen: true,
    }),
  ).toBeUndefined();
  expect(workspaceInspectorPresentation({ ...opened, hasColumn: true })).toBe("column");
  expect(workspaceInspectorPresentation({ ...opened, hasColumn: false, routeKey: "other" })).toBe(
    "closed",
  );
  expect(workspaceInspectorPresentation({ ...opened, hasColumn: false, visible: false })).toBe(
    "closed",
  );
});

it("keeps ordinary inspector actions available and does not opt them into edge reveal", () => {
  expect(
    workspaceInspectorPresentation({
      hasColumn: true,
      visible: true,
      routeKey: "ordinary",
      requestRouteKey: null,
    }),
  ).toBe("column");
  expect(
    workspaceInspectorSwipeAction({
      presentation: "closed",
      hasColumn: true,
      canSwipeOpen: false,
    }),
  ).toBeUndefined();
});
