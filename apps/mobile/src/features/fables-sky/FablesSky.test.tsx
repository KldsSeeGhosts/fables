import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { measuredSvgDimensions, nextSvgCanvasSize } from "../../components/ui/measuredSvgSize";
import { getMobileThemeRuntimeVariables } from "../../lib/mobileThemeVariables";
import { resolveDuetTokens } from "../captains/duetTokens";
import {
  FablesHeroVeil,
  FablesSky,
  FablesSkyCover,
  FablesUserBubbleGradientOverlay,
} from "./FablesSky";
import { fablesUserBubbleGradient } from "./fablesSkyTheme";

const { theme, absoluteFill } = vi.hoisted(() => ({
  theme: { id: "ksg-salon", appearance: "dark" as "light" | "dark", boosted: false },
  absoluteFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useSyncExternalStore: () => theme.boosted,
}));

interface ViewProps {
  readonly children?: ReactNode;
  readonly style?: unknown;
  readonly pointerEvents?: string;
  readonly accessibilityElementsHidden?: boolean;
  readonly importantForAccessibility?: string;
}

vi.mock("react-native", () => ({
  AccessibilityInfo: {},
  Image: () => createElement("img"),
  Platform: { OS: "ios" },
  StyleSheet: { absoluteFill },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
  View: ({ children, style, pointerEvents, ...props }: ViewProps) =>
    createElement(
      "div",
      {
        "data-style": JSON.stringify(style),
        "data-pointer-events": pointerEvents,
        "data-hidden": `${props.accessibilityElementsHidden === true}/${props.importantForAccessibility}`,
      },
      children,
    ),
}));
vi.mock("react-native-svg", () => ({
  default: ({ children }: { children?: ReactNode }) => createElement("svg", {}, children),
  Defs: ({ children }: { children?: ReactNode }) => createElement("defs", {}, children),
  LinearGradient: ({ children }: { children?: ReactNode }) => createElement("lg", {}, children),
  RadialGradient: ({ children }: { children?: ReactNode }) =>
    createElement("radial-gradient", {}, children),
  Pattern: () => createElement("pattern"),
  Rect: () => createElement("rect"),
  Stop: (props: { stopColor: string; stopOpacity: number }) =>
    createElement("stop", { "data-color": props.stopColor, "data-o": props.stopOpacity }),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    themeId: theme.id,
    themeAppearance: theme.appearance,
    themeVariables: getMobileThemeRuntimeVariables("ksg-salon", theme.appearance, "ios"),
  }),
}));
vi.mock("../captains/useDuetTokens", () => ({
  useDuetTokens: () =>
    resolveDuetTokens(
      "ksg-salon",
      theme.appearance,
      getMobileThemeRuntimeVariables("ksg-salon", theme.appearance, "ios"),
    ),
}));

afterEach(() => {
  theme.id = "ksg-salon";
  theme.appearance = "dark";
  theme.boosted = false;
});

const markup = (node: ReactNode) => renderToStaticMarkup(node).replaceAll("&quot;", '"');

it("stays out of touch and accessibility, veiling the thread in the screen colour", () => {
  const html = markup(<FablesSky layer="thread" />);
  expect(html).toContain('data-pointer-events="none"');
  expect(html).toContain('data-hidden="true/no-hide-descendants"');
  expect(html).toContain('"backgroundColor":"#000000"');
  expect(html).toContain('"backgroundColor":"rgba(7, 7, 26, 0.88)"');
});

it("veils the daylight thread in desktop's cream and the sidebar in its thinning sage", () => {
  theme.appearance = "light";
  const thread = markup(<FablesSky layer="thread" />);
  expect(thread).toContain('"backgroundColor":"#f5f2e8"');
  expect(thread).toContain('"backgroundColor":"rgba(245, 242, 232, 0.74)"');
  expect(thread).not.toContain("<radial-gradient>");
  const sidebar = markup(<FablesSky layer="sidebar" />);
  expect(sidebar).toContain('data-color="#dbe5e1" data-o="0.85"');
  expect(sidebar).toContain('data-color="#dbe5e1" data-o="0.8"');
});

it("deepens the daylight veil when boosted", () => {
  theme.appearance = "light";
  theme.boosted = true;
  const html = markup(<FablesSky layer="thread" />);
  expect(html).toContain('"backgroundColor":"rgba(245, 242, 232, 0.97)"');
});

it("keeps a sky cover transparent until it measures its window origin", () => {
  theme.appearance = "light";
  const html = markup(<FablesSkyCover layer="thread" />);
  expect(html).toContain('"backgroundColor":"transparent"');
  expect(html).not.toContain('"backgroundColor":"rgba(245, 242, 232, 0.74)"');
  expect(html).not.toContain("<img");
});

it("draws the approved user-bubble gradients without touching accessibility or input", () => {
  const light = fablesUserBubbleGradient("light", false);
  const dark = fablesUserBubbleGradient("dark", false);
  expect(light).not.toBeNull();
  expect(dark).not.toBeNull();
  const lightHtml = markup(<FablesUserBubbleGradientOverlay gradient={light!} />);
  expect(lightHtml).toContain('data-pointer-events="none"');
  expect(lightHtml).toContain('data-hidden="true/no-hide-descendants"');
  expect(lightHtml).toContain('data-color="#dbe6e1" data-o="1"');
  expect(lightHtml).toContain('data-color="#efebdd" data-o="1"');
  const darkHtml = markup(<FablesUserBubbleGradientOverlay gradient={dark!} />);
  expect(darkHtml).toContain('data-color="#887bec" data-o="0.25098039215686274"');
  expect(darkHtml).toContain('data-color="#7187fa" data-o="0.047058823529411764"');
});

it("invalidates svg canvas geometry after the first layout and each resize", () => {
  expect(measuredSvgDimensions(null)).toEqual({ width: "100%", height: "100%" });
  const narrow = nextSvgCanvasSize(null, { width: 494, height: 28 });
  expect(measuredSvgDimensions(narrow)).toEqual({ width: 494, height: 28 });
  expect(nextSvgCanvasSize(narrow, { width: 494, height: 28 })).toBe(narrow);
  const wide = nextSvgCanvasSize(narrow, { width: 1065, height: 28 });
  expect(measuredSvgDimensions(wide)).toEqual({ width: 1065, height: 28 });
});

it("bares a new chat's night sky below a veiled band behind the header", () => {
  const html = markup(<FablesSky layer="hero" topInset={100} />);
  expect(html).toContain('"height":148');
  expect(html).toContain('"backgroundColor":"rgba(7, 7, 26, 0.78)"');
  expect(html).not.toContain(
    JSON.stringify([absoluteFill, { backgroundColor: "rgba(7, 7, 26, 0.78)" }]),
  );
});

it("keeps a new chat's daylight under the thread's full cream veil, as on desktop", () => {
  theme.appearance = "light";
  const veil = JSON.stringify([absoluteFill, { backgroundColor: "rgba(245, 242, 232, 0.74)" }]);
  expect(markup(<FablesSky layer="hero" topInset={100} />)).toContain(veil);
  expect(markup(<FablesHeroVeil />)).toBe("");
});

it("veils the greeting only under Fables", () => {
  expect(markup(<FablesHeroVeil />)).toContain('"backgroundColor":"rgba(7, 7, 26, 0.78)"');
  theme.id = "t3-code";
  expect(markup(<FablesHeroVeil />)).toBe("");
});

it("uses one full-sky veil with no header fade or greeting band when boosted", () => {
  theme.boosted = true;
  const html = markup(<FablesSky layer="hero" topInset={100} />);
  const veil = JSON.stringify([absoluteFill, { backgroundColor: "rgba(7, 7, 26, 0.92)" }]);
  expect(html).toContain(veil);
  expect(html).not.toContain("<lg>");
  expect(markup(<FablesHeroVeil />)).toBe("");
});
