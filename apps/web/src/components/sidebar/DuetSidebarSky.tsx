import { skyWink } from "@t3tools/client-runtime/state/night-sky";
import { useEffect, useRef } from "react";
import { playNightSkyTrack } from "../../lib/nightSkyAnimation";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";

// [left %, top %, diameter px, opacity]: dense under the wordmark, thinning toward the footer
// so rows further down stay easy to read.
const STARS = [
  [12, 2.5, 2, 0.55],
  [31, 4, 1.5, 0.4],
  [70, 3, 2, 0.6],
  [88, 6, 1.5, 0.45],
  [22, 9, 1.5, 0.35],
  [93, 12, 2, 0.4],
  [6, 15, 1.5, 0.3],
  [78, 18, 1.5, 0.3],
  [46, 23, 1.5, 0.25],
  [16, 30, 1.5, 0.22],
  [91, 34, 1.5, 0.2],
  [62, 41, 1.5, 0.18],
  [8, 49, 1.5, 0.16],
  [84, 57, 1.5, 0.14],
  [36, 66, 1.5, 0.12],
  [72, 76, 1.5, 0.11],
  [18, 86, 1.5, 0.1],
  [58, 94, 1.5, 0.1],
] as const;

// Slow, staggered winks on a few stars; opacity only, so they stay on the compositor.
const WINK_PERIODS: Readonly<Partial<Record<number, number>>> = {
  2: 9000,
  5: 11000,
  9: 13000,
  13: 15000,
};

/**
 * The Duet sidebar's night sky, from the window controls to the footer. Its winks pause off
 * screen, in a background window and under reduced motion.
 */
export function DuetSidebarSky() {
  const root = useRef<HTMLSpanElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts and stops the stars' compositor animations as the sky's visibility changes
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const stars = element.querySelectorAll<HTMLElement>("[data-duet-sky-star]");
    let loops: Animation[] = [];
    const stop = () => {
      for (const animation of loops) animation.cancel();
      loops = [];
    };
    const unobserve = observeVisibleAnimation(element, (visible, allowed) => {
      stop();
      if (!visible || !allowed) return;
      for (const [index, star] of stars.entries()) {
        const period = WINK_PERIODS[index];
        if (!period) continue;
        const animation = playNightSkyTrack(star, skyWink(period, STARS[index]![3]), {
          repeat: true,
          phase: (index % 4) / 4,
        });
        animation.effect?.updateTiming({ fill: "none" });
        loops.push(animation);
      }
    });
    return () => {
      unobserve?.();
      stop();
    };
  }, []);

  return (
    <span
      ref={root}
      aria-hidden
      data-duet-sidebar-sky=""
      className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
    >
      {STARS.map(([left, top, size, opacity]) => (
        <span
          key={`${left}:${top}`}
          data-duet-sky-star=""
          className="absolute rounded-full bg-(--duet-sky-star)"
          style={{ left: `${left}%`, top: `${top}%`, width: size, height: size, opacity }}
        />
      ))}
    </span>
  );
}
