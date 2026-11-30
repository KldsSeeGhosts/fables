import type { DuetEmblem } from "./captainPalette.ts";

/**
 * Duet creatures, soft matte: one silhouette per emblem in a 0-100 stage, a white wave inside it,
 * and a small pet that perches top right, orbits while the Duet works and carries its status.
 * Everything here is data, so web (HTML layers + CSS) and mobile (react-native-svg) draw the same
 * creature for any emblem and palette.
 */

export type Point = readonly [number, number];

/** A tilted ellipse: the pet's orbit, or Caelestia's ring. */
export interface CreatureEllipse {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
  /** Degrees, clockwise. */
  readonly tilt: number;
}

/** A clipped window the wave rolls through, in stage percent. */
export interface CreatureWave {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly amp: number;
  /** Periods visible in the window; 1.5 so a lone dip never reads as a smile. */
  readonly k: number;
  readonly zig?: boolean;
  /** Rolls the other way, for the second of twin waves. */
  readonly rev?: boolean;
}

export interface CreatureDesign {
  readonly body: string;
  /** The body's bounding box, x0 y0 x1 y1; the matte light is placed from it. */
  readonly box: readonly [number, number, number, number];
  /** Where hops and shivers pivot. */
  readonly origin: Point;
  /** A faint contact shadow under bodies that stand on something. */
  readonly ground?: { readonly y: number; readonly rx: number };
  readonly waves: ReadonlyArray<CreatureWave>;
  /** Caelestia's tilted ring, with real back and front arcs. It never turns in the screen plane. */
  readonly ring?: CreatureEllipse;
  /** Hermes's ten rays. */
  readonly rays?: boolean;
  /** The monitor's dark screen inset. */
  readonly screen?: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly r: number;
  };
  /** Fleet's sea, drawn in the theme line colour across the dome's base. */
  readonly sea?: CreatureWave;
  readonly pet: {
    /** A 20x20 glyph that echoes the emblem. */
    readonly path: string;
    readonly perch: Point;
    readonly fallen: Point;
    readonly orbit: CreatureEllipse;
  };
}

const f2 = (value: number) => Math.round(value * 100) / 100;

const circle = (cx: number, cy: number, r: number) =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
const ellipse = (cx: number, cy: number, rx: number, ry: number) =>
  `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`;

/** A four-point sparkle centred on (cx, cy). */
export function star4(cx: number, cy: number, r: number) {
  const q = r * 0.16;
  return `M${cx} ${cy - r}C${cx + q} ${cy - q} ${cx + q} ${cy - q} ${cx + r} ${cy}C${cx + q} ${cy + q} ${cx + q} ${cy + q} ${cx} ${cy + r}C${cx - q} ${cy + q} ${cx - q} ${cy + q} ${cx - r} ${cy}C${cx - q} ${cy - q} ${cx - q} ${cy - q} ${cx} ${cy - r}Z`;
}

function rotate([x, y]: Point, cx: number, cy: number, deg: number): Point {
  const a = (deg * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)];
}

/** A point on a tilted ellipse; 0deg is its right end, 90deg its front (lowest) point. */
export function pointOnEllipse(e: CreatureEllipse, deg: number): Point {
  const a = (deg * Math.PI) / 180;
  return rotate([e.cx + e.rx * Math.cos(a), e.cy + e.ry * Math.sin(a)], e.cx, e.cy, e.tilt);
}

/** The back (upper) and front (lower) halves of a tilted ellipse, for drawing behind and over a body. */
export function ellipseArcs({ cx, cy, rx, ry, tilt }: CreatureEllipse) {
  return {
    back: `M${cx - rx} ${cy}A${rx} ${ry} 0 0 1 ${cx + rx} ${cy}`,
    front: `M${cx + rx} ${cy}A${rx} ${ry} 0 0 1 ${cx - rx} ${cy}`,
    transform: `rotate(${tilt} ${cx} ${cy})`,
  };
}

/**
 * The orbit as two axis vectors, so one generic keyframe pair walks every emblem's ellipse:
 * offset = a * cos(t) + b * sin(t), in stage units.
 */
export function orbitAxes({ rx, ry, tilt }: CreatureEllipse) {
  const t = (tilt * Math.PI) / 180;
  return {
    ax: f2(rx * Math.cos(t)),
    ay: f2(rx * Math.sin(t)),
    bx: f2(-ry * Math.sin(t)),
    by: f2(ry * Math.cos(t)),
  };
}

const ORBIT_STEPS = 36;
/** Pets grow toward the viewer: ±14% across the orbit. */
const ORBIT_DEPTH = 0.14;

/**
 * One lap as stops: offset from the orbit centre, depth scale and which half is in front. Mobile
 * interpolates these directly; web's keyframes use the same cos/sin table.
 */
export function orbitStops(e: CreatureEllipse) {
  return Array.from({ length: ORBIT_STEPS + 1 }, (_, i) => {
    const deg = (i * 360) / ORBIT_STEPS;
    const [x, y] = pointOnEllipse(e, deg);
    return {
      t: i / ORBIT_STEPS,
      dx: f2(x - e.cx),
      dy: f2(y - e.cy),
      scale: f2(1 + ORBIT_DEPTH * Math.sin((deg * Math.PI) / 180)),
      front: deg <= 180,
    };
  });
}

function sine(len: number, yMid: number, amp: number, periods: number) {
  const steps = Math.max(16, Math.round(periods * 16));
  let d = "";
  for (let i = 0; i <= steps; i++) {
    const x = (len * i) / steps;
    const y = yMid - amp * Math.sin((2 * Math.PI * periods * i) / steps);
    d += `${i ? "L" : "M"}${f2(x)} ${f2(y)}`;
  }
  return d;
}

function zigzag(len: number, yMid: number, amp: number, periods: number) {
  let d = `M0 ${yMid}`;
  const q = len / (periods * 4);
  for (let i = 1; i <= periods * 4; i++) {
    const y = i % 2 === 0 ? yMid : i % 4 === 1 ? yMid - amp : yMid + amp;
    d += `L${f2(q * i)} ${f2(y)}`;
  }
  return d;
}

/**
 * A rolling wave's strip: the window plus one period, rolled by exactly one period, so a window can
 * show 1.5 periods and still loop seamlessly. `stripWidth` is in percent of the window and `roll`
 * in percent of the strip.
 */
export function rollingWave(wave: CreatureWave) {
  const period = wave.w / wave.k;
  const length = wave.w + period;
  const periods = wave.k + 1;
  return {
    d: wave.zig
      ? zigzag(length, wave.h / 2, wave.amp, periods)
      : sine(length, wave.h / 2, wave.amp, periods),
    viewWidth: f2(length),
    stripWidth: f2((length / wave.w) * 100),
    roll: f2((-period / length) * 100),
  };
}

const HEART =
  "M50 85C46.6 82.9 43.1 80.6 39.6 78C25.1 67.4 14 57 14 41.2C14 28.8 23 19.6 34.4 19.6C41.4 19.6 47 23.5 50 29.2C53 23.5 58.6 19.6 65.6 19.6C77 19.6 86 28.8 86 41.2C86 57 74.9 67.4 60.4 78C56.9 80.6 53.4 82.9 50 85Z";
const PRISM =
  "M43 22.4C46.4 16.6 53.6 16.6 57 22.4L85.1 70.4C88.6 76.4 85.4 83 78.4 83H21.6C14.6 83 11.4 76.4 14.9 70.4Z";
const DROP = "M50 14C57 26 78 41 78 60A28 28 0 0 1 22 60C22 41 43 26 50 14Z";
const MONITOR =
  "M28 20H72C80 20 84 24 84 32V58C84 66 80 70 72 70H56L58 79H66Q68 79 68 81Q68 83 66 83H34Q32 83 32 81Q32 79 34 79H42L44 70H28C20 70 16 66 16 58V32C16 24 20 20 28 20Z";
const DOME_LOW = "M19 66A31 31 0 0 1 81 66Z";
const STAR_PET = star4(10, 10, 9.5);

const CAELESTIA_RING: CreatureEllipse = { cx: 50, cy: 50, rx: 45, ry: 12.5, tilt: -16 };

export const captainCreatures = {
  orb: {
    body: DROP,
    box: [22, 14, 78, 88],
    origin: [50, 88],
    ground: { y: 91, rx: 20 },
    waves: [{ x: 28, y: 50, w: 44, h: 16, amp: 4, k: 1.5 }],
    pet: {
      path: "M10 2C12.2 5.6 16 8.6 16 12.4A6 6 0 0 1 4 12.4C4 8.6 7.8 5.6 10 2Z",
      perch: [76, 22],
      fallen: [82, 86],
      orbit: { cx: 50, cy: 60, rx: 42, ry: 12, tilt: -12 },
    },
  },
  "twin-arcs": {
    body: ellipse(50, 53, 36, 27),
    box: [14, 26, 86, 80],
    origin: [50, 80],
    ground: { y: 83, rx: 25 },
    waves: [
      { x: 22, y: 40, w: 56, h: 12, amp: 2.8, k: 1.5 },
      { x: 22, y: 53, w: 56, h: 12, amp: 2.8, k: 1.5, rev: true },
    ],
    pet: {
      path: ellipse(10, 10, 8.5, 6.2),
      perch: [82, 24],
      fallen: [86, 82],
      orbit: { cx: 50, cy: 53, rx: 45, ry: 12, tilt: -10 },
    },
  },
  "heart-wave": {
    body: HEART,
    box: [14, 19.6, 86, 85],
    origin: [50, 85],
    ground: { y: 88, rx: 16 },
    waves: [{ x: 24, y: 39, w: 52, h: 16, amp: 4, k: 1.5 }],
    pet: {
      path: "M10 17.5C5.2 14.4 2 11.6 2 7.6C2 4.9 4 3 6.3 3C7.9 3 9.2 3.9 10 5.3C10.8 3.9 12.1 3 13.7 3C16 3 18 4.9 18 7.6C18 11.6 14.8 14.4 10 17.5Z",
      perch: [85, 15],
      fallen: [82, 86],
      orbit: { cx: 50, cy: 52, rx: 44, ry: 13, tilt: -14 },
    },
  },
  terminal: {
    body: MONITOR,
    box: [16, 20, 84, 83],
    origin: [50, 83],
    ground: { y: 86, rx: 22 },
    screen: { x: 23, y: 27, w: 54, h: 36, r: 6 },
    waves: [{ x: 28, y: 36, w: 44, h: 16, amp: 4.2, k: 2, zig: true }],
    pet: {
      path: "M5.5 3.5H14.5Q16.5 3.5 16.5 5.5V14.5Q16.5 16.5 14.5 16.5H5.5Q3.5 16.5 3.5 14.5V5.5Q3.5 3.5 5.5 3.5Z",
      perch: [86, 14],
      fallen: [84, 84],
      orbit: { cx: 50, cy: 47, rx: 45, ry: 12, tilt: -10 },
    },
  },
  prism: {
    body: PRISM,
    box: [14, 18, 86, 83],
    origin: [50, 83],
    ground: { y: 86, rx: 26 },
    waves: [{ x: 29, y: 55, w: 42, h: 13, amp: 3.3, k: 1.5 }],
    pet: {
      path: "M10 1.5L17 10L10 18.5L3 10Z",
      perch: [74, 17],
      fallen: [87, 86],
      orbit: { cx: 50, cy: 57, rx: 43, ry: 12, tilt: -12 },
    },
  },
  orbit: {
    body: circle(50, 50, 23),
    box: [27, 27, 73, 73],
    origin: [50, 50],
    waves: [],
    ring: CAELESTIA_RING,
    pet: {
      // A crescent moon that rides the ring itself.
      path: "M12.6 2.2A8.2 8.2 0 1 0 17.8 12.6A6.6 6.6 0 0 1 12.6 2.2Z",
      perch: pointOnEllipse(CAELESTIA_RING, 28),
      fallen: [80, 84],
      orbit: CAELESTIA_RING,
    },
  },
  sunburst: {
    body: circle(50, 50, 24),
    box: [26, 26, 74, 74],
    origin: [50, 50],
    waves: [{ x: 33, y: 44, w: 34, h: 13, amp: 3, k: 1.5 }],
    rays: true,
    pet: {
      path: STAR_PET,
      perch: [84, 15],
      fallen: [84, 86],
      orbit: { cx: 50, cy: 50, rx: 46, ry: 13, tilt: -14 },
    },
  },
  horizon: {
    body: DOME_LOW,
    box: [19, 35, 81, 66],
    origin: [50, 66],
    waves: [],
    sea: { x: 4, y: 59, w: 92, h: 14, amp: 3, k: 2 },
    pet: {
      path: STAR_PET,
      perch: [78, 24],
      fallen: [84, 86],
      orbit: { cx: 50, cy: 54, rx: 42, ry: 11, tilt: -8 },
    },
  },
} as const satisfies Record<DuetEmblem, CreatureDesign>;

/** Hermes's rays as ten short strokes around the sun. */
export const CREATURE_RAYS = Array.from({ length: 10 }, (_, i) => {
  const a = ((i * 36 - 90) * Math.PI) / 180;
  return `M${f2(50 + 30 * Math.cos(a))} ${f2(50 + 30 * Math.sin(a))}L${f2(50 + 37.5 * Math.cos(a))} ${f2(50 + 37.5 * Math.sin(a))}`;
}).join("");

/** Stage units; sidebar rows (`sm`, 32px and under) drop the rim, shadow and reflection. */
export type CreatureTier = "sm" | "lg";
export const creatureTier = (px: number): CreatureTier => (px <= 32 ? "sm" : "lg");

export const CREATURE_METRICS = {
  sm: { zoom: 1.2, pet: 22, wave: 6, sea: 5.2, ray: 6.4, ring: 5, petOutline: 3 },
  lg: { zoom: 1.08, pet: 14, wave: 4.2, sea: 3.6, ray: 4.2, ring: 3.4, petOutline: 2.4 },
} as const satisfies Record<CreatureTier, Record<string, number>>;

/** Mixes two #rrggbb colours; every derived creature colour comes from the palette ink this way. */
export function mixInk(from: string, toward: string, amount: number): string {
  const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const a = channels(from);
  const b = channels(toward);
  return `#${a
    .map((value, i) =>
      Math.round(value + (b[i]! - value) * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** Pulls an ink toward its own grey; mobile uses it where web applies a CSS saturate filter. */
export function desaturateInk(ink: string, saturation: number): string {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(ink.slice(i, i + 2), 16));
  const luma = Math.round(0.299 * r! + 0.587 * g! + 0.114 * b!);
  return mixInk(ink, `#${luma.toString(16).padStart(2, "0").repeat(3)}`, 1 - saturation);
}

/** A failed Duet's body: web's `saturate(.55) brightness(.9)` as a colour. */
export const failedInk = (ink: string) => mixInk(desaturateInk(ink, 0.55), "#000000", 0.1);

/** A creature's matte finish and pet colours, from its palette ink. */
export function creatureColors(ink: string, emblem: DuetEmblem) {
  const moon = emblem === "orbit";
  return {
    ink,
    /** Radial light from the upper left: +14% white to -20% black. No highlight. */
    light: mixInk(ink, "#ffffff", 0.14),
    shade: mixInk(ink, "#000000", 0.2),
    rim: mixInk(ink, "#000000", 0.38),
    screen: mixInk(ink, "#000000", 0.5),
    rays: mixInk(ink, "#ffffff", 0.12),
    pet: {
      dark: mixInk(ink, "#ffffff", moon ? 0.82 : 0.5),
      light: mixInk(ink, "#000000", moon ? 0.38 : 0.08),
    },
    ring: { dark: mixInk(ink, "#ffffff", 0.5), light: mixInk(ink, "#000000", 0.08) },
  };
}

/** Where the matte light sits for a body, in stage units. */
export function creatureLight(design: CreatureDesign) {
  const [x0, y0, x1, y1] = design.box;
  return {
    cx: f2(x0 + (x1 - x0) * 0.34),
    cy: f2(y0 + (y1 - y0) * 0.24),
    r: f2(Math.max(x1 - x0, y1 - y0) * 0.98),
  };
}

// Chorus is the threebot Bot's cousin. A ball holding a night sky: three cloud banks climbing the sides, sparkles above, and the family's
// white wave in the valley where the Bot has two pill eyes. The big sparkle is its pet.

const NIGHT = "#0b1433";
const BOT_CENTER = 114.27;
const BOT_SCALE = 49 / 112;
const botX = (v: number) => f2(50 + (v - BOT_CENTER) * BOT_SCALE);
const botR = (r: number) => f2(r * BOT_SCALE);

type Puff = readonly [number, number, number];
const PUFFS = {
  far: [
    [126, 158, 15],
    [150, 146, 18],
    [101, 148, 17],
    [177, 122, 22],
    [75, 126, 21],
    [205, 100, 24],
    [46, 98, 24],
    [232, 84, 22],
    [16, 76, 24],
  ],
  middle: [
    [128, 178, 17],
    [150, 172, 20],
    [105, 170, 20],
    [178, 152, 27],
    [83, 151, 28],
    [212, 130, 33],
    [47, 124, 33],
    [8, 108, 38],
    [247, 112, 26],
  ],
  near: [
    [136, 224, 20],
    [110, 216, 24],
    [164, 208, 30],
    [76, 200, 30],
    [203, 174, 36],
    [2, 166, 52],
    [241, 151, 30],
  ],
} as const satisfies Record<string, ReadonlyArray<Puff>>;
export type ChorusBankName = keyof typeof PUFFS;
export const CHORUS_BANKS = [
  "far",
  "middle",
  "near",
] as const satisfies ReadonlyArray<ChorusBankName>;

function chorusBank(list: ReadonlyArray<Puff>) {
  const sorted = [...list].sort((a, b) => a[0] - b[0]);
  const mass = `M-30 130L-30 ${botX(sorted[0]![1])}${sorted.map(([x, y]) => `L${botX(x)} ${botX(y)}`).join("")}L130 ${botX(sorted.at(-1)![1])}L130 130Z`;
  return {
    mass,
    puffs: list.map(([x, y, r]) => ({ cx: botX(x), cy: botX(y), r: botR(r) })),
  };
}

export const chorusDesign = {
  banks: {
    far: chorusBank(PUFFS.far),
    middle: chorusBank(PUFFS.middle),
    near: chorusBank(PUFFS.near),
  },
  sparks: [
    [44.5, 15.5, 2.6],
    [75, 17.5, 1.7],
    [85, 40, 1.3],
    [14.5, 47, 1.2],
  ] as ReadonlyArray<Puff>,
  dots: [
    [33, 12],
    [58, 9],
    [66, 26],
    [24, 34],
    [52, 24],
    [81, 28],
    [40, 31],
    [70, 35],
    [60, 15],
  ] as ReadonlyArray<Point>,
  wave: { x: 32, y: 41, w: 36, h: 14, amp: 3, k: 1.5 } satisfies CreatureWave,
  pet: { path: STAR_PET, perch: [27, 23] as Point },
  moon: "M12.6 2.2A8.2 8.2 0 1 0 17.8 12.6A6.6 6.6 0 0 1 12.6 2.2Z",
  /** The coral arc that lights the lower rim on failure, 20deg to 160deg. */
  failArc: (() => {
    const at = (deg: number) =>
      [
        50 + 47.5 * Math.cos((deg * Math.PI) / 180),
        50 + 47.5 * Math.sin((deg * Math.PI) / 180),
      ].map(f2);
    const [x0, y0] = at(20);
    const [x1, y1] = at(160);
    return `M${x0} ${y0}A47.5 47.5 0 0 1 ${x1} ${y1}`;
  })(),
  /** The done shower: five sparkles thrown outward, in percent of the medallion. */
  shower: [
    [-34, -30],
    [-12, -42],
    [14, -44],
    [36, -28],
    [44, -6],
  ] as ReadonlyArray<Point>,
  night: NIGHT,
} as const;

/** Chorus's sky, banks and sparkle, mixed from its palette toward night so any palette works. */
export function chorusColors(ink: string) {
  return {
    sky: [mixInk(ink, NIGHT, 0.86), mixInk(ink, NIGHT, 0.74), mixInk(ink, "#24124a", 0.6)] as const,
    base: {
      far: mixInk(ink, NIGHT, 0.6),
      middle: mixInk(ink, NIGHT, 0.36),
      near: mixInk(ink, "#ffffff", 0.04),
    },
    crest: {
      far: mixInk(ink, NIGHT, 0.5),
      middle: mixInk(ink, NIGHT, 0.2),
      near: mixInk(ink, "#ffffff", 0.24),
    },
    spark: mixInk(ink, "#ffffff", 0.9),
    moon: mixInk(ink, "#ffffff", 0.88),
    rim: mixInk(ink, "#ffffff", 0.35),
  };
}
