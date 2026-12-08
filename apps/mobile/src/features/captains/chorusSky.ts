import type { MobileThemeAppearance } from "../../lib/mobileTheme";

/**
 * PR 40's duetShell.css gives Chorus its own sky: a glow and wash behind the Home band, and
 * an inset ring on the medallion and the brief's emblem. The shared theme palettes are out of
 * this fork's scope, so the two sky colors stay hardcoded here.
 */
const CHORUS_SKY: Record<MobileThemeAppearance, string> = {
  light: "#4f48b5",
  dark: "#aaa4f6",
};

/** The band's radial glow peaks here, over a linear wash that settles below it. */
export const CHORUS_GLOW = 0.16;
export const CHORUS_WASH_TOP = 0.06;
export const CHORUS_WASH = 0.12;
/** The medallion and emblem rings sit here. */
export const CHORUS_RING = 0.22;

/** The sidebar's whole-surface wash: a glow over a ramp that thins toward the footer. */
export const DUET_SKY_GLOW = 0.12;
export const DUET_SKY_WASH_TOP = 0.08;
export const DUET_SKY_WASH_MID = 0.05;
export const DUET_SKY_WASH_LOW = 0.03;
export const DUET_SKY_WASH_BOTTOM = 0.02;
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
