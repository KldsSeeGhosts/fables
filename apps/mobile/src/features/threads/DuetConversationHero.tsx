import { useAtomValue } from "@effect/atom-react";
import type { Captain, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { useGT, useMessages } from "gt-react-native";
import { AppText } from "../../components/ui/AppText";
import { useReduceMotionEnabled } from "../../lib/appState";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";

import { DuetProfilePortrait } from "../captains/DuetCreature";
import { useDuetStatusAppearance } from "../captains/DuetProfileChrome";
import { useDuetTokens } from "../captains/useDuetTokens";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  createDuetConversationActivityAtom,
  resolveDuetConversationStatus,
} from "./duetConversationStatus";

const duetConversationActivityAtom = createDuetConversationActivityAtom({
  ...environmentThreadDetails,
  quietThreadShellAtom: environmentThreadShells.quietThreadShellAtom,
});

// The circle matches the 44pt round header buttons; it backs the creature over any message.
const CIRCLE_SIZE = 44;
const CREATURE_SIZE = 32;
const TOP_GAP = 2;
const statusPillHeight = (fontScale: number) => Math.ceil(28 * fontScale);

// The static disc keeps transcript text from showing through behind the creature.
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
  // Name line, gap, status pill and its shadow.
  return TOP_GAP + CIRCLE_SIZE + Math.ceil(24 * fontScale) + 4 + statusPillHeight(fontScale) + 4;
}

/** True once the thread's transcript has scrolled away from its top; keyed by scoped thread key. */
export const duetHeroScrolledAtom = Atom.family((_threadKey: string) => Atom.make(false));

export function DuetConversationHero({
  captain,
  thread,
  workingSolos,
  solosNeedingInput,
  onPress,
  top,
}: {
  readonly captain: Captain;
  readonly thread: ScopedThreadRef;
  readonly workingSolos: number;
  readonly solosNeedingInput: number;
  readonly onPress: () => void;
  readonly top: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const connected = useAtomValue(connectedEnvironmentIdsAtom, (ids) =>
    ids.includes(thread.environmentId),
  );
  const activity = useAtomValue(duetConversationActivityAtom(thread));
  const { kind, activity: workingMessage } = resolveDuetConversationStatus({
    thread: activity,
    connected,
    captainArchived: captain.archivedAt !== null,
    workingSolos,
    solosNeedingInput,
  });
  const status = useDuetStatusAppearance(
    kind,
    workingMessage === null ? null : messages(workingMessage),
  );
  const tokens = useDuetTokens();
  const { fontScale } = useWindowDimensions();
  const height = useDuetConversationHeroHeight();
  const reduceMotion = useReduceMotionEnabled();
  // The name and status would sit on message text, so only the creature stays while scrolled;
  // its own motion still shows when Duet is working.
  const scrolled = useAtomValue(
    duetHeroScrolledAtom(scopedThreadKey(thread.environmentId, thread.threadId)),
  );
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
          <View
            className="mt-1 max-w-full flex-row items-center gap-1.5 rounded-full border px-3"
            style={{
              height: statusPillHeight(fontScale),
              backgroundColor: tokens.panelFill,
              borderColor: tokens.panelBorder,
              boxShadow: tokens.panelShadow,
            }}
          >
            <View
              className="size-[6px] shrink-0 rounded-full"
              style={{ backgroundColor: status.dot }}
            />
            <AppText
              className="shrink text-center text-sm"
              style={{ color: tokens.foreground }}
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
