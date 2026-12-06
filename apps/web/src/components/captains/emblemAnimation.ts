import {
  EMBLEM_MOTION,
  NIGHT_SKY_FADE_MS,
  NIGHT_SKY_NOD,
  NIGHT_SKY_REPEAT_MS,
  NIGHT_SKY_SHIVER,
  emblemMotionPolicy,
  nightSkyPhaseOffset,
  type NightSkyEmblem,
  type NightSkyTracks,
} from "@t3tools/client-runtime/state/night-sky";

import { playNightSkyTrack, playSkyFade, settleSkyLoop } from "../../lib/nightSkyAnimation";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import type { CaptainAvatarState } from "./CaptainAvatar";

export function observeEmblemStage(
  root: HTMLElement,
  art: NightSkyEmblem,
  size: number,
  id: string,
  picker: boolean,
  appear: boolean,
  idleRepeat: boolean,
  initialState: CaptainAvatarState,
) {
  const policy = emblemMotionPolicy(size, picker);
  const motion = EMBLEM_MOTION[art];
  const stage = root.querySelector<HTMLElement>("[data-emblem-stage]")!;
  const layers = new Map(
    Array.from(stage.querySelectorAll<HTMLElement>("[data-sky-layer]"), (layer) => [
      layer.dataset.skyLayer!,
      layer,
    ]),
  );
  const hover = root.closest("button,a,[role=button],[role=menuitem]") ?? root;
  const phase = nightSkyPhaseOffset(id);
  let state = initialState;
  let visible = false;
  let allowed = true;
  let appeared = false;
  let working: Animation[] = [];
  let idle: Animation[] = [];
  let moment: Animation[] = [];
  let fade: Animation | undefined;
  let stateMoment: Animation | undefined;
  let generation = 0;

  function eligible() {
    return visible && allowed && state !== "archived" && state !== "offline";
  }

  function cancel(animations: Animation[]) {
    for (const animation of animations) animation.cancel();
    animations.length = 0;
  }

  function layersIn(tracks: NightSkyTracks, options: Parameters<typeof playNightSkyTrack>[2]) {
    const animations: Animation[] = [];
    for (const [name, track] of Object.entries(tracks)) {
      const target = layers.get(name);
      if (target && track) {
        animations.push(
          playNightSkyTrack(target, track, {
            ...options,
            opacity: Number(target.style.opacity || 1),
          }),
        );
      }
    }
    return animations;
  }

  function playIdle(after = 0) {
    if (!eligible() || working.length || idle.length) return;
    const wink = motion.idle;
    if (wink && size >= 40 && !picker) {
      for (const [name, track] of Object.entries(wink)) {
        const target = layers.get(name);
        if (track && target) {
          idle.push(
            playNightSkyTrack(target, track, {
              repeat: true,
              phase: nightSkyPhaseOffset(`${id}:${name}`),
              after,
            }),
          );
        }
      }
    }
    if (!idleRepeat) return;
    const signature =
      wink && !picker
        ? { smile: motion.signature.smile, sparkle: motion.signature.sparkle }
        : motion.signature;
    const options = {
      repeat: true,
      period: NIGHT_SKY_REPEAT_MS,
      after: NIGHT_SKY_REPEAT_MS + after,
    };
    // Keep the underlying art visible before the first scheduled repeat.
    if (motion.stageSignature) {
      const animation = playNightSkyTrack(stage, motion.stageSignature, options);
      animation.effect?.updateTiming({ fill: "none" });
      idle.push(animation);
    }
    for (const animation of layersIn(signature, options)) {
      animation.effect?.updateTiming({ fill: "none" });
      idle.push(animation);
    }
  }

  function signature() {
    if (!eligible() || working.length || state === "working") return;
    const current = ++generation;
    cancel(idle);
    cancel(moment);
    moment.push(...layersIn(motion.signature, {}));
    if (motion.stageSignature) moment.push(playNightSkyTrack(stage, motion.stageSignature));
    void Promise.all(moment.map((animation) => animation.finished)).then(
      () => {
        if (generation !== current) return;
        cancel(moment);
        playIdle();
      },
      () => undefined,
    );
  }

  function begin() {
    if (!eligible()) return;
    const canAppear = !appeared && (policy.signatureOnAppear || appear);
    appeared = true;
    if (state === "working" && policy.working && !picker) {
      generation++;
      cancel(moment);
      cancel(idle);
      cancel(working);
      const options = { repeat: true, phase, amplitude: policy.amplitude };
      if (motion.stageWorking) working.push(playNightSkyTrack(stage, motion.stageWorking, options));
      working.push(...layersIn(motion.working, options));
    } else if (canAppear) {
      signature();
    } else {
      playIdle();
    }
  }

  function reset() {
    generation++;
    cancel(working);
    cancel(idle);
    cancel(moment);
    fade?.cancel();
    stateMoment?.cancel();
  }

  function onFocus(event: Event) {
    if (event.target instanceof Element && event.target.matches(":focus-visible")) signature();
  }

  if (policy.signatureOnHover) {
    hover.addEventListener("pointerenter", signature);
    hover.addEventListener("focusin", onFocus);
  }
  const unobserve = observeVisibleAnimation(root, (nextVisible, nextAllowed) => {
    if (visible === nextVisible && allowed === nextAllowed) return;
    visible = nextVisible;
    allowed = nextAllowed;
    if (eligible()) begin();
    else reset();
  });

  return {
    update(next: CaptainAvatarState) {
      if (state === next) return;
      const previous = state;
      state = next;
      fade?.cancel();
      stateMoment?.cancel();
      if (!eligible()) {
        reset();
        if (visible && !allowed && state !== "archived")
          fade = playSkyFade(stage, 0.75, 1, NIGHT_SKY_FADE_MS);
        return;
      }
      if (state === "working") {
        begin();
        if (policy.working) return;
      }
      if (working.length) {
        const current = ++generation;
        working = working.flatMap((animation) => settleSkyLoop(animation) ?? []);
        void Promise.all(working.map((animation) => animation.finished)).then(
          () => {
            if (current !== generation) return;
            cancel(working);
            playIdle();
          },
          () => undefined,
        );
      }
      if (policy.working && (state === "waiting" || state === "failed")) {
        const target = root.querySelector<HTMLElement>("[data-emblem-moment]")!;
        stateMoment = playNightSkyTrack(
          target,
          state === "waiting" ? NIGHT_SKY_NOD : NIGHT_SKY_SHIVER,
        );
        void stateMoment.finished.then(
          (animation) => animation.cancel(),
          () => undefined,
        );
      } else if (!policy.working) {
        fade = playSkyFade(stage, previous === "offline" ? 0.55 : 0.75, 1, NIGHT_SKY_FADE_MS);
      }
      if (!working.length) playIdle();
    },
    dispose() {
      unobserve?.();
      hover.removeEventListener("pointerenter", signature);
      hover.removeEventListener("focusin", onFocus);
      reset();
    },
  };
}
