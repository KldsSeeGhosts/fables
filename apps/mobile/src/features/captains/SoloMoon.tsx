import {
  NIGHT_SKY_FADE_MS,
  NIGHT_SKY_SHIVER,
  SKY_DISC_SVG,
  SOLO_DISC_WINK,
  moonMotionPolicy,
  nightSkySvg,
  nightSkyTrackEnd,
  skyTrack,
  soloMoonLayers,
  soloMoonSvg,
  soloProviderTone,
  type SoloMoonState,
} from "@t3tools/client-runtime/state/night-sky";
import { memo, useState } from "react";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";

import { useAppActive } from "../../lib/appState";
import { useRepeatingStatusProgress, useStatusMotionAllowed } from "../../lib/status-motion";
import {
  NativeSkyLayer,
  useNightSkyMoment,
  useRelativeSkyClock,
  type NativeSkyClip,
} from "./nightSkyAnimation";

const DISC_STAR_BODY = '<circle cx="8.8" cy="12" r=".5" opacity=".6"/>';
const DISC_WITHOUT_STAR = SKY_DISC_SVG.replace(DISC_STAR_BODY, "");
const DISC_STAR = nightSkySvg('<circle cx="8.8" cy="12" r=".5" fill="#fff"/>', 40);

type MoonProps = {
  readonly driver: string | null | undefined;
  readonly phase: SoloMoonState["phase"];
  readonly dimmed: boolean;
  readonly size: number;
  readonly disc?: boolean;
};
const MoonArt = memo(function MoonArt(props: MoonProps) {
  const { driver, size, disc, phase, dimmed } = props;
  const moonSize = disc ? Math.round(size * 0.6) : size;
  return (
    <MoonFrame size={size} disc={disc ?? false}>
      <View style={dimmed ? { opacity: 0.5 } : undefined}>
        <SvgXml
          xml={soloMoonSvg(soloProviderTone(driver), phase)}
          width={moonSize}
          height={moonSize}
        />
      </View>
    </MoonFrame>
  );
});

function MoonFrame({
  size,
  disc,
  animatedDisc,
  children,
}: {
  size: number;
  disc: boolean;
  animatedDisc?: boolean;
  children: React.ReactNode;
}) {
  const moonSize = disc ? Math.round(size * 0.6) : size;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
    >
      {disc ? (
        <View style={{ position: "absolute", inset: 0 }}>
          <SvgXml
            xml={animatedDisc ? DISC_WITHOUT_STAR : SKY_DISC_SVG}
            width={size}
            height={size}
          />
        </View>
      ) : null}
      <View style={{ width: moonSize, height: moonSize }}>{children}</View>
    </View>
  );
}

function MovingMoon(props: MoonProps & { readonly active: boolean }) {
  const { driver, phase, dimmed, size, active, disc = false } = props;
  const allowed = useStatusMotionAllowed();
  const foreground = useAppActive();
  const visible = active && foreground;
  const policy = moonMotionPolicy(size, phase, dimmed);
  const enabled = visible && allowed;
  const layers = soloMoonLayers(soloProviderTone(driver), phase, size >= 24);
  const source = soloMoonSvg(soloProviderTone(driver), phase);
  const [swap, setSwap] = useState({ source, dimmed, previous: "", previousOpacity: 1, serial: 0 });
  if (swap.source !== source || swap.dimmed !== dimmed) {
    setSwap({
      source,
      dimmed,
      previous: visible ? swap.source : "",
      previousOpacity: swap.dimmed ? 0.5 : 1,
      serial: swap.serial + 1,
    });
  }
  if (!visible && swap.previous) setSwap({ ...swap, previous: "" });
  const entrance = enabled && policy.entrance;
  const fadeMs = enabled && size >= 24 ? 300 : NIGHT_SKY_FADE_MS;
  const shiver = phase === "failed" && entrance ? { ...NIGHT_SKY_SHIVER, delay: 900 } : undefined;
  const entranceMs = entrance
    ? Math.max(
        shiver ? nightSkyTrackEnd(shiver) : 0,
        ...layers.map((layer) => (layer.entrance ? nightSkyTrackEnd(layer.entrance) : 0)),
      )
    : 0;
  const moment = useNightSkyMoment(
    visible && (entrance || swap.previous) ? swap.serial : null,
    Math.max(entranceMs, swap.previous ? fadeMs : 0),
  );
  const looping = enabled && policy.loop;
  const clock = useRepeatingStatusProgress(looping);
  const localTime = useRelativeSkyClock(clock, looping);
  const moonSize = disc ? Math.round(size * 0.6) : size;
  const opacity = dimmed ? 0.5 : 1;
  const stack = enabled && (policy.entrance || policy.loop);
  const currentClips: NativeSkyClip[] = [];
  if (shiver) currentClips.push({ track: NIGHT_SKY_SHIVER, clock: moment, delay: shiver.delay });
  const hasOutgoing = visible && swap.previous !== "";
  if (hasOutgoing)
    currentClips.push({
      track: skyTrack(fadeMs, [
        [0, { opacity: 0 }],
        [1, { opacity }],
      ]),
      clock: moment,
    });
  return (
    <MoonFrame size={size} disc={disc} animatedDisc={looping && policy.discStar}>
      {disc && looping && policy.discStar ? (
        <View style={{ position: "absolute", inset: -(size - moonSize) / 2 }}>
          <NativeSkyLayer
            size={size}
            units={40}
            opacity={0.6}
            origin={[8.8, 12]}
            xml={DISC_STAR}
            clips={[{ track: SOLO_DISC_WINK, clock: localTime, repeat: true, delay: entranceMs }]}
          />
        </View>
      ) : null}
      {hasOutgoing ? (
        <NativeSkyLayer
          size={moonSize}
          units={16}
          opacity={0}
          origin={[8, 8]}
          xml={swap.previous}
          clips={[
            {
              track: skyTrack(fadeMs, [
                [0, { opacity: swap.previousOpacity }],
                [1, { opacity: 0 }],
              ]),
              clock: moment,
            },
          ]}
        />
      ) : null}
      <NativeSkyLayer
        size={moonSize}
        origin={[8, 8]}
        units={16}
        opacity={opacity}
        clips={currentClips}
      >
        {stack ? (
          layers.map((layer) => {
            const clips: NativeSkyClip[] = [];
            if (looping && layer.loop)
              clips.push({ track: layer.loop, clock: localTime, repeat: true, delay: entranceMs });
            if (entrance && layer.entrance) clips.push({ track: layer.entrance, clock: moment });
            return (
              <NativeSkyLayer
                key={layer.name}
                size={moonSize}
                units={16}
                origin={layer.origin}
                opacity={layer.opacity}
                clips={clips}
                xml={layer.xml}
              />
            );
          })
        ) : (
          <SvgXml xml={source} width={moonSize} height={moonSize} />
        )}
      </NativeSkyLayer>
    </MoonFrame>
  );
}

export function SoloMoon(props: {
  readonly driver: string | null | undefined;
  readonly state: SoloMoonState;
  readonly size: number;
  readonly disc?: boolean;
  readonly active?: boolean;
}) {
  const art = {
    driver: props.driver,
    phase: props.state.phase,
    dimmed: props.state.dimmed,
    size: props.size,
    disc: props.disc ?? false,
  };
  if (props.active !== undefined) return <MovingMoon {...art} active={props.active} />;
  return <MoonArt {...art} />;
}
