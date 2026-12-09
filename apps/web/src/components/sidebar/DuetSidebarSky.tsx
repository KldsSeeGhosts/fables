import {
  DUET_SIDEBAR_GLINTS,
  DUET_SIDEBAR_STARS,
  DUET_SIDEBAR_WINK_PERIODS,
  skyWink,
} from "@t3tools/client-runtime/state/night-sky";
import { useEffect, useRef } from "react";
import { playNightSkyTrack } from "../../lib/nightSkyAnimation";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";

/**
 * The Duet sidebar's twilight sky, from the window controls to the footer. Its winks pause off
 * screen, in a background window and under reduced motion; the glints never move.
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
        const period = DUET_SIDEBAR_WINK_PERIODS[index];
        if (!period) continue;
        const animation = playNightSkyTrack(star, skyWink(period, DUET_SIDEBAR_STARS[index]![3]), {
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
      {DUET_SIDEBAR_STARS.map(([left, top, size, opacity]) => (
        <span
          key={`${left}:${top}`}
          data-duet-sky-star=""
          className="absolute rounded-full bg-(--duet-sky-star)"
          style={{ left: `${left}%`, top: `${top}%`, width: size, height: size, opacity }}
        />
      ))}
      {DUET_SIDEBAR_GLINTS.map(([left, top]) => (
        <span
          key={`${left}:${top}`}
          data-duet-sky-glint=""
          className="absolute size-[9px] bg-(--duet-sky-star) opacity-75"
          style={{ left: `${left}%`, top: `${top}%` }}
        />
      ))}
    </span>
  );
}
