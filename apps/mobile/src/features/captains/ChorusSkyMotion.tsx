import {
  CHORUS_PATCH_STARS,
  CHORUS_SHOOTING_STAR,
  NIGHT_SKY_BADGE,
  skyTrack,
  skyWink,
} from "@t3tools/client-runtime/state/night-sky";
import { useState, type ComponentProps } from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import { useRepeatingStatusProgress, useStatusMotionAllowed } from "../../lib/status-motion";
import {
  NativeSkyLayer,
  useNightSkyMoment,
  sampleNightSkyTrack,
  type NativeSkyClip,
} from "./nightSkyAnimation";

const stars = [...CHORUS_PATCH_STARS].sort(([x], [next]) => x - next);
const winkPeriods: Readonly<Partial<Record<number, number>>> = { 1: 7000, 4: 9000, 6: 11000 };

export function ChorusSkyMotion(props: {
  readonly ready: boolean;
  readonly visible: boolean;
  readonly activity: string | null;
  readonly foreground: string;
}) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const allowed = useStatusMotionAllowed();
  const animated = props.visible && allowed && size.width > 0;
  const enabled = animated && props.ready;
  const [before, setBefore] = useState({
    animated,
    ready: props.ready,
    activity: props.activity,
    shot: null as string | null,
    connection: null as string | null,
  });
  if (
    before.animated !== animated ||
    before.ready !== props.ready ||
    before.activity !== props.activity
  ) {
    setBefore({
      animated,
      ready: props.ready,
      activity: props.activity,
      shot: enabled ? (props.activity !== before.activity ? props.activity : before.shot) : null,
      connection: animated
        ? before.ready === props.ready
          ? before.connection
          : props.ready
            ? "online"
            : "offline"
        : null,
    });
  }
  const clock = useRepeatingStatusProgress(enabled);
  const shoot = useNightSkyMoment(before.shot, 900);
  const connect = useNightSkyMoment(before.connection, props.ready ? 720 : 600);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      onLayout={({ nativeEvent }) =>
        setSize({ width: nativeEvent.layout.width, height: nativeEvent.layout.height })
      }
      className="absolute inset-0 overflow-hidden rounded-xl"
    >
      {stars.map(([x, y, r], index) => {
        const left = (size.width * x) / 268;
        const top = (size.height * y) / 112;
        const opacity = props.ready ? 0.45 : 0.18;
        const period = winkPeriods[index];
        const clips: NativeSkyClip[] = [];
        if (animated && before.connection !== null) {
          clips.push({
            track: skyTrack(
              props.ready ? 300 : 600,
              [
                [0, { opacity: props.ready ? 0.18 : 0.45 }],
                [1, { opacity }],
              ],
              "out",
              props.ready ? index * 60 : 0,
            ),
            clock: connect,
          });
        }
        if (enabled && period)
          clips.push({ track: skyWink(period, 0.45), clock, phase: (index + 1) / 9, repeat: true });
        return (
          <NativeSkyLayer
            key={x}
            size={size.width}
            units={size.width || 1}
            origin={[left, top]}
            opacity={opacity}
            clips={clips}
          >
            <View
              style={{
                position: "absolute",
                left,
                top,
                width: r * 2,
                height: r * 2,
                borderRadius: r,
                backgroundColor: props.foreground,
              }}
            />
          </NativeSkyLayer>
        );
      })}
      {enabled && before.shot !== null ? (
        <NativeSkyLayer
          size={size.width}
          units={268}
          origin={[72, 40]}
          opacity={0}
          clips={[{ track: CHORUS_SHOOTING_STAR, clock: shoot }]}
        >
          <View
            style={{
              position: "absolute",
              top: "37%",
              left: "23%",
              width: "30%",
              height: 1,
              backgroundColor: props.foreground,
              transform: [{ rotate: "14deg" }],
            }}
          />
        </NativeSkyLayer>
      ) : null}
    </View>
  );
}

export function NightSkyCountBadge({
  active,
  count,
  style,
  ...props
}: ComponentProps<typeof View> & {
  active: boolean;
  count: number;
}) {
  const motionAllowed = useStatusMotionAllowed();
  const [played, setPlayed] = useState({ count: 0, moment: null as number | null });
  if (active && count !== played.count) {
    setPlayed({ count, moment: motionAllowed ? count : null });
  } else if ((!active || !motionAllowed) && played.moment !== null) {
    setPlayed({ count: played.count, moment: null });
  }
  const elapsed = useNightSkyMoment(played.moment, NIGHT_SKY_BADGE.duration);
  const animation = useAnimatedStyle(() => {
    const time = elapsed.get();
    const scale = time < 0 ? 1 : sampleNightSkyTrack(NIGHT_SKY_BADGE, time, 1, 1).sx;
    return { transform: [{ scale }] };
  });
  return <Animated.View {...props} style={[style, animation]} />;
}
