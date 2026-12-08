import {
  DUET_SIDEBAR_STARS,
  DUET_SIDEBAR_WINK_PERIODS,
  skyWink,
} from "@t3tools/client-runtime/state/night-sky";
import { createContext, useState } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";

import { useRepeatingStatusProgress, useStatusMotionAllowed } from "../../lib/status-motion";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  chorusSkyColors,
  duetSkyStarColor,
  DUET_SKY_GLOW,
  DUET_SKY_WASH_BOTTOM,
  DUET_SKY_WASH_LOW,
  DUET_SKY_WASH_MID,
  DUET_SKY_WASH_TOP,
} from "./chorusSky";
import { sampleNightSkyTrack } from "./nightSkyAnimation";
import { useDuetTokens } from "./useDuetTokens";

/** duetShell.css sets the glow's height in `rem`, which has no unit React Native SVG understands. */
const GLOW_HEIGHT = 18 * 16;

/**
 * Whether the enclosing native column already paints this sky (see `NativeColumnContent`).
 * Chrome nested in that column must skip its own sky, or the wash lands twice and the stars
 * draw at two scales.
 */
export const DuetColumnSkyContext = createContext(false);

/** The Duet home's night sky, over the whole surface from its top controls to its footer. */
export function DuetSidebarSky(props: { readonly visible: boolean }) {
  const { themeAppearance } = useAppearancePreferences();
  const tokens = useDuetTokens();
  const { color } = chorusSkyColors(themeAppearance);
  const starColor = duetSkyStarColor(themeAppearance, tokens.foreground);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const motionAllowed = useStatusMotionAllowed();
  const clock = useRepeatingStatusProgress(props.visible && motionAllowed && size.height > 0);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      className="absolute inset-0 overflow-hidden"
      onLayout={({ nativeEvent }) => {
        const { width, height } = nativeEvent.layout;
        setSize((old) => (old.width === width && old.height === height ? old : { width, height }));
      }}
    >
      {size.width === 0 ? null : (
        <Svg style={StyleSheet.absoluteFill}>
          <Defs>
            <LinearGradient id="duetSidebarSkyWash" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={color} stopOpacity={DUET_SKY_WASH_TOP} />
              <Stop offset="0.3" stopColor={color} stopOpacity={DUET_SKY_WASH_MID} />
              <Stop offset="0.7" stopColor={color} stopOpacity={DUET_SKY_WASH_LOW} />
              <Stop offset="1" stopColor={color} stopOpacity={DUET_SKY_WASH_BOTTOM} />
            </LinearGradient>
            <RadialGradient
              id="duetSidebarSkyGlow"
              gradientUnits="userSpaceOnUse"
              cx={size.width / 2}
              cy={0}
              rx={size.width * 1.2}
              ry={GLOW_HEIGHT}
            >
              <Stop offset="0" stopColor={color} stopOpacity={DUET_SKY_GLOW} />
              <Stop offset="1" stopColor={color} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#duetSidebarSkyWash)" />
          <Rect width="100%" height="100%" fill="url(#duetSidebarSkyGlow)" />
        </Svg>
      )}
      {DUET_SIDEBAR_STARS.map(([left, top, diameter, opacity], index) => {
        const style: ViewStyle = {
          position: "absolute",
          left: `${left}%`,
          top: `${top}%`,
          width: diameter,
          height: diameter,
          borderRadius: diameter / 2,
          backgroundColor: starColor,
        };
        const period = DUET_SIDEBAR_WINK_PERIODS[index];
        return period === undefined ? (
          <View key={`${left}:${top}`} style={[style, { opacity }]} />
        ) : (
          <WinkingSkyStar
            key={`${left}:${top}`}
            style={style}
            opacity={opacity}
            period={period}
            phase={(index % 4) / 4}
            clock={clock}
          />
        );
      })}
    </View>
  );
}

/** A wink runs on opacity alone, so it never repaints the list under it. */
function WinkingSkyStar(props: {
  readonly style: ViewStyle;
  readonly opacity: number;
  readonly period: number;
  readonly phase: number;
  readonly clock: SharedValue<number>;
}) {
  const { clock, period, phase, opacity } = props;
  const wink = skyWink(period, opacity);
  const animated = useAnimatedStyle(() => {
    const elapsed = ((clock.get() / period + phase) % 1) * period;
    return { opacity: sampleNightSkyTrack(wink, elapsed, opacity, 1).opacity };
  });
  return <Animated.View style={[props.style, animated]} />;
}
