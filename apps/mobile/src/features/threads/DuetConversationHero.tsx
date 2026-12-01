import type { Captain } from "@t3tools/contracts";
import { Pressable, useWindowDimensions, View } from "react-native";
import { useGT } from "gt-react-native";
import { AppText } from "../../components/ui/AppText";

import { DuetProfilePortrait } from "../captains/DuetCreature";
import type { useDuetProfileStatus } from "../captains/DuetProfileChrome";

const CREATURE_SIZE = 44;
const TOP_GAP = 2;

export function useDuetConversationHeroHeight() {
  const { fontScale } = useWindowDimensions();
  return TOP_GAP + CREATURE_SIZE + Math.ceil(42 * fontScale);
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
  const height = useDuetConversationHeroHeight();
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
        <View className="rounded-full bg-screen">
          <DuetProfilePortrait
            key={captain.id}
            captain={captain}
            state={status.state}
            size={CREATURE_SIZE}
            animateOnEnter={captain.archivedAt === null}
          />
        </View>
        <View className="mt-0.5 max-w-full items-center rounded-xl bg-screen px-2">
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
        </View>
      </Pressable>
    </View>
  );
}
