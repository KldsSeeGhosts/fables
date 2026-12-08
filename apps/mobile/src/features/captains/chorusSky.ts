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

function withAlpha(hex: string, alpha: number): string {
  return `${hex}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;
}

export function chorusSkyColors(appearance: MobileThemeAppearance) {
  const color = CHORUS_SKY[appearance];
  return { color, ring: withAlpha(color, CHORUS_RING) };
}
