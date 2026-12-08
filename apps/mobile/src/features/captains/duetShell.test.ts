import { describe, expect, it, vi } from "vite-plus/test";

const { platform } = vi.hoisted(() => ({ platform: { current: "ios" as "ios" | "android" } }));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return platform.current;
    },
  },
}));

import { duetHomeListHorizontalPadding, homeListSurfaceClass } from "./duetShell";

describe("homeListSurfaceClass", () => {
  it("keeps the workspace home's surface under the scroll-edge material", () => {
    expect(homeListSurfaceClass({ isDuet: false, sidebarSurface: false })).toBe("bg-screen");
    expect(homeListSurfaceClass({ isDuet: false, sidebarSurface: true })).toBe("bg-drawer");
  });

  it("lets the Duet home's sky paint the surface instead", () => {
    expect(homeListSurfaceClass({ isDuet: true, sidebarSurface: false })).toBeUndefined();
    expect(homeListSurfaceClass({ isDuet: true, sidebarSurface: true })).toBeUndefined();
  });
});

describe("duetHomeListHorizontalPadding", () => {
  it("gives the sidebar column its gutter and nothing else on iOS", () => {
    expect(
      duetHomeListHorizontalPadding({ sidebar: true, sidebarSurface: true, viewportWidth: 390 }),
    ).toBe(4);
    expect(
      duetHomeListHorizontalPadding({ sidebar: true, sidebarSurface: false, viewportWidth: 390 }),
    ).toBe(0);
    expect(
      duetHomeListHorizontalPadding({ sidebar: false, sidebarSurface: false, viewportWidth: 390 }),
    ).toBe(0);
  });

  it("bleeds the Chorus band past the reading-width gutter on wide Android lists", () => {
    platform.current = "android";
    try {
      expect(
        duetHomeListHorizontalPadding({
          sidebar: false,
          sidebarSurface: false,
          viewportWidth: 1000,
        }),
      ).toBe(180);
      expect(
        duetHomeListHorizontalPadding({
          sidebar: false,
          sidebarSurface: false,
          viewportWidth: 640,
        }),
      ).toBe(0);
      // The sidebar keeps its gutter; the reading width is for full-screen lists.
      expect(
        duetHomeListHorizontalPadding({ sidebar: true, sidebarSurface: true, viewportWidth: 1000 }),
      ).toBe(4);
    } finally {
      platform.current = "ios";
    }
  });
});
