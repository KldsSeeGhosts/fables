import type {
  CaptainAvatar,
  CaptainAvatarPickerColor,
  CaptainAvatarPickerShape,
} from "@t3tools/contracts";

export type DuetEmblem =
  | "lantern"
  | "comet"
  | "twin-peaks"
  | "bloom"
  | "lit-window"
  | "lighthouse"
  | "orbit"
  | "horizon"
  | "paper-boat"
  | "open-book"
  | "moth"
  | "telescope"
  | "radio-tower"
  | "campfire"
  | "balloon"
  | "rocket"
  | "quill"
  | "record"
  | "die"
  | "teacup"
  | "owl"
  | "cat"
  | "palette"
  | "tv"
  | "mushroom"
  | "firefly-jar"
  | "whale"
  | "cactus"
  | "tent"
  | "cottage"
  | "key"
  | "hourglass"
  | "heart"
  | "umbrella"
  | "snow-globe"
  | "gem"
  | "headphones"
  | "camera"
  | "gamepad"
  | "chess-knight"
  | "sprout"
  | "ramen"
  | "torii"
  | "koi"
  | "anchor"
  | "bell"
  | "letter"
  | "lightbulb"
  | "ufo"
  | "potion";

export const DUET_EMBLEM_ORDER = [
  "lantern",
  "comet",
  "twin-peaks",
  "bloom",
  "lit-window",
  "lighthouse",
  "orbit",
  "horizon",
  "paper-boat",
  "open-book",
  "moth",
  "telescope",
  "radio-tower",
  "campfire",
  "balloon",
  "rocket",
  "quill",
  "record",
  "die",
  "teacup",
  "owl",
  "cat",
  "palette",
  "tv",
  "mushroom",
  "firefly-jar",
  "whale",
  "cactus",
  "tent",
  "cottage",
  "key",
  "hourglass",
  "heart",
  "umbrella",
  "snow-globe",
  "gem",
  "headphones",
  "camera",
  "gamepad",
  "chess-knight",
  "sprout",
  "ramen",
  "torii",
  "koi",
  "anchor",
  "bell",
  "letter",
  "lightbulb",
  "ufo",
  "potion",
] as const satisfies ReadonlyArray<DuetEmblem>;

// Legacy shapes keep their old emblem unless a new emblem claimed them as its stored shape.
const emblemByStoredPreset = {
  circle: "lantern",
  cloud: "moth",
  diamond: "lit-window",
  sparkle: "comet",
  clover: "twin-peaks",
  pebble: "lantern",
  flower: "bloom",
  drop: "paper-boat",
  pill: "open-book",
  triangle: "lighthouse",
  pentagon: "horizon",
  gear: "comet",
  hexagon: "orbit",
  squircle: "lit-window",
  compass: "lantern",
  mountain: "horizon",
  terminal: "lit-window",
  flag: "orbit",
} as const satisfies Record<CaptainAvatar["preset"], DuetEmblem>;

export function captainEmblemOf(avatar: CaptainAvatar): DuetEmblem {
  return emblemByStoredPreset[avatar.preset] ?? "lantern";
}

export const DUET_PICKER: { emblems: Record<DuetEmblem, CaptainAvatarPickerShape> } = {
  emblems: {
    lantern: "circle",
    comet: "sparkle",
    "twin-peaks": "clover",
    bloom: "flower",
    "lit-window": "diamond",
    lighthouse: "triangle",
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
