import {
  flattenThemeColor,
  themeColorWithContrast,
  type MobileThemeAppearance,
} from "../../lib/mobileTheme";
import type { DuetTokens } from "./duetTokens";

/**
 * duetShell.css gives the Duet sidebar one twilight sky, and the brief's Chorus emblem an inset
 * ring. The shared theme palettes are out of this fork's scope, so the sky colors stay
 * hardcoded here.
 */
const CHORUS_SKY: Record<MobileThemeAppearance, string> = {
  light: "#4f48b5",
  dark: "#aaa4f6",
};

/** The brief emblem's ring sits here. */
export const CHORUS_RING = 0.22;

/** The warm horizon the sky settles to at the footer, matching `--duet-sky-dusk`. */
export const DUET_SKY_DUSK: Record<MobileThemeAppearance, string> = {
  light: "#d98a5f",
  dark: "#e0895f",
};

/**
 * The sidebar's whole-surface twilight, matching duetShell.css: a broad indigo glow from the
 * top, a warm horizon glow at the footer, and a wash from indigo to dusk. Each wash stop is
 * [offset, color, opacity]; the 82% stop is the oklab mix of sky and dusk that CSS computes.
 */
export const DUET_SKY_GLOW: Record<MobileThemeAppearance, number> = { light: 0.14, dark: 0.1 };
export const DUET_SKY_HORIZON_GLOW: Record<MobileThemeAppearance, number> = {
  light: 0.22,
  dark: 0.13,
};
export const DUET_SKY_WASH: Record<
  MobileThemeAppearance,
  ReadonlyArray<readonly [offset: number, color: string, opacity: number]>
> = {
  light: [
    [0, CHORUS_SKY.light, 0.26],
    [0.25, CHORUS_SKY.light, 0.19],
    [0.55, CHORUS_SKY.light, 0.13],
    [0.82, "#83699b", 0.12],
    [1, DUET_SKY_DUSK.light, 0.14],
  ],
  dark: [
    [0, CHORUS_SKY.dark, 0.17],
    [0.25, CHORUS_SKY.dark, 0.12],
    [0.55, CHORUS_SKY.dark, 0.085],
    [0.82, "#c49bb7", 0.08],
    [1, DUET_SKY_DUSK.dark, 0.09],
  ],
};
/** How much of the sky `--duet-sky-star` mixes into the foreground. */
export const DUET_SKY_STAR_MIX = 0.7;

function withAlpha(hex: string, alpha: number): string {
  return `${hex}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;
}

function hexChannels(color: string): readonly [number, number, number] | null {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(color);
  if (!match) return null;
  const [, red, green, blue] = match;
  return [Number.parseInt(red!, 16), Number.parseInt(green!, 16), Number.parseInt(blue!, 16)];
}

export function chorusSkyColors(appearance: MobileThemeAppearance) {
  const color = CHORUS_SKY[appearance];
  return { color, ring: withAlpha(color, CHORUS_RING) };
}

/** React Native has no `color-mix`, so the sidebar's star tint is mixed here. */
export function duetSkyStarColor(appearance: MobileThemeAppearance, foreground: string): string {
  if (appearance === "dark") return foreground;
  const sky = hexChannels(CHORUS_SKY.light);
  const base = hexChannels(foreground);
  if (sky === null || base === null) return foreground;
  return `#${sky
    .map((channel, index) =>
      Math.round(channel! * DUET_SKY_STAR_MIX + base[index]! * (1 - DUET_SKY_STAR_MIX))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** The deepest sky behind the Duet rows, and a selected row on it, for the contrast floor. */
const DUET_SKY_ROW_DEPTH: Record<MobileThemeAppearance, number> = { light: 0.22, dark: 0.17 };
const DUET_SKY_ROW_SELECTED = 0.13;

function mixHex(color: string, toward: string, amount: number): string {
  const from = hexChannels(color);
  const to = hexChannels(toward);
  if (from === null || to === null) return color;
  return `#${from
    .map((channel, index) =>
      Math.round(channel * amount + to[index]! * (1 - amount))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

const duetSkyTokensCache = new WeakMap<DuetTokens, DuetTokens>();

/**
 * The Duet home's ink over its sky, matching duetShell.css: translucent rows so the sky shows
 * through, and in light mode muted, working and attention ink and the attention badge mixed
 * toward the theme's foreground. Ink in both modes is held at 4.5:1 on the deepest sky behind
 * the rows and on a selected row there.
 */
export function duetSkyTokens(tokens: DuetTokens, appearance: MobileThemeAppearance): DuetTokens {
  const cached = duetSkyTokensCache.get(tokens);
  if (cached !== undefined) return cached;
  const dark = appearance === "dark";
  const sidebar = flattenThemeColor(tokens.sidebar, tokens.background);
  const sky = flattenThemeColor(
    withAlpha(CHORUS_SKY[appearance], DUET_SKY_ROW_DEPTH[appearance]),
    sidebar,
  );
  const row = dark ? "#ffffff1c" : withAlpha(CHORUS_SKY.light, DUET_SKY_ROW_SELECTED);
  const surfaces = [sky, flattenThemeColor(row, sky)];
  // Dark keeps the theme's ink and only lifts it if the sky would drop it under 4.5:1.
  const ink = (color: string, amount: number) =>
    themeColorWithContrast(dark ? color : mixHex(color, tokens.foreground, amount), surfaces);
  const muted = ink(tokens.muted, 0.7);
  const resolved: DuetTokens = Object.freeze({
    ...tokens,
    row,
    muted,
    meta: muted,
    icon: muted,
    cardMuted: muted,
    workingText: ink(tokens.workingText, 0.68),
    needsInputText: ink(tokens.needsInputText, 0.7),
    ...(dark
      ? {}
      : {
          needsInput: themeColorWithContrast(
            mixHex(tokens.needsInput, tokens.foreground, 0.8),
            "#ffffff",
          ),
          badgeForeground: "#ffffff",
        }),
  });
  duetSkyTokensCache.set(tokens, resolved);
  return resolved;
}
