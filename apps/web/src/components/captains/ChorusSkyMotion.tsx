import {
  CHORUS_PATCH_STARS,
  CHORUS_SHOOTING_STAR,
  NIGHT_SKY_BADGE,
  skyTrack,
  skyWink,
} from "@t3tools/client-runtime/state/night-sky";
import { useEffect, useRef } from "react";
import { playNightSkyTrack } from "../../lib/nightSkyAnimation";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";

const orderedStars = [...CHORUS_PATCH_STARS].sort(([a], [b]) => a - b);
const winkPeriods: Readonly<Partial<Record<number, number>>> = { 1: 7000, 4: 9000, 6: 11000 };

export function ChorusSkyMotion({
  online,
  activity,
}: {
  online: boolean;
  activity: string | null;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const shoot = useRef<(() => void) | null>(null);
  const previousActivity = useRef(activity);
  const previousOnline = useRef(online);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the patch's compositor animations in sync with its visibility
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const reconnecting = online && !previousOnline.current;
    previousOnline.current = online;
    let eligible = false;
    let loops: Animation[] = [];
    let arrivals: Animation[] = [];
    let shooting: Animation | undefined;
    const trail = element.querySelector<HTMLElement>("[data-chorus-shooting-star]");
    const stars = element.querySelectorAll<SVGElement>("[data-chorus-star]");
    const clear = () => {
      for (const animation of loops) animation.cancel();
      for (const animation of arrivals) animation.cancel();
      loops = [];
      arrivals = [];
      shooting?.cancel();
    };
    const unobserve = observeVisibleAnimation(element, (inView, allowed) => {
      const nextEligible = inView && allowed && online;
      if (eligible === nextEligible) return;
      eligible = nextEligible;
      clear();
      if (!eligible) return;
      for (const [index, star] of stars.entries()) {
        const after = reconnecting ? index * 60 : 0;
        if (reconnecting) {
          const fade = playNightSkyTrack(
            star,
            skyTrack(300, [
              [0, { opacity: 0.18 }],
              [1, { opacity: 0.45 }],
            ]),
            { after },
          );
          arrivals.push(fade);
          void fade.finished.then(
            () => fade.cancel(),
            () => undefined,
          );
        }
        const period = winkPeriods[index];
        if (period) {
          const animation = playNightSkyTrack(star, skyWink(period, 0.45), {
            repeat: true,
            phase: reconnecting ? 0 : ([0.18, 0.45, 0.66][index % 3] ?? 0),
            after: reconnecting ? 780 : 0,
          });
          animation.effect?.updateTiming({ fill: "none" });
          loops.push(animation);
        }
      }
    });
    shoot.current = () => {
      if (!eligible || !trail) return;
      shooting?.cancel();
      const animation = playNightSkyTrack(trail, CHORUS_SHOOTING_STAR, { units: 100 });
      shooting = animation;
      void animation.finished.then(
        () => animation.cancel(),
        () => undefined,
      );
    };
    return () => {
      unobserve?.();
      clear();
      shoot.current = null;
    };
  }, [online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers the shooting star on each routing or answer transition
  useEffect(() => {
    if (activity && activity !== previousActivity.current) shoot.current?.();
    previousActivity.current = activity;
  }, [activity]);

  return (
    <span ref={root} aria-hidden className="pointer-events-none absolute inset-0">
      {orderedStars.map(([cx, cy, r]) => (
        <svg
          key={cx}
          data-chorus-star=""
          viewBox="0 0 268 112"
          preserveAspectRatio="none"
          className="absolute inset-0 size-full fill-(--duet-sky-star,var(--foreground)) transition-opacity duration-600 motion-reduce:duration-150 forced-colors:duration-150"
          style={{ opacity: online ? 0.45 : 0.18, transformOrigin: `${cx / 2.68}% ${cy / 1.12}%` }}
        >
          <circle cx={cx} cy={cy} r={r} />
        </svg>
      ))}
      <span className="absolute inset-0 rotate-[14deg]">
        <span
          data-chorus-shooting-star=""
          className="absolute top-[21%] left-[16%] h-px w-[55%] origin-left rounded-full bg-linear-to-r from-transparent via-foreground/60 to-foreground opacity-0"
        />
      </span>
    </span>
  );
}

export function observeSkyBadge(element: HTMLSpanElement | null) {
  if (!element) return;
  let animation: Animation | undefined;
  let appeared = false;
  const unobserve = observeVisibleAnimation(element, (visible, allowed) => {
    if (!visible || !allowed) animation?.cancel();
    if (!visible || appeared) return;
    appeared = true;
    if (!allowed) return;
    animation = playNightSkyTrack(element, NIGHT_SKY_BADGE);
    void animation.finished.then(
      (finished) => finished.cancel(),
      () => undefined,
    );
  });
  return () => {
    unobserve?.();
    animation?.cancel();
  };
}
