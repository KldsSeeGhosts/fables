import type { DuetCreatureState } from "./DuetCreature";

/** The working loops, matching web's CaptainAvatar.css. Alternating loops count there and back. */
export const CREATURE_MOTION_MS = {
  wave: 3_200,
  sea: 3_600,
  orbit: 4_800,
  rays: 4_800,
  cursor: 1_100,
  comet: 3_600,
  billowNear: 6_800,
  billowMiddle: 8_400,
} as const;

/** CSS `ease-in-out`, as desktop's keyframes use. */
function cssEaseInOut(x: number): number {
  // cubic-bezier(0.42, 0, 0.58, 1): solve for the curve parameter by bisection, then read y.
  let low = 0;
  let high = 1;
  let t = x;
  for (let i = 0; i < 20; i++) {
    const bx = 3 * (1 - t) * (1 - t) * t * 0.42 + 3 * (1 - t) * t * t * 0.58 + t * t * t;
    if (bx < x) low = t;
    else high = t;
    t = (low + high) / 2;
  }
  return 3 * (1 - t) * t * t + t * t * t;
}

/**
 * Goes 0 → 1 → 0 over one timing, eased each way. The native driver samples a timing's easing
 * into frames but not an interpolation's, so a back-and-forth motion is one native loop this way.
 */
export function swayEasing(t: number): number {
  return cssEaseInOut(t < 0.5 ? t * 2 : 2 - t * 2);
}

export function orbMoves(input: {
  readonly state: DuetCreatureState;
  readonly focused: boolean;
  readonly appActive: boolean;
  readonly reduceMotion: boolean;
}): boolean {
  return (
    input.state !== "idle" &&
    input.state !== "offline" &&
    input.focused &&
    input.appActive &&
    !input.reduceMotion
  );
}
