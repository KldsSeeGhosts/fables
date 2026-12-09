import type { NightSkyEmblem } from "./nightSkyArt.ts";

export type NightSkyEase = "out" | "loop" | "linear";
export interface NightSkyPose {
  readonly x?: number;
  readonly y?: number;
  readonly scale?: number;
  readonly sx?: number;
  readonly sy?: number;
  readonly angle?: number;
  readonly opacity?: number;
}
export type NightSkyFrame = readonly [offset: number, pose?: NightSkyPose];

export interface NightSkyTrack {
  readonly duration: number;
  readonly delay: number;
  readonly ease: NightSkyEase;
  readonly frames: readonly NightSkyFrame[];
}

export type NightSkyTracks = Readonly<Partial<Record<string, NightSkyTrack>>>;

export function skyTrack(
  duration: number,
  frames: readonly NightSkyFrame[],
  ease: NightSkyEase = "out",
  delay = 0,
): NightSkyTrack {
  return { duration, delay, ease, frames };
}

const loop = (duration: number, frames: readonly NightSkyFrame[]) =>
  skyTrack(duration, frames, "loop");
const lap = (duration: number, x: number) => skyTrack(duration, [[0, { x }], [1]]);
const sway = (duration: number, x: number) =>
  loop(duration, [[0], [0.25, { x }], [0.5], [0.75, { x: -x }], [1]]);
const bob = (duration: number, y: number) => loop(duration, [[0], [0.5, { y: -y }], [1]]);
const breathe = (duration: number, from: number, to: number) =>
  loop(duration, [
    [0, { opacity: from }],
    [0.5, { opacity: to }],
    [1, { opacity: from }],
  ]);
const twinkleDip = { scale: 0.35, angle: -35 };
const twinklePeak = { scale: 1.25, angle: 8 };
const twinkle = (delay: number, duration = 850) =>
  skyTrack(duration, [[0], [0.32, twinkleDip], [0.65, twinklePeak], [1]], "out", delay);
const repeatingTwinkle = (duration: number, delay: number) => {
  const shot = twinkle(delay);
  const frames = shot.frames.map(([offset, pose]): NightSkyFrame => {
    const position = (delay + offset * shot.duration) / duration;
    return pose === undefined ? [position] : [position, pose];
  });
  return loop(duration, [[0], ...frames, [1]]);
};
const glint = (duration: number) =>
  loop(duration, [[0], [0.78], [0.85, twinkleDip], [0.93, twinklePeak], [1]]);

export const skyWink = (duration: number, rest = 1) =>
  loop(duration, [
    [0, { opacity: rest }],
    [0.7, { opacity: rest }],
    [0.76, { opacity: rest === 1 ? 0.25 : 0.12 }],
    [0.85, { opacity: 0.95, scale: 1.15 }],
    [0.9, { opacity: rest }],
    [1, { opacity: rest }],
  ]);

const appear = (duration: number, delay: number) =>
  skyTrack(duration, [[0, { opacity: 0 }], [1]], "out", delay);
const rise = (duration: number, x: number, y: number, lit: number) =>
  skyTrack(duration, [[0, { x, y, opacity: 0 }], [lit, { x: x / 3, y: y / 3 }], [1]]);

const orbitTilt = (-36.4 * Math.PI) / 180;
function orbitTrack(duration: number, front: boolean, ease: NightSkyEase) {
  const steps = Array.from({ length: 13 }, (_, step): NightSkyFrame => {
    const phase = step / 12;
    const a = phase * 2 * Math.PI;
    const x = 14.16 * (Math.cos(a) - 1);
    const y = 4.5 * Math.sin(a);
    const visible = phase < 0.5 || phase === 1 ? front : !front;
    return [
      phase,
      {
        x: x * Math.cos(orbitTilt) - y * Math.sin(orbitTilt),
        y: x * Math.sin(orbitTilt) + y * Math.cos(orbitTilt),
        scale: 1 + 0.12 * Math.sin(a),
        opacity: Number(visible),
      },
    ];
  });
  return skyTrack(duration, steps, ease);
}

const cometArrival = (scale: number) =>
  skyTrack(1100, [
    [0, { x: -3.4, y: 3.4, scale, opacity: 0 }],
    [0.4, { x: -1.1, y: 1.1, scale: (scale + 2) / 3 }],
    [1],
  ]);
const dust = (reverse: boolean) => {
  const near = { opacity: 1 };
  const far = { x: 1.4, y: 1.1, opacity: 0 };
  return loop(
    3600,
    reverse
      ? [
          [0, far],
          [0.5, near],
          [1, far],
        ]
      : [
          [0, near],
          [0.5, far],
          [1, near],
        ],
  );
};
const swayBloom = (distance: number, angle: number) =>
  loop(5000, [
    [0],
    [0.25, { x: distance, angle }],
    [0.5],
    [0.75, { x: -distance, angle: -angle }],
    [1],
  ]);
const lanternSwing: readonly NightSkyFrame[] = [
  [0, { angle: 7 }],
  [0.24, { angle: -4.5 }],
  [0.5, { angle: 2.2 }],
  [0.74, { angle: -0.8 }],
  [1],
];
const lanternLoop: readonly NightSkyFrame[] = [
  [0],
  [0.25, { angle: 2.4 }],
  [0.5],
  [0.75, { angle: -2.4 }],
  [1],
];
const lanternFlicker: readonly NightSkyFrame[] = [
  [0],
  [0.2, { opacity: 0.55 }],
  [0.38, { opacity: 0.95 }],
  [0.54, { opacity: 0.7 }],
  [0.72, { opacity: 0.55 }],
  [0.84, { opacity: 0.95 }],
  [0.94, { opacity: 0.7 }],
  [1],
];
const boatLaunch = skyTrack(1400, [
  [0, { y: -4 }],
  [0.33, { y: 0.8 }],
  [0.55, { y: -0.4 }],
  [0.76, { y: 0.15 }],
  [1],
]);
const boatLoop = loop(3200, [
  [0],
  [0.25, { y: -0.7, angle: 3 }],
  [0.5],
  [0.75, { y: 0.7, angle: -3 }],
  [1],
]);
const bookOpen = skyTrack(900, [[0, { sx: 0.3 }], [1]]);
const ink = (delay: number) => skyTrack(400, [[0, { sx: 0 }], [1]], "out", delay);
const writing = (start: number) => {
  const hidden = { sx: 0, opacity: 0 };
  return loop(5000, [
    [0, hidden],
    [start, { sx: 0 }],
    [start + 0.18],
    [0.84],
    [0.94, { opacity: 0 }],
    [1, hidden],
  ]);
};
const wings = (duration: number, extent: number, delay = 0) =>
  skyTrack(
    duration,
    [
      [0],
      [0.22 * extent, { sx: 0.45 }],
      [0.44 * extent],
      [0.67 * extent, { sx: 0.55 }],
      [extent],
      [1],
    ],
    delay || extent === 1 ? "out" : "loop",
    delay,
  );
const humFrames: readonly NightSkyFrame[] = [
  [0],
  [0.22, { sy: 1.6 }],
  [0.48, { sy: 0.9 }],
  [0.7, { sy: 1.45 }],
  [1],
];

export interface EmblemMotion {
  readonly signature: NightSkyTracks;
  readonly working: NightSkyTracks;
  readonly stageSignature?: NightSkyTrack;
  readonly stageWorking?: NightSkyTrack;
  readonly idle?: NightSkyTracks;
}

export const EMBLEM_MOTION: Record<NightSkyEmblem, EmblemMotion> = {
  horizon: {
    signature: {
      sun: rise(1400, 0, 4, 0.55),
      "wave-front": lap(1400, -1.8),
      "wave-back": lap(1400, 1.8),
      spark: twinkle(550),
    },
    working: {
      sun: bob(4800, 0.7),
      "wave-front": sway(4800, 1.1),
      "wave-back": sway(4800, -1),
      spark: glint(4800),
    },
  },
  orbit: {
    signature: {
      "moonlet-front": orbitTrack(2200, true, "loop"),
      "moonlet-back": orbitTrack(2200, false, "loop"),
    },
    working: {
      "moonlet-front": orbitTrack(10000, true, "linear"),
      "moonlet-back": orbitTrack(10000, false, "linear"),
    },
  },
  terminal: {
    signature: {
      glow: skyTrack(1400, [
        [0, { opacity: 0.42 }],
        [0.15, { opacity: 0.14 }],
        [0.33, { opacity: 0.46 }],
        [1, { opacity: 0 }],
      ]),
      moon: lap(1400, -1.8),
      "star-1": twinkle(400),
      "star-2": twinkle(650, 750),
    },
    working: {
      glow: breathe(3600, 0.14, 0.3),
      "star-1": skyWink(5000),
      "star-2": skyWink(6500),
      moon: sway(9000, 0.4),
    },
  },
  sunburst: {
    signature: {
      "tail-outer": cometArrival(0.45),
      "tail-inner": cometArrival(0.45),
      head: cometArrival(1),
      spark: twinkle(300, 800),
      "dust-1": appear(350, 550),
      "dust-2": appear(350, 700),
    },
    working: {
      "tail-outer": loop(1800, [[0], [0.5, { scale: 1.07 }], [1]]),
      "tail-inner": loop(1800, [[0, { scale: 1.07 }], [0.5], [1, { scale: 1.07 }]]),
      head: bob(3600, 0.35),
      "dust-1": dust(false),
      "dust-2": dust(true),
    },
  },
  prism: {
    signature: {
      "beam-right": skyTrack(1100, [[0, { sx: 0 }], [1]]),
      "lamp-glow": skyTrack(800, [
        [0, { opacity: 0.8 }],
        [1, { opacity: 0 }],
      ]),
      waves: lap(1100, -1.8),
    },
    working: {
      "beam-right": loop(4200, [[0], [0.22, { sx: 0 }], [0.78, { sx: 0 }], [1]]),
      "beam-left": loop(4200, [
        [0, { sx: 0, opacity: 1 }],
        [0.22, { sx: 0, opacity: 1 }],
        [0.5, { opacity: 1 }],
        [0.78, { sx: 0, opacity: 1 }],
        [1, { sx: 0, opacity: 1 }],
      ]),
      "lamp-glow": loop(4200, [
        [0, { opacity: 0 }],
        [0.15, { opacity: 0 }],
        [0.22, { opacity: 0.8 }],
        [0.29, { opacity: 0 }],
        [0.71, { opacity: 0 }],
        [0.78, { opacity: 0.8 }],
        [0.85, { opacity: 0 }],
        [1, { opacity: 0 }],
      ]),
      waves: sway(4200, 1),
    },
  },
  "twin-arcs": {
    signature: { moon: rise(1600, -1, 7, 0.5), spark: twinkle(900, 800) },
    working: {
      moon: loop(8000, [
        [0, { x: -1.4, y: 0.6 }],
        [0.5, { x: 0.6 }],
        [1, { x: -1.4, y: 0.6 }],
      ]),
      spark: glint(4000),
    },
  },
  "heart-wave": {
    signature: {
      petals: skyTrack(1300, [[0, { scale: 0.5, angle: -30 }], [0.74, { scale: 1.07 }], [1]]),
      centre: skyTrack(715, [[0, { scale: 0 }], [0.62, { scale: 1.2 }], [1]], "out", 585),
      leaves: skyTrack(1000, [[0, { scale: 0.6 }], [1]]),
    },
    working: {
      stem: swayBloom(0, 3),
      leaves: swayBloom(0.35, 1.5),
      petals: swayBloom(0.7, 3),
      centre: swayBloom(0.7, 3),
      "centre-glow": loop(5000, [
        [0, { opacity: 0 }],
        [0.125, { x: 0.5, angle: 2, opacity: 0.85 }],
        [0.25, { x: 0.7, angle: 3, opacity: 0 }],
        [0.5, { opacity: 0 }],
        [0.625, { x: -0.5, angle: -2, opacity: 0.85 }],
        [0.75, { x: -0.7, angle: -3, opacity: 0 }],
        [1, { opacity: 0 }],
      ]),
    },
  },
  orb: {
    signature: { highlight: skyTrack(1800, lanternFlicker) },
    working: { highlight: loop(1800, lanternFlicker), glow: breathe(3600, 0.05, 0.3) },
    stageSignature: skyTrack(1800, lanternSwing),
    stageWorking: loop(3600, lanternLoop),
  },
  "paper-boat": {
    signature: {
      sail: boatLaunch,
      hull: boatLaunch,
      waves: lap(1400, 1.8),
      spark: twinkle(700, 700),
    },
    working: {
      sail: boatLoop,
      hull: boatLoop,
      waves: loop(3200, [
        [0, { x: -1.6 }],
        [0.5, { x: 1.6 }],
        [1, { x: -1.6 }],
      ]),
      spark: glint(6400),
    },
  },
  "open-book": {
    signature: {
      "page-left": bookOpen,
      "page-right": bookOpen,
      cover: bookOpen,
      "line-1": ink(600),
      "line-2": ink(800),
      "line-3": ink(1000),
      star: skyTrack(850, [[0, { y: 2.5, scale: 0.5 }], [1]], "out", 300),
    },
    working: {
      "line-1": writing(0),
      "line-2": writing(0.2),
      "line-3": writing(0.4),
      star: bob(2500, 0.7),
    },
  },
  moth: {
    signature: { "wings-upper": wings(900, 1), "wings-lower": wings(860, 1, 40) },
    working: { "wings-upper": wings(3000, 0.25), "wings-lower": wings(3000, 0.25, 40) },
    stageSignature: skyTrack(900, [[0], [0.45, { y: -1.1 }], [1]]),
    stageWorking: loop(6000, [
      [0],
      [0.125, { x: 0.64, y: -0.6, angle: 2.8 }],
      [0.25, { x: 0.9, angle: 4 }],
      [0.5],
      [0.625, { x: -0.64, y: -0.6, angle: -2.8 }],
      [0.75, { x: -0.9, angle: -4 }],
      [1],
    ]),
  },
  "night-sky": {
    signature: {
      "star-1": twinkle(0),
      "star-2": twinkle(250),
      "star-3": twinkle(500),
      sparkle: twinkle(150),
      smile: skyTrack(1600, humFrames),
    },
    working: {
      "star-1": repeatingTwinkle(3200, 0),
      "star-2": repeatingTwinkle(3200, 250),
      "star-3": repeatingTwinkle(3200, 500),
      sparkle: repeatingTwinkle(3200, 150),
      smile: loop(3200, [
        [0],
        [0.11, { sy: 1.6 }],
        [0.24, { sy: 0.9 }],
        [0.35, { sy: 1.45 }],
        [0.5],
        [1],
      ]),
    },
    idle: { "star-1": skyWink(7000), "star-2": skyWink(9000), "star-3": skyWink(11000) },
  },
};

export const NIGHT_SKY_REPEAT_MS = 14000;
export const NIGHT_SKY_SETTLE_MAX_MS = 2600;
export const NIGHT_SKY_FADE_MS = 150;
export const NIGHT_SKY_EASE = {
  out: "cubic-bezier(.2,.8,.2,1)",
  loop: "cubic-bezier(.42,0,.58,1)",
  linear: "linear",
} satisfies Record<NightSkyEase, string>;

export const NIGHT_SKY_NOD = skyTrack(420, [[0], [0.45, { y: -1.6 }], [1]]);
export const NIGHT_SKY_SHIVER = skyTrack(
  380,
  [[0], [0.24, { x: -0.9 }], [0.51, { x: 0.9 }], [0.76, { x: -0.4 }], [1]],
  "linear",
);
export const NIGHT_SKY_BADGE = skyTrack(320, [[0, { scale: 0.4 }], [0.7, { scale: 1.12 }], [1]]);

export function nightSkyPhaseOffset(id: string) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) / 4294967296;
}

export function emblemMotionPolicy(size: number, picker = false) {
  return {
    signatureOnHover: size >= 26 || picker,
    signatureOnAppear: size >= 40,
    working: size >= 26,
    amplitude: size < 40 ? 0.6 : 1,
  };
}

export function nightSkyPose(pose: NightSkyPose = {}, opacity = 1, amplitude = 1) {
  "worklet";
  return {
    x: (pose.x ?? 0) * amplitude,
    y: (pose.y ?? 0) * amplitude,
    sx: 1 + ((pose.sx ?? pose.scale ?? 1) - 1) * amplitude,
    sy: 1 + ((pose.sy ?? pose.scale ?? 1) - 1) * amplitude,
    angle: (pose.angle ?? 0) * amplitude,
    opacity: pose.opacity ?? opacity,
  };
}

export function nightSkyTrackEnd(track: NightSkyTrack) {
  return track.delay + track.duration;
}

// [left %, top %, diameter px, opacity]: dense under the wordmark, thinning toward the footer
// so rows further down stay easy to read, and faint below 70% so the dusk horizon stays clear.
// The last four only add to the zenith.
export const DUET_SIDEBAR_STARS = [
  [12, 2.5, 2.5, 0.715],
  [31, 4, 2, 0.52],
  [70, 3, 2.5, 0.78],
  [88, 6, 2, 0.585],
  [22, 9, 2, 0.455],
  [93, 12, 2.5, 0.52],
  [6, 15, 2, 0.39],
  [78, 18, 2, 0.39],
  [46, 23, 2, 0.325],
  [16, 30, 2, 0.286],
  [91, 34, 2, 0.26],
  [62, 41, 2, 0.234],
  [8, 49, 2, 0.22],
  [84, 57, 2, 0.22],
  [36, 66, 2, 0.22],
  [72, 76, 2, 0.132],
  [18, 86, 2, 0.132],
  [58, 94, 2, 0.132],
  [40, 1.5, 2, 0.6],
  [56, 7, 1.5, 0.45],
  [3, 6, 2, 0.5],
  [64, 13, 1.5, 0.35],
] as const;

/** Static four-point glints near the wordmark: [left %, top %]. Each is 9px across at 0.75. */
export const DUET_SIDEBAR_GLINTS = [
  [82, 4.5],
  [18, 13],
] as const;

/** Slow, staggered winks on a few stars; opacity only, so they stay on the compositor. */
export const DUET_SIDEBAR_WINK_PERIODS: Readonly<Partial<Record<number, number>>> = {
  2: 9000,
  5: 11000,
  9: 13000,
  13: 15000,
};

export const CHORUS_SHOOTING_STAR = skyTrack(900, [
  [0, { x: -48, y: -12, sx: 0.3, opacity: 0 }],
  [0.25, { x: -20, y: -5, sx: 0.7, opacity: 0.85 }],
  [1, { x: 86, y: 21.5, opacity: 0 }],
]);

export function moonMotionPolicy(
  size: number,
  phase: "queued" | "working" | "waiting" | "done" | "failed",
  dimmed: boolean,
) {
  return {
    entrance: !dimmed && size >= 24,
    loop: !dimmed && (phase === "waiting" || (phase === "working" && size >= 24)),
    discStar: !dimmed && phase === "working" && size >= 56,
  };
}
