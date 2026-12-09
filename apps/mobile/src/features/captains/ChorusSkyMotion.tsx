import { CHORUS_SHOOTING_STAR, NIGHT_SKY_BADGE } from "@t3tools/client-runtime/state/night-sky";
import { useState, type ComponentProps } from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import { useStatusMotionAllowed } from "../../lib/status-motion";
import { NativeSkyLayer, useNightSkyMoment, sampleNightSkyTrack } from "./nightSkyAnimation";

/**
 * A one-shot shooting star over Chorus when it routes or answers. Chorus has no resting stars
 * of its own: it scrolls with the list over the Duet home's pinned sky.
 */
export function ChorusSkyMotion(props: {
  readonly ready: boolean;
  readonly visible: boolean;
  readonly activity: string | null;
  readonly foreground: string;
}) {
  const [width, setWidth] = useState(0);
  const allowed = useStatusMotionAllowed();
  const enabled = props.visible && allowed && width > 0 && props.ready;
  const [before, setBefore] = useState({
    enabled,
    activity: props.activity,
    shot: null as string | null,
  });
  if (before.enabled !== enabled || before.activity !== props.activity) {
    setBefore({
      enabled,
      activity: props.activity,
      shot: enabled ? (props.activity !== before.activity ? props.activity : before.shot) : null,
    });
  }
  const shoot = useNightSkyMoment(before.shot, 900);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      className="absolute inset-0 overflow-hidden"
    >
      {enabled && before.shot !== null ? (
        <NativeSkyLayer
          size={width}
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
