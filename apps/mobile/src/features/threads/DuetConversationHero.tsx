import type { Captain } from "@t3tools/contracts";
import { useId, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useGT } from "gt-react-native";
import { AppText } from "../../components/ui/AppText";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { DuetProfilePortrait } from "../captains/DuetCreature";
import type { useDuetProfileStatus } from "../captains/DuetProfileChrome";
import { useDuetTokens } from "../captains/useDuetTokens";

const CREATURE_SIZE = 44;
const TOP_GAP = 2;
const FADE_HEIGHT = 18;

export function useDuetConversationHeroHeight() {
  const { fontScale } = useWindowDimensions();
  return TOP_GAP + CREATURE_SIZE + Math.ceil(42 * fontScale) + FADE_HEIGHT;
}

export function DuetConversationHero({
  captain,
  status,
  onPress,
  top,
}: {
  readonly captain: Captain;
  readonly status: ReturnType<typeof useDuetProfileStatus>;
  readonly onPress: () => void;
  readonly top: number;
}) {
  const gt = useGT();
  const { background } = useDuetTokens();
  const height = useDuetConversationHeroHeight();
  const fadeId = `duet-hero-${useId().replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const [width, setWidth] = useState(0);
  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-0 z-10 items-center"
      style={{ top, height, paddingTop: TOP_GAP }}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
    >
      {width > 0 ? (
        <Svg pointerEvents="none" style={StyleSheet.absoluteFill} width={width} height={height}>
          <Defs>
            <LinearGradient id={fadeId} x1="0%" x2="0%" y1="0%" y2="100%">
              <Stop offset="0%" stopColor={background} stopOpacity={1} />
              <Stop
                offset={(height - FADE_HEIGHT) / height}
                stopColor={background}
                stopOpacity={1}
              />
              <Stop offset="100%" stopColor={background} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Rect width={width} height={height} fill={`url(#${fadeId})`} />
        </Svg>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("{name} profile, {status}", {
          name: captain.name,
          status: status.label,
        })}
        onPress={onPress}
        className="max-w-[80%] items-center px-3"
      >
        <DuetProfilePortrait
          key={captain.id}
          captain={captain}
          state={status.state}
          size={CREATURE_SIZE}
          animateOnEnter={captain.archivedAt === null}
        />
        <AppText className="mt-0.5 text-center font-t3-semibold text-base" numberOfLines={1}>
          {captain.name}
        </AppText>
        <View className="flex-row items-center gap-1.5">
          <View
            className="size-[6px] shrink-0 rounded-full"
            style={{ backgroundColor: status.dot }}
          />
          <AppText
            className="shrink text-center text-xs"
            style={{ color: status.color }}
            numberOfLines={1}
          >
            {status.label}
          </AppText>
        </View>
      </Pressable>
    </View>
  );
}
