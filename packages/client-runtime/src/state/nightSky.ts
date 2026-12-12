import type { OrchestrationV2TurnItemStatus } from "@t3tools/contracts";
import type { DuetEmblem } from "./captainPalette.ts";
import type { CaptainTaskStatus } from "./captainTasks.ts";
import { skyTrack, skyWink, type NightSkyTrack } from "./nightSkyMotion.ts";

export {
  CHORUS_EMBLEM_SVG,
  DUET_EMBLEM_SVG,
  NIGHT_SKY_LAYERS,
  SKY_DISC_STAR_SVG,
  SKY_DISC_SVG,
  SKY_DISC_WITHOUT_STAR_SVG,
  nightSkySvg,
  type NightSkyEmblem,
  type NightSkyLayer,
} from "./nightSkyArt.ts";
export {
  CHORUS_SHOOTING_STAR,
  DUET_SIDEBAR_STARS,
  DUET_SIDEBAR_WINK_PERIODS,
  EMBLEM_MOTION,
  NIGHT_SKY_BADGE,
  NIGHT_SKY_EASE,
  NIGHT_SKY_FADE_MS,
  NIGHT_SKY_NOD,
  NIGHT_SKY_REPEAT_MS,
  NIGHT_SKY_SETTLE_MAX_MS,
  NIGHT_SKY_SHIVER,
  emblemMotionPolicy,
  moonMotionPolicy,
  nightSkyPhaseOffset,
  nightSkyPose,
  nightSkyTrackEnd,
  skyTrack,
  skyWink,
  type NightSkyTrack,
  type NightSkyTracks,
} from "./nightSkyMotion.ts";

/** One colour from each emblem's art, for the few places a Duet tints a rule or chip. */
export const DUET_EMBLEM_ACCENT = {
  lantern: "#e2664f",
  comet: "#8f72d6",
  "twin-peaks": "#5b7f92",
  bloom: "#e9758f",
  "lit-window": "#c98658",
  lighthouse: "#d85a49",
  orbit: "#cf6595",
  horizon: "#e2644e",
  "paper-boat": "#6fa7c9",
  "open-book": "#cf6f4c",
  moth: "#a68ee4",
  telescope: "#7660c6",
  "radio-tower": "#7660c6",
  campfire: "#e2644e",
  balloon: "#e2644e",
  rocket: "#e2644e",
  quill: "#e9758f",
  record: "#7660c6",
  die: "#a690e8",
  teacup: "#f08ba1",
  owl: "#7660c6",
  cat: "#f4a081",
  palette: "#c98658",
  tv: "#d85a49",
  mushroom: "#e2644e",
  "firefly-jar": "#e8b768",
  whale: "#5b7f92",
  cactus: "#7fae6a",
  tent: "#e2644e",
  cottage: "#d85a49",
  key: "#e8b768",
  hourglass: "#c98658",
  heart: "#e9758f",
  umbrella: "#7660c6",
  "snow-globe": "#7660c6",
  gem: "#e9758f",
  headphones: "#e2644e",
  camera: "#7660c6",
  gamepad: "#a690e8",
  "chess-knight": "#a690e8",
  sprout: "#7fae6a",
  ramen: "#e2644e",
  torii: "#d85a49",
  koi: "#e2644e",
  anchor: "#a690e8",
  bell: "#e8b768",
  letter: "#a690e8",
  lightbulb: "#e8b768",
  ufo: "#5b7f92",
  potion: "#e9758f",
} as const satisfies Record<DuetEmblem, string>;

export const CHORUS_ACCENT = "#7660c6";

export function svgDataUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

interface SoloTone {
  readonly tone: string;
  /** `color-mix(in srgb, tone 38%, #121320)`. */
  readonly crater: string;
  /** `color-mix(in srgb, tone 14%, #14151f)`. */
  readonly night: string;
}

const tone = (value: string, crater: string, night: string): SoloTone => ({
  tone: value,
  crater,
  night,
});

/** Who is working: one tone per provider driver, all in one lightness band. */
const SOLO_PROVIDER_TONES: Readonly<Record<string, SoloTone>> = {
  claudeAgent: tone("#e5835f", "#623e38", "#312428"),
  codex: tone("#a9c6e6", "#4b576b", "#292e3b"),
  cursor: tone("#cfc6b8", "#5a575a", "#2e2e34"),
  grok: tone("#b9a7f0", "#514b6f", "#2b293c"),
  opencode: tone("#9dc483", "#475646", "#272e2d"),
  kiro: tone("#e9be6b", "#64543c", "#322d2a"),
  pi: tone("#6fc2b8", "#35565a", "#212d34"),
  // Not in the design; picked in the same lightness band.
  antigravity: tone("#8fb4f2", "#425070", "#252b3d"),
  muse: tone("#e89cc0", "#63475d", "#322836"),
  fx: tone("#cfd27e", "#5a5c44", "#2e2f2c"),
};
const SOLO_FALLBACK_TONE = tone("#c3c0cf", "#555562", "#2c2d38");

export function soloProviderTone(driver: string | null | undefined): SoloTone {
  return (driver ? SOLO_PROVIDER_TONES[driver] : undefined) ?? SOLO_FALLBACK_TONE;
}

export type SoloMoonPhase = "queued" | "working" | "waiting" | "done" | "failed";

/** A moon's phase plus whether it draws at half strength (stopped or offline). */
export interface SoloMoonState {
  readonly phase: SoloMoonPhase;
  readonly dimmed: boolean;
}

export function soloMoonState(status: CaptainTaskStatus | "offline"): SoloMoonState {
  switch (status) {
    case "working":
      return { phase: "working", dimmed: false };
    case "needs-input":
      return { phase: "waiting", dimmed: false };
    case "ready":
    case "done":
      return { phase: "done", dimmed: false };
    case "failed":
      return { phase: "failed", dimmed: false };
    case "stopped":
    case "offline":
      return { phase: "queued", dimmed: true };
    case "scheduled":
    case "unknown":
      return { phase: "queued", dimmed: false };
  }
}

const svg16 = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16">${body}</svg>`;

const WAITING_MOON = svg16(
  `<path d="M8.6 2a6.2 6.2 0 1 0 5.2 9.5A5.2 5.2 0 0 1 8.6 2z" fill="#e9be6b"/><circle cx="5.2" cy="10.2" r=".8" fill="#000" opacity=".16"/><path d="M13 1.2l.45 1.35 1.35.45-1.35.45L13 4.8l-.45-1.35L11.2 3l1.35-.45z" fill="#f6dfa6"/>`,
);
const FAILED_MOON = svg16(
  `<circle cx="8" cy="8" r="6.4" fill="#5a2622"/><path d="M8 1.6a6.4 6.4 0 0 1 0 12.8a4.4 6.4 0 0 0 0-12.8z" fill="#ef9087" opacity=".6"/><circle cx="6" cy="6.4" r="1.2" fill="#000" opacity=".25"/><circle cx="9.8" cy="10" r=".9" fill="#000" opacity=".22"/><circle cx="8" cy="8" r="6.4" fill="none" stroke="#ef9087" stroke-width=".9"/>`,
);

/** The moon art for one provider tone and phase, as an SVG document. */
export function soloMoonSvg({ tone, crater, night }: SoloTone, phase: SoloMoonPhase): string {
  switch (phase) {
    case "queued":
      return svg16(
        `<circle cx="8" cy="8" r="6.2" fill="${night}"/><circle cx="8" cy="8" r="6.2" fill="none" stroke="${tone}" stroke-width="1" stroke-dasharray="1.6 1.6" opacity=".9"/><path d="M11.6 3.3a6.2 6.2 0 0 1 0 9.4a7 7 0 0 0 0-9.4z" fill="${tone}" opacity=".55"/>`,
      );
    case "working":
      return svg16(
        `<circle cx="8" cy="8" r="6.4" fill="${crater}"/><path d="M8 1.6a6.4 6.4 0 0 1 0 12.8a3.4 6.4 0 0 1 0-12.8z" fill="${tone}"/><circle cx="10.2" cy="6" r="1.1" fill="${crater}" opacity=".45"/><circle cx="9.4" cy="10.4" r=".8" fill="${crater}" opacity=".4"/><circle cx="4.8" cy="9" r=".9" fill="#000" opacity=".22"/>`,
      );
    case "done":
      return svg16(
        `<circle cx="8" cy="8" r="6.4" fill="${tone}"/><circle cx="6" cy="6.2" r="1.35" fill="${crater}" opacity=".5"/><circle cx="10.1" cy="9.9" r="1.05" fill="${crater}" opacity=".45"/><circle cx="9.6" cy="5.2" r=".6" fill="${crater}" opacity=".4"/><circle cx="5.6" cy="10.4" r=".55" fill="${crater}" opacity=".35"/><path d="M3.2 6.4a5 5 0 0 1 3.4-4.2" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width=".9" stroke-linecap="round"/>`,
      );
    case "waiting":
      return WAITING_MOON;
    case "failed":
      return FAILED_MOON;
  }
}

export function turnItemMoonState(status: OrchestrationV2TurnItemStatus): SoloMoonState {
  switch (status) {
    case "running":
      return { phase: "working", dimmed: false };
    case "waiting":
      return { phase: "waiting", dimmed: false };
    case "completed":
      return { phase: "done", dimmed: false };
    case "failed":
      return { phase: "failed", dimmed: false };
    case "cancelled":
    case "interrupted":
      return { phase: "queued", dimmed: true };
    case "idle":
    case "pending":
      return { phase: "queued", dimmed: false };
  }
}

export interface SoloMoonLayer {
  readonly name: string;
  readonly xml: string;
  readonly origin: readonly [number, number];
  readonly opacity: number;
  readonly entrance?: NightSkyTrack;
  readonly loop?: NightSkyTrack;
}

export const SOLO_DISC_WINK = skyWink(6000, 0.6);

export function soloMoonLayers(
  colors: SoloTone,
  phase: SoloMoonPhase,
  large: boolean,
): readonly SoloMoonLayer[] {
  const { tone, crater } = colors;
  const layer = (
    name: string,
    body: string,
    origin: readonly [number, number] = [8, 8],
    entrance?: NightSkyTrack,
    loop?: NightSkyTrack,
    opacity = 1,
  ): SoloMoonLayer => ({
    name,
    xml: svg16(body),
    origin,
    opacity,
    ...(entrance ? { entrance } : {}),
    ...(loop ? { loop } : {}),
  });
  const image = (name: string, entrance: NightSkyTrack): SoloMoonLayer => ({
    name,
    xml: soloMoonSvg(colors, phase),
    origin: [8, 8],
    opacity: 1,
    entrance,
  });
  const fade = (duration: number) => skyTrack(duration, [[0, { opacity: 0 }], [1]]);
  const lit = `<path d="M8 1.6a6.4 6.4 0 0 1 0 12.8z" fill="${tone}"/>`;
  const terminator = `<ellipse cx="8" cy="8" rx="6.4" ry="6.4" fill="${tone}"/>`;
  switch (phase) {
    case "queued":
      return [image("queued", fade(400))];
    case "working": {
      const rise = skyTrack(700, [[0, { x: 1.2, opacity: 0 }], [1]]);
      return [
        layer("night", `<circle cx="8" cy="8" r="6.4" fill="${crater}"/>`),
        layer(
          "terminator",
          terminator,
          [8, 8],
          skyTrack(700, [
            [0, { sx: 0 }],
            [1, { sx: 0.53125 }],
          ]),
          skyTrack(
            3600,
            [
              [0, { sx: 0.53125 }],
              [0.5, { sx: 0.74 }],
              [1, { sx: 0.53125 }],
            ],
            "loop",
          ),
        ),
        layer(
          "lit-half",
          lit +
            `<circle cx="10.2" cy="6" r="1.1" fill="${crater}" opacity=".45"/><circle cx="9.4" cy="10.4" r=".8" fill="${crater}" opacity=".4"/>`,
          [8, 8],
          rise,
        ),
        layer("crater", `<circle cx="4.8" cy="9" r=".9" fill="#000" opacity=".22"/>`),
      ];
    }
    case "waiting": {
      const crescent = `<path d="M8.6 2a6.2 6.2 0 1 0 5.2 9.5A5.2 5.2 0 0 1 8.6 2z" fill="#e9be6b"/><circle cx="5.2" cy="10.2" r=".8" fill="#000" opacity=".16"/>`;
      const spark = `<path d="M13 1.2l.45 1.35 1.35.45-1.35.45L13 4.8l-.45-1.35L11.2 3l1.35-.45z" fill="#f6dfa6"/>`;
      return [
        layer(
          "crescent",
          crescent,
          [8, 8],
          skyTrack(650, [[0, { angle: -30, scale: 0.8 }], [1]]),
          large
            ? skyTrack(5600, [[0], [0.25, { angle: 4 }], [0.5], [0.75, { angle: -4 }], [1]], "loop")
            : undefined,
        ),
        layer(
          "spark",
          spark,
          [13, 3],
          skyTrack(455, [[0, { scale: 0 }], [0.64, { scale: 1.35 }], [1]], "out", 195),
          skyTrack(
            2800,
            [
              [0],
              [0.73],
              [0.8, { scale: 0.35, angle: -35 }],
              [0.91, { scale: 1.25, angle: 8 }],
              [1],
            ],
            "loop",
          ),
        ),
      ];
    }
    case "done":
      return [
        layer(
          "waxing",
          lit,
          [8, 8],
          skyTrack(700, [
            [0, { opacity: 1 }],
            [0.78, { opacity: 1 }],
            [1, { opacity: 0 }],
          ]),
          undefined,
          0,
        ),
        layer(
          "terminator",
          terminator,
          [8, 8],
          skyTrack(700, [
            [0, { sx: 0.53, opacity: 1 }],
            [0.785, { sx: 1, opacity: 1 }],
            [1, { opacity: 0 }],
          ]),
          undefined,
          0,
        ),
        image(
          "full",
          skyTrack(900, [
            [0, { scale: 1.1, opacity: 0 }],
            [0.58, { scale: 1.1, opacity: 0 }],
            [0.78, { scale: 1.07 }],
            [1],
          ]),
        ),
        layer(
          "rim-glint",
          `<path d="M3.2 6.4a5 5 0 0 1 3.4-4.2" fill="none" stroke="#fff" stroke-width=".9" stroke-linecap="round"/>`,
          [8, 8],
          skyTrack(
            350,
            [
              [0, { angle: -24, opacity: 0 }],
              [0.42, { opacity: 0.4 }],
              [1, { opacity: 0 }],
            ],
            "out",
            550,
          ),
          undefined,
          0,
        ),
      ];
    case "failed":
      return [
        layer(
          "eclipse",
          `<circle cx="8" cy="8" r="6.4" fill="#5a2622"/><path d="M8 1.6a6.4 6.4 0 0 1 0 12.8a4.4 6.4 0 0 0 0-12.8z" fill="#ef9087" opacity=".6"/><circle cx="6" cy="6.4" r="1.2" fill="#000" opacity=".25"/><circle cx="9.8" cy="10" r=".9" fill="#000" opacity=".22"/>`,
          [8, 8],
          skyTrack(600, [[0, { x: -13, opacity: 0 }], [1]]),
        ),
        layer(
          "ring",
          `<circle cx="8" cy="8" r="6.4" fill="none" stroke="#ef9087" stroke-width=".9"/>`,
          [8, 8],
          skyTrack(300, [[0, { opacity: 0 }], [1]], "out", 500),
        ),
      ];
  }
}
