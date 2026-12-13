import {
  FABLES_DAYLIGHT_ACCENT,
  FABLES_DAYLIGHT_PAPER,
  flattenThemeColor,
  themeColorWithAlpha,
  themeColorWithContrast,
  type MobileThemeAppearance,
  type MobileThemeId,
} from "../../lib/mobileTheme";
import type { DuetTokens } from "../captains/duetTokens";

/** Fables' palette on desktop and web (`ksg-salon.css`) draws its sky; mobile follows it. */
export const FABLES_SKY_THEME_ID: MobileThemeId = "ksg-salon";

/** Every colour text can land on: each art's whole indexed palette. */
export const FABLES_SKY_PALETTE: Record<MobileThemeAppearance, ReadonlyArray<string>> = {
  light: [
    "#465658",
    "#495758",
    "#4c5857",
    "#62777a",
    "#7a745f",
    "#65797a",
    "#697a79",
    "#777a6b",
    "#7a9599",
    "#999177",
    "#7f9799",
    "#849898",
    "#959986",
    "#8eaeb2",
    "#b3a98b",
    "#94b0b2",
    "#9ab2b1",
    "#aeb29c",
    "#ccc19f",
    "#b0cbca",
    "#c6ccb2",
    "#e6d9b3",
    "#dfe5c8",
    "#fff1c7",
    "#f8fedf",
  ],
  dark: [
    "#000000",
    "#040509",
    "#07090f",
    "#0a0d16",
    "#0e1320",
    "#0b0e22",
    "#0f1430",
    "#131b3e",
    "#18234d",
    "#0a1826",
    "#0d2133",
    "#112b42",
    "#16384f",
    "#0a1830",
    "#0c1b36",
    "#0f2547",
    "#143563",
    "#1a4782",
    "#1f5aa0",
    "#16525f",
    "#1e6b79",
    "#2a8593",
    "#3aa0b0",
    "#4a9bd6",
    "#72b6e6",
    "#9dcff2",
    "#c9e6f8",
    "#eaf6fd",
    "#38130a",
    "#5e1f0d",
    "#8f2f10",
    "#c44516",
    "#ec6420",
    "#ff8c38",
    "#ffbb6e",
  ],
};

/** `--fables-sky-ink`: the colour behind the art, and the night grid between its dots. */
export const FABLES_SKY_INK: Record<MobileThemeAppearance, string> = {
  light: FABLES_DAYLIGHT_PAPER,
  dark: "#000000",
};

/** `--fables-sky-glow`: selection and rim tint. Daylight uses its one accent. */
export const FABLES_SKY_GLOW: Record<MobileThemeAppearance, string> = {
  light: FABLES_DAYLIGHT_ACCENT,
  dark: "#8ccaf5",
};

export type FablesSkyLayer = "hero" | "thread" | "sidebar";

/**
 * The sky layer a workspace column paints for its route, so a chat's sky runs on under the
 * iPhone Duo's rail beside it. A draft paints the new chat's hero. Other routes paint none.
 */
export function fablesColumnSkyLayer(route: {
  readonly name: string;
  readonly params?: object;
}): FablesSkyLayer | undefined {
  if (route.name !== "Thread") return undefined;
  return route.params && "draft" in route.params && route.params.draft ? "hero" : "thread";
}

export interface FablesUserBubbleGradient {
  readonly startColor: string;
  readonly startOpacity: number;
  readonly endColor: string;
  readonly endOpacity: number;
}

export interface FablesUserBubbleStyle {
  readonly color: string;
  readonly gradient: FablesUserBubbleGradient | null;
  readonly rim: string | null;
  readonly radius: number;
}

const FABLES_USER_BUBBLE = {
  light: {
    color: "#dbe6e1",
    boostedColor: "#dbe6e1",
    gradient: {
      startColor: "#dbe6e1",
      startOpacity: 1,
      endColor: "#efebdd",
      endOpacity: 1,
    },
  },
  dark: {
    color: "#111027ec",
    boostedColor: "#111027",
    gradient: {
      startColor: "#887bec",
      startOpacity: 0x40 / 255,
      endColor: "#7187fa",
      endOpacity: 0x0c / 255,
    },
  },
} as const;

export const FABLES_USER_BUBBLE_RADIUS = 14;

export function fablesUserBubbleColor(appearance: MobileThemeAppearance, boosted: boolean): string {
  const bubble = FABLES_USER_BUBBLE[appearance];
  return boosted ? bubble.boostedColor : bubble.color;
}

export function fablesUserBubbleGradient(
  appearance: MobileThemeAppearance,
  boosted: boolean,
): FablesUserBubbleGradient | null {
  // Increased contrast and reduced transparency get an opaque night bubble without a translucent wash.
  return appearance === "dark" && boosted ? null : FABLES_USER_BUBBLE[appearance].gradient;
}

/**
 * The share of the veil colour laid over the sky, as on web. Each holds text at 4.5:1 over
 * every art colour; reduced transparency and increased contrast keep only a trace. Daylight
 * uses desktop's veils: the chat and a new chat share one cream veil, and the sage sidebar's
 * veil thins from its top (`FABLES_DAY_SIDEBAR_VEIL`) to this, its least.
 */
const FABLES_SKY_VEIL: Record<FablesSkyLayer, Record<MobileThemeAppearance, number>> = {
  hero: { light: 0.74, dark: 0.78 },
  thread: { light: 0.74, dark: 0.88 },
  sidebar: { light: 0.8, dark: 0.86 },
};

/** Web's `--fables-day-pane-veil`: the sidebar's veil share at a fraction of its height. */
export const FABLES_DAY_SIDEBAR_VEIL = [
  { offset: 0.25, opacity: 0.85 },
  { offset: 0.55, opacity: 0.8 },
] as const;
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

/** Both arts' dots, baked three device pixels apiece into their PNGs. */
const SKY_DOTS = { width: 960, height: 540 } as const;

/**
 * The art covers the window at any aspect, anchored bottom-right, so folded, unfolded and
 * rotated layouts all show the horizon. A quarter of each dot is grid, as on web.
 */
export function fablesSkyGeometry(window: { readonly width: number; readonly height: number }) {
  const width = Math.max(window.width, (window.height * 16) / 9);
  const dot = width / SKY_DOTS.width;
  return { width, height: dot * SKY_DOTS.height, dot, line: dot / 4 };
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

/** Every thread-sky colour text can land on; the thread shares the sky's one veil. */
export function fablesThreadSkySurfaces(
  surface: string,
  appearance: MobileThemeAppearance,
  boosted: boolean,
): ReadonlyArray<string> {
  return fablesSkySurfaces(surface, appearance, fablesSkyVeil("thread", appearance, boosted));
}

/** The bubble's rendered left and right extremes over every thread-sky colour behind it. */
export function fablesUserBubbleSurfaces(
  surface: string,
  appearance: MobileThemeAppearance,
  boosted: boolean,
): ReadonlyArray<string> {
  const bubbleColor = fablesUserBubbleColor(appearance, boosted);
  const gradient = fablesUserBubbleGradient(appearance, boosted);
  const bases = fablesThreadSkySurfaces(surface, appearance, boosted).map((sky) =>
    flattenThemeColor(bubbleColor, sky),
  );
  if (gradient === null) return [...new Set(bases)];
  const start = themeColorWithAlpha(gradient.startColor, gradient.startOpacity);
  const end = themeColorWithAlpha(gradient.endColor, gradient.endOpacity);
  return [
    ...new Set(
      bases.flatMap((base) => [flattenThemeColor(start, base), flattenThemeColor(end, base)]),
    ),
  ];
}

function hexAlpha(color: string, alpha: number): string {
  return `${color}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;
}

/** A selected row: the glow at night; by day cream paper lifted off the sage, as on web. */
const FABLES_ROW: Record<MobileThemeAppearance, string> = {
  light: hexAlpha(FABLES_DAYLIGHT_PAPER, 0.9),
  dark: hexAlpha(FABLES_SKY_GLOW.dark, 0.18),
};
const FABLES_ROW_RIM = 0.26;

/** The glow-tinted rim around a selected Duet row, matching web's `aria-current` row. */
export function fablesRowRim(appearance: MobileThemeAppearance): string {
  return hexAlpha(FABLES_SKY_GLOW[appearance], FABLES_ROW_RIM);
}

const FABLES_BUBBLE_RIM = 0.3;

/** The night bubble's soft edge. Daylight's gradient is opaque and needs no glow rim. */
export function fablesBubbleRim(appearance: MobileThemeAppearance, boosted = false): string | null {
  if (appearance === "light") return null;
  const rim = hexAlpha(FABLES_SKY_GLOW.dark, FABLES_BUBBLE_RIM);
  return boosted ? flattenThemeColor(rim, FABLES_USER_BUBBLE.dark.boostedColor) : rim;
}

const fablesSkyTokensCache = new WeakMap<DuetTokens, DuetTokens>();

/**
 * The Duet sidebar's ink over the Fables sky: a glow-tinted selection, and every secondary ink held
 * at 4.5:1 on each veiled art colour and on a selected row there.
 */
export function fablesSkyTokens(tokens: DuetTokens, appearance: MobileThemeAppearance): DuetTokens {
  const cached = fablesSkyTokensCache.get(tokens);
  if (cached !== undefined) return cached;
  const sidebar = flattenThemeColor(tokens.sidebar, tokens.background);
  const sky = fablesSkySurfaces(sidebar, appearance, fablesSkyVeil("sidebar", appearance, false));
  const row = FABLES_ROW[appearance];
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
