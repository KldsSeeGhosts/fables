import {
  NIGHT_SKY_EASE,
  NIGHT_SKY_SETTLE_MAX_MS,
  nightSkyPose,
  type NightSkyTrack,
} from "@t3tools/client-runtime/state/night-sky";

export function playNightSkyTrack(
  target: HTMLElement | SVGElement,
  track: NightSkyTrack,
  {
    units = 32,
    opacity = 1,
    amplitude = 1,
    phase = 0,
    repeat = false,
    period,
    after = 0,
  }: {
    units?: number;
    opacity?: number;
    amplitude?: number;
    phase?: number;
    repeat?: boolean;
    period?: number;
    after?: number;
  } = {},
) {
  const easing = NIGHT_SKY_EASE[track.ease];
  const frames = track.frames.map(([offset, pose]) => {
    const value = nightSkyPose(pose, opacity, amplitude);
    return {
      offset: period === undefined ? offset : (track.delay + offset * track.duration) / period,
      easing,
      transform: `translate(${(value.x * 100) / units}%, ${(value.y * 100) / units}%) rotate(${value.angle}deg) scale(${value.sx}, ${value.sy})`,
      opacity: value.opacity,
    };
  });
  if (period !== undefined) {
    const rest = { easing, transform: "none", opacity };
    const firstOffset = frames[0]?.offset ?? 0;
    if (firstOffset > 0) frames.unshift({ ...rest, offset: 0 });
    frames.push({ ...rest, offset: 1 });
  }
  const duration = period ?? track.duration;
  return target.animate(frames, {
    duration,
    delay: period === undefined ? track.delay + after - duration * phase : after,
    iterations: repeat ? Infinity : 1,
    fill: "both",
  });
}

export function playSkyFade(target: HTMLElement, from: number, to: number, duration: number) {
  return target.animate([{ opacity: from }, { opacity: to }], {
    duration,
    easing: NIGHT_SKY_EASE.out,
  });
}

export function settleSkyLoop(animation: Animation) {
  const effect = animation.effect;
  if (!(effect instanceof KeyframeEffect) || !(effect.target instanceof HTMLElement)) {
    animation.cancel();
    return null;
  }
  const { currentIteration, progress, duration } = effect.getComputedTiming();
  const target = effect.target;
  if (
    typeof currentIteration === "number" &&
    typeof progress === "number" &&
    typeof duration === "number" &&
    (1 - progress) * duration <= NIGHT_SKY_SETTLE_MAX_MS
  ) {
    effect.updateTiming({ iterations: currentIteration + 1, fill: "none" });
    return animation;
  }
  const style = getComputedStyle(target);
  const { transform, opacity } = style;
  animation.cancel();
  return target.animate(
    [
      { transform, opacity },
      { transform: "none", opacity: target.style.opacity || 1 },
    ],
    { duration: 420, easing: NIGHT_SKY_EASE.out },
  );
}
