import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { expect, it, vi } from "vite-plus/test";

import type { NativeLayoutMetrics } from "../lib/reserved-regions";
import { NativeLayoutMetricsProvider } from "../native/native-layout-metrics";
import { useComposerBottomInset } from "./ComposerSurface";

const isAndroid = vi.hoisted(() => process.env.T3_MOBILE_TEST_PLATFORM === "android");
vi.mock("react-native", () => ({ Platform: { OS: isAndroid ? "android" : "ios", isPad: false } }));
vi.mock("react-native-reanimated", () => ({
  default: { createAnimatedComponent: (component: unknown) => component },
  ReduceMotion: { System: "system" },
  withTiming: (value: number) => value,
}));
vi.mock("react-native-safe-area-context", async () => {
  const { createContext, use } = await import("react");
  const SafeAreaInsetsContext = createContext({ top: 0, bottom: 0, left: 0, right: 0 });
  return { SafeAreaInsetsContext, useSafeAreaInsets: () => use(SafeAreaInsetsContext) };
});
vi.mock("../features/layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: false } }),
}));
vi.mock("../features/layout/workspace/useSystemWorkspaceTabBar", () => ({
  useSidebarWorkspaceTabs: () => null,
}));
vi.mock("../features/settings/appearance/AppearancePreferencesProvider", () => ({}));
vi.mock("../lib/useUniwindTheme", () => ({}));
vi.mock("./ui/GlassSurface", () => ({ GlassSurface: () => null }));
let reportNativeMetrics: ((metrics: NativeLayoutMetrics) => void) | undefined;
vi.mock("../native/NativeLayoutObserver", () => ({
  NativeLayoutObserver: (props: { onChange: (metrics: NativeLayoutMetrics) => void }) => {
    useLayoutEffect(() => {
      reportNativeMetrics = props.onChange;
    }, [props.onChange]);
    return null;
  },
}));

it("follows the live window inset on iOS and the local inset on Android", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };

  function Probe() {
    return <output>{useComposerBottomInset()}</output>;
  }

  const container = document.createElement("div");
  const root = createRoot(container);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const render = (windowBottom: number) =>
    act(async () =>
      root.render(
        <SafeAreaInsetsContext value={{ top: 0, bottom: windowBottom, left: 0, right: 0 }}>
          <NativeLayoutMetricsProvider>
            <SafeAreaInsetsContext value={{ top: 0, bottom: 74, left: 0, right: 0 }}>
              <Probe />
            </SafeAreaInsetsContext>
          </NativeLayoutMetricsProvider>
        </SafeAreaInsetsContext>,
      ),
    );

  await render(34);
  await act(async () =>
    reportNativeMetrics?.({
      width: 390,
      height: 844,
      horizontalSizeClass: "compact",
      verticalBarEdge: "none",
      safeArea: { top: 59, bottom: 34, left: 0, right: 0 },
      reservedRegions: [],
    }),
  );
  expect(container.textContent).toBe(isAndroid ? "74" : "34");
  await render(21);
  expect(container.textContent).toBe(isAndroid ? "74" : "21");
});
