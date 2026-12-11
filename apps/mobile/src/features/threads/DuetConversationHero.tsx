import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import type { Captain, ScopedThreadRef } from "@t3tools/contracts";
import { use } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useGT, useMessages } from "gt-react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";

import { DuetProfilePortrait } from "../captains/DuetCreature";
import { DuetEmblemMotion } from "../captains/DuetEmblemMotion";
import { useDuetStatusAppearance } from "../captains/DuetProfileChrome";
import { useDuetTokens } from "../captains/useDuetTokens";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  createDuetConversationActivityAtom,
  resolveDuetConversationStatus,
} from "./duetConversationStatus";
import { workLogSymbols } from "./work-log-symbols";

const duetConversationActivityAtom = createDuetConversationActivityAtom({
  ...environmentThreadDetails,
  quietThreadShellAtom: environmentThreadShells.quietThreadShellAtom,
});

// The circle matches the 44pt round header buttons; it backs the creature over any message.
const CIRCLE_SIZE = 44;
const CREATURE_SIZE = 32;
const TOP_GAP = 2;
const STATUS_GAP = 3;
const STATUS_SHADOW_ALLOWANCE = 4;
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
  // Reserve the pill's height even while Ready hides it, so a status change never moves the feed.
  return TOP_GAP + CIRCLE_SIZE + STATUS_GAP + statusPillHeight(fontScale) + STATUS_SHADOW_ALLOWANCE;
}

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
  const { kind, activity: step } = resolveDuetConversationStatus({
    thread: activity,
    connected,
    captainArchived: captain.archivedAt !== null,
    workingSolos,
    solosNeedingInput,
  });
  const activityLabel = step === null ? null : messages(step.message);
  const icon = step?.icon ?? (kind === "approval" ? "lock" : kind === "input" ? "message" : null);
  const status = useDuetStatusAppearance(kind, activityLabel);
  const label = activityLabel ?? status.label;
  const tokens = useDuetTokens();
  const { fontScale } = useWindowDimensions();
  const height = useDuetConversationHeroHeight();
  const { themeAppearance } = useAppearancePreferences();
  const circle = CIRCLE_STYLE[themeAppearance === "dark" ? "dark" : "light"];
  const focused = useIsFocused();
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-0 z-10 items-center"
      style={{ top, height, paddingTop: TOP_GAP }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${{ name: captain.name }} profile, ${{ status: label }}`}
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
          <DuetEmblemMotion
            key={captain.id}
            active={focused && tabActive}
            state={status.state}
            archived={captain.archivedAt !== null}
            size={CREATURE_SIZE}
            glanceOnEnter
            manageOpacity
          >
            <DuetProfilePortrait
              captain={captain}
              state={status.state}
              size={CREATURE_SIZE}
              opacityManaged
              archived={captain.archivedAt !== null}
            />
          </DuetEmblemMotion>
        </View>
        {kind === "quiet" ? null : (
          <View
            className="max-w-full items-center justify-center rounded-full border px-5"
            style={{
              marginTop: STATUS_GAP,
              height: statusPillHeight(fontScale),
              backgroundColor: tokens.panelFill,
              borderColor: tokens.panelBorder,
              boxShadow: tokens.panelShadow,
            }}
          >
            <View
              className="absolute start-2 size-[6px] rounded-full"
              style={{ backgroundColor: status.dot }}
            />
            <View className="max-w-full flex-row items-center gap-0.5">
              <AppText
                className="shrink text-center text-[11px]/[12px] font-medium"
                style={{ color: tokens.foreground }}
                numberOfLines={1}
              >
                {captain.name}
              </AppText>
              <SymbolView name="chevron.right" size={8} tintColor={tokens.foreground} />
            </View>
            <View className="max-w-full flex-row items-center gap-1">
              {icon === null ? null : (
                <SymbolView name={workLogSymbols[icon]} size={9} tintColor={tokens.foreground} />
              )}
              <AppText
                className="shrink text-center text-[11px]/[12px]"
                style={{ color: tokens.foreground }}
                numberOfLines={1}
              >
                {label}
              </AppText>
            </View>
          </View>
        )}
      </Pressable>
    </View>
  );
}
