import { chorusColors } from "@t3tools/client-runtime/state/captain-creatures";
import {
  duetAvatar,
  DUET_EMBLEM_ORDER,
  DUET_PALETTE_SWATCH,
} from "@t3tools/client-runtime/state/captain-palette";
import { CaptainId } from "@t3tools/contracts";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { getMobileThemeRuntimeVariables } from "../../lib/mobileThemeVariables";
import { DuetCreature, type DuetCreatureState } from "./DuetCreature";
import { resolveDuetTokens } from "./duetTokens";

const themeVariables = getMobileThemeRuntimeVariables("ksg-salon", "dark", "ios");
const dark = resolveDuetTokens("ksg-salon", "dark", themeVariables);
const slate = DUET_PALETTE_SWATCH.slate.ink;

const { dom } = vi.hoisted(() => ({
  dom:
    (tag: string) =>
    ({ children, style: _style, ...props }: { children?: ReactNode; style?: unknown }) =>
      createElement(tag, props, children),
}));

vi.mock("react-native", () => ({
  View: dom("div"),
  Animated: { View: dom("div"), loop: () => ({ start() {}, stop() {} }), timing: () => ({}) },
  Easing: { linear: (t: number) => t },
  useAnimatedValue: () => ({ interpolate: () => 0, setValue() {} }),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: dom("div") },
  cancelAnimation: () => {},
  Easing: { linear: (t: number) => t, bezier: () => ({ factory: () => (t: number) => t }) },
  interpolate: () => 0,
  ReduceMotion: { Never: "never" },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ get: () => value, set() {} }),
  withTiming: (value: unknown) => value,
}));
vi.mock("react-native-svg", () => ({
  default: dom("svg"),
  Circle: dom("circle"),
  ClipPath: dom("clipPath"),
  Defs: dom("defs"),
  Ellipse: dom("ellipse"),
  G: dom("g"),
  LinearGradient: dom("linearGradient"),
  Mask: dom("mask"),
  Path: dom("path"),
  RadialGradient: dom("radialGradient"),
  Rect: dom("rect"),
  Stop: dom("stop"),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("../../components/ui/AppText", () => ({ AppText: dom("span") }));
vi.mock("../../lib/appState", () => ({
  useAppActive: () => true,
  useReduceMotionEnabled: () => false,
}));
vi.mock("../../lib/status-motion", () => ({
  statusMotionEase: { factory: () => (t: number) => t },
  useStatusMotionAllowed: () => false,
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    themeId: "ksg-salon",
    themeAppearance: "dark",
    themeVariables,
  }),
}));

const STATES: ReadonlyArray<DuetCreatureState> = [
  "idle",
  "working",
  "waiting",
  "failed",
  "offline",
];
const captain = (emblem: (typeof DUET_EMBLEM_ORDER)[number]) => ({
  id: CaptainId.make(emblem),
  avatar: duetAvatar(emblem, "cobalt"),
});
const chorus = {
  id: CaptainId.make("chorus"),
  kind: "chorus" as const,
  avatar: { preset: "circle" as const, color: "orange" as const },
};
const draw = (props: Parameters<typeof DuetCreature>[0]) =>
  renderToStaticMarkup(<DuetCreature {...props} />);

it("draws every emblem's still pose for every state without a face", () => {
  for (const emblem of DUET_EMBLEM_ORDER) {
    for (const state of STATES) {
      for (const size of [28, 48]) {
        const markup = draw({ captain: captain(emblem), size, state });
        expect(markup).toContain("<path");
        expect(markup).not.toContain("eye");
      }
    }
  }
});

it("shows each status through the pet's colour", () => {
  const colors = (state: DuetCreatureState) => draw({ captain: captain("orb"), size: 48, state });
  expect(colors("waiting")).toContain(`fill="${dark.needsInputRing}"`);
  expect(colors("failed")).toContain(`fill="${dark.failed}"`);
  expect(colors("working")).toContain(`fill="${dark.working}"`);
  expect(colors("working")).toContain('stroke-dasharray="1 4"');
  expect(colors("offline")).toContain(`stroke="${dark.placeholder}"`);
  // Offline swaps the palette for slate instead of filtering it.
  expect(colors("offline")).toContain(`stop-color="${slate}"`);
  expect(colors("idle")).not.toContain(slate);
});

it("draws Chorus as a Plum night sky with its weather", () => {
  const idle = draw({ captain: chorus, size: 48, state: "idle" });
  // Plum mixed toward night, not the stored ochre.
  expect(idle).toContain(`stop-color="${chorusColors(DUET_PALETTE_SWATCH.plum.ink).sky[0]}"`);
  expect(draw({ captain: chorus, size: 48, state: "failed" })).toContain(`stroke="${dark.failed}"`);
  expect(draw({ captain: chorus, size: 48, state: "offline" })).toContain(
    'transform="translate(66 14) scale(.95)"',
  );
});
