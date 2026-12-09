import { DUET_SIDEBAR_STARS } from "@t3tools/client-runtime/state/night-sky";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { getMobileThemeRuntimeVariables } from "../../lib/mobileThemeVariables";
import { duetSkyStarColor } from "./chorusSky";
import { DuetSidebarSky } from "./DuetSidebarSky";
import { resolveDuetTokens } from "./duetTokens";

const { appearance, foreground, slot } = vi.hoisted(() => ({
  appearance: { current: "light" as "light" | "dark" },
  foreground: { current: "" },
  slot: { view: undefined as ((props: SurfaceProps) => ReactNode) | undefined },
}));

interface SurfaceProps {
  readonly children?: ReactNode;
  readonly style?: unknown;
  readonly className?: string;
  readonly pointerEvents?: string;
  readonly accessibilityElementsHidden?: boolean;
  readonly importantForAccessibility?: string;
}

slot.view = ({
  children,
  style,
  className,
  pointerEvents,
  accessibilityElementsHidden,
  importantForAccessibility,
}: SurfaceProps) =>
  createElement(
    "div",
    {
      "data-style": JSON.stringify(style),
      "data-class": className,
      "data-pointer-events": pointerEvents,
      "data-hidden": `${accessibilityElementsHidden === true}/${importantForAccessibility}`,
    },
    children,
  );

vi.mock("react-native", () => ({
  View: (props: SurfaceProps) => slot.view?.(props),
  StyleSheet: { absoluteFill: { position: "absolute" } },
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: (props: SurfaceProps) => slot.view?.(props) },
  useAnimatedStyle: (factory: () => object) => factory(),
}));
vi.mock("react-native-svg", () => ({
  Svg: ({ children }: { children?: ReactNode }) => createElement("svg", {}, children),
  Defs: ({ children }: { children?: ReactNode }) => createElement("defs", {}, children),
  LinearGradient: () => createElement("linear-gradient"),
  RadialGradient: () => createElement("radial-gradient"),
  Rect: () => createElement("rect"),
  Path: (props: { x: number; y: number }) =>
    createElement("path", { "data-at": `${props.x},${props.y}` }),
  Stop: () => createElement("stop"),
}));
vi.mock("../../lib/status-motion", () => ({
  useStatusMotionAllowed: () => true,
  useRepeatingStatusProgress: () => ({ get: () => 0 }),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: appearance.current }),
}));
vi.mock("./nightSkyAnimation", () => ({
  sampleNightSkyTrack: (_track: unknown, _time: number, opacity: number) => ({ opacity }),
}));
vi.mock("./useDuetTokens", () => ({
  useDuetTokens: () => ({ foreground: foreground.current }),
}));

const salonForeground = (mode: "light" | "dark") =>
  resolveDuetTokens("ksg-salon", mode, getMobileThemeRuntimeVariables("ksg-salon", mode, "ios"))
    .foreground;
foreground.current = salonForeground("light");

const markup = () => renderToStaticMarkup(<DuetSidebarSky visible />).replaceAll("&quot;", '"');

it("lays the sky over the whole surface without taking a touch or a voice", () => {
  const html = markup();
  expect(html).toContain('data-class="absolute inset-0 overflow-hidden"');
  expect(html).toContain('data-pointer-events="none"');
  expect(html).toContain('data-hidden="true/no-hide-descendants"');
});

it("mixes the light star tint away from the plain foreground", () => {
  expect(duetSkyStarColor("light", foreground.current)).not.toBe(foreground.current);
});

it("draws desktop's stars at their percentages, tinted by the sky in light", () => {
  const html = markup();
  expect(html.split('"borderRadius"')).toHaveLength(DUET_SIDEBAR_STARS.length + 1);
  for (const [left, top, diameter] of DUET_SIDEBAR_STARS) {
    expect(html).toContain(
      `"left":"${left}%","top":"${top}%","width":${diameter},"height":${diameter}`,
    );
    expect(html).toContain(`"backgroundColor":"${duetSkyStarColor("light", foreground.current)}"`);
  }
});

it("leaves the stars plain in dark", () => {
  appearance.current = "dark";
  foreground.current = salonForeground("dark");
  try {
    expect(markup()).toContain(`"backgroundColor":"${foreground.current}"`);
  } finally {
    appearance.current = "light";
    foreground.current = salonForeground("light");
  }
});
