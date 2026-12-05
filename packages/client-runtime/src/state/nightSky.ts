import type { OrchestrationV2TurnItemStatus } from "@t3tools/contracts";
import type { DuetEmblem } from "./captainPalette.ts";
import type { CaptainTaskStatus } from "./captainTasks.ts";

export { CHORUS_EMBLEM_SVG, DUET_EMBLEM_SVG, SKY_DISC_SVG } from "./nightSkyArt.ts";

/** One colour from each emblem's art, for the few places a Duet tints a rule or chip. */
export const DUET_EMBLEM_ACCENT = {
  orb: "#e2664f",
  sunburst: "#8f72d6",
  "twin-arcs": "#5b7f92",
  "heart-wave": "#e9758f",
  terminal: "#c98658",
  prism: "#d85a49",
  orbit: "#cf6595",
  horizon: "#e2644e",
  "paper-boat": "#6fa7c9",
  "open-book": "#cf6f4c",
  moth: "#a68ee4",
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
