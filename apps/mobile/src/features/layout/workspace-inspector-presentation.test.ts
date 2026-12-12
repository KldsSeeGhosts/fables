import { expect, it } from "vite-plus/test";

import {
  workspaceInspectorPresentation,
  workspaceInspectorSwipeAction,
} from "./workspace-inspector-presentation";

it("lets a wide Duet thread reveal its inspector before either button has been pressed", () => {
  const initial = workspaceInspectorPresentation({
    hasColumn: true,
    visible: false,
    routeKey: "duet",
    sheetRouteKey: null,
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
    sheetRouteKey: "duet",
  });
  expect(opened).toBe("column");
  expect(
    workspaceInspectorSwipeAction({
      presentation: opened,
      hasColumn: true,
      canSwipeOpen: true,
    }),
  ).toBeUndefined();
});

it("moves a requested panel between the compact sheet and wide column for the same thread", () => {
  const opened = { visible: true, routeKey: "duet", sheetRouteKey: "duet" };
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
      sheetRouteKey: null,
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
