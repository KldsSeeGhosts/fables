import { nightSkyPose, type NightSkyTrack } from "@t3tools/client-runtime/state/night-sky";
import { memo, useEffect, useRef, type ReactNode } from "react";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";

const easeOut = Easing.bezier(0.2, 0.8, 0.2, 1).factory();
const easeLoop = Easing.bezier(0.42, 0, 0.58, 1).factory();
const FINISHED = -1;

export function useNightSkyMoment(key: string | number | null, duration: number) {
  const elapsed = useSharedValue(FINISHED);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one UI-thread timeline drives all layers in the moment
  useEffect(() => {
    cancelAnimation(elapsed);
    if (key === null || duration === 0) {
      elapsed.set(FINISHED);
      return;
    }
    elapsed.set(0);
    elapsed.set(
      withTiming(duration, { duration, easing: Easing.linear, reduceMotion: ReduceMotion.Never }),
    );
    return () => cancelAnimation(elapsed);
  }, [key, duration, elapsed]);
  return elapsed;
}

export function sampleNightSkyTrack(
  track: NightSkyTrack,
  time: number,
  opacity: number,
  amount: number,
) {
  "worklet";
  const phase = Math.max(0, Math.min(1, (time - track.delay) / track.duration));
  const frames = track.frames;
  let index = 1;
  while (index < frames.length - 1 && phase > frames[index]![0]) index++;
  const [fromOffset, fromPose] = frames[index - 1]!;
  const [toOffset, toPose] = frames[index]!;
  const from = nightSkyPose(fromPose, opacity, amount);
  const to = nightSkyPose(toPose, opacity, amount);
  const t = fromOffset === toOffset ? 1 : (phase - fromOffset) / (toOffset - fromOffset);
  const eased = track.ease === "out" ? easeOut(t) : track.ease === "loop" ? easeLoop(t) : t;
  return {
    x: from.x + (to.x - from.x) * eased,
    y: from.y + (to.y - from.y) * eased,
    sx: from.sx + (to.sx - from.sx) * eased,
    sy: from.sy + (to.sy - from.sy) * eased,
    angle: from.angle + (to.angle - from.angle) * eased,
    opacity: from.opacity + (to.opacity - from.opacity) * eased,
  };
}

export function useRelativeSkyClock(clock: SharedValue<number>, active: boolean) {
  const start = useSharedValue(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes the start of a visible local sequence to the shared UI clock
  useEffect(() => {
    if (active) start.set(clock.get());
  }, [active, clock, start]);
  return useDerivedValue(() => (active ? Math.max(0, clock.get() - start.get()) : 0));
}

export type NativeSkyClip = {
  readonly track: NightSkyTrack;
  readonly clock: SharedValue<number>;
  readonly phase?: number;
  readonly period?: number;
  readonly gain?: SharedValue<number>;
  readonly delay?: number;
  readonly repeat?: boolean;
};

export type NativeSkyLayerProps = {
  readonly size: number;
  readonly origin: readonly [number, number];
  readonly units: number;
  readonly opacity: number;
  readonly clips: readonly NativeSkyClip[];
  readonly children?: ReactNode;
  readonly xml?: string;
};

/** SVG content is immutable. The outer view is the only thing the clock changes. */
export const NativeSkyLayer = memo(function NativeSkyLayer(props: NativeSkyLayerProps) {
  const content = props.xml ? (
    <SvgXml xml={props.xml} width={props.size} height={props.size} />
  ) : (
    props.children
  );
  if (!props.clips.length) {
    return (
      <View pointerEvents="none" style={{ position: "absolute", inset: 0, opacity: props.opacity }}>
        {content}
      </View>
    );
  }
  return <AnimatedSkyLayer {...props}>{content}</AnimatedSkyLayer>;
});

function AnimatedSkyLayer({ size, origin, units, opacity, clips, children }: NativeSkyLayerProps) {
  const style = useAnimatedStyle(() => {
    const resting = nightSkyPose(undefined, opacity);
    for (const clip of clips) {
      const { track, clock, repeat, gain } = clip;
      const period = clip.period ?? track.duration;
      const time = clock.get() - (clip.delay ?? 0);
      if (time < 0) continue;
      const local = repeat ? ((time / period + (clip.phase ?? 0)) % 1) * period : time;
      if (local >= track.delay + track.duration && (repeat || clip !== clips[clips.length - 1]))
        continue;
      const amount = gain?.get() ?? 1;
      const pose = sampleNightSkyTrack(track, local, opacity, amount);
      return {
        opacity: opacity + (pose.opacity - opacity) * amount,
        transform: [
          { translateX: (pose.x * size) / units },
          { translateY: (pose.y * size) / units },
          { rotate: `${pose.angle}deg` },
          { scaleX: pose.sx },
          { scaleY: pose.sy },
        ],
      };
    }
    return {
      opacity: resting.opacity,
      transform: [
        { translateX: 0 },
        { translateY: 0 },
        { rotate: "0deg" },
        { scaleX: 1 },
        { scaleY: 1 },
      ],
    };
  });
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        {
          position: "absolute",
          inset: 0,
          transformOrigin: [(size * origin[0]) / units, (size * origin[1]) / units, 0],
        },
        style,
      ]}
    >
      {children}
    </Animated.View>
  );
}

export function useDuetStateOpacity({
  state,
  archived,
  visible,
  motionAllowed,
}: {
  state: string;
  archived: boolean;
  visible: boolean;
  motionAllowed: boolean;
}) {
  const target = archived ? 0.5 : state === "offline" ? 0.55 : 1;
  const opacity = useSharedValue(target);
  const previous = useRef({ target, state, visible });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- crossfades state changes on the visible emblem's native layer
  useEffect(() => {
    const before = previous.current;
    previous.current = { target, state, visible };
    if (archived || !visible || !before.visible) {
      cancelAnimation(opacity);
      opacity.set(target);
    } else if (before.target !== target) {
      opacity.set(
        withTiming(target, {
          duration: motionAllowed ? 400 : 150,
          easing: easeOut,
          reduceMotion: ReduceMotion.Never,
        }),
      );
    } else if (before.state !== state && !motionAllowed) {
      opacity.set(target * 0.75);
      opacity.set(
        withTiming(target, { duration: 150, easing: easeOut, reduceMotion: ReduceMotion.Never }),
      );
    }
  }, [state, target, visible, motionAllowed, opacity, archived]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops a pending fade when the emblem leaves the tree
  useEffect(() => () => cancelAnimation(opacity), [opacity]);
  return useAnimatedStyle(() => ({ opacity: opacity.get() }));
}
