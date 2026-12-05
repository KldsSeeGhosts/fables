import type { OrchestrationV2TurnItemStatus } from "@t3tools/contracts";
import type { DuetEmblem } from "./captainPalette.ts";
import type { CaptainTaskStatus } from "./captainTasks.ts";

// Source art: docs/design/night-sky in KldsSeeGhosts/fables#36. Colours are fixed and ignore theme.
export const DUET_EMBLEM_SVG = {
  orb: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><path d="M16 2v4M16 26.6V30" stroke="#d9c39f" stroke-width="1.4" stroke-linecap="round"/><ellipse cx="16" cy="16.4" rx="8.4" ry="8.8" fill="#e2664f"/><ellipse cx="16" cy="16.4" rx="4" ry="8.8" fill="none" stroke="#b8463a" stroke-width="1.2"/><ellipse cx="13" cy="13.6" rx="1.8" ry="3.4" fill="#f4a081"/><rect x="11.8" y="5.6" width="8.4" height="2.6" rx="1.1" fill="#f3c66d"/><rect x="12.4" y="24.4" width="7.2" height="2.4" rx="1.1" fill="#f3c66d"/></svg>`,
  sunburst: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><path d="M18.6 8.6L3.2 25.4 21.4 13.4z" fill="#8f72d6"/><path d="M19.6 10.2L8 23.6l12.8-11.9z" fill="#cdb8ff"/><circle cx="21.6" cy="10.4" r="4.4" fill="#f3c66d"/><circle cx="20.4" cy="9.3" r="1.4" fill="#fbe2a8"/><path d="M8 4.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" fill="#f3c66d"/><circle cx="27" cy="22" r="1" fill="#cdb8ff"/><circle cx="25" cy="27" r=".7" fill="#cdb8ff"/></svg>`,
  "twin-arcs": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><circle cx="23.5" cy="8.5" r="3.6" fill="#f3e6c6"/><path d="M10 27.5l9.2-15.2 9.3 15.2z" fill="#5b7f92"/><path d="M2.5 27.5l9-16 9 16z" fill="#8db4a2"/><path d="M11.5 11.5l-2.6 4.6 1.4-.7 1.2 1.4 1.2-1.4 1.4.7z" fill="#f2ece1"/><path d="M4 8l.6 1.6 1.6.6-1.6.6L4 12.4l-.6-1.6-1.6-.6 1.6-.6z" fill="#f3e6c6"/></svg>`,
  "heart-wave": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><path d="M16 29V16" stroke="#7fae6a" stroke-width="2" stroke-linecap="round"/><path d="M16 23.5c-5 0-7.2-3.6-7.2-5.2 3.6 0 7.2 2.1 7.2 5.2zM16 21c4.2 0 6.2-3.1 6.2-4.2-3.1 0-6.2 1.6-6.2 4.2z" fill="#8fbd76"/><circle cx="16" cy="6.9" r="3.3" fill="#f08ba1"/><circle cx="20" cy="9.8" r="3.3" fill="#f08ba1"/><circle cx="18.5" cy="14.4" r="3.3" fill="#e9758f"/><circle cx="13.5" cy="14.4" r="3.3" fill="#e9758f"/><circle cx="12" cy="9.8" r="3.3" fill="#f08ba1"/><circle cx="16" cy="11" r="2.6" fill="#f6c96a"/></svg>`,
  terminal: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><path d="M8 27.5V14a8 8 0 0 1 16 0v13.5z" fill="#2a2e63"/><circle cx="12.6" cy="12.4" r="2.7" fill="#f4e4b4"/><circle cx="13.8" cy="11.5" r="2.3" fill="#2a2e63"/><circle cx="20" cy="11" r=".8" fill="#f4e4b4"/><circle cx="21" cy="21" r=".6" fill="#f4e4b4"/><path d="M8 27.5V14a8 8 0 0 1 16 0v13.5M16 6v21.5M8 19h16" fill="none" stroke="#ecc596" stroke-width="1.7"/><rect x="5.5" y="27" width="21" height="2.8" rx="1.2" fill="#c98658"/></svg>`,
  prism: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><path d="M18.2 11.4L30 7.6v8.2z" fill="#f6d77a" opacity=".5"/><path d="M12.9 27.5l1.6-14.6h3l1.6 14.6z" fill="#f2ece1"/><path d="M13.6 21.6h4.8l.3 2.6h-5.4zM14.2 16.2h3.6l.2 2h-4z" fill="#d85a49"/><rect x="14" y="9.6" width="4" height="3.3" rx=".6" fill="#f6d77a"/><path d="M13.2 9.8L16 6l2.8 3.8z" fill="#d85a49"/><path d="M2.5 28.5q3.3-2.2 6.6 0t6.6 0t6.6 0t6.6 0" fill="none" stroke="#7db7cf" stroke-width="2" stroke-linecap="round"/></svg>`,
  orbit: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><g transform="rotate(-20 16 16)"><path d="M2 16A14 4.6 0 0 1 30 16" fill="none" stroke="#f4c3d6" stroke-width="2" stroke-linecap="round"/></g><circle cx="16" cy="16" r="8.2" fill="#e985ae"/><path d="M9.2 20.4a8.2 8.2 0 0 0 14.4-1.6c-4.6 1.8-9.6 2.4-14.4 1.6z" fill="#cf6595"/><circle cx="13" cy="12.2" r="1.7" fill="#f6b8d0"/><g transform="rotate(-20 16 16)"><path d="M2 16A14 4.6 0 0 0 30 16" fill="none" stroke="#f4c3d6" stroke-width="2" stroke-linecap="round"/></g><circle cx="27.4" cy="7.6" r="2.2" fill="#f8e6ee"/></svg>`,
  horizon: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><path d="M5 19.5A9.5 9.5 0 0 1 24 19.5Z" fill="#e2644e"/><path d="M2.5 20.5q3.4-2.6 6.8 0t6.8 0t6.8 0t6.8 0" fill="none" stroke="#f4eee4" stroke-width="2.6" stroke-linecap="round"/><path d="M7 25.5q3.2-2.3 6.4 0t6.4 0" fill="none" stroke="#f4eee4" stroke-width="2.2" stroke-linecap="round" opacity=".8"/><path d="M26 3.5l1 3 3 1-3 1-1 3-1-3-3-1 3-1z" fill="#f2a58e"/></svg>`,
  "paper-boat": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><path d="M16 4.5V18.6H8.6z" fill="#f6d77a"/><path d="M16 7.5l7.4 11.1H16z" fill="#e8b768"/><path d="M4.8 19.4h22.4l-4 5.6H8.8z" fill="#f2ece1"/><path d="M2.5 27q3.4-2.4 6.8 0t6.8 0t6.8 0t6.8 0" fill="none" stroke="#6fa7c9" stroke-width="2.2" stroke-linecap="round"/><path d="M26.5 4.5l.6 1.8 1.8.6-1.8.6-.6 1.8-.6-1.8-1.8-.6 1.8-.6z" fill="#f6d77a"/></svg>`,
  "open-book": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><path d="M16 11.4C12 8.8 7.2 8.8 3.6 9.8v15.4c3.6-1 8.4-.9 12.4 1.6z" fill="#f2ece1"/><path d="M16 11.4c4-2.6 8.8-2.6 12.4-1.6v15.4c-3.6-1-8.4-.9-12.4 1.6z" fill="#e3d7c2"/><path d="M2.2 10.6v16c4.8-1.2 9.8-.8 13.8 1.6 4-2.4 9-2.8 13.8-1.6v-16" fill="none" stroke="#cf6f4c" stroke-width="1.7" stroke-linejoin="round"/><path d="M6.4 14c2.6-.5 4.8-.3 7 .7M6.4 17.4c2.6-.5 4.8-.3 7 .7M18.6 14.7c2.2-1 4.4-1.2 7-.7" fill="none" stroke="#c5b69c" stroke-width="1" stroke-linecap="round"/><path d="M16 1.8l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z" fill="#f3c66d"/></svg>`,
  moth: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><path d="M15.2 13.8C9.4 5.8 3.2 8.8 4.6 13.8c1.4 4 6.4 4.2 10.6 2.2zM16.8 13.8c5.8-8 12-5 10.6 0-1.4 4-6.4 4.2-10.6 2.2z" fill="#cbb4ea"/><path d="M15.2 17.4c-4 1.4-6.6 5.4-4 7.6 2.2.6 4-2.8 4.4-5.8zM16.8 17.4c4 1.4 6.6 5.4 4 7.6-2.2.6-4-2.8-4.4-5.8z" fill="#a68ee4"/><circle cx="9.4" cy="12.6" r="1.5" fill="#f3c66d"/><circle cx="22.6" cy="12.6" r="1.5" fill="#f3c66d"/><ellipse cx="16" cy="17.2" rx="1.6" ry="6.2" fill="#efe4d2"/><path d="M15.4 11.4Q13.4 6.8 11.2 6.6M16.6 11.4Q18.6 6.8 20.8 6.6" fill="none" stroke="#efe4d2" stroke-width="1.1" stroke-linecap="round"/></svg>`,
} as const satisfies Record<DuetEmblem, string>;

export const CHORUS_EMBLEM_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><circle cx="16" cy="16" r="15" fill="#2c2459"/><path d="M1.6 20C5 17 8 19 10 18C12 15 16 16 17.2 18C20 16 24 17 25.2 19C27 18 29 18.5 30.4 20A15 15 0 0 1 1.6 20Z" fill="#7660c6"/><path d="M3.5 24C7 21.5 10 23 12 22.5C15 20.5 19 21.5 20.2 23C23 21.5 26.5 22 28.5 24A15 15 0 0 1 3.5 24Z" fill="#a690e8"/><circle cx="9" cy="8.5" r=".9" fill="#fff"/><circle cx="23" cy="6.5" r=".7" fill="#fff"/><circle cx="25.5" cy="12" r=".8" fill="#e9e2ff"/><path d="M11.5 4.5l.6 1.7 1.7.6-1.7.6-.6 1.7-.6-1.7-1.7-.6 1.7-.6z" fill="#fff"/><path d="M13.4 12.4Q15.4 14.4 16.9 12.6Q18.4 14.4 20.4 12.4" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export const SKY_DISC_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="40" height="40"><defs><radialGradient id="night" cx="50%" cy="0%" r="120%"><stop offset="0" stop-color="#262a4a"/><stop offset=".6" stop-color="#12131f"/><stop offset="1" stop-color="#0b0b12"/></radialGradient></defs><circle cx="20" cy="20" r="20" fill="url(#night)"/><g fill="#fff"><circle cx="8.8" cy="12" r=".5" opacity=".6"/><circle cx="29.6" cy="8.8" r=".5" opacity=".47"/><circle cx="32" cy="28" r=".5" opacity=".4"/><circle cx="12" cy="31.2" r=".6" opacity=".33"/></g><circle cx="20" cy="20" r="19.5" fill="none" stroke="#fff" stroke-opacity=".063"/></svg>`;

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
