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

const ember = (duration: number) =>
  loop(duration, [
    [0, { y: 3, opacity: 0 }],
    [0.3, { y: 1 }],
    [1, { y: -2.5, opacity: 0 }],
  ]);
const spin = (duration: number) => skyTrack(duration, [[0], [1, { angle: 360 }]], "linear");
const steam = (duration: number) =>
  loop(duration, [
    [0, { y: 1.5, opacity: 0 }],
    [0.35, {}],
    [0.75, { y: -1.2, opacity: 0.8 }],
    [1, { y: -2, opacity: 0 }],
  ]);
// Lids rest hidden; at `at` they close over the eyes and open again.
const blink = (at: number): readonly NightSkyFrame[] => {
  const open = { sy: 0.2, opacity: 0 };
  return [
    [0, open],
    [at, open],
    [at + 0.02, { sy: 0.2, opacity: 1 }],
    [at + 0.08, { opacity: 1 }],
    [at + 0.14, { sy: 0.2, opacity: 1 }],
    [at + 0.16, open],
    [1, open],
  ];
};
const dab = (delay: number) =>
  skyTrack(500, [[0, { scale: 0 }], [0.65, { scale: 1.2 }], [1]], "out", delay);
const dabLoop = (at: number) =>
  loop(4800, [[0], [at], [at + 0.08, { scale: 1.18 }], [at + 0.16], [1]]);
const firefly = (duration: number, at: number) =>
  loop(duration, [
    [0, { opacity: 0.35 }],
    [at, { opacity: 0.35 }],
    [Math.min(at + 0.12, 0.98), { opacity: 1, scale: 1.25 }],
    [Math.min(at + 0.3, 0.99), { opacity: 0.35 }],
    [1, { opacity: 0.35 }],
  ]);
const rain = (duration: number, delay: number) =>
  skyTrack(duration, [[0, { y: -4, opacity: 0 }], [1]], "out", delay);
const drizzle = (duration: number, at: number) =>
  loop(duration, [
    [0, { y: -2, opacity: 0 }],
    [at, { y: -2, opacity: 0 }],
    [Math.min(at + 0.15, 0.98), {}],
    [Math.min(at + 0.33, 0.99), { y: 2, opacity: 0 }],
    [1, { y: -2, opacity: 0 }],
  ]);
const press = (duration: number, at: number) =>
  loop(duration, [[0], [at], [at + 0.06, { scale: 0.75 }], [at + 0.14], [1]]);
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
  "lit-window": {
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
  comet: {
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
  lighthouse: {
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
  "twin-peaks": {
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
  bloom: {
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
  lantern: {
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
  telescope: {
    signature: {
      tube: skyTrack(1400, [[0, { angle: 14 }], [0.6, { angle: -1.5 }], [1]]),
      star: twinkle(800),
    },
    working: {
      tube: loop(6000, [[0], [0.25, { angle: -2.5 }], [0.5], [0.75, { angle: 2 }], [1]]),
      star: glint(6000),
    },
  },
  "radio-tower": {
    signature: {
      "waves-inner": skyTrack(900, [[0, { scale: 0.5, opacity: 0 }], [1]]),
      "waves-outer": skyTrack(900, [[0, { scale: 0.6, opacity: 0 }], [1]], "out", 250),
      "beacon-glow": skyTrack(700, [
        [0, { opacity: 0.9 }],
        [1, { opacity: 0 }],
      ]),
    },
    working: {
      "waves-inner": loop(3000, [
        [0, { scale: 0.85, opacity: 0.25 }],
        [0.3, {}],
        [0.6, { scale: 0.85, opacity: 0.25 }],
        [1, { scale: 0.85, opacity: 0.25 }],
      ]),
      "waves-outer": loop(3000, [
        [0, { scale: 0.85, opacity: 0.2 }],
        [0.15, { scale: 0.85, opacity: 0.2 }],
        [0.45, {}],
        [0.75, { scale: 0.85, opacity: 0.2 }],
        [1, { scale: 0.85, opacity: 0.2 }],
      ]),
      "beacon-glow": loop(3000, [
        [0, { opacity: 0 }],
        [0.1, { opacity: 0.9 }],
        [0.28, { opacity: 0 }],
        [1, { opacity: 0 }],
      ]),
    },
  },
  campfire: {
    signature: {
      "flame-outer": skyTrack(1100, [[0, { scale: 0.3, opacity: 0 }], [0.6, { scale: 1.08 }], [1]]),
      "flame-inner": skyTrack(
        1100,
        [[0, { scale: 0.3, opacity: 0 }], [0.6, { scale: 1.1 }], [1]],
        "out",
        150,
      ),
      "ember-1": skyTrack(900, [[0, { y: 4, opacity: 0 }], [1]], "out", 500),
      "ember-2": skyTrack(900, [[0, { y: 4, opacity: 0 }], [1]], "out", 700),
    },
    working: {
      "flame-outer": loop(1800, [[0], [0.5, { sy: 1.08, angle: -2 }], [1]]),
      "flame-inner": loop(1800, [[0, { sy: 1.1, angle: 2 }], [0.5], [1, { sy: 1.1, angle: 2 }]]),
      "ember-1": ember(3600),
      "ember-2": ember(4400),
    },
  },
  balloon: {
    signature: {
      burner: skyTrack(
        900,
        [
          [0, { opacity: 0 }],
          [0.3, { opacity: 1 }],
          [1, { opacity: 0 }],
        ],
        "out",
        600,
      ),
    },
    working: {
      burner: loop(2600, [
        [0, { opacity: 0 }],
        [0.1, { opacity: 1 }],
        [0.3, { opacity: 0 }],
        [1, { opacity: 0 }],
      ]),
    },
    stageSignature: skyTrack(1400, [[0, { y: 4 }], [0.6, { y: -0.6 }], [1]]),
    stageWorking: loop(5200, [
      [0],
      [0.25, { y: -0.8, angle: 1.5 }],
      [0.5],
      [0.75, { y: 0.6, angle: -1.5 }],
      [1],
    ]),
  },
  rocket: {
    signature: {
      ship: skyTrack(1300, [[0, { y: 5, opacity: 0 }], [0.5, { y: -1 }], [1]]),
      flame: skyTrack(1300, [[0, { y: 5, sy: 0.3, opacity: 0 }], [0.5, { y: -1, sy: 1.25 }], [1]]),
      spark: twinkle(800),
    },
    working: {
      flame: loop(1800, [[0], [0.5, { sy: 1.15 }], [1]]),
      spark: glint(4800),
    },
  },
  quill: {
    signature: {
      feather: skyTrack(1300, [
        [0, { y: -4, angle: -10, opacity: 0 }],
        [0.5, { y: 0.4 }],
        [0.75, { angle: 3 }],
        [1],
      ]),
      spark: twinkle(900),
    },
    working: {
      feather: loop(4000, [[0], [0.25, { y: -0.4, angle: -4 }], [0.5], [0.75, { angle: 3 }], [1]]),
      spark: glint(5000),
    },
  },
  record: {
    signature: {
      arm: skyTrack(1200, [[0, { angle: -22 }], [1]]),
      sheen: skyTrack(1600, [[0], [1, { angle: 360 }]]),
      label: skyTrack(1600, [[0], [1, { angle: 360 }]]),
    },
    working: {
      sheen: spin(4000),
      label: spin(4000),
      arm: loop(8000, [[0], [0.5, { angle: 1.5 }], [1]]),
    },
  },
  die: {
    signature: { spark: twinkle(800) },
    working: { spark: glint(4800) },
    stageSignature: skyTrack(1200, [
      [0, { y: -5, angle: -90 }],
      [0.45, { y: 0.6, angle: 8 }],
      [0.7, { y: -0.6, angle: -3 }],
      [1],
    ]),
    stageWorking: loop(4800, [
      [0],
      [0.08, { y: -1.4, angle: -6 }],
      [0.16],
      [0.22, { y: -0.5, angle: 2 }],
      [0.28],
      [1],
    ]),
  },
  teacup: {
    signature: {
      "steam-1": skyTrack(1200, [[0, { y: 3, sy: 0.4, opacity: 0 }], [1]], "out", 200),
      "steam-2": skyTrack(1200, [[0, { y: 3, sy: 0.4, opacity: 0 }], [1]], "out", 450),
    },
    working: { "steam-1": steam(3600), "steam-2": steam(4200) },
  },
  owl: {
    signature: { lids: skyTrack(900, blink(0.3)) },
    working: { lids: loop(4400, blink(0.8)) },
    stageSignature: skyTrack(1400, [[0], [0.3, { angle: -8 }], [0.65, { angle: 4 }], [1]]),
    stageWorking: loop(6000, [[0], [0.25, { angle: 2 }], [0.5], [0.75, { angle: -2 }], [1]]),
  },
  cat: {
    signature: {
      body: skyTrack(900, [[0], [0.4, { sy: 1.06 }], [1]]),
      tail: skyTrack(1200, [[0], [0.3, { angle: -14 }], [0.6, { angle: 6 }], [1]]),
      spark: twinkle(600),
    },
    working: {
      body: loop(3600, [[0], [0.5, { sx: 1.01, sy: 1.045 }], [1]]),
      tail: loop(7000, [[0], [0.7], [0.78, { angle: -10 }], [0.88, { angle: 4 }], [1]]),
      spark: glint(7200),
    },
  },
  palette: {
    signature: {
      board: skyTrack(900, [[0, { angle: -12, scale: 0.85 }], [1]]),
      "blob-1": dab(150),
      "blob-2": dab(300),
      "blob-3": dab(450),
    },
    working: {
      "blob-1": dabLoop(0),
      "blob-2": dabLoop(0.33),
      "blob-3": dabLoop(0.66),
    },
  },
  tv: {
    signature: {
      picture: skyTrack(1000, [
        [0, { sy: 0.06, opacity: 0 }],
        [0.15, { sy: 0.06 }],
        [0.5, { sy: 1.08 }],
        [1],
      ]),
      glow: skyTrack(1000, [
        [0, { opacity: 0.6 }],
        [0.4, { opacity: 0.1 }],
        [1, { opacity: 0 }],
      ]),
      antenna: skyTrack(1000, [[0, { angle: -8 }], [0.5, { angle: 4 }], [1]]),
    },
    working: {
      glow: breathe(3600, 0.08, 0.22),
      antenna: loop(6000, [[0], [0.25, { angle: 3 }], [0.5], [0.75, { angle: -3 }], [1]]),
    },
  },
  mushroom: {
    signature: {
      cap: skyTrack(1000, [[0, { sy: 0.3, opacity: 0 }], [0.55, { sy: 1.1 }], [1]]),
      "spore-1": twinkle(500),
      "spore-2": twinkle(700),
    },
    working: {
      "cap-glow": breathe(4400, 0, 0.3),
      "spore-1": ember(4000),
      "spore-2": ember(5200),
    },
  },
  "firefly-jar": {
    signature: {
      "fly-1": appear(400, 100),
      "fly-2": appear(400, 300),
      "fly-3": appear(400, 500),
      "fly-4": appear(400, 700),
    },
    working: {
      "fly-1": firefly(3600, 0),
      "fly-2": firefly(4200, 0.3),
      "fly-3": firefly(3900, 0.55),
      "fly-4": firefly(4600, 0.8),
    },
  },
  whale: {
    signature: {
      body: skyTrack(1200, [[0, { y: 3, opacity: 0 }], [0.6, { y: -0.6 }], [1]]),
      spout: skyTrack(900, [[0, { sy: 0, opacity: 0 }], [0.6, { sy: 1.15 }], [1]], "out", 600),
    },
    working: {
      body: bob(4800, 0.6),
      spout: loop(4800, [
        [0, { sy: 0.2, opacity: 0 }],
        [0.6, { sy: 0.2, opacity: 0 }],
        [0.72, { sy: 1.1 }],
        [0.9, {}],
        [1, { sy: 0.2, opacity: 0 }],
      ]),
    },
  },
  cactus: {
    signature: {
      cactus: skyTrack(1000, [[0, { sy: 0.4, opacity: 0 }], [0.6, { sy: 1.06 }], [1]]),
      flower: dab(600),
      star: twinkle(800),
    },
    working: { flower: dabLoop(0.4), star: skyWink(5200) },
  },
  tent: {
    signature: {
      tent: skyTrack(900, [[0, { sy: 0.3, opacity: 0 }], [0.6, { sy: 1.06 }], [1]]),
      glow: skyTrack(
        900,
        [
          [0, { opacity: 0 }],
          [0.4, { opacity: 0.8 }],
          [1, { opacity: 0 }],
        ],
        "out",
        400,
      ),
      spark: twinkle(700),
    },
    working: { glow: breathe(4000, 0, 0.45), spark: glint(5600) },
  },
  cottage: {
    signature: {
      house: skyTrack(800, [[0, { y: 2, opacity: 0 }], [1]]),
      "window-glow": skyTrack(
        800,
        [
          [0, { opacity: 0 }],
          [0.5, { opacity: 1 }],
          [1, { opacity: 0 }],
        ],
        "out",
        400,
      ),
      "smoke-1": skyTrack(900, [[0, { y: 2, opacity: 0 }], [1]], "out", 500),
      "smoke-2": skyTrack(900, [[0, { y: 2, opacity: 0 }], [1]], "out", 700),
    },
    working: {
      "window-glow": breathe(5000, 0, 0.5),
      "smoke-1": steam(4000),
      "smoke-2": steam(4600),
    },
  },
  key: {
    signature: {
      key: skyTrack(1000, [[0, { angle: -70, scale: 0.7, opacity: 0 }], [0.6, { angle: 6 }], [1]]),
      spark: twinkle(700),
    },
    working: {
      key: loop(6000, [[0], [0.7], [0.78, { angle: 12 }], [0.86, { angle: 12 }], [0.94], [1]]),
      spark: glint(6000),
    },
  },
  hourglass: {
    signature: {},
    working: {
      "sand-top": loop(8000, [[0], [0.9, { sy: 0.35 }], [1]]),
      "sand-bottom": loop(8000, [[0, { sy: 0.5 }], [0.9], [1, { sy: 0.5 }]]),
      stream: breathe(1200, 1, 0.55),
    },
    stageSignature: skyTrack(1100, [[0, { angle: 180 }], [0.7, { angle: -6 }], [1]]),
  },
  heart: {
    signature: {
      heart: skyTrack(900, [[0, { scale: 0.5, opacity: 0 }], [0.55, { scale: 1.12 }], [1]]),
      pulse: skyTrack(700, [[0, { sx: 0 }], [1]], "out", 400),
    },
    working: {
      heart: loop(2400, [
        [0],
        [0.08, { scale: 1.07 }],
        [0.18],
        [0.28, { scale: 1.04 }],
        [0.4],
        [1],
      ]),
    },
  },
  umbrella: {
    signature: {
      canopy: skyTrack(900, [[0, { sx: 0.25, sy: 0.8 }], [0.6, { sx: 1.06 }], [1]]),
      "drop-1": rain(900, 300),
      "drop-2": rain(900, 450),
      "drop-3": rain(900, 600),
    },
    working: {
      canopy: loop(5200, [[0], [0.25, { angle: -2 }], [0.5], [0.75, { angle: 2 }], [1]]),
      "drop-1": drizzle(2400, 0),
      "drop-2": drizzle(2400, 0.35),
      "drop-3": drizzle(2400, 0.65),
    },
  },
  "snow-globe": {
    signature: { snow: skyTrack(1400, [[0, { y: -3, opacity: 0 }], [1]], "out", 300) },
    working: { snow: loop(6000, [[0], [0.5, { y: 1, x: 0.4 }], [1]]) },
    stageSignature: skyTrack(900, [
      [0],
      [0.2, { angle: -8 }],
      [0.45, { angle: 7 }],
      [0.7, { angle: -3 }],
      [1],
    ]),
  },
  gem: {
    signature: {
      gem: skyTrack(1000, [[0, { y: -4, angle: -12, opacity: 0 }], [0.6, { y: 0.4 }], [1]]),
      shine: skyTrack(800, [[0, { opacity: 0 }], [0.5, { opacity: 1 }], [1]], "out", 500),
      spark: twinkle(800),
    },
    working: { shine: breathe(3600, 1, 0.4), spark: glint(5200) },
  },
  headphones: {
    signature: {
      phones: skyTrack(800, [[0, { scale: 0.6, opacity: 0 }], [0.6, { scale: 1.06 }], [1]]),
      note: skyTrack(900, [[0, { y: 3, opacity: 0 }], [0.6, { y: -1 }], [1]], "out", 400),
    },
    working: {
      phones: loop(1800, [[0], [0.12, { scale: 1.03 }], [0.3], [1]]),
      note: loop(3600, [
        [0],
        [0.25, { y: -0.8, angle: -8 }],
        [0.5],
        [0.75, { y: -0.4, angle: 6 }],
        [1],
      ]),
    },
  },
  camera: {
    signature: {
      body: skyTrack(800, [[0, { scale: 0.7, opacity: 0 }], [0.6, { scale: 1.05 }], [1]]),
      "flash-glow": skyTrack(
        700,
        [
          [0, { opacity: 0 }],
          [0.2, { opacity: 0.9, scale: 1.2 }],
          [1, { opacity: 0 }],
        ],
        "out",
        500,
      ),
    },
    working: {
      "flash-glow": loop(7000, [
        [0, { opacity: 0 }],
        [0.8, { opacity: 0 }],
        [0.82, { opacity: 0.9, scale: 1.2 }],
        [0.92, { opacity: 0 }],
        [1, { opacity: 0 }],
      ]),
      glint: breathe(3600, 1, 0.5),
    },
  },
  gamepad: {
    signature: {
      pad: skyTrack(900, [[0, { angle: -14, scale: 0.75, opacity: 0 }], [0.6, { angle: 3 }], [1]]),
      "btn-a": dab(450),
      "btn-b": dab(600),
    },
    working: { "btn-a": press(2400, 0.2), "btn-b": press(2400, 0.55) },
  },
  "chess-knight": {
    signature: {
      knight: skyTrack(1000, [
        [0, { y: -5, angle: -12, opacity: 0 }],
        [0.55, { y: 0.4, angle: 3 }],
        [1],
      ]),
      spark: twinkle(800),
    },
    working: {
      knight: loop(6000, [[0], [0.4], [0.5, { y: -1, angle: -4 }], [0.6], [1]]),
      spark: glint(6000),
    },
  },
  sprout: {
    signature: {
      stem: skyTrack(700, [[0, { sy: 0 }], [1]]),
      "leaf-left": skyTrack(700, [[0, { scale: 0 }], [0.6, { scale: 1.12 }], [1]], "out", 350),
      "leaf-right": skyTrack(700, [[0, { scale: 0 }], [0.6, { scale: 1.12 }], [1]], "out", 500),
    },
    working: {
      "leaf-left": loop(4800, [[0], [0.5, { angle: 5 }], [1]]),
      "leaf-right": loop(4800, [[0], [0.5, { angle: -4 }], [1]]),
    },
  },
  ramen: {
    signature: {
      sticks: skyTrack(1000, [[0], [0.45, { y: -1.6, angle: -5 }], [1]]),
      "steam-1": skyTrack(1000, [[0, { y: 3, opacity: 0 }], [1]], "out", 300),
      "steam-2": skyTrack(1000, [[0, { y: 3, opacity: 0 }], [1]], "out", 500),
    },
    working: {
      "steam-1": steam(3800),
      "steam-2": steam(4400),
      sticks: loop(6000, [[0], [0.5, { y: -0.6, angle: -2 }], [1]]),
    },
  },
  torii: {
    signature: {
      moon: skyTrack(1300, [[0, { y: 5, opacity: 0 }], [1]]),
      petal: skyTrack(1300, [[0, { x: -4, y: -6, angle: -40, opacity: 0 }], [1]], "out", 300),
    },
    working: {
      petal: loop(7000, [
        [0, { x: 2, y: -6, opacity: 0 }],
        [0.15, { x: 1, y: -4 }],
        [0.7, { x: -1, y: 1, angle: 40 }],
        [1, { x: -2, y: 2, angle: 60, opacity: 0 }],
      ]),
    },
  },
  koi: {
    signature: {
      fish: skyTrack(1200, [[0, { x: -6, opacity: 0 }], [0.6, { x: 0.6 }], [1]]),
      ripple: skyTrack(900, [[0, { sx: 0.4, opacity: 0 }], [1]], "out", 400),
    },
    working: {
      fish: loop(4000, [
        [0],
        [0.25, { angle: -3, y: -0.3 }],
        [0.5],
        [0.75, { angle: 3, y: 0.3 }],
        [1],
      ]),
      ripple: loop(4000, [[0], [0.5, { sx: 1.12, opacity: 0.6 }], [1]]),
    },
  },
  anchor: {
    signature: {
      anchor: skyTrack(1200, [
        [0, { y: -6, opacity: 0 }],
        [0.45, { angle: 10 }],
        [0.75, { angle: -4 }],
        [1],
      ]),
      spark: twinkle(900),
    },
    working: {
      anchor: loop(5600, [[0], [0.25, { angle: 4 }], [0.5], [0.75, { angle: -4 }], [1]]),
      spark: glint(5600),
    },
  },
  bell: {
    signature: {
      bell: skyTrack(1200, [
        [0],
        [0.2, { angle: -16 }],
        [0.45, { angle: 11 }],
        [0.7, { angle: -5 }],
        [1],
      ]),
      clapper: skyTrack(1200, [
        [0],
        [0.25, { angle: 20 }],
        [0.5, { angle: -14 }],
        [0.75, { angle: 6 }],
        [1],
      ]),
      rings: skyTrack(
        1000,
        [[0, { opacity: 0, scale: 0.8 }], [0.3, { opacity: 1 }], [1]],
        "out",
        200,
      ),
    },
    working: {
      bell: loop(6000, [[0], [0.72], [0.77, { angle: -8 }], [0.83, { angle: 6 }], [0.9], [1]]),
      clapper: loop(6000, [[0], [0.73], [0.79, { angle: 10 }], [0.85, { angle: -7 }], [0.92], [1]]),
      rings: loop(6000, [
        [0, { opacity: 0.3 }],
        [0.74, { opacity: 0.3 }],
        [0.8, { opacity: 1, scale: 1.1 }],
        [0.95, { opacity: 0.3 }],
        [1, { opacity: 0.3 }],
      ]),
    },
  },
  letter: {
    signature: {
      envelope: skyTrack(900, [[0, { y: 4, opacity: 0 }], [0.6, { y: -0.6 }], [1]]),
      seal: dab(500),
      spark: twinkle(800),
    },
    working: { envelope: bob(4800, 0.5), seal: bob(4800, 0.5), spark: glint(5600) },
  },
  lightbulb: {
    signature: {
      glow: skyTrack(1000, [
        [0, { opacity: 0 }],
        [0.15, { opacity: 0.8 }],
        [0.3, { opacity: 0.1 }],
        [0.45, { opacity: 0.9 }],
        [1, { opacity: 0 }],
      ]),
      rays: skyTrack(1000, [
        [0, { opacity: 0, scale: 0.8 }],
        [0.45, { opacity: 1, scale: 1.06 }],
        [1, { opacity: 0 }],
      ]),
    },
    working: { glow: breathe(3600, 0, 0.35), rays: breathe(3600, 0, 0.7) },
  },
  ufo: {
    signature: {
      saucer: skyTrack(1100, [
        [0, { y: -6, angle: -12, opacity: 0 }],
        [0.6, { y: 0.5, angle: 3 }],
        [1],
      ]),
      lights: skyTrack(1100, [[0, { y: -6, opacity: 0 }], [0.6, { y: 0.5 }], [1]]),
      beam: skyTrack(800, [[0, { sy: 0, opacity: 0 }], [1]], "out", 600),
    },
    working: {
      saucer: loop(4400, [
        [0],
        [0.25, { y: -0.6, angle: 2 }],
        [0.5],
        [0.75, { y: 0.4, angle: -2 }],
        [1],
      ]),
      lights: loop(4400, [[0], [0.25, { y: -0.6 }], [0.5], [0.75, { y: 0.4 }], [1]]),
      beam: breathe(4400, 1, 0.45),
    },
  },
  potion: {
    signature: {
      liquid: skyTrack(1100, [[0, { angle: -12 }], [0.4, { angle: 8 }], [0.7, { angle: -3 }], [1]]),
      "bubble-1": skyTrack(800, [[0, { y: 2, opacity: 0 }], [1]], "out", 400),
      "bubble-2": skyTrack(800, [[0, { y: 2, opacity: 0 }], [1]], "out", 600),
    },
    working: {
      liquid: loop(5200, [[0], [0.25, { angle: 3 }], [0.5], [0.75, { angle: -3 }], [1]]),
      "bubble-1": ember(3400),
      "bubble-2": ember(4200),
    },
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

// [left %, top %, diameter px, opacity]: dense and brightest under the wordmark, settling to a
// faint floor toward the footer so rows further down stay easy to read.
export const DUET_SIDEBAR_STARS = [
  [12, 2.5, 2.5, 0.6875],
  [31, 4, 2, 0.5],
  [70, 3, 2.5, 0.75],
  [88, 6, 2, 0.5625],
  [22, 9, 2, 0.4375],
  [93, 12, 2.5, 0.5],
  [6, 15, 2, 0.375],
  [78, 18, 2, 0.375],
  [46, 23, 2, 0.3125],
  [16, 30, 2, 0.3],
  [91, 34, 2, 0.3],
  [62, 41, 2, 0.3],
  [8, 49, 2, 0.3],
  [84, 57, 2, 0.3],
  [36, 66, 2, 0.3],
  [72, 76, 2, 0.3],
  [18, 86, 2, 0.3],
  [58, 94, 2, 0.3],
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
