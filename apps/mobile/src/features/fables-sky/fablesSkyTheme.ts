import {
  flattenThemeColor,
  themeColorWithAlpha,
  themeColorWithContrast,
  type MobileThemeAppearance,
  type MobileThemeId,
} from "../../lib/mobileTheme";
import type { DuetTokens } from "../captains/duetTokens";

/** Fables' palette on desktop and web (`ksg-salon.css`) draws the Nyx sky; mobile follows it. */
export const FABLES_SKY_THEME_ID: MobileThemeId = "ksg-salon";

/** The 16 indexed colours of `assets/fables-sky`, i.e. every pixel text can land on. */
export const FABLES_SKY_PALETTE: Record<MobileThemeAppearance, ReadonlyArray<string>> = {
  light: [
    "#f6f6fc",
    "#f0effa",
    "#e8e7f8",
    "#dfdef6",
    "#d3d1f3",
    "#c7c3ef",
    "#b9c0f2",
    "#a9b9fb",
    "#b7aff0",
    "#8b80e0",
    "#cbbbe8",
    "#c2abe6",
    "#d4b2e2",
    "#e5b9e1",
    "#e4e0f4",
    "#6f63d6",
  ],
  dark: [
    "#000000",
    "#0b0b26",
    "#15174a",
    "#22246e",
    "#302f94",
    "#3f3cb4",
    "#4f5bd6",
    "#6f8cff",
    "#8a7fe8",
    "#b4aaff",
    "#5a35a0",
    "#7d45c2",
    "#a552c8",
    "#d06cc6",
    "#2a1d5c",
    "#eef0ff",
  ],
};

/** The grid drawn between scaled pixels so they read as LED dots, as `--fables-sky-ink`. */
export const FABLES_SKY_INK: Record<MobileThemeAppearance, string> = {
  light: "#f6f6fc",
  dark: "#000000",
};

/** `--fables-sky-glow`: selection and rim tint. */
export const FABLES_SKY_GLOW: Record<MobileThemeAppearance, string> = {
  light: "#5b4fd0",
  dark: "#b4aaff",
};

export type FablesSkyLayer = "hero" | "thread" | "sidebar";

/**
 * The share of the surface colour laid over the sky, as on web. Each holds text at 4.5:1 over
 * the art's brightest colour; reduced transparency and increased contrast keep only a trace.
 */
const FABLES_SKY_VEIL: Record<FablesSkyLayer, Record<MobileThemeAppearance, number>> = {
  hero: { light: 0.78, dark: 0.78 },
  thread: { light: 0.86, dark: 0.88 },
  sidebar: { light: 0.86, dark: 0.86 },
};
const FABLES_SKY_VEIL_BOOSTED: Record<FablesSkyLayer, number> = {
  hero: 0.92,
  thread: 0.97,
  sidebar: 0.96,
};

export function fablesSkyVeil(
  layer: FablesSkyLayer,
  appearance: MobileThemeAppearance,
  boosted: boolean,
): number {
  return boosted ? FABLES_SKY_VEIL_BOOSTED[layer] : FABLES_SKY_VEIL[layer][appearance];
}

const ART_WIDTH = 480;
const ART_HEIGHT = 270;

/**
 * The art covers the window at any aspect, anchored bottom-right, so folded, unfolded and
 * rotated layouts all show the aurora's horizon. A quarter of each dot is grid, as on web.
 */
export function fablesSkyGeometry(window: { readonly width: number; readonly height: number }) {
  const width = Math.max(window.width, (window.height * ART_WIDTH) / ART_HEIGHT);
  const dot = width / ART_WIDTH;
  return { width, height: dot * ART_HEIGHT, dot, line: dot / 4 };
}

/** Every surface a veiled sky can put behind text: the bare surface and each art colour under it. */
export function fablesSkySurfaces(
  surface: string,
  appearance: MobileThemeAppearance,
  veil: number,
): ReadonlyArray<string> {
  const layer = themeColorWithAlpha(surface, veil);
  return [
    surface,
    ...FABLES_SKY_PALETTE[appearance].map((color) => flattenThemeColor(layer, color)),
  ];
}

function hexAlpha(color: string, alpha: number): string {
  return `${color}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;
}

const FABLES_ROW: Record<MobileThemeAppearance, number> = { light: 0.15, dark: 0.18 };
const FABLES_ROW_RIM = 0.26;

/** The lavender rim around a selected Duet row, matching web's `aria-current` row. */
export function fablesRowRim(appearance: MobileThemeAppearance): string {
  return hexAlpha(FABLES_SKY_GLOW[appearance], FABLES_ROW_RIM);
}

const FABLES_BUBBLE_RIM = 0.3;

/** The user bubble's edge, as web's inset `--fables-sky-glow` ring. */
export function fablesBubbleRim(appearance: MobileThemeAppearance): string {
  return hexAlpha(FABLES_SKY_GLOW[appearance], FABLES_BUBBLE_RIM);
}

const fablesSkyTokensCache = new WeakMap<DuetTokens, DuetTokens>();

/**
 * The Duet sidebar's ink over the Fables sky: a lavender selection, and every secondary ink held
 * at 4.5:1 on each veiled art colour and on a selected row there.
 */
export function fablesSkyTokens(tokens: DuetTokens, appearance: MobileThemeAppearance): DuetTokens {
  const cached = fablesSkyTokensCache.get(tokens);
  if (cached !== undefined) return cached;
  const sidebar = flattenThemeColor(tokens.sidebar, tokens.background);
  const sky = fablesSkySurfaces(sidebar, appearance, fablesSkyVeil("sidebar", appearance, false));
  const row = hexAlpha(FABLES_SKY_GLOW[appearance], FABLES_ROW[appearance]);
  const surfaces = [...sky, ...sky.map((surface) => flattenThemeColor(row, surface))];
  const ink = (color: string) => themeColorWithContrast(color, surfaces);
  const resolved: DuetTokens = Object.freeze({
    ...tokens,
    row,
    foreground: ink(tokens.foreground),
    muted: ink(tokens.muted),
    meta: ink(tokens.meta),
    icon: ink(tokens.icon),
    cardMuted: ink(tokens.cardMuted),
    readyText: ink(tokens.readyText),
    failedText: ink(tokens.failedText),
    workingText: ink(tokens.workingText),
    needsInputText: ink(tokens.needsInputText),
  });
  fablesSkyTokensCache.set(tokens, resolved);
  return resolved;
}
