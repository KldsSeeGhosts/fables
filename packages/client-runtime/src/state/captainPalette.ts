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

const knownEmblems: ReadonlySet<string> = new Set(DUET_EMBLEM_ORDER);
const isDuetEmblem = (value: string | undefined): value is DuetEmblem =>
  value !== undefined && knownEmblems.has(value);

export function captainEmblemOf(avatar: CaptainAvatar): DuetEmblem {
  if (isDuetEmblem(avatar.emblem)) return avatar.emblem;
  return emblemByStoredPreset[avatar.preset] ?? "lantern";
}

// The first eleven emblems round-trip through a picker shape that older clients understand.
const ORIGINAL_EMBLEM_PRESETS: Partial<Record<DuetEmblem, CaptainAvatarPickerShape>> = {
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
};

// Later emblems also store a shape no picker writes, so older clients show the lantern and a
// legacy save that keeps this shape can keep the emblem.
export const LATER_EMBLEM_PRESET: CaptainAvatarPickerShape = "pebble";

/**
 * Emblems carry their own colours, so the stored colour is a constant. Older clients still decode
 * `color` as required and read it as their palette.
 */
const DUET_AVATAR_COLOR: CaptainAvatarPickerColor = "purple";

export function duetAvatar(emblem: DuetEmblem): CaptainAvatar {
  const preset = ORIGINAL_EMBLEM_PRESETS[emblem];
  return preset === undefined
    ? { preset: LATER_EMBLEM_PRESET, color: DUET_AVATAR_COLOR, emblem }
    : { preset, color: DUET_AVATAR_COLOR };
}

export function normalizeCaptainAvatar(avatar: CaptainAvatar): CaptainAvatar {
  return duetAvatar(captainEmblemOf(avatar));
}
