import {
  DUET_SIDEBAR_GLINTS,
  DUET_SIDEBAR_STARS,
  DUET_SIDEBAR_WINK_PERIODS,
  skyWink,
} from "@t3tools/client-runtime/state/night-sky";
import { createContext, useState } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";

import { useRepeatingStatusProgress, useStatusMotionAllowed } from "../../lib/status-motion";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  chorusSkyColors,
  duetSkyStarColor,
  DUET_SKY_DUSK,
  DUET_SKY_GLOW,
  DUET_SKY_HORIZON_GLOW,
  DUET_SKY_WASH,
} from "./chorusSky";
import { sampleNightSkyTrack } from "./nightSkyAnimation";
import { useDuetTokens } from "./useDuetTokens";

/** duetShell.css sizes the glows in `rem`, which has no unit React Native SVG understands. */
const REM = 16;
/** duetShell.css's four-point glint clip-path, 9px across. */
const GLINT_PATH = "M4.5 0L5.4 3.6L9 4.5L5.4 5.4L4.5 9L3.6 5.4L0 4.5L3.6 3.6Z";

/**
 * Whether the enclosing native column already paints this sky (see `NativeColumnContent`).
 * Chrome nested in that column must skip its own sky, or the wash lands twice and the stars
 * draw at two scales.
 */
export const DuetColumnSkyContext = createContext(false);

/** The Duet home's twilight sky, over the whole surface from its top controls to its footer. */
export function DuetSidebarSky(props: { readonly visible: boolean }) {
  const { themeAppearance } = useAppearancePreferences();
  const tokens = useDuetTokens();
  const { color } = chorusSkyColors(themeAppearance);
  const dusk = DUET_SKY_DUSK[themeAppearance];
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
              {DUET_SKY_WASH[themeAppearance].map(([offset, stopColor, opacity]) => (
                <Stop key={offset} offset={offset} stopColor={stopColor} stopOpacity={opacity} />
              ))}
            </LinearGradient>
            <RadialGradient
              id="duetSidebarSkyGlow"
              gradientUnits="userSpaceOnUse"
              cx={size.width / 2}
              cy={0}
              rx={size.width * 1.4}
              ry={20 * REM}
            >
              <Stop offset="0" stopColor={color} stopOpacity={DUET_SKY_GLOW[themeAppearance]} />
              <Stop offset="0.75" stopColor={color} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient
              id="duetSidebarSkyHorizonGlow"
              gradientUnits="userSpaceOnUse"
              cx={size.width / 2}
              cy={size.height * 1.04}
              rx={size.width * 1.5}
              ry={11 * REM}
            >
              <Stop
                offset="0"
                stopColor={dusk}
                stopOpacity={DUET_SKY_HORIZON_GLOW[themeAppearance]}
              />
              <Stop offset="1" stopColor={dusk} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#duetSidebarSkyWash)" />
          <Rect width="100%" height="100%" fill="url(#duetSidebarSkyHorizonGlow)" />
          <Rect width="100%" height="100%" fill="url(#duetSidebarSkyGlow)" />
          {DUET_SIDEBAR_GLINTS.map(([left, top]) => (
            <Path
              key={`${left}:${top}`}
              d={GLINT_PATH}
              fill={starColor}
              opacity={0.75}
              x={(size.width * left) / 100}
              y={(size.height * top) / 100}
            />
          ))}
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
