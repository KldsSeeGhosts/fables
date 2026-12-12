import type { DuetEmblem } from "./captainPalette.ts";

// The mobile icon script imports this file by path, which puts its imports in mobile's checked
// program. Keep it to the art so client-runtime state stays out of that check.
// Source art: docs/design/night-sky in KldsSeeGhosts/fables#36. Colours are fixed and ignore theme.
export interface NightSkyLayer {
  readonly name: string;
  readonly origin: readonly [number, number];
  readonly body: string;
  readonly opacity: number;
}

function layer(name: string, x: number, y: number, body: string, opacity = 1): NightSkyLayer {
  return { name, origin: [x, y], body, opacity };
}

export type NightSkyEmblem = DuetEmblem | "night-sky";

export function nightSkySvg(body: string, units: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${units} ${units}" width="${units}" height="${units}">${body}</svg>`;
}

export const NIGHT_SKY_LAYERS = {
  lantern: [
    layer(
      "body",
      16,
      2,
      `<path d="M16 2v4M16 26.6V30" stroke="#d9c39f" stroke-width="1.4" stroke-linecap="round"/><ellipse cx="16" cy="16.4" rx="8.4" ry="8.8" fill="#e2664f"/>`,
    ),
    layer("glow", 16, 2, `<ellipse cx="16" cy="16.4" rx="8.4" ry="8.8" fill="#f6b07a"/>`, 0),
    layer(
      "ribs",
      16,
      2,
      `<ellipse cx="16" cy="16.4" rx="4" ry="8.8" fill="none" stroke="#b8463a" stroke-width="1.2"/>`,
    ),
    layer("highlight", 16, 2, `<ellipse cx="13" cy="13.6" rx="1.8" ry="3.4" fill="#f4a081"/>`),
    layer(
      "caps",
      16,
      2,
      `<rect x="11.8" y="5.6" width="8.4" height="2.6" rx="1.1" fill="#f3c66d"/><rect x="12.4" y="24.4" width="7.2" height="2.4" rx="1.1" fill="#f3c66d"/>`,
    ),
  ],
  comet: [
    layer("tail-outer", 21.6, 10.4, `<path d="M18.6 8.6L3.2 25.4 21.4 13.4z" fill="#8f72d6"/>`),
    layer("tail-inner", 21.6, 10.4, `<path d="M19.6 10.2L8 23.6l12.8-11.9z" fill="#cdb8ff"/>`),
    layer(
      "head",
      21.6,
      10.4,
      `<circle cx="21.6" cy="10.4" r="4.4" fill="#f3c66d"/><circle cx="20.4" cy="9.3" r="1.4" fill="#fbe2a8"/>`,
    ),
    layer("spark", 8, 7, `<path d="M8 4.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" fill="#f3c66d"/>`),
    layer("dust-1", 27, 22, `<circle cx="27" cy="22" r="1" fill="#cdb8ff"/>`),
    layer("dust-2", 25, 27, `<circle cx="25" cy="27" r=".7" fill="#cdb8ff"/>`),
  ],
  "twin-peaks": [
    layer("moon", 23.5, 8.5, `<circle cx="23.5" cy="8.5" r="3.6" fill="#f3e6c6"/>`),
    layer(
      "peaks",
      16,
      20,
      `<path d="M10 27.5l9.2-15.2 9.3 15.2z" fill="#5b7f92"/><path d="M2.5 27.5l9-16 9 16z" fill="#8db4a2"/><path d="M11.5 11.5l-2.6 4.6 1.4-.7 1.2 1.4 1.2-1.4 1.4.7z" fill="#f2ece1"/>`,
    ),
    layer(
      "spark",
      4,
      10.2,
      `<path d="M4 8l.6 1.6 1.6.6-1.6.6L4 12.4l-.6-1.6-1.6-.6 1.6-.6z" fill="#f3e6c6"/>`,
    ),
  ],
  bloom: [
    layer(
      "stem",
      16,
      29,
      `<path d="M16 29V16" stroke="#7fae6a" stroke-width="2" stroke-linecap="round"/>`,
    ),
    layer(
      "leaves",
      16,
      22,
      `<path d="M16 23.5c-5 0-7.2-3.6-7.2-5.2 3.6 0 7.2 2.1 7.2 5.2zM16 21c4.2 0 6.2-3.1 6.2-4.2-3.1 0-6.2 1.6-6.2 4.2z" fill="#8fbd76"/>`,
    ),
    layer(
      "petals",
      16,
      11,
      `<circle cx="16" cy="6.9" r="3.3" fill="#f08ba1"/><circle cx="20" cy="9.8" r="3.3" fill="#f08ba1"/><circle cx="18.5" cy="14.4" r="3.3" fill="#e9758f"/><circle cx="13.5" cy="14.4" r="3.3" fill="#e9758f"/><circle cx="12" cy="9.8" r="3.3" fill="#f08ba1"/>`,
    ),
    layer("centre", 16, 11, `<circle cx="16" cy="11" r="2.6" fill="#f6c96a"/>`),
    layer("centre-glow", 16, 11, `<circle cx="16" cy="11" r="2.6" fill="#fbe2a8"/>`, 0),
  ],
  "lit-window": [
    layer("pane", 16, 18, `<path d="M8 27.5V14a8 8 0 0 1 16 0v13.5z" fill="#2a2e63"/>`),
    layer(
      "moon",
      13,
      12,
      `<circle cx="12.6" cy="12.4" r="2.7" fill="#f4e4b4"/><circle cx="13.8" cy="11.5" r="2.3" fill="#2a2e63"/>`,
    ),
    layer("star-1", 20, 11, `<circle cx="20" cy="11" r=".8" fill="#f4e4b4"/>`),
    layer("star-2", 21, 21, `<circle cx="21" cy="21" r=".6" fill="#f4e4b4"/>`),
    layer("glow", 16, 18, `<path d="M8 27.5V14a8 8 0 0 1 16 0v13.5z" fill="#f6cf8a"/>`, 0),
    layer(
      "frame",
      16,
      18,
      `<path d="M8 27.5V14a8 8 0 0 1 16 0v13.5M16 6v21.5M8 19h16" fill="none" stroke="#ecc596" stroke-width="1.7"/><rect x="5.5" y="27" width="21" height="2.8" rx="1.2" fill="#c98658"/>`,
    ),
  ],
  lighthouse: [
    layer(
      "beam-right",
      18.2,
      11.4,
      `<path d="M18.2 11.4L30 7.6v8.2z" fill="#f6d77a" opacity=".5"/>`,
    ),
    layer(
      "beam-left",
      13.8,
      11.4,
      `<path d="M13.8 11.4L2 7.6v8.2z" fill="#f6d77a" opacity=".5"/>`,
      0,
    ),
    layer(
      "tower",
      16,
      16,
      `<path d="M12.9 27.5l1.6-14.6h3l1.6 14.6z" fill="#f2ece1"/><path d="M13.6 21.6h4.8l.3 2.6h-5.4zM14.2 16.2h3.6l.2 2h-4z" fill="#d85a49"/><rect x="14" y="9.6" width="4" height="3.3" rx=".6" fill="#f6d77a"/><path d="M13.2 9.8L16 6l2.8 3.8z" fill="#d85a49"/>`,
    ),
    layer("lamp-glow", 16, 11.2, `<circle cx="16" cy="11.2" r="2" fill="#fff0ba"/>`, 0),
    layer(
      "waves",
      16,
      28.5,
      `<path d="M2.5 28.5q3.3-2.2 6.6 0t6.6 0t6.6 0t6.6 0" fill="none" stroke="#7db7cf" stroke-width="2" stroke-linecap="round"/>`,
    ),
  ],
  orbit: [
    layer(
      "ring-back",
      16,
      16,
      `<g transform="rotate(-20 16 16)"><path d="M2 16A14 4.6 0 0 1 30 16" fill="none" stroke="#f4c3d6" stroke-width="2" stroke-linecap="round"/></g>`,
    ),
    layer("moonlet-back", 27.4, 7.6, `<circle cx="27.4" cy="7.6" r="2.2" fill="#f8e6ee"/>`, 0),
    layer(
      "planet",
      16,
      16,
      `<circle cx="16" cy="16" r="8.2" fill="#e985ae"/><path d="M9.2 20.4a8.2 8.2 0 0 0 14.4-1.6c-4.6 1.8-9.6 2.4-14.4 1.6z" fill="#cf6595"/><circle cx="13" cy="12.2" r="1.7" fill="#f6b8d0"/>`,
    ),
    layer(
      "ring-front",
      16,
      16,
      `<g transform="rotate(-20 16 16)"><path d="M2 16A14 4.6 0 0 0 30 16" fill="none" stroke="#f4c3d6" stroke-width="2" stroke-linecap="round"/></g>`,
    ),
    layer("moonlet-front", 27.4, 7.6, `<circle cx="27.4" cy="7.6" r="2.2" fill="#f8e6ee"/>`),
  ],
  horizon: [
    layer("sun", 14.5, 19.5, `<path d="M5 19.5A9.5 9.5 0 0 1 24 19.5Z" fill="#e2644e"/>`),
    layer(
      "wave-front",
      16,
      20.5,
      `<path d="M2.5 20.5q3.4-2.6 6.8 0t6.8 0t6.8 0t6.8 0" fill="none" stroke="#f4eee4" stroke-width="2.6" stroke-linecap="round"/>`,
    ),
    layer(
      "wave-back",
      13.4,
      25.5,
      `<path d="M7 25.5q3.2-2.3 6.4 0t6.4 0" fill="none" stroke="#f4eee4" stroke-width="2.2" stroke-linecap="round" opacity=".8"/>`,
    ),
    layer("spark", 26, 7.5, `<path d="M26 3.5l1 3 3 1-3 1-1 3-1-3-3-1 3-1z" fill="#f2a58e"/>`),
  ],
  "paper-boat": [
    layer(
      "sail",
      16,
      23,
      `<path d="M16 4.5V18.6H8.6z" fill="#f6d77a"/><path d="M16 7.5l7.4 11.1H16z" fill="#e8b768"/>`,
    ),
    layer("hull", 16, 23, `<path d="M4.8 19.4h22.4l-4 5.6H8.8z" fill="#f2ece1"/>`),
    layer(
      "waves",
      16,
      27,
      `<path d="M2.5 27q3.4-2.4 6.8 0t6.8 0t6.8 0t6.8 0" fill="none" stroke="#6fa7c9" stroke-width="2.2" stroke-linecap="round"/>`,
    ),
    layer(
      "spark",
      26.5,
      6.3,
      `<path d="M26.5 4.5l.6 1.8 1.8.6-1.8.6-.6 1.8-.6-1.8-1.8-.6 1.8-.6z" fill="#f6d77a"/>`,
    ),
  ],
  "open-book": [
    layer(
      "page-left",
      16,
      18,
      `<path d="M16 11.4C12 8.8 7.2 8.8 3.6 9.8v15.4c3.6-1 8.4-.9 12.4 1.6z" fill="#f2ece1"/>`,
    ),
    layer(
      "page-right",
      16,
      18,
      `<path d="M16 11.4c4-2.6 8.8-2.6 12.4-1.6v15.4c-3.6-1-8.4-.9-12.4 1.6z" fill="#e3d7c2"/>`,
    ),
    layer(
      "cover",
      16,
      18,
      `<path d="M2.2 10.6v16c4.8-1.2 9.8-.8 13.8 1.6 4-2.4 9-2.8 13.8-1.6v-16" fill="none" stroke="#cf6f4c" stroke-width="1.7" stroke-linejoin="round"/>`,
    ),
    layer(
      "line-1",
      6.4,
      14,
      `<path d="M6.4 14c2.6-.5 4.8-.3 7 .7" fill="none" stroke="#c5b69c" stroke-width="1" stroke-linecap="round"/>`,
    ),
    layer(
      "line-2",
      6.4,
      17.4,
      `<path d="M6.4 17.4c2.6-.5 4.8-.3 7 .7" fill="none" stroke="#c5b69c" stroke-width="1" stroke-linecap="round"/>`,
    ),
    layer(
      "line-3",
      18.6,
      14.7,
      `<path d="M18.6 14.7c2.2-1 4.4-1.2 7-.7" fill="none" stroke="#c5b69c" stroke-width="1" stroke-linecap="round"/>`,
    ),
    layer(
      "star",
      16,
      5.3,
      `<path d="M16 1.8l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z" fill="#f3c66d"/>`,
    ),
  ],
  moth: [
    layer(
      "wings-upper",
      16,
      16,
      `<path d="M15.2 13.8C9.4 5.8 3.2 8.8 4.6 13.8c1.4 4 6.4 4.2 10.6 2.2zM16.8 13.8c5.8-8 12-5 10.6 0-1.4 4-6.4 4.2-10.6 2.2z" fill="#cbb4ea"/><circle cx="9.4" cy="12.6" r="1.5" fill="#f3c66d"/><circle cx="22.6" cy="12.6" r="1.5" fill="#f3c66d"/>`,
    ),
    layer(
      "wings-lower",
      16,
      16,
      `<path d="M15.2 17.4c-4 1.4-6.6 5.4-4 7.6 2.2.6 4-2.8 4.4-5.8zM16.8 17.4c4 1.4 6.6 5.4 4 7.6-2.2.6-4-2.8-4.4-5.8z" fill="#a68ee4"/>`,
    ),
    layer(
      "body",
      16,
      16,
      `<ellipse cx="16" cy="17.2" rx="1.6" ry="6.2" fill="#efe4d2"/><path d="M15.4 11.4Q13.4 6.8 11.2 6.6M16.6 11.4Q18.6 6.8 20.8 6.6" fill="none" stroke="#efe4d2" stroke-width="1.1" stroke-linecap="round"/>`,
    ),
  ],
  telescope: [
    layer(
      "legs",
      16,
      17,
      `<path d="M16 17.4L10.4 28.5M16 17.4l5.6 11.1M16 17.4v11.1" stroke="#c98658" stroke-width="1.7" stroke-linecap="round"/><circle cx="16" cy="16.8" r="1.8" fill="#c98658"/>`,
    ),
    layer(
      "tube",
      16,
      15.4,
      `<g transform="rotate(-28 16 15.4)"><rect x="7.4" y="12.8" width="15.6" height="5.2" rx="1.6" fill="#7660c6"/><rect x="21.6" y="11.8" width="4.6" height="7.2" rx="1.4" fill="#a690e8"/><rect x="5.4" y="13.8" width="2.8" height="3.2" rx=".8" fill="#a690e8"/></g>`,
    ),
    layer(
      "star",
      27,
      5.6,
      `<path d="M27 2.6l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" fill="#f3c66d"/>`,
    ),
  ],
  "radio-tower": [
    layer(
      "tower",
      16,
      28,
      `<path d="M16 10.6l-4.6 17.8M16 10.6l4.6 17.8M14.6 16.2l3.6 4.4M17.4 16.2l-3.6 4.4M13.4 21.4l5.2 4.6M18.6 21.4l-5.2 4.6" fill="none" stroke="#7660c6" stroke-width="1.6" stroke-linecap="round"/>`,
    ),
    layer(
      "waves-inner",
      16,
      8.2,
      `<path d="M12.8 5.5a4.2 4.2 0 0 0 0 5.4M19.2 5.5a4.2 4.2 0 0 1 0 5.4" fill="none" stroke="#f6d77a" stroke-width="1.6" stroke-linecap="round"/>`,
    ),
    layer(
      "waves-outer",
      16,
      8.2,
      `<path d="M10.1 4.1a7.2 7.2 0 0 0 0 8.2M21.9 4.1a7.2 7.2 0 0 1 0 8.2" fill="none" stroke="#f6d77a" stroke-width="1.6" stroke-linecap="round" opacity=".6"/>`,
    ),
    layer("beacon", 16, 8.2, `<circle cx="16" cy="8.2" r="2" fill="#e2644e"/>`),
    layer("beacon-glow", 16, 8.2, `<circle cx="16" cy="8.2" r="2" fill="#fbe2a8"/>`, 0),
  ],
  campfire: [
    layer(
      "logs",
      16,
      26,
      `<rect x="5.6" y="24.4" width="20.8" height="3.4" rx="1.7" fill="#b8463a" transform="rotate(-11 16 26.1)"/><rect x="5.6" y="24.4" width="20.8" height="3.4" rx="1.7" fill="#c98658" transform="rotate(11 16 26.1)"/>`,
    ),
    layer(
      "flame-outer",
      16,
      24.6,
      `<path d="M16 5.2c3.4 3.6 7 7.4 7 12.2 0 4-3.1 7.2-7 7.2s-7-3.2-7-7.2c0-2.8 1.4-4.8 3-6.2.2 1.8.9 3.2 2.1 3.8-.5-3.6.5-7 1.9-9.8z" fill="#e2644e"/>`,
    ),
    layer(
      "flame-inner",
      16,
      24.6,
      `<path d="M16 12.6c2.1 2.3 4 4.7 4 7.2 0 2.4-1.8 4.2-4 4.2s-4-1.8-4-4.2c0-2.5 1.9-4.9 4-7.2z" fill="#f3c66d"/>`,
    ),
    layer("ember-1", 22.4, 9, `<circle cx="22.4" cy="9" r=".9" fill="#f3c66d"/>`),
    layer("ember-2", 9.4, 7, `<circle cx="9.4" cy="7" r=".7" fill="#f3c66d"/>`),
  ],
  balloon: [
    layer(
      "envelope",
      16,
      12,
      `<path d="M16 3c5.4 0 9.2 3.9 9.2 8.8 0 3.9-2.7 6.8-5.5 9.4h-7.4c-2.8-2.6-5.5-5.5-5.5-9.4C6.8 6.9 10.6 3 16 3z" fill="#e2644e"/><path d="M16 3c2.2 0 3.7 3.9 3.7 8.8 0 3.9-1 6.8-1.9 9.4h-3.6c-.9-2.6-1.9-5.5-1.9-9.4C12.3 6.9 13.8 3 16 3z" fill="#f3c66d"/>`,
    ),
    layer(
      "burner",
      16,
      24.6,
      `<path d="M16 21.8c.9.9 1.4 1.7 1.4 2.4a1.4 1.4 0 0 1-2.8 0c0-.7.5-1.5 1.4-2.4z" fill="#fbe2a8"/>`,
      0,
    ),
    layer(
      "basket",
      16,
      27,
      `<path d="M12.6 21.2l1.6 4.2M19.4 21.2l-1.6 4.2" stroke="#efe4d2" stroke-width="1" stroke-linecap="round"/><rect x="13.4" y="25" width="5.2" height="4" rx=".9" fill="#c98658"/>`,
    ),
  ],
  rocket: [
    layer(
      "flame",
      16,
      22.6,
      `<path d="M13.2 22.4h5.6c0 3-1.2 5.4-2.8 7.1-1.6-1.7-2.8-4.1-2.8-7.1z" fill="#f3c66d"/>`,
    ),
    layer(
      "ship",
      16,
      16,
      `<path d="M11.2 17.4l-4.2 4.4v4l4.2-2.4zM20.8 17.4l4.2 4.4v4l-4.2-2.4z" fill="#e2644e"/><path d="M16 3.2c3.4 2.7 5 6.8 5 11.2v8.4H11v-8.4c0-4.4 1.6-8.5 5-11.2z" fill="#f2ece1"/><path d="M16 3.2c1.5 1.2 2.7 2.7 3.5 4.4h-7c.8-1.7 2-3.2 3.5-4.4z" fill="#e2644e"/><circle cx="16" cy="13" r="2.3" fill="#2a2e63"/>`,
    ),
    layer(
      "spark",
      6.6,
      8.4,
      `<path d="M6.6 6.2l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" fill="#f3c66d"/>`,
    ),
  ],
  quill: [
    layer(
      "feather",
      16.4,
      23,
      `<path d="M16.4 23C17.6 14.6 21.4 7.4 28 3.6c.6 6.2-3.2 12.8-10.2 18.2z" fill="#f4c3d6"/><path d="M16.4 23C19 16.4 22.4 10.6 26.6 6.2" fill="none" stroke="#e9758f" stroke-width="1" stroke-linecap="round"/>`,
    ),
    layer(
      "pot",
      15.5,
      25,
      `<rect x="12.4" y="18.6" width="6.2" height="2.6" rx=".8" fill="#a690e8"/><path d="M9.2 22.4c0-.9.7-1.6 1.6-1.6h9.4c.9 0 1.6.7 1.6 1.6v4.4c0 1-.8 1.8-1.8 1.8h-9c-1 0-1.8-.8-1.8-1.8z" fill="#7660c6"/>`,
    ),
    layer(
      "spark",
      6.4,
      9.6,
      `<path d="M6.4 7.4l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" fill="#f3c66d"/>`,
    ),
  ],
  record: [
    layer(
      "disc",
      15,
      17,
      `<circle cx="15" cy="17" r="12" fill="#2c2459"/><circle cx="15" cy="17" r="8.6" fill="none" stroke="#7660c6" stroke-width="1"/><circle cx="15" cy="17" r="5.8" fill="none" stroke="#7660c6" stroke-width="1"/>`,
    ),
    layer(
      "sheen",
      15,
      17,
      `<path d="M6.6 10.4a10.4 10.4 0 0 1 5.6-3.4" fill="none" stroke="#efe4d2" stroke-width="1.6" stroke-linecap="round" opacity=".7"/>`,
    ),
    layer(
      "label",
      15,
      17,
      `<circle cx="15" cy="17" r="3.6" fill="#e2644e"/><circle cx="15" cy="17" r=".9" fill="#2c2459"/><circle cx="16.6" cy="15.6" r=".6" fill="#efe4d2"/>`,
    ),
    layer(
      "arm",
      27.4,
      4.6,
      `<path d="M27.4 4.6l-.6 9.6-5 6.2" fill="none" stroke="#f3c66d" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><rect x="19.6" y="19" width="3.2" height="2.2" rx=".6" fill="#f3c66d" transform="rotate(-50 21.2 20.1)"/><circle cx="27.4" cy="4.6" r="1.9" fill="#f3c66d"/>`,
    ),
  ],
  die: [
    layer(
      "cube",
      16,
      16,
      `<path d="M16 4.4l10.2 5.6L16 15.6 5.8 10z" fill="#cdb8ff"/><path d="M5.8 10L16 15.6v12L5.8 22z" fill="#a690e8"/><path d="M16 15.6L26.2 10v12L16 27.6z" fill="#7660c6"/><ellipse cx="16" cy="10" rx="1.9" ry="1.1" fill="#f3c66d"/><ellipse cx="9" cy="15.4" rx="1.1" ry="1.5" fill="#f3c66d"/><ellipse cx="12.8" cy="22.1" rx="1.1" ry="1.5" fill="#f3c66d"/><ellipse cx="18.6" cy="17.3" rx="1.1" ry="1.5" fill="#f3c66d"/><ellipse cx="21.1" cy="18.8" rx="1.1" ry="1.5" fill="#f3c66d"/><ellipse cx="23.6" cy="20.3" rx="1.1" ry="1.5" fill="#f3c66d"/>`,
    ),
    layer(
      "spark",
      27,
      4.6,
      `<path d="M27 2.6l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z" fill="#f3c66d"/>`,
    ),
  ],
  teacup: [
    layer(
      "saucer",
      15.5,
      27.6,
      `<rect x="5" y="26.2" width="21" height="2.8" rx="1.4" fill="#e3d7c2"/>`,
    ),
    layer(
      "cup",
      15,
      26,
      `<path d="M22.4 17.2h1.4a2.7 2.7 0 0 1 0 5.4h-2" fill="none" stroke="#f08ba1" stroke-width="2"/><path d="M7.6 15h14.8v5.2a6.2 6.2 0 0 1-6.2 6.2h-2.4a6.2 6.2 0 0 1-6.2-6.2z" fill="#f08ba1"/><ellipse cx="15" cy="15" rx="7.4" ry="1.5" fill="#c98658"/>`,
    ),
    layer(
      "steam-1",
      12.4,
      12,
      `<path d="M12.4 12c-1.6-1.8 1.6-3.4 0-5.6" fill="none" stroke="#cdb8ff" stroke-width="1.6" stroke-linecap="round"/>`,
    ),
    layer(
      "steam-2",
      17.6,
      12,
      `<path d="M17.6 12c-1.6-1.8 1.6-3.4 0-5.6-1.2-1.6.6-2.8 0-3.8" fill="none" stroke="#cdb8ff" stroke-width="1.6" stroke-linecap="round"/>`,
    ),
  ],
  owl: [
    layer(
      "body",
      16,
      27,
      `<path d="M8.6 17V9.4L9.8 4.4l4 2.8c1.4-.5 3-.5 4.4 0l4-2.8 1.2 5V17c0 5.8-3.3 10-7.4 10S8.6 22.8 8.6 17z" fill="#7660c6"/><ellipse cx="16" cy="20.6" rx="4.6" ry="5.4" fill="#a690e8"/><path d="M16 14.6l-1.2 1.9h2.4z" fill="#f3c66d"/>`,
    ),
    layer(
      "eyes",
      16,
      12.4,
      `<circle cx="12.8" cy="12.2" r="2.8" fill="#f3c66d"/><circle cx="19.2" cy="12.2" r="2.8" fill="#f3c66d"/><circle cx="13.2" cy="12.4" r="1.3" fill="#2c2459"/><circle cx="18.8" cy="12.4" r="1.3" fill="#2c2459"/>`,
    ),
    layer(
      "lids",
      16,
      9.3,
      `<circle cx="12.8" cy="12.2" r="2.95" fill="#7660c6"/><circle cx="19.2" cy="12.2" r="2.95" fill="#7660c6"/>`,
      0,
    ),
  ],
  cat: [
    layer(
      "cushion",
      16,
      26,
      `<rect x="3.4" y="23.4" width="25.2" height="5" rx="2.5" fill="#7660c6"/>`,
    ),
    layer(
      "body",
      16,
      24,
      `<path d="M8.2 24c-.4-5.8 3.8-10.6 10-10.6 5.4 0 8.8 3.8 8.8 8.4V24z" fill="#f4a081"/><circle cx="10.2" cy="18.6" r="4.6" fill="#f4a081"/><path d="M6.3 16.4l-.5-5 3.9 2.7zM10.9 14.1l3.9-2.7-.5 5z" fill="#f4a081"/><path d="M7.6 19q1 .9 2 0M11 19q1 .9 2 0" fill="none" stroke="#b8463a" stroke-width="1" stroke-linecap="round"/>`,
    ),
    layer(
      "tail",
      26.4,
      21.6,
      `<path d="M26.4 21.6c1.8 2.3.6 4.7-3 4.7h-8.2" fill="none" stroke="#f4a081" stroke-width="2.6" stroke-linecap="round"/>`,
    ),
    layer(
      "spark",
      24.4,
      8,
      `<path d="M24.4 5.6l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7z" fill="#f3c66d"/>`,
    ),
  ],
  palette: [
    layer(
      "board",
      16,
      16,
      `<path fill-rule="evenodd" d="M15.6 4.8c6.8 0 12 4.4 12 10 0 3.2-2.2 4.6-4.6 4.2-1.8-.3-3 1-2.4 2.8.8 2.4-.4 5.4-5 5.4C9 27.2 4.4 22.4 4.4 16S9 4.8 15.6 4.8zM11 19.2a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4z" fill="#c98658"/>`,
    ),
    layer("blob-1", 10.4, 13, `<circle cx="10.4" cy="13" r="2.6" fill="#e2644e"/>`),
    layer("blob-2", 16.4, 9.6, `<circle cx="16.4" cy="9.6" r="2.6" fill="#f3c66d"/>`),
    layer("blob-3", 22.2, 12.6, `<circle cx="22.2" cy="12.6" r="2.6" fill="#cdb8ff"/>`),
  ],
  tv: [
    layer(
      "antenna",
      16,
      10.4,
      `<path d="M16 10.4L11 4M16 10.4l5.8-6.8" fill="none" stroke="#f4e4b4" stroke-width="1.4" stroke-linecap="round"/><circle cx="21.8" cy="3.6" r="1.1" fill="#f4e4b4"/>`,
    ),
    layer(
      "set",
      16,
      18,
      `<rect x="4.6" y="10.4" width="22.8" height="16" rx="3.4" fill="#d85a49"/><rect x="7.4" y="13.2" width="12.8" height="10.4" rx="2" fill="#2a2e63"/><circle cx="23.6" cy="16" r="1.3" fill="#f4e4b4"/><circle cx="23.6" cy="20.6" r="1.3" fill="#f4e4b4"/><path d="M9 26.4l-1 2.2M23 26.4l1 2.2" stroke="#d85a49" stroke-width="1.6" stroke-linecap="round"/>`,
    ),
    layer(
      "picture",
      13.8,
      18.4,
      `<circle cx="11.4" cy="17.2" r="2.3" fill="#f4e4b4"/><circle cx="12.4" cy="16.4" r="2" fill="#2a2e63"/><circle cx="16.6" cy="16" r=".7" fill="#f4e4b4"/><circle cx="17.4" cy="20.6" r=".6" fill="#f4e4b4"/>`,
    ),
    layer(
      "glow",
      13.8,
      18.4,
      `<rect x="7.4" y="13.2" width="12.8" height="10.4" rx="2" fill="#f6cf8a"/>`,
      0,
    ),
  ],
  mushroom: [
    layer(
      "stem",
      16,
      28,
      `<path d="M12.6 18h6.8l.8 8.2c.1 1.3-.9 2.3-2.2 2.3h-4c-1.3 0-2.3-1-2.2-2.3z" fill="#efe4d2"/>`,
    ),
    layer(
      "cap",
      16,
      18,
      `<path d="M4.6 16.4C4.6 9.8 9.6 5 16 5s11.4 4.8 11.4 11.4c0 .9-.7 1.6-1.6 1.6H6.2c-.9 0-1.6-.7-1.6-1.6z" fill="#e2644e"/><circle cx="10.6" cy="11.6" r="1.8" fill="#f2ece1"/><circle cx="17" cy="8.6" r="1.4" fill="#f2ece1"/><circle cx="21.8" cy="13.4" r="1.6" fill="#f2ece1"/>`,
    ),
    layer(
      "cap-glow",
      16,
      18,
      `<path d="M4.6 16.4C4.6 9.8 9.6 5 16 5s11.4 4.8 11.4 11.4c0 .9-.7 1.6-1.6 1.6H6.2c-.9 0-1.6-.7-1.6-1.6z" fill="#f4a081"/>`,
      0,
    ),
    layer("spore-1", 5.6, 6, `<circle cx="5.6" cy="6" r=".9" fill="#f3c66d"/>`),
    layer("spore-2", 26.8, 4.4, `<circle cx="26.8" cy="4.4" r=".7" fill="#f3c66d"/>`),
  ],
  "firefly-jar": [
    layer(
      "jar",
      16,
      18,
      `<rect x="8.4" y="9.2" width="15.2" height="19.4" rx="4.2" fill="#2a2e63"/><rect x="10.2" y="8.4" width="11.6" height="2" rx=".8" fill="#a690e8"/><rect x="10.6" y="4.4" width="10.8" height="4.4" rx="1.4" fill="#c98658"/>`,
    ),
    layer("fly-1", 12.8, 16, `<circle cx="12.8" cy="16" r="1.3" fill="#f6d77a"/>`),
    layer("fly-2", 19, 13.6, `<circle cx="19" cy="13.6" r="1" fill="#f6d77a"/>`),
    layer("fly-3", 16.4, 21.6, `<circle cx="16.4" cy="21.6" r="1.4" fill="#f6d77a"/>`),
    layer("fly-4", 20, 24.6, `<circle cx="20" cy="24.6" r=".9" fill="#f6d77a"/>`),
  ],
  whale: [
    layer(
      "spout",
      12,
      11,
      `<path d="M12 11V6.4M12 8.4c-1.2-2-3-2.4-4-1.8M12 8.4c1.2-2 3-2.4 4-1.8" fill="none" stroke="#7db7cf" stroke-width="1.6" stroke-linecap="round"/>`,
    ),
    layer(
      "body",
      16,
      19,
      `<path d="M3.6 19.6c0-4.8 4.6-7.8 10.4-7.8 6.4 0 10.2 3 11.8 6.4l2.8-2.8c.5-.5 1.4-.2 1.4.6v6c0 .8-.9 1.1-1.4.6l-2.8-2.6c-1.8 4-6.4 6.4-11.6 6.4-6 0-10.6-2.8-10.6-6.8z" fill="#5b7f92"/><path d="M4.4 21.4c2.8 3 7 4.2 10.8 3.8 3.4-.3 6.4-1.6 8.4-3.6-4.4 1.4-12.2 1.8-19.2-.2z" fill="#f2ece1"/><circle cx="9" cy="18.4" r="1" fill="#2a2e63"/>`,
    ),
  ],
  cactus: [
    layer(
      "ground",
      16,
      27,
      `<path d="M3.2 28.4c4-2.2 8.6-3 12.8-3s8.8.8 12.8 3z" fill="#e8b768"/>`,
    ),
    layer(
      "cactus",
      16,
      26,
      `<rect x="13.4" y="6.6" width="5.2" height="20" rx="2.6" fill="#7fae6a"/><path d="M13.4 18.6H10a2.6 2.6 0 0 1-2.6-2.6v-4.4a1.3 1.3 0 0 1 2.6 0v4.4h3.4zM18.6 15.4H22v-3.6a1.3 1.3 0 0 1 2.6 0v3.8a2.6 2.6 0 0 1-2.6 2.6h-3.4z" fill="#8fbd76"/>`,
    ),
    layer("flower", 16, 6.4, `<circle cx="16" cy="6.4" r="1.7" fill="#f08ba1"/>`),
    layer("star", 5.6, 6.4, `<circle cx="5.6" cy="6.4" r=".9" fill="#f4e4b4"/>`),
  ],
  tent: [
    layer(
      "tent",
      16,
      26,
      `<path d="M16 6.4l11.6 20.2c.3.6-.1 1.4-.8 1.4H5.2c-.7 0-1.1-.8-.8-1.4z" fill="#e2644e"/><path d="M16 13.2l4.8 14.8h-9.6z" fill="#f6d77a"/><path d="M16 13.2L11.2 28h3z" fill="#b8463a"/><path d="M16 6.4V3.6" stroke="#efe4d2" stroke-width="1.4" stroke-linecap="round"/>`,
    ),
    layer("glow", 16, 22, `<path d="M16 13.2l4.8 14.8h-9.6z" fill="#fbe2a8"/>`, 0),
    layer(
      "spark",
      26.4,
      6.4,
      `<path d="M26.4 4l0.67 1.73 1.73 0.67-1.73 0.67-0.67 1.73-0.67-1.73-1.73-0.67 1.73-0.67z" fill="#f3c66d"/>`,
    ),
  ],
  cottage: [
    layer("smoke-1", 22.2, 5.4, `<circle cx="22.2" cy="5.4" r="1.3" fill="#cdb8ff"/>`),
    layer("smoke-2", 24.6, 3, `<circle cx="24.6" cy="3" r="1" fill="#cdb8ff"/>`),
    layer(
      "house",
      16,
      21,
      `<rect x="20.4" y="7.4" width="3.2" height="6" rx=".6" fill="#d85a49"/><rect x="7" y="14.4" width="18" height="13.6" rx="1.2" fill="#c98658"/><path d="M3.6 16.2L16 5.4l12.4 10.8c.6.5.2 1.4-.6 1.4H4.2c-.8 0-1.2-.9-.6-1.4z" fill="#d85a49"/><rect x="9.6" y="19" width="5" height="4.6" rx=".8" fill="#f6d77a"/><rect x="17.8" y="20.2" width="4.4" height="7.8" rx="1" fill="#d85a49"/>`,
    ),
    layer(
      "window-glow",
      12.1,
      21.3,
      `<rect x="9.6" y="19" width="5" height="4.6" rx=".8" fill="#fbe2a8"/>`,
      0,
    ),
  ],
  key: [
    layer(
      "key",
      16,
      16,
      `<g transform="rotate(-40 16 16)"><path fill-rule="evenodd" d="M8.4 10.6a5.4 5.4 0 1 1 0 10.8 5.4 5.4 0 0 1 0-10.8zm0 3.2a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4z" fill="#f3c66d"/><rect x="13" y="14.8" width="15" height="2.4" rx="1.2" fill="#f3c66d"/><rect x="21.4" y="16.4" width="2.2" height="3.8" rx=".6" fill="#e8b768"/><rect x="25" y="16.4" width="2.2" height="3" rx=".6" fill="#e8b768"/></g>`,
    ),
    layer(
      "spark",
      25.6,
      6.4,
      `<path d="M25.6 4.2l0.62 1.58 1.58 0.62-1.58 0.62-0.62 1.58-0.62-1.58-1.58-0.62 1.58-0.62z" fill="#cdb8ff"/>`,
    ),
  ],
  hourglass: [
    layer(
      "glass",
      16,
      16,
      `<path d="M10.8 6.6h10.4c0 4.4-3.6 6.6-4.2 9.4.6 2.8 4.2 5 4.2 9.4H10.8c0-4.4 3.6-6.6 4.2-9.4-.6-2.8-4.2-5-4.2-9.4z" fill="#2a2e63"/>`,
    ),
    layer(
      "sand-top",
      16,
      14.6,
      `<path d="M12.4 9.2h7.2c-.6 2.2-2.6 3.6-3.6 5.4-1-1.8-3-3.2-3.6-5.4z" fill="#f3c66d"/>`,
    ),
    layer(
      "stream",
      16,
      14.6,
      `<path d="M16 14.6v6.6" stroke="#f3c66d" stroke-width=".9" stroke-linecap="round"/>`,
    ),
    layer(
      "sand-bottom",
      16,
      25.4,
      `<path d="M11.4 25.4c.4-2.6 2.4-4.4 4.6-4.8 2.2.4 4.2 2.2 4.6 4.8z" fill="#f3c66d"/>`,
    ),
    layer(
      "frame",
      16,
      16,
      `<path d="M9.4 6.6v18.8M22.6 6.6v18.8" stroke="#c98658" stroke-width="1.4" stroke-linecap="round"/><rect x="7.6" y="3.8" width="16.8" height="2.8" rx="1.4" fill="#c98658"/><rect x="7.6" y="25.4" width="16.8" height="2.8" rx="1.4" fill="#c98658"/>`,
    ),
  ],
  heart: [
    layer(
      "heart",
      16,
      17,
      `<path d="M16 27.2C9.4 22.6 4.6 18.2 4.6 12.6c0-3.6 2.8-6.4 6.2-6.4 2.2 0 4 1.1 5.2 2.8 1.2-1.7 3-2.8 5.2-2.8 3.4 0 6.2 2.8 6.2 6.4 0 5.6-4.8 10-11.4 14.6z" fill="#e9758f"/><ellipse cx="10.4" cy="11.4" rx="1.5" ry="2.6" fill="#f4c3d6" transform="rotate(30 10.4 11.4)"/>`,
    ),
    layer(
      "pulse",
      7.4,
      16.6,
      `<path d="M7.4 16.6h2l1.8-3.6 2.6 7 2.4-5.4 1.4 2h7" fill="none" stroke="#f2ece1" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  ],
  umbrella: [
    layer(
      "drop-1",
      5.6,
      22,
      `<path d="M5.6 20.6c.8 1 1.2 1.7 1.2 2.3a1.2 1.2 0 0 1-2.4 0c0-.6.4-1.3 1.2-2.3z" fill="#7db7cf"/>`,
    ),
    layer(
      "drop-2",
      26,
      21.4,
      `<path d="M26 20c.8 1 1.2 1.7 1.2 2.3a1.2 1.2 0 0 1-2.4 0c0-.6.4-1.3 1.2-2.3z" fill="#7db7cf"/>`,
    ),
    layer(
      "drop-3",
      22.4,
      27.4,
      `<path d="M22.4 26c.8 1 1.2 1.7 1.2 2.3a1.2 1.2 0 0 1-2.4 0c0-.6.4-1.3 1.2-2.3z" fill="#7db7cf"/>`,
    ),
    layer(
      "handle",
      16,
      16,
      `<path d="M16 15.6v9a2.4 2.4 0 0 1-4.8 0" fill="none" stroke="#f3c66d" stroke-width="1.8" stroke-linecap="round"/>`,
    ),
    layer(
      "canopy",
      16,
      16,
      `<path d="M3.8 16.2C3.8 9.4 9.2 4.4 16 4.4s12.2 5 12.2 11.8c-1.4-1.2-2.6-1.2-4 0-1.4-1.2-2.8-1.2-4.1 0-1.4-1.2-2.7-1.2-4.1 0-1.4-1.2-2.7-1.2-4.1 0-1.4-1.2-2.6-1.2-4 0z" fill="#7660c6"/><path d="M16 4.4c2.6 1.8 4.1 6.2 4.1 11.8-1.4-1.2-2.7-1.2-4.1 0-1.4-1.2-2.7-1.2-4.1 0 0-5.6 1.5-10 4.1-11.8z" fill="#a690e8"/>`,
    ),
  ],
  "snow-globe": [
    layer(
      "globe",
      16,
      14,
      `<circle cx="16" cy="14" r="10.2" fill="#2c2459"/><path d="M7.2 18.6c2.8-1.4 5.8-2 8.8-2s6 .6 8.8 2A10 10 0 0 1 7.2 18.6z" fill="#f2ece1"/><path d="M16 7.4l4.4 8h-2.4l2.8 5H11.2l2.8-5h-2.4z" fill="#8db4a2"/>`,
    ),
    layer(
      "snow",
      16,
      14,
      `<circle cx="10.4" cy="10.4" r=".7" fill="#fff"/><circle cx="21.6" cy="9.6" r=".6" fill="#fff"/><circle cx="12.4" cy="15.2" r=".55" fill="#fff"/><circle cx="22.4" cy="15" r=".7" fill="#fff"/><circle cx="18.6" cy="6.6" r=".5" fill="#fff"/>`,
    ),
    layer(
      "base",
      16,
      26,
      `<path d="M8 23h16l1.6 4.6c.3.9-.4 1.8-1.3 1.8H7.7c-.9 0-1.6-.9-1.3-1.8z" fill="#c98658"/>`,
    ),
    layer(
      "shine",
      16,
      14,
      `<path d="M9.2 10.4a8 8 0 0 1 4-3.8" fill="none" stroke="#fff" stroke-width="1.3" stroke-linecap="round" opacity=".5"/>`,
    ),
  ],
  gem: [
    layer(
      "gem",
      16,
      16,
      `<path d="M9.6 5.6h12.8l5 6.6H4.6z" fill="#f4c3d6"/><path d="M4.6 12.2H16v15.2z" fill="#f08ba1"/><path d="M16 12.2h11.4L16 27.4z" fill="#e9758f"/>`,
    ),
    layer("shine", 12.8, 8.6, `<path d="M10.8 6.8h4l-2.6 4.2z" fill="#fff" opacity=".8"/>`),
    layer(
      "spark",
      26.4,
      4.4,
      `<path d="M26.4 2.2l0.62 1.58 1.58 0.62-1.58 0.62-0.62 1.58-0.62-1.58-1.58-0.62 1.58-0.62z" fill="#f3c66d"/>`,
    ),
  ],
  headphones: [
    layer(
      "note",
      16,
      13,
      `<path d="M15.8 8.4v6.4" stroke="#f3c66d" stroke-width="1.2" stroke-linecap="round"/><path d="M15.8 8.4c1.2.2 2.6 1 2.8 2.6" fill="none" stroke="#f3c66d" stroke-width="1.2" stroke-linecap="round"/><ellipse cx="14.4" cy="15" rx="1.8" ry="1.3" fill="#f3c66d" transform="rotate(-20 14.4 15)"/>`,
    ),
    layer(
      "phones",
      16,
      20,
      `<path d="M6.4 19v-3a9.6 9.6 0 0 1 19.2 0v3" fill="none" stroke="#7660c6" stroke-width="2.4" stroke-linecap="round"/><rect x="3.6" y="17" width="6.4" height="10" rx="2.8" fill="#e2644e"/><rect x="22" y="17" width="6.4" height="10" rx="2.8" fill="#e2644e"/><rect x="8.4" y="18.6" width="2.4" height="6.8" rx="1.2" fill="#b8463a"/><rect x="21.2" y="18.6" width="2.4" height="6.8" rx="1.2" fill="#b8463a"/>`,
    ),
  ],
  camera: [
    layer("flash-glow", 23.8, 12.6, `<circle cx="23.8" cy="12.6" r="5" fill="#fbe2a8"/>`, 0),
    layer(
      "body",
      16,
      18,
      `<path d="M11 10.2l1.6-3h6.8l1.6 3z" fill="#7660c6"/><rect x="3.6" y="10" width="24.8" height="16.6" rx="3.4" fill="#7660c6"/><rect x="22" y="11.6" width="3.6" height="2.2" rx=".8" fill="#f6d77a"/><circle cx="16" cy="18.4" r="5.8" fill="#2c2459"/><circle cx="16" cy="18.4" r="5.8" fill="none" stroke="#cdb8ff" stroke-width="1.6"/>`,
    ),
    layer("glint", 16, 18.4, `<circle cx="14.2" cy="16.6" r="1.4" fill="#cdb8ff"/>`),
  ],
  gamepad: [
    layer(
      "pad",
      16,
      18,
      `<path d="M9.4 10.4h13.2c3.4 0 5.8 2.6 6.2 6l.8 6.4c.4 2.8-1.8 5-4.4 4.2-1.6-.5-2.6-1.8-3.6-3.2l-1.2-1.6h-8.8L10.4 23.8c-1 1.4-2 2.7-3.6 3.2-2.6.8-4.8-1.4-4.4-4.2l.8-6.4c.4-3.4 2.8-6 6.2-6z" fill="#a690e8"/><path d="M8.8 13.8h1.8v2.2h2.2v1.8h-2.2V20H8.8v-2.2H6.6V16h2.2z" fill="#2c2459"/>`,
    ),
    layer("btn-a", 22, 15.4, `<circle cx="22" cy="15.4" r="1.4" fill="#e2644e"/>`),
    layer("btn-b", 24.8, 18.2, `<circle cx="24.8" cy="18.2" r="1.4" fill="#f3c66d"/>`),
  ],
  "chess-knight": [
    layer(
      "base",
      16,
      27,
      `<rect x="7.4" y="25.4" width="17.2" height="3.6" rx="1.6" fill="#c98658"/>`,
    ),
    layer(
      "knight",
      16,
      26,
      `<path d="M10.2 26h12.6c-.4-3.6-1.2-6.4-.6-9.6.8-4.6-1.8-9.6-6.8-10.8l-.6-2.2-1.8 2.4c-2.4.8-4.6 2.8-5.6 5.8l-1.8 4c-.4 1 .4 2 1.4 1.8l3.2-.6c.8-.2 1.6.4 1.4 1.2-.6 2.8-2.4 4.8-1.4 8z" fill="#a690e8"/><path d="M19.2 9.2c1.8 1.8 2.8 4.6 2.2 7.6-.4 2.6.2 5.4.6 9.2h.8c-.4-3.6-1.2-6.4-.6-9.6.6-3-.6-5.8-3-7.2z" fill="#7660c6"/><circle cx="14" cy="11" r=".9" fill="#2c2459"/>`,
    ),
    layer(
      "spark",
      26.4,
      7.4,
      `<path d="M26.4 5.2l0.62 1.58 1.58 0.62-1.58 0.62-0.62 1.58-0.62-1.58-1.58-0.62 1.58-0.62z" fill="#f3c66d"/>`,
    ),
  ],
  sprout: [
    layer(
      "stem",
      16,
      19,
      `<path d="M16 19v-7.4" stroke="#7fae6a" stroke-width="1.8" stroke-linecap="round"/>`,
    ),
    layer(
      "leaf-left",
      16,
      14,
      `<path d="M16 14c-.6-3.8-3.8-6-7.4-5.4.4 3.8 3.6 6 7.4 5.4z" fill="#8fbd76"/>`,
    ),
    layer(
      "leaf-right",
      16,
      12,
      `<path d="M16 12c.4-4 3.6-6.6 7.8-6-.4 4.2-3.8 6.6-7.8 6z" fill="#8fbd76"/>`,
    ),
    layer(
      "pot",
      16,
      24,
      `<rect x="9" y="18.4" width="14" height="2.8" rx="1" fill="#d85a49"/><path d="M10.2 21.2h11.6l-1.3 6.2c-.2 1-1 1.6-2 1.6h-5c-1 0-1.8-.6-2-1.6z" fill="#c98658"/>`,
    ),
  ],
  ramen: [
    layer(
      "steam-1",
      8.4,
      11.6,
      `<path d="M8.4 11.6c-1.4-1.6 1.4-3 0-4.8" fill="none" stroke="#cdb8ff" stroke-width="1.5" stroke-linecap="round"/>`,
    ),
    layer(
      "steam-2",
      12.4,
      11,
      `<path d="M12.4 11c-1.2-1.4 1.2-2.6 0-4.4-1-1.4.6-2.4 0-3.2" fill="none" stroke="#cdb8ff" stroke-width="1.5" stroke-linecap="round"/>`,
    ),
    layer(
      "sticks",
      18,
      14,
      `<path d="M11.4 15.4L25.6 4.6M13.8 15.6L27.6 6.8" stroke="#c98658" stroke-width="1.4" stroke-linecap="round"/>`,
    ),
    layer(
      "bowl",
      16,
      22,
      `<ellipse cx="16" cy="15.8" rx="11.4" ry="1.9" fill="#e8b768"/><circle cx="20.6" cy="15.2" r="2.4" fill="#f2ece1"/><circle cx="20.6" cy="15.2" r="1.1" fill="#f3c66d"/><path d="M4.6 16.2h22.8c0 6.2-4.8 11-11.4 11S4.6 22.4 4.6 16.2z" fill="#e2644e"/><path d="M9 22.2h14" stroke="#f2ece1" stroke-width="1" stroke-linecap="round" stroke-dasharray="2 1.6"/>`,
    ),
  ],
  torii: [
    layer("moon", 16, 20, `<circle cx="16" cy="20.4" r="5" fill="#f4e4b4"/>`),
    layer(
      "gate",
      16,
      18,
      `<rect x="8.4" y="8.6" width="2.8" height="19.8" rx=".8" fill="#d85a49"/><rect x="20.8" y="8.6" width="2.8" height="19.8" rx=".8" fill="#d85a49"/><rect x="5.4" y="12.8" width="21.2" height="2.2" rx=".6" fill="#d85a49"/><path d="M3 5.8c4.2 1.4 8.6 1.8 13 1.8s8.8-.4 13-1.8l-.8 3.2c-4 1.2-8.2 1.6-12.2 1.6s-8.2-.4-12.2-1.6z" fill="#b8463a"/><rect x="14.6" y="9.6" width="2.8" height="3.4" rx=".4" fill="#f3c66d"/>`,
    ),
    layer(
      "petal",
      25.4,
      20,
      `<ellipse cx="25.4" cy="20" rx="1.3" ry=".8" fill="#f4c3d6" transform="rotate(-30 25.4 20)"/>`,
    ),
  ],
  koi: [
    layer(
      "ripple",
      16,
      24,
      `<path d="M4 25.6q3-2 6 0M20.4 26.6q3-2 6 0" fill="none" stroke="#7db7cf" stroke-width="1.5" stroke-linecap="round"/>`,
    ),
    layer(
      "fish",
      16,
      16,
      `<path d="M4.4 15.4c2.2-3.6 6-5.6 10.4-5.6 4 0 7 1.8 8.8 4.6l3.8-3.4c.6-.5 1.5-.1 1.4.7l-.4 4.2.4 4.2c.1.8-.8 1.2-1.4.7l-3.8-3.4c-1.8 2.8-4.8 4.6-8.8 4.6-4.4 0-8.2-2-10.4-5.6z" fill="#f4a081"/><path d="M11.2 10.4c2.4.2 4 2 3.6 4.4-.3 1.8-2 2.6-3.8 2.2-1.6-.4-2.4-1.8-2.2-3.4.2-1.6.8-2.8 2.4-3.2zM17.6 15.6c1.6-.6 3.6 0 4.4 1.2-1.2 1-2.8 1.8-4.6 2-1-.8-.8-2.6.2-3.2z" fill="#e2644e"/><circle cx="7.4" cy="14.8" r=".8" fill="#2a2e63"/>`,
    ),
  ],
  anchor: [
    layer(
      "anchor",
      16,
      6.6,
      `<circle cx="16" cy="6.6" r="2.3" fill="none" stroke="#a690e8" stroke-width="1.8"/><path d="M16 8.9v17.6M11.6 12.4h8.8M6.4 19.4c.6 4.6 4.6 7.6 9.6 7.6s9-3 9.6-7.6" fill="none" stroke="#a690e8" stroke-width="2" stroke-linecap="round"/><path d="M4.4 21.2l2-3.8 2.6 3.2zM27.6 21.2l-2-3.8-2.6 3.2z" fill="#a690e8"/>`,
    ),
    layer(
      "spark",
      25.6,
      6,
      `<path d="M25.6 3.8l0.62 1.58 1.58 0.62-1.58 0.62-0.62 1.58-0.62-1.58-1.58-0.62 1.58-0.62z" fill="#f3c66d"/>`,
    ),
  ],
  bell: [
    layer(
      "rings",
      16,
      13,
      `<path d="M26.2 8.4a6.4 6.4 0 0 1 1.4 5.4M5.8 8.4a6.4 6.4 0 0 0-1.4 5.4" fill="none" stroke="#e2644e" stroke-width="1.6" stroke-linecap="round"/>`,
    ),
    layer("clapper", 16, 4, `<circle cx="16" cy="25.2" r="2.3" fill="#e8b768"/>`),
    layer(
      "bell",
      16,
      4,
      `<path d="M16 5.4c-4.4 0-7.4 3.4-7.4 8v5.4l-2.4 3.4c-.4.6 0 1.4.8 1.4h18c.8 0 1.2-.8.8-1.4l-2.4-3.4v-5.4c0-4.6-3-8-7.4-8z" fill="#f3c66d"/><path d="M16 5.4V3.2" stroke="#e8b768" stroke-width="1.6" stroke-linecap="round"/><path d="M11.4 13c.2-2.2 1.4-3.8 3-4.4" fill="none" stroke="#fbe2a8" stroke-width="1.4" stroke-linecap="round"/>`,
    ),
  ],
  letter: [
    layer(
      "envelope",
      16,
      17,
      `<rect x="4.4" y="9" width="23.2" height="16" rx="2" fill="#cdb8ff"/><path d="M5 9.4h22l-9.8 8.2c-.7.6-1.7.6-2.4 0z" fill="#a690e8"/>`,
    ),
    layer("seal", 16, 17.6, `<circle cx="16" cy="17.6" r="2.6" fill="#e2644e"/>`),
    layer(
      "spark",
      26.4,
      5.4,
      `<path d="M26.4 3.2l0.62 1.58 1.58 0.62-1.58 0.62-0.62 1.58-0.62-1.58-1.58-0.62 1.58-0.62z" fill="#f3c66d"/>`,
    ),
  ],
  lightbulb: [
    layer(
      "rays",
      16,
      13,
      `<path d="M16 2.2v1.6M6.4 6l1.2 1.2M25.6 6l-1.2 1.2M3 13h1.6M27.4 13H29" stroke="#f3c66d" stroke-width="1.5" stroke-linecap="round"/>`,
      0,
    ),
    layer(
      "bulb",
      16,
      14,
      `<path d="M16 5c-4.8 0-8.2 3.6-8.2 8.2 0 2.8 1.5 4.9 3 6.4.8.8 1.4 1.8 1.4 3h7.6c0-1.2.6-2.2 1.4-3 1.5-1.5 3-3.6 3-6.4C24.2 8.6 20.8 5 16 5z" fill="#f6d77a"/><path d="M13.6 17l1.2-2.4 1.2 2.4 1.2-2.4 1.2 2.4" fill="none" stroke="#e2644e" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
    layer(
      "glow",
      16,
      14,
      `<path d="M16 5c-4.8 0-8.2 3.6-8.2 8.2 0 2.8 1.5 4.9 3 6.4.8.8 1.4 1.8 1.4 3h7.6c0-1.2.6-2.2 1.4-3 1.5-1.5 3-3.6 3-6.4C24.2 8.6 20.8 5 16 5z" fill="#fbe2a8"/>`,
      0,
    ),
    layer(
      "base",
      16,
      26,
      `<rect x="12" y="22.6" width="8" height="2.4" rx=".8" fill="#7660c6"/><rect x="12.6" y="25.4" width="6.8" height="2.2" rx=".8" fill="#7660c6"/><rect x="14.4" y="27.8" width="3.2" height="1.6" rx=".6" fill="#7660c6"/>`,
    ),
  ],
  ufo: [
    layer("beam", 16, 20.6, `<path d="M11.6 20.6h8.8l3.8 8H7.8z" fill="#f6d77a" opacity=".35"/>`),
    layer(
      "saucer",
      16,
      16,
      `<path d="M10.4 14.4c0-3.4 2.5-6.2 5.6-6.2s5.6 2.8 5.6 6.2z" fill="#a690e8"/><path d="M3.4 17.2c0-2.1 5.6-3.8 12.6-3.8s12.6 1.7 12.6 3.8-5.6 3.8-12.6 3.8S3.4 19.3 3.4 17.2z" fill="#5b7f92"/>`,
    ),
    layer(
      "lights",
      16,
      17.6,
      `<circle cx="8.6" cy="17.6" r="1" fill="#f3c66d"/><circle cx="16" cy="18.8" r="1" fill="#f3c66d"/><circle cx="23.4" cy="17.6" r="1" fill="#f3c66d"/>`,
    ),
  ],
  potion: [
    layer(
      "flask",
      16,
      18,
      `<path d="M13 4.8h6v2.2h-1v4.2c3.6 1.2 6.2 4.6 6.2 8.6 0 5-4 9-9 9h-.4c-5 0-9-4-9-9 0-4 2.6-7.4 6.2-8.6V7h-1z" fill="#2a2e63"/><rect x="13.4" y="3" width="5.2" height="3.4" rx=".9" fill="#c98658"/>`,
    ),
    layer(
      "liquid",
      16,
      23,
      `<path d="M8 19.6c2.4-1.4 5.4-1.6 8-.6 2.8 1 5.6.8 8-.4 0 4.6-3.6 8.2-8 8.2s-8-3.4-8-7.2z" fill="#f08ba1"/>`,
    ),
    layer("bubble-1", 13.6, 23.6, `<circle cx="13.6" cy="23.6" r="1" fill="#f4c3d6"/>`),
    layer("bubble-2", 18.4, 21.6, `<circle cx="18.4" cy="21.6" r=".7" fill="#f4c3d6"/>`),
  ],
  "night-sky": [
    layer(
      "sky",
      16,
      16,
      `<circle cx="16" cy="16" r="15" fill="#2c2459"/><path d="M1.6 20C5 17 8 19 10 18C12 15 16 16 17.2 18C20 16 24 17 25.2 19C27 18 29 18.5 30.4 20A15 15 0 0 1 1.6 20Z" fill="#7660c6"/><path d="M3.5 24C7 21.5 10 23 12 22.5C15 20.5 19 21.5 20.2 23C23 21.5 26.5 22 28.5 24A15 15 0 0 1 3.5 24Z" fill="#a690e8"/>`,
    ),
    layer("star-1", 9, 8.5, `<circle cx="9" cy="8.5" r=".9" fill="#fff"/>`),
    layer("star-2", 23, 6.5, `<circle cx="23" cy="6.5" r=".7" fill="#fff"/>`),
    layer("star-3", 25.5, 12, `<circle cx="25.5" cy="12" r=".8" fill="#e9e2ff"/>`),
    layer(
      "sparkle",
      11.5,
      6.2,
      `<path d="M11.5 4.5l.6 1.7 1.7.6-1.7.6-.6 1.7-.6-1.7-1.7-.6 1.7-.6z" fill="#fff"/>`,
    ),
    layer(
      "smile",
      16.9,
      13.4,
      `<path d="M13.4 12.4Q15.4 14.4 16.9 12.6Q18.4 14.4 20.4 12.4" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  ],
} satisfies Record<NightSkyEmblem, readonly NightSkyLayer[]>;

function wholeEmblem(emblem: NightSkyEmblem) {
  return nightSkySvg(
    NIGHT_SKY_LAYERS[emblem]
      .filter(({ opacity }) => opacity > 0)
      .map(({ body }) => body)
      .join(""),
    32,
  );
}

export const DUET_EMBLEM_SVG = {
  lantern: wholeEmblem("lantern"),
  comet: wholeEmblem("comet"),
  "twin-peaks": wholeEmblem("twin-peaks"),
  bloom: wholeEmblem("bloom"),
  "lit-window": wholeEmblem("lit-window"),
  lighthouse: wholeEmblem("lighthouse"),
  orbit: wholeEmblem("orbit"),
  horizon: wholeEmblem("horizon"),
  "paper-boat": wholeEmblem("paper-boat"),
  "open-book": wholeEmblem("open-book"),
  moth: wholeEmblem("moth"),
  telescope: wholeEmblem("telescope"),
  "radio-tower": wholeEmblem("radio-tower"),
  campfire: wholeEmblem("campfire"),
  balloon: wholeEmblem("balloon"),
  rocket: wholeEmblem("rocket"),
  quill: wholeEmblem("quill"),
  record: wholeEmblem("record"),
  die: wholeEmblem("die"),
  teacup: wholeEmblem("teacup"),
  owl: wholeEmblem("owl"),
  cat: wholeEmblem("cat"),
  palette: wholeEmblem("palette"),
  tv: wholeEmblem("tv"),
  mushroom: wholeEmblem("mushroom"),
  "firefly-jar": wholeEmblem("firefly-jar"),
  whale: wholeEmblem("whale"),
  cactus: wholeEmblem("cactus"),
  tent: wholeEmblem("tent"),
  cottage: wholeEmblem("cottage"),
  key: wholeEmblem("key"),
  hourglass: wholeEmblem("hourglass"),
  heart: wholeEmblem("heart"),
  umbrella: wholeEmblem("umbrella"),
  "snow-globe": wholeEmblem("snow-globe"),
  gem: wholeEmblem("gem"),
  headphones: wholeEmblem("headphones"),
  camera: wholeEmblem("camera"),
  gamepad: wholeEmblem("gamepad"),
  "chess-knight": wholeEmblem("chess-knight"),
  sprout: wholeEmblem("sprout"),
  ramen: wholeEmblem("ramen"),
  torii: wholeEmblem("torii"),
  koi: wholeEmblem("koi"),
  anchor: wholeEmblem("anchor"),
  bell: wholeEmblem("bell"),
  letter: wholeEmblem("letter"),
  lightbulb: wholeEmblem("lightbulb"),
  ufo: wholeEmblem("ufo"),
  potion: wholeEmblem("potion"),
} satisfies Record<DuetEmblem, string>;

export const CHORUS_EMBLEM_SVG = wholeEmblem("night-sky");

const DISC_STAR_GEOMETRY = 'cx="8.8" cy="12" r=".5"';
const DISC_STAR_FILL = "#fff";

function skyDisc(star: string): string {
  return nightSkySvg(
    `<defs><radialGradient id="night" cx="50%" cy="0%" r="120%"><stop offset="0" stop-color="#262a4a"/><stop offset=".6" stop-color="#12131f"/><stop offset="1" stop-color="#0b0b12"/></radialGradient></defs><circle cx="20" cy="20" r="20" fill="url(#night)"/><g fill="${DISC_STAR_FILL}">${star}<circle cx="29.6" cy="8.8" r=".5" opacity=".47"/><circle cx="32" cy="28" r=".5" opacity=".4"/><circle cx="12" cy="31.2" r=".6" opacity=".33"/></g><circle cx="20" cy="20" r="19.5" fill="none" stroke="#fff" stroke-opacity=".063"/>`,
    40,
  );
}

export const SKY_DISC_SVG = skyDisc(`<circle ${DISC_STAR_GEOMETRY} opacity=".6"/>`);
export const SKY_DISC_WITHOUT_STAR_SVG = skyDisc("");
export const SKY_DISC_STAR_SVG = nightSkySvg(
  `<circle ${DISC_STAR_GEOMETRY} fill="${DISC_STAR_FILL}"/>`,
  40,
);
