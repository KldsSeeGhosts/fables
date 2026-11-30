import type { Captain, EnvironmentId } from "@t3tools/contracts";
import { useId, useState } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { DuetProfilePortrait } from "../captains/DuetCreature";
import { useDuetProfileStatus } from "../captains/DuetProfileChrome";
import { useDuetTokens } from "../captains/useDuetTokens";

const CREATURE_SIZE = 44;
const TOP_GAP = 2;
export const DUET_CONVERSATION_HERO_HEIGHT = TOP_GAP + CREATURE_SIZE + 18;

export function DuetConversationHero({
  captain,
  environmentId,
  top,
}: {
  readonly captain: Captain;
  readonly environmentId: EnvironmentId;
  readonly top: number;
}) {
  const { state } = useDuetProfileStatus(environmentId, captain);
  const { background } = useDuetTokens();
  const fadeId = `duet-hero-${useId().replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const [width, setWidth] = useState(0);
  return (
    <View
      pointerEvents="none"
      className="absolute inset-x-0 items-center"
      style={{ top, height: DUET_CONVERSATION_HERO_HEIGHT, paddingTop: TOP_GAP }}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
    >
      {width > 0 ? (
        <Svg style={StyleSheet.absoluteFill} width={width} height={DUET_CONVERSATION_HERO_HEIGHT}>
          <Defs>
            <LinearGradient id={fadeId} x1="0%" x2="0%" y1="0%" y2="100%">
              <Stop offset="0%" stopColor={background} stopOpacity={1} />
              <Stop
                offset={(TOP_GAP + CREATURE_SIZE) / DUET_CONVERSATION_HERO_HEIGHT}
                stopColor={background}
                stopOpacity={1}
              />
              <Stop offset="100%" stopColor={background} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Rect width={width} height={DUET_CONVERSATION_HERO_HEIGHT} fill={`url(#${fadeId})`} />
        </Svg>
      ) : null}
      <DuetProfilePortrait
        key={`${environmentId}:${captain.id}`}
        captain={captain}
        state={state}
        size={CREATURE_SIZE}
        animateOnEnter={captain.archivedAt === null}
      />
    </View>
  );
}
