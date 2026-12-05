import type {
  CaptainAvatar,
  CaptainAvatarPickerColor,
  CaptainAvatarPickerShape,
} from "@t3tools/contracts";

export type DuetEmblem =
  | "orb"
  | "sunburst"
  | "twin-arcs"
  | "heart-wave"
  | "terminal"
  | "prism"
  | "orbit"
  | "horizon"
  | "paper-boat"
  | "open-book"
  | "moth";

export const DUET_EMBLEM_ORDER = [
  "orb",
  "sunburst",
  "twin-arcs",
  "heart-wave",
  "terminal",
  "prism",
  "orbit",
  "horizon",
  "paper-boat",
  "open-book",
  "moth",
] as const satisfies ReadonlyArray<DuetEmblem>;

// Legacy shapes keep their old emblem unless a new emblem claimed them as its stored shape.
const emblemByStoredPreset = {
  circle: "orb",
  cloud: "moth",
  diamond: "terminal",
  sparkle: "sunburst",
  clover: "twin-arcs",
  pebble: "orb",
  flower: "heart-wave",
  drop: "paper-boat",
  pill: "open-book",
  triangle: "prism",
  pentagon: "horizon",
  gear: "sunburst",
  hexagon: "orbit",
  squircle: "terminal",
  compass: "orb",
  mountain: "horizon",
  terminal: "terminal",
  flag: "orbit",
} as const satisfies Record<CaptainAvatar["preset"], DuetEmblem>;

export function captainEmblemOf(avatar: CaptainAvatar): DuetEmblem {
  return emblemByStoredPreset[avatar.preset] ?? "orb";
}

export const DUET_PICKER: { emblems: Record<DuetEmblem, CaptainAvatarPickerShape> } = {
  emblems: {
    orb: "circle",
    sunburst: "sparkle",
    "twin-arcs": "clover",
    "heart-wave": "flower",
    terminal: "diamond",
    prism: "triangle",
    orbit: "hexagon",
    horizon: "pentagon",
    "paper-boat": "drop",
    "open-book": "pill",
    moth: "cloud",
  },
};

/**
 * Emblems carry their own colours, so the stored colour is a constant. Older clients still decode
 * `color` as required and read it as their palette.
 */
const DUET_AVATAR_COLOR: CaptainAvatarPickerColor = "purple";

export function duetAvatar(emblem: DuetEmblem): CaptainAvatar {
  return { preset: DUET_PICKER.emblems[emblem], color: DUET_AVATAR_COLOR };
}

export function normalizeCaptainAvatar(avatar: CaptainAvatar): CaptainAvatar {
  return duetAvatar(captainEmblemOf(avatar));
}
