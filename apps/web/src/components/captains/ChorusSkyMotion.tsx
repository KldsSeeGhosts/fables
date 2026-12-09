import { CHORUS_SHOOTING_STAR, NIGHT_SKY_BADGE } from "@t3tools/client-runtime/state/night-sky";
import { useEffect, useRef } from "react";
import { playNightSkyTrack } from "../../lib/nightSkyAnimation";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";

/**
 * A one-shot shooting star over Chorus when it routes or answers. Chorus has no resting stars
 * of its own: it scrolls with the list over the sidebar's pinned sky.
 */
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only plays the shooting star while Chorus is visible, online and motion is allowed
  useEffect(() => {
    const element = root.current;
    const trail = element?.querySelector<HTMLElement>("[data-chorus-shooting-star]");
    if (!element || !trail) return;
    let eligible = false;
    let shooting: Animation | undefined;
    const unobserve = observeVisibleAnimation(element, (inView, allowed) => {
      eligible = inView && allowed && online;
      if (!eligible) shooting?.cancel();
    });
    shoot.current = () => {
      if (!eligible) return;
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
      shooting?.cancel();
      shoot.current = null;
    };
  }, [online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers the shooting star on each routing or answer transition
  useEffect(() => {
    if (activity && activity !== previousActivity.current) shoot.current?.();
    previousActivity.current = activity;
  }, [activity]);

  return (
    <span ref={root} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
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
