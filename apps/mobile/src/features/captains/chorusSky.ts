import {
  flattenThemeColor,
  themeColorWithContrast,
  type MobileThemeAppearance,
} from "../../lib/mobileTheme";
import type { DuetTokens } from "./duetTokens";

/**
 * duetShell.css gives the Duet sidebar one night sky, and the brief's Chorus emblem an inset
 * ring. The shared theme palettes are out of this fork's scope, so the sky colors stay
 * hardcoded here.
 */
const CHORUS_SKY: Record<MobileThemeAppearance, string> = {
  light: "#4f48b5",
  dark: "#aaa4f6",
};

/** The brief emblem's ring sits here. */
export const CHORUS_RING = 0.22;

/**
 * The sidebar's whole-surface sky, matching duetShell.css: a broad glow from the top, a
 * smaller one behind Chorus, a lift at the footer, over a wash that never fades near white.
 */
export const DUET_SKY_GLOW: Record<MobileThemeAppearance, number> = { light: 0.16, dark: 0.11 };
export const DUET_SKY_CHORUS_GLOW: Record<MobileThemeAppearance, number> = {
  light: 0.14,
  dark: 0.1,
};
export const DUET_SKY_FOOTER_GLOW: Record<MobileThemeAppearance, number> = {
  light: 0.07,
  dark: 0.05,
};
export const DUET_SKY_WASH: Record<
  MobileThemeAppearance,
  ReadonlyArray<readonly [offset: number, opacity: number]>
> = {
  light: [
    [0, 0.22],
    [0.22, 0.17],
    [0.5, 0.14],
    [0.8, 0.13],
    [1, 0.14],
  ],
  dark: [
    [0, 0.15],
    [0.22, 0.12],
    [0.5, 0.095],
    [0.8, 0.085],
    [1, 0.095],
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

/**
 * The deepest sky a Duet row reaches (scrolled up under the top and Chorus glows), and a
 * selected row on it, for the contrast floor.
 */
const DUET_SKY_ROW_DEPTH: Record<MobileThemeAppearance, number> = { light: 0.39, dark: 0.26 };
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
 * through, and in light mode muted and status ink and the attention badge mixed toward the
 * theme's foreground. Ink in both modes is held at 4.5:1 on the deepest sky behind the rows
 * and on a selected row there.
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
    readyText: ink(tokens.readyText, 0.7),
    failedText: ink(tokens.failedText, 0.7),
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

/** The details band's sky strength, matching duetShell.css's `--details-sky-band`. */
const DETAILS_SKY_BAND: Record<MobileThemeAppearance, number> = { light: 0.15, dark: 0.12 };
const DETAILS_SKY_CHIP: Record<MobileThemeAppearance, number> = { light: 0.09, dark: 0.1 };

/**
 * The Duet details' deep dusk, as duetShell.css draws it on desktop: a band behind the head that
 * fades to the page, a tinted meters card with a sky rim, and a sky-tinted model chip.
 */
export function duetDetailsSky(tokens: DuetTokens, appearance: MobileThemeAppearance) {
  const sky = CHORUS_SKY[appearance];
  const page = flattenThemeColor(tokens.background, "#000000");
  const card = flattenThemeColor(tokens.card, page);
  return {
    band: flattenThemeColor(withAlpha(sky, DETAILS_SKY_BAND[appearance]), page),
    bandMid: flattenThemeColor(withAlpha(sky, 0.08), page),
    page,
    meters: flattenThemeColor(withAlpha(sky, 0.06), page),
    metersRim: withAlpha(sky, 0.16),
    chip: flattenThemeColor(withAlpha(sky, DETAILS_SKY_CHIP[appearance]), card),
  };
}
