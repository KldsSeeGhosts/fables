import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { getMobileThemeRuntimeVariables } from "../../lib/mobileThemeVariables";
import { resolveDuetTokens } from "../captains/duetTokens";
import { FablesHeroVeil, FablesSky } from "./FablesSky";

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
  Pattern: () => createElement("pattern"),
  Rect: () => createElement("rect"),
  Stop: (props: { stopOpacity: number }) => createElement("stop", { "data-o": props.stopOpacity }),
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

it("bares a new chat's sky below a veiled band behind the header", () => {
  theme.appearance = "light";
  const html = markup(<FablesSky layer="hero" topInset={100} />);
  expect(html).toContain('"height":148');
  expect(html).toContain('"backgroundColor":"rgba(246, 246, 252, 0.78)"');
  expect(html).not.toContain("rgba(246, 246, 252, 0.86)");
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
