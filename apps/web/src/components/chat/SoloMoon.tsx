import {
  NIGHT_SKY_FADE_MS,
  NIGHT_SKY_SHIVER,
  SKY_DISC_SVG,
  SOLO_DISC_WINK,
  moonMotionPolicy,
  nightSkySvg,
  nightSkyTrackEnd,
  soloMoonLayers,
  soloMoonSvg,
  soloProviderTone,
  svgDataUri,
  type SoloMoonPhase,
  type SoloMoonState,
} from "@t3tools/client-runtime/state/night-sky";

import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import { playNightSkyTrack, playSkyFade } from "~/lib/nightSkyAnimation";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { serverEnvironment } from "../../state/server";

const SKY_DISC_URI = svgDataUri(SKY_DISC_SVG);
const DISC_WITHOUT_STAR = svgDataUri(
  SKY_DISC_SVG.replace('<circle cx="8.8" cy="12" r=".5" opacity=".6"/>', ""),
);
const moonUris = new Map<string, string>();
const DISC_STAR = svgDataUri(nightSkySvg('<circle cx="8.8" cy="12" r=".5" fill="#fff"/>', 40));

function moonUri(driver: string | null | undefined, phase: SoloMoonPhase): string {
  const tone = soloProviderTone(driver);
  const key = `${tone.tone}:${phase}`;
  let uri = moonUris.get(key);
  if (uri === undefined) {
    uri = svgDataUri(soloMoonSvg(tone, phase));
    moonUris.set(key, uri);
  }
  return uri;
}

/** The phase reads as the Solo's state, and the tone as its provider. */
export function SoloMoon({
  driver,
  state,
  size = 16,
  disc = false,
  className,
}: {
  driver: string | null | undefined;
  state: SoloMoonState;
  size?: number;
  disc?: boolean;
  className?: string;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const { phase, dimmed } = state;
  const policy = moonMotionPolicy(size, phase, dimmed);
  const staticUri = moonUri(driver, phase);
  const [phaseSwap, setPhaseSwap] = useState({
    src: staticUri,
    dimmed,
    previous: "",
    previousOpacity: 1,
  });
  if (phaseSwap.src !== staticUri || phaseSwap.dimmed !== dimmed) {
    setPhaseSwap({
      src: staticUri,
      dimmed,
      previous: phaseSwap.src,
      previousOpacity: phaseSwap.dimmed ? 0.5 : 1,
    });
  }
  const { previous, previousOpacity } = phaseSwap;
  const usesLayers = policy.entrance || policy.loop;
  const layers = usesLayers ? soloMoonLayers(soloProviderTone(driver), phase, size >= 24) : [];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts moonglyph tracks only after the stage enters the viewport
  useEffect(() => {
    const element = root.current;
    if (!element || (!usesLayers && !previous)) return;
    const stage = element.querySelector<HTMLElement>("[data-moon-stage]");
    const outgoing = element.querySelector<HTMLElement>("[data-moon-outgoing]");
    const resting = element.querySelector<HTMLElement>("[data-moon-rest]");
    const discStar = element.querySelector<HTMLElement>("[data-moon-star]");
    const policy = moonMotionPolicy(size, phase, dimmed);
    const targets = stage?.querySelectorAll<HTMLElement>("[data-moon-layer]");
    const tracks = soloMoonLayers(soloProviderTone(driver), phase, size >= 24);
    const animations = new Set<Animation>();
    let entered = false;
    function clear() {
      for (const animation of animations) animation.cancel();
      animations.clear();
      if (resting) resting.hidden = false;
      if (stage) stage.hidden = true;
      if (outgoing) outgoing.hidden = true;
    }
    function add(animation: Animation, onFinish?: () => void) {
      animations.add(animation);
      void animation.finished.then(
        () => {
          onFinish?.();
          animation.cancel();
          animations.delete(animation);
        },
        () => undefined,
      );
    }
    const unobserve = observeVisibleAnimation(element, (visible, allowed) => {
      if (!visible) return clear();
      if (allowed && stage && !stage.hidden) return;
      const first = !entered;
      entered = true;
      if (!allowed) {
        clear();
        if (!first || !previous || !resting) return;
      }
      const fadeMs =
        allowed && (size >= 24 || dimmed || previousOpacity === 0.5) ? 300 : NIGHT_SKY_FADE_MS;
      if (outgoing && first) {
        outgoing.hidden = false;
        add(playSkyFade(outgoing, previousOpacity, 0, fadeMs), () => {
          outgoing.hidden = true;
        });
      }
      if (!allowed || !usesLayers) {
        if (first && previous && resting) add(playSkyFade(resting, 0, dimmed ? 0.5 : 1, fadeMs));
        return;
      }
      if (!stage || !targets || !resting) return;
      const entrance = first && policy.entrance;
      if (!entrance && !policy.loop) return;
      resting.hidden = true;
      stage.hidden = false;
      let entranceDuration = 0;
      if (entrance) {
        entranceDuration = Math.max(
          0,
          ...tracks.map((track) => (track.entrance ? nightSkyTrackEnd(track.entrance) : 0)),
        );
        if (phase === "failed") {
          const shiver = { ...NIGHT_SKY_SHIVER, delay: 900 };
          entranceDuration = nightSkyTrackEnd(shiver);
          add(playNightSkyTrack(stage, shiver, { units: 16 }));
        }
        if (previous && phase !== "queued") add(playSkyFade(stage, 0, 1, fadeMs));
      }
      for (const [index, target] of targets.entries()) {
        const track = tracks[index];
        if (!track) continue;
        const options = { units: 16, opacity: track.opacity };
        if (entrance && track.entrance) {
          const animation = playNightSkyTrack(target, track.entrance, options);
          // Hold each arrived layer until its loop takes over.
          animations.add(animation);
        }
        if (policy.loop && track.loop) {
          const animation = playNightSkyTrack(target, track.loop, {
            ...options,
            repeat: true,
            after: entranceDuration,
          });
          animation.effect?.updateTiming({ fill: "none" });
          animations.add(animation);
        }
      }
      if (discStar && policy.discStar)
        animations.add(
          playNightSkyTrack(discStar, SOLO_DISC_WINK, { repeat: true, after: entranceDuration }),
        );
      if (!policy.loop) {
        void Promise.all(Array.from(animations, (animation) => animation.finished)).then(
          clear,
          () => undefined,
        );
      }
    });
    return () => {
      unobserve?.();
      clear();
    };
  }, [driver, phase, dimmed, previous, previousOpacity, size, usesLayers]);

  const base = disc ? "absolute inset-[20%] size-[60%]" : "absolute inset-0 size-full";
  return (
    <span
      ref={root}
      aria-hidden
      data-solo-moon={phase}
      data-solo-moon-dimmed={dimmed ? "" : undefined}
      className={cn("relative inline-grid shrink-0 place-items-center", className)}
    >
      {disc ? (
        <img
          alt=""
          draggable={false}
          src={policy.discStar ? DISC_WITHOUT_STAR : SKY_DISC_URI}
          className="absolute inset-0 size-full"
        />
      ) : null}
      {disc && policy.discStar ? (
        <img
          data-moon-star=""
          alt=""
          src={DISC_STAR}
          className="absolute inset-0 size-full opacity-60"
          style={{ transformOrigin: "22% 30%" }}
        />
      ) : null}
      <span className="relative block size-full">
        {previous ? (
          <img
            key={previous}
            data-moon-outgoing=""
            hidden
            alt=""
            draggable={false}
            src={previous}
            className={cn(base, "select-none")}
          />
        ) : null}
        <img
          data-moon-rest=""
          alt=""
          draggable={false}
          src={staticUri}
          className={cn(base, "select-none", dimmed && "opacity-50")}
        />
        {usesLayers ? (
          <span data-moon-stage="" hidden className={base}>
            {layers.map((layer) => (
              <img
                key={layer.name}
                data-moon-layer={layer.name}
                alt=""
                draggable={false}
                src={svgDataUri(layer.xml)}
                className="absolute inset-0 size-full select-none"
                style={{
                  opacity: layer.opacity,
                  transformOrigin: `${layer.origin[0] / 0.16}% ${layer.origin[1] / 0.16}%`,
                }}
              />
            ))}
          </span>
        ) : null}
      </span>
    </span>
  );
}

/**
 * The driver behind a provider instance, which picks a moon's tone. Selects one string, so a row
 * re-renders only when it changes. An instance the environment no longer lists falls back to its
 * id, which is the driver for default instances.
 */
export function useProviderInstanceDriver(
  environmentId: EnvironmentId,
  instanceId: string | null | undefined,
): string | null {
  const driver = useAtomValue(
    serverEnvironment.providersValueAtom(environmentId),
    (providers) =>
      providers?.find((provider) => provider.instanceId === instanceId)?.driver ?? null,
  );
  return driver ?? instanceId ?? null;
}
