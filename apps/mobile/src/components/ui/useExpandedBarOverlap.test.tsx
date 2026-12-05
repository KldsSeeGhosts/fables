import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import { useExpandedBarOverlap } from "./useBarInset";

const windowDimensions = { width: 390, height: 844 };
const isAndroid = vi.hoisted(() => process.env.T3_MOBILE_TEST_PLATFORM === "android");
vi.mock("react-native", () => ({
  Platform: { OS: isAndroid ? "android" : "ios" },
  useWindowDimensions: () => windowDimensions,
}));
vi.mock("@react-navigation/elements", () => ({ HeaderHeightContext: null }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../../features/layout/adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: false } }),
}));
vi.mock("../../native/use-native-mail-search-toolbar", () => ({
  useNativeMailSearchToolbar: () => false,
}));
vi.mock("./useToolbarLayout", () => ({
  useToolbarLayout: () => ({ paddingTop: 0, height: 0, paddingBottom: 0 }),
}));
vi.mock("../../native/native-layout-metrics", () => ({
  useNativeColumnLayoutMetrics: () => null,
  useWindowSafeAreaInsets: () => null,
}));

describe("useExpandedBarOverlap", () => {
  it("seeds iOS remounts from the measured overlap and resets on dimension changes", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };

    const seen: Array<number> = [];
    function Probe(props: { overlap: number }) {
      const resolved = useExpandedBarOverlap(props.overlap, "thread");
      useLayoutEffect(() => {
        seen.push(resolved);
      });
      return null;
    }

    const container = document.createElement("div");
    const root = createRoot(container);
    const render = (overlap: number) =>
      act(async () => {
        root.render(<Probe overlap={overlap} />);
      });

    // Cold open: the overlap grows when the expanded bar finishes laying out.
    await render(40);
    expect(seen.at(-1)).toBe(40);
    await render(88);
    expect(seen.at(-1)).toBe(88);
    // A transient minimized measurement never shrinks the reservation.
    await render(30);
    expect(seen.at(-1)).toBe(isAndroid ? 30 : 88);

    // Warm remount at the same window size seeds from the cached measurement.
    act(() => root.unmount());
    const remount = createRoot(container);
    await act(async () => {
      remount.render(<Probe overlap={30} />);
    });
    expect(seen.at(-1)).toBe(isAndroid ? 30 : 88);

    // Dimensions can change one render before UIKit reports the new bar height.
    windowDimensions.width = 834;
    await act(async () => {
      remount.render(<Probe overlap={30} />);
    });
    await act(async () => {
      remount.render(<Probe overlap={22} />);
    });
    expect(seen.at(-1)).toBe(22);

    // Rotating back restores the original size's cached measurement.
    act(() => remount.unmount());
    windowDimensions.width = 390;
    using _root = { [Symbol.dispose]: () => act(() => restored.unmount()) };
    const restored = createRoot(container);
    await act(async () => {
      restored.render(<Probe overlap={30} />);
    });
    expect(seen.at(-1)).toBe(isAndroid ? 30 : 88);
  });
});
