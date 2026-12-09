import type { MobileThemeAppearance } from "../../lib/mobileTheme";

/**
 * duetShell.css gives the Duet sidebar one night sky, and the brief's Chorus emblem an inset
 * ring. The shared theme palettes are out of this fork's scope, so the two sky colors stay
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
 * smaller one behind Chorus, a faint lift at the footer, over a ramp that settles in between.
 */
export const DUET_SKY_GLOW = 0.1;
export const DUET_SKY_CHORUS_GLOW = 0.09;
export const DUET_SKY_FOOTER_GLOW = 0.05;
export const DUET_SKY_WASH = [
  [0, 0.09],
  [0.22, 0.06],
  [0.5, 0.035],
  [0.8, 0.02],
  [1, 0.025],
] as const;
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
