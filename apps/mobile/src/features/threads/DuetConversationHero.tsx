import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import type { Captain, ScopedThreadRef } from "@t3tools/contracts";
import { use } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import { useGT, useMessages } from "gt-react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";

import { DuetProfilePortrait } from "../captains/DuetCreature";
import { DuetEmblemMotion } from "../captains/DuetEmblemMotion";
import { useDuetStatusAppearance } from "../captains/DuetProfileChrome";
import { useDuetDetailsSky, useDuetTokens } from "../captains/useDuetTokens";
import {
  createDuetConversationActivityAtom,
  resolveDuetConversationStatus,
} from "./duetConversationStatus";
import { workLogSymbols } from "./work-log-symbols";

const duetConversationActivityAtom = createDuetConversationActivityAtom({
  ...environmentThreadDetails,
  quietThreadShellAtom: environmentThreadShells.quietThreadShellAtom,
});

// The circle matches the 44pt round header buttons. It wears the status pill's opaque surface
// so transcript text never shows through behind the creature.
const CIRCLE_SIZE = 44;
const CREATURE_SIZE = 32;
const TOP_GAP = 2;
const STATUS_GAP = 7;
const STATUS_SHADOW_ALLOWANCE = 4;
const statusPillHeight = (fontScale: number) => Math.ceil(38 * fontScale);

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
  const symbol = icon === null ? status.badge : workLogSymbols[icon];
  const label = activityLabel ?? status.label;
  const tokens = useDuetTokens();
  const sky = useDuetDetailsSky();
  const { fontScale } = useWindowDimensions();
  const height = useDuetConversationHeroHeight();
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
            width: CIRCLE_SIZE,
            height: CIRCLE_SIZE,
            borderRadius: CIRCLE_SIZE / 2,
            borderWidth: 1,
            backgroundColor: sky.meters,
            borderColor: sky.metersRim,
            boxShadow: tokens.panelShadow,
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
            className="max-w-full flex-row items-center gap-2 rounded-full border px-3"
            style={{
              marginTop: STATUS_GAP,
              width: 184 * fontScale,
              height: statusPillHeight(fontScale),
              backgroundColor: sky.meters,
              borderColor: sky.metersRim,
              boxShadow: tokens.panelShadow,
            }}
          >
            <View className="size-4 items-center justify-center">
              {symbol === null ? null : (
                <SymbolView name={symbol} size={16} tintColor={status.color} />
              )}
            </View>
            <View className="min-w-0 flex-1">
              <AppText
                className="text-center text-[12px]/[14px] font-semibold"
                style={{ color: tokens.foreground }}
                numberOfLines={1}
              >
                {captain.name}
              </AppText>
              <AppText
                className="text-center text-[12px]/[14px] opacity-80"
                style={{ color: tokens.foreground }}
                numberOfLines={1}
              >
                {label}
              </AppText>
            </View>
            <View className="size-4 items-center justify-center">
              <SymbolView name="chevron.right" size={9} tintColor={tokens.cardMuted} />
            </View>
          </View>
        )}
      </Pressable>
    </View>
  );
}
