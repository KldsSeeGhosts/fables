import { useAtomValue } from "@effect/atom-react";
import type { Captain } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { useGT } from "gt-react-native";
import { AppText } from "../../components/ui/AppText";
import { useReduceMotionEnabled } from "../../lib/appState";

import { DuetProfilePortrait } from "../captains/DuetCreature";
import type { useDuetProfileStatus } from "../captains/DuetProfileChrome";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

// The circle matches the 44pt round header buttons; it backs the creature over any message.
const CIRCLE_SIZE = 44;
const CREATURE_SIZE = 32;
const TOP_GAP = 2;

// A near-opaque static disc, not live glass, so message text never shows through behind the creature.
const CIRCLE_STYLE = {
  light: {
    backgroundColor: "rgba(238, 238, 237, 0.97)",
    borderColor: "rgba(0, 0, 0, 0.16)",
    shadowOpacity: 0.12,
  },
  dark: {
    backgroundColor: "rgba(72, 72, 72, 0.96)",
    borderColor: "rgba(255, 255, 255, 0.1)",
    shadowOpacity: 0.5,
  },
} as const;

export function useDuetConversationHeroHeight() {
  const { fontScale } = useWindowDimensions();
  return TOP_GAP + CIRCLE_SIZE + Math.ceil(42 * fontScale);
}

/** True once the thread's transcript has scrolled away from its top; keyed by scoped thread key. */
export const duetHeroScrolledAtom = Atom.family((_threadKey: string) => Atom.make(false));

export function DuetConversationHero({
  captain,
  threadKey,
  status,
  onPress,
  top,
}: {
  readonly captain: Captain;
  readonly threadKey: string;
  readonly status: ReturnType<typeof useDuetProfileStatus>;
  readonly onPress: () => void;
  readonly top: number;
}) {
  const gt = useGT();
  const height = useDuetConversationHeroHeight();
  const reduceMotion = useReduceMotionEnabled();
  // The name and status would sit on message text, so only the creature stays while scrolled;
  // its own motion still shows when Duet is working.
  const scrolled = useAtomValue(duetHeroScrolledAtom(threadKey));
  const { themeAppearance } = useAppearancePreferences();
  const circle = CIRCLE_STYLE[themeAppearance === "dark" ? "dark" : "light"];
  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-0 z-10 items-center"
      style={{ top, height, paddingTop: TOP_GAP }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("{name} profile, {status}", {
          name: captain.name,
          status: status.label,
        })}
        onPress={onPress}
        className="max-w-[80%] items-center px-3"
      >
        <View
          className="items-center justify-center"
          style={{
            ...circle,
            width: CIRCLE_SIZE,
            height: CIRCLE_SIZE,
            borderRadius: CIRCLE_SIZE / 2,
            borderWidth: StyleSheet.hairlineWidth,
            shadowColor: "#000000",
            shadowRadius: 8,
            shadowOffset: { width: 0, height: 4 },
          }}
        >
          <DuetProfilePortrait
            key={captain.id}
            captain={captain}
            state={status.state}
            size={CREATURE_SIZE}
            animateOnEnter={captain.archivedAt === null}
          />
        </View>
        <Animated.View
          className="mt-0.5 max-w-full items-center px-2"
          style={{
            opacity: scrolled ? 0 : 1,
            transitionProperty: "opacity",
            transitionDuration: reduceMotion ? 0 : 180,
          }}
        >
          <AppText className="text-center font-t3-semibold text-base" numberOfLines={1}>
            {captain.name}
          </AppText>
          <View className="max-w-full flex-row items-center gap-1.5">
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
        </Animated.View>
      </Pressable>
    </View>
  );
}
