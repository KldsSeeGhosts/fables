import { captainEmblemOf } from "@t3tools/client-runtime/state/captain-palette";
import {
  EMBLEM_MOTION,
  NIGHT_SKY_LAYERS,
  NIGHT_SKY_NOD,
  NIGHT_SKY_REPEAT_MS,
  NIGHT_SKY_SHIVER,
  nightSkyPhaseOffset,
  nightSkySvg,
  nightSkyTrackEnd,
  type NightSkyEmblem,
  type NightSkyTrack,
} from "@t3tools/client-runtime/state/night-sky";
import type { Captain } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import {
  statusMotionEase,
  useRepeatingStatusProgress,
  useStatusMotionEnvironment,
} from "../../lib/status-motion";
import { DuetCreature, type DuetCreatureState } from "./DuetCreature";
import {
  NativeSkyLayer,
  useDuetStateOpacity,
  useNightSkyMoment,
  useRelativeSkyClock,
  type NativeSkyClip,
} from "./nightSkyAnimation";

const layersByEmblem = Object.fromEntries(
  Object.entries(NIGHT_SKY_LAYERS).map(([emblem, layers]) => [
    emblem,
    layers.map(({ body, ...layer }) => ({ ...layer, xml: nightSkySvg(body, 32) })),
  ]),
);
const SETTLE_MS = 420;
type EmblemMoment = "signature" | "waiting" | "failed" | null;

export function LayeredDuetEmblem(props: {
  readonly captain: Pick<Captain, "id" | "avatar"> & Partial<Pick<Captain, "kind">>;
  readonly size: number;
  readonly state?: DuetCreatureState;
  readonly active: boolean;
  readonly archived?: boolean;
  readonly glance?: number;
  readonly appear?: boolean;
  readonly idleRepeat?: boolean;
}) {
  const { captain, size, state = "idle", glance = 0, archived = false } = props;
  const emblem = captain.kind === "chorus" ? "night-sky" : captainEmblemOf(captain.avatar);
  const { active, allowed } = useStatusMotionEnvironment();
  const opacity = useDuetStateOpacity({
    state,
    archived,
    visible: props.active && active,
    motionAllowed: allowed,
  });
  const enabled = allowed && props.active && !archived && state !== "offline" && size >= 40;
  const working = enabled && state === "working";
  const [motion, setMotion] = useState({
    enabled: false,
    state,
    emblem,
    working: false,
    settling: false,
    glance,
    appeared: false,
    moment: null as EmblemMoment,
    serial: 0,
  });
  if (
    motion.enabled !== enabled ||
    motion.state !== state ||
    motion.emblem !== emblem ||
    motion.glance !== glance
  ) {
    let moment: EmblemMoment = null;
    if (enabled && !working) {
      if (motion.state !== state && (state === "waiting" || state === "failed")) moment = state;
      else if (
        motion.glance !== glance ||
        (props.appear && (!motion.appeared || motion.emblem !== emblem))
      ) {
        moment = "signature";
      }
    }
    setMotion({
      enabled,
      state,
      emblem,
      working,
      glance,
      settling: enabled && !working && (motion.working || motion.settling),
      appeared: enabled || motion.appeared,
      moment,
      serial: motion.serial + 1,
    });
  }
  const settling = enabled && motion.settling;
  const repeatIdle = enabled && props.idleRepeat === true && !working && !settling;
  const looping = working || settling;
  const clock = useRepeatingStatusProgress(looping || repeatIdle);
  const idleTime = useRelativeSkyClock(clock, repeatIdle);
  const gain = useSharedValue(0);
  const phase = nightSkyPhaseOffset(captain.id);
  const art = EMBLEM_MOTION[emblem];
  const stageTrack = momentTrack(motion.moment, emblem);
  const duration =
    motion.moment === "signature"
      ? Math.max(
          0,
          ...Object.values(art.signature).map((track) => (track ? nightSkyTrackEnd(track) : 0)),
          stageTrack?.duration ?? 0,
        )
      : (stageTrack?.duration ?? 0);
  const moment = useNightSkyMoment(enabled && motion.moment ? motion.serial : null, duration);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ramps the current working pose back to the art before releasing the clock
  useEffect(() => {
    cancelAnimation(gain);
    if (working) {
      gain.set(
        withTiming(1, {
          duration: 600,
          easing: statusMotionEase,
          reduceMotion: ReduceMotion.Never,
        }),
      );
      return;
    }
    if (!settling) {
      gain.set(0);
      return;
    }
    gain.set(
      withTiming(0, {
        duration: SETTLE_MS,
        easing: statusMotionEase,
        reduceMotion: ReduceMotion.Never,
      }),
    );
    const timer = setTimeout(
      () => setMotion((current) => ({ ...current, settling: false })),
      SETTLE_MS,
    );
    return () => clearTimeout(timer);
  }, [gain, settling, working]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the UI animation when the stage unmounts
  useEffect(() => () => cancelAnimation(gain), [gain]);

  if (!enabled || (!looping && !repeatIdle && !motion.moment)) {
    return (
      <Animated.View style={opacity}>
        <DuetCreature
          captain={captain}
          size={size}
          state={state}
          archived={archived}
          opacityManaged
        />
      </Animated.View>
    );
  }
  function clips(
    signature: NightSkyTrack | undefined,
    loop: NightSkyTrack | undefined,
    idle?: NightSkyTrack,
    burst?: NightSkyTrack,
  ): NativeSkyClip[] {
    const tracks: NativeSkyClip[] = [];
    const shot = motion.moment === "signature" ? signature : burst;
    if (shot && motion.moment) tracks.push({ track: shot, clock: moment });
    if (loop && looping) tracks.push({ track: loop, clock, phase, gain, repeat: true });
    if (signature && repeatIdle && !idle) {
      tracks.push({
        track: signature,
        clock: idleTime,
        period: NIGHT_SKY_REPEAT_MS,
        delay: NIGHT_SKY_REPEAT_MS,
        repeat: true,
      });
    }
    if (idle && repeatIdle) tracks.push({ track: idle, clock, phase, repeat: true });
    return tracks;
  }
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ width: size, height: size }, opacity]}
    >
      <NativeSkyLayer
        clips={clips(art.stageSignature, art.stageWorking, undefined, stageTrack)}
        opacity={1}
        origin={emblem === "lantern" ? [16, 2] : [16, 16]}
        units={32}
        size={size}
      >
        {layersByEmblem[emblem]?.map(({ name, xml, opacity, origin }) => {
          const layerClips = clips(art.signature[name], art.working[name], art.idle?.[name]);
          return (
            <NativeSkyLayer
              key={name}
              size={size}
              units={32}
              xml={xml}
              opacity={opacity}
              origin={origin}
              clips={layerClips}
            />
          );
        })}
      </NativeSkyLayer>
    </Animated.View>
  );
}

function momentTrack(moment: EmblemMoment, emblem: NightSkyEmblem) {
  switch (moment) {
    case "signature":
      return EMBLEM_MOTION[emblem].stageSignature;
    case "waiting":
      return NIGHT_SKY_NOD;
    case "failed":
      return NIGHT_SKY_SHIVER;
    case null:
      return undefined;
  }
}
