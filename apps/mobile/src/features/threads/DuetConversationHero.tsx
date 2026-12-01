import type { Captain } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { Platform, Pressable, useWindowDimensions, View } from "react-native";
import { useGT } from "gt-react-native";
import { useResolveClassNames } from "uniwind";
import { AppText } from "../../components/ui/AppText";

import { DuetProfilePortrait } from "../captains/DuetCreature";
import type { useDuetProfileStatus } from "../captains/DuetProfileChrome";

const CREATURE_SIZE = 44;
const TOP_GAP = 2;

export function useDuetConversationHeroHeight() {
  const { fontScale } = useWindowDimensions();
  return TOP_GAP + CREATURE_SIZE + Math.ceil(42 * fontScale);
}

const HALO_LAYERS = [4, 2, 1] as const;

// A soft outline in the screen color keeps the hero legible over messages without a backing.
// iOS shadows trace the alpha of an unfilled view; Android needs drop-shadow filters.
function Halo({ children }: { readonly children: ReactNode }) {
  const color = useResolveClassNames("bg-screen").backgroundColor as string;
  if (Platform.OS === "android") {
    return (
      <View
        style={{
          filter: HALO_LAYERS.map((radius) => ({
            dropShadow: { offsetX: 0, offsetY: 0, standardDeviation: radius / 2, color },
          })),
        }}
      >
        {children}
      </View>
    );
  }
  return HALO_LAYERS.reduce<ReactNode>(
    (content, radius) => (
      <View
        style={{
          shadowColor: color,
          shadowOpacity: 1,
          shadowRadius: radius,
          shadowOffset: { width: 0, height: 0 },
        }}
      >
        {content}
      </View>
    ),
    children,
  );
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
        <Halo>
          <View className="items-center">
            <DuetProfilePortrait
              key={captain.id}
              captain={captain}
              state={status.state}
              size={CREATURE_SIZE}
              animateOnEnter={captain.archivedAt === null}
            />
          </View>
          <View className="mt-0.5 max-w-full items-center px-2">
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
        </Halo>
      </Pressable>
    </View>
  );
}
