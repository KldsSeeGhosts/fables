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
  orb: [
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
  sunburst: [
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
  "twin-arcs": [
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
  "heart-wave": [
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
  terminal: [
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
  prism: [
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
  orb: wholeEmblem("orb"),
  sunburst: wholeEmblem("sunburst"),
  "twin-arcs": wholeEmblem("twin-arcs"),
  "heart-wave": wholeEmblem("heart-wave"),
  terminal: wholeEmblem("terminal"),
  prism: wholeEmblem("prism"),
  orbit: wholeEmblem("orbit"),
  horizon: wholeEmblem("horizon"),
  "paper-boat": wholeEmblem("paper-boat"),
  "open-book": wholeEmblem("open-book"),
  moth: wholeEmblem("moth"),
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
