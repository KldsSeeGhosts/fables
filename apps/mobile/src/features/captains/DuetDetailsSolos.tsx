import { useAtomValue } from "@effect/atom-react";
import { formatSoloDuration } from "@t3tools/client-runtime/soloRowMeta";
import {
  captainTaskActivityMs,
  selectTodaySolos,
  type CaptainTaskRow,
} from "@t3tools/client-runtime/state/captain-tasks";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import {
  resolveOverviewSubagentStopTarget,
  type OverviewSubagentStopTarget,
} from "@t3tools/client-runtime/state/thread-subagents";
import {
  AuthOrchestrationOperateScope,
  type Captain,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { createContext, use, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useNowMinuteMs } from "../../lib/clock";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironments } from "../../state/environments";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreads,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { useOpenDuetSolo } from "../threads/useOpenDuetSolo";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";
import { useOpenThreadFromSheet } from "./captainSheetSupport";
import { duetContextWindow } from "./duetContext";
import { ProfileCard, ProfileRow, Section } from "./DuetProfileRows";
import { SoloMoon } from "./SoloMoon";
import { SoloSpeedBolt } from "./SoloRowMeta";
import { useAssignmentThreadTargets } from "./useAssignmentThreadTargets";
import { useDuetSolos } from "./useDuetSolos";
import { useDuetTokens } from "./useDuetTokens";

const STOP_ACTION_WIDTH = 76;

/**
 * React Native's press still fires when a swipe lifts the finger, so a swiped row reports its
 * drag here and skips that press. A tap on a row whose Stop shows closes it instead of opening.
 */
const SwipeTapGuard = createContext<{
  readonly pressIn: () => void;
  readonly consume: () => boolean;
} | null>(null);

/**
 * A Duet's Solos as desktop's details list them: the live ones, the ones that finished today, and
 * History for everything else.
 */
export function DuetDetailsSolos(props: {
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly hostAvailable: boolean;
  readonly onOpenHistory: () => void;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const nowMs = useNowMinuteMs();
  const { environmentId, captain } = props;
  const solos = useDuetSolos(environmentId, captain);
  const live = solos?.visible ?? [];
  const workingSolos = solos?.working ?? 0;
  const today = selectTodaySolos(solos?.rows ?? [], nowMs);
  return (
    <Section
      title={gt`Solos`}
      detail={
        workingSolos > 0
          ? gt`${plural({ count: workingSolos }, { one: part`${{ count: workingSolos }} running`, other: part`${{ count: workingSolos }} running` })}`
          : undefined
      }
    >
      <ProfileCard>
        {live.length === 0 ? (
          <View className="min-h-[60px] flex-row items-center gap-3 px-3 py-2.5">
            <View style={{ opacity: 0.7 }}>
              <SoloMoon driver={null} state={soloMoonState("ready")} size={32} disc />
            </View>
            <View className="min-w-0 flex-1">
              <Text className="font-t3-medium" style={{ fontSize: 15 }}>
                {gt`No Solos running`}
              </Text>
              <Text style={{ fontSize: 13, color: tokens.cardMuted }}>
                {gt`Work ${{ name: captain.name }} hands off shows up here.`}
              </Text>
            </View>
          </View>
        ) : (
          <DuetDetailsSoloRows
            environmentId={environmentId}
            rows={live}
            hostAvailable={props.hostAvailable}
            nowMs={nowMs}
          />
        )}
        {today.length > 0 ? (
          <>
            <View
              className="px-3 pb-1 pt-3"
              style={{ borderTopWidth: 1, borderColor: tokens.hairline }}
            >
              <Text accessibilityRole="header" style={{ fontSize: 12.5, color: tokens.cardMuted }}>
                {gt({ context: "Solos that finished today" })`Today`}
              </Text>
            </View>
            <DuetDetailsSoloRows
              environmentId={environmentId}
              rows={today}
              hostAvailable={props.hostAvailable}
              nowMs={nowMs}
            />
          </>
        ) : null}
        <ProfileRow
          icon="clock"
          label={gt({ context: "Duet profile link to every Solo it delegated" })`History`}
          detail={solos?.total ? String(solos.total) : undefined}
          quiet
          separated
          onPress={props.onOpenHistory}
        />
      </ProfileCard>
    </Section>
  );
}

function DuetDetailsSoloRows(props: {
  readonly environmentId: EnvironmentId;
  readonly rows: ReadonlyArray<CaptainTaskRow & { readonly finishedAtMs?: number }>;
  readonly hostAvailable: boolean;
  readonly nowMs: number;
}) {
  const { rows, environmentId } = props;
  const resolveTarget = useAssignmentThreadTargets(
    environmentId,
    rows.map((row) => row.target),
  );
  const { presentationById } = useEnvironments();
  const openThread = useOpenThreadFromSheet();
  const openLinkedRead = useOpenLinkedThreadRead();
  const openDuetSolo = useOpenDuetSolo();
  return rows.map((row) => {
    const target = resolveTarget(row.target);
    const live =
      row.status === "working" || row.status === "needs-input" || row.status === "scheduled";
    const stopTarget = live && props.hostAvailable ? soloStopTarget(row) : null;
    const content = (
      <DuetDetailsSoloRow
        environmentId={environmentId}
        row={row}
        machineLabel={
          row.target === null || row.target.environmentId === environmentId
            ? null
            : (row.subagent?.remoteChild?.label ??
              target?.linked?.label ??
              presentationById.get(row.target.environmentId)?.entry.target.label ??
              null)
        }
        hostAvailable={props.hostAvailable}
        nowMs={props.nowMs}
        onPress={
          target === null
            ? undefined
            : () => {
                if (openDuetSolo(target, row.title)) return;
                if (target.linked) openLinkedRead(target, target.linked, row.title);
                else openThread(target.environmentId, target.threadId);
              }
        }
      />
    );
    return stopTarget === null ? (
      <View key={row.key}>{content}</View>
    ) : (
      <SoloStopSwipeable
        key={row.key}
        environmentId={environmentId}
        title={row.title}
        target={stopTarget}
      >
        {content}
      </SoloStopSwipeable>
    );
  });
}

/** The live Solo's own Stop, as its overview row and the composer stop it. */
function soloStopTarget(row: CaptainTaskRow): OverviewSubagentStopTarget | null {
  if (row.subagent) {
    const target = resolveOverviewSubagentStopTarget({
      subagent: row.subagent,
      childThreadId: null,
      childShell: null,
      active: true,
    });
    // A provider's own agent has no Stop of its own; its work stops with the Duet's turn.
    if (target !== null || row.subagent.origin === "provider_native") return target;
  }
  return row.thread ? { kind: "thread", input: { threadId: row.thread.id } } : null;
}

function DuetDetailsSoloRow(props: {
  readonly environmentId: EnvironmentId;
  readonly row: CaptainTaskRow & { readonly finishedAtMs?: number };
  /** The Duet host's name for a remote Solo's machine, which this app may not reach. */
  readonly machineLabel: string | null;
  readonly hostAvailable: boolean;
  readonly nowMs: number;
  readonly onPress: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const tokens = useDuetTokens();
  const formatTime = useMessageTimeFormatter();
  const guard = use(SwipeTapGuard);
  const { row } = props;
  const selection = row.thread?.modelSelection ?? row.subagent?.modelSelection;
  const model = selection
    ? formatModelSlugName(selection.model)
    : row.subagent?.model
      ? formatModelSlugName(row.subagent.model)
      : null;
  const status = props.hostAvailable ? row.status : "offline";
  const since = (atMs: number) => formatSoloDuration(props.nowMs - atMs, m);
  const finishedAt =
    row.finishedAtMs === undefined
      ? null
      : formatTime(new Date(row.finishedAtMs).toISOString(), props.nowMs);
  const activityMs = captainTaskActivityMs({
    status: row.status,
    thread: row.thread,
    subagent: row.subagent,
  });
  const appearance =
    status === "working"
      ? {
          color: tokens.workingText,
          label:
            activityMs > 0
              ? gt({
                  context: "Solo status with how long it has worked",
                })`Working ${{ time: since(activityMs) }}`
              : gt({ context: "Solo row status" })`Working`,
        }
      : status === "needs-input"
        ? { color: tokens.needsInputText, label: gt({ context: "Solo row status" })`Needs you` }
        : status === "failed"
          ? {
              color: tokens.failedText,
              label: finishedAt
                ? gt({
                    context: "Solo status with its finish time",
                  })`Failed ${{ time: finishedAt }}`
                : gt({ context: "Solo row status" })`Failed`,
            }
          : status === "stopped"
            ? {
                color: tokens.cardMuted,
                label: finishedAt
                  ? gt({
                      context: "Solo status with its finish time",
                    })`Stopped ${{ time: finishedAt }}`
                  : gt({ context: "Solo row status" })`Stopped`,
              }
            : status === "offline"
              ? { color: tokens.cardMuted, label: gt({ context: "Solo row status" })`Offline` }
              : (status === "done" || status === "ready") && row.resultReady === true
                ? {
                    color: tokens.readyText,
                    label: finishedAt
                      ? gt({
                          context: "Solo status with its finish time, a result waits for review",
                        })`Result ready ${{ time: finishedAt }}`
                      : gt({ context: "Solo row status, a result waits for review" })`Result ready`,
                  }
                : status === "done" || status === "ready"
                  ? {
                      color: tokens.readyText,
                      label: finishedAt
                        ? gt({
                            context: "Solo status with its finish time",
                          })`Done ${{ time: finishedAt }}`
                        : gt({ context: "Solo row status" })`Done`,
                    }
                  : status === "scheduled"
                    ? {
                        color: tokens.cardMuted,
                        label: gt({ context: "Solo row status, accepted but not started" })`Queued`,
                      }
                    : {
                        color: tokens.cardMuted,
                        label: gt({ context: "Solo row status" })`Pending`,
                      };
  const usedTokens = cachedSoloTokens(row.target);
  const tokenLabel =
    usedTokens === null ? null : gt`${{ count: formatTokenCount(usedTokens) }} tokens`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[row.title, model, appearance.label, tokenLabel]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={gt`Opens this Solo`}
      disabled={props.onPress === undefined}
      onPressIn={guard?.pressIn}
      onPress={() => {
        if (guard?.consume()) return;
        props.onPress?.();
      }}
      className="min-h-[62px] flex-row items-center gap-3 px-3 py-2.5"
      style={({ pressed }) => ({
        backgroundColor: pressed ? tokens.cardHover : tokens.card,
      })}
    >
      {status === "needs-input" ? (
        // A Solo waiting on the user keeps a warm wash, as desktop's row does.
        <View
          pointerEvents="none"
          className="absolute inset-0"
          style={{ backgroundColor: tokens.needsInput, opacity: 0.09 }}
        />
      ) : null}
      <SoloMoon
        driver={row.subagent?.driver ?? selection?.instanceId}
        state={soloMoonState(status)}
        size={32}
        disc
      />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text numberOfLines={1} className="font-t3-semibold" style={{ fontSize: 15 }}>
          {row.title}
        </Text>
        {model || props.machineLabel ? (
          <View className="flex-row items-center gap-1">
            <Text
              numberOfLines={1}
              className="shrink"
              style={{ fontSize: 13, color: tokens.cardMuted }}
            >
              {[props.machineLabel, model].filter(Boolean).join(" · ")}
            </Text>
            {model ? <SoloSpeedBolt row={row} tint={tokens.cardMuted} /> : null}
          </View>
        ) : null}
      </View>
      <View className="shrink-0 items-end gap-0.5">
        <Text
          numberOfLines={1}
          className="font-t3-medium"
          style={{ fontSize: 13, color: appearance.color }}
        >
          {appearance.label}
        </Text>
        {tokenLabel ? (
          <Text numberOfLines={1} style={{ fontSize: 12, color: tokens.cardMuted }}>
            {tokenLabel}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/**
 * The Solo thread's context use, only when this client already holds its detail: reading it here
 * would otherwise subscribe to every Solo the list shows.
 */
function cachedSoloTokens(target: CaptainTaskRow["target"]): number | null {
  if (target === null) return null;
  const detail = environmentThreads.stateAtom(target.environmentId, target.threadId);
  if (!appAtomRegistry.getNodes().has(detail)) return null;
  const ref: ScopedThreadRef = { environmentId: target.environmentId, threadId: target.threadId };
  const used = duetContextWindow(
    appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(ref)),
  )?.usedTokens;
  return used !== undefined && used > 0 ? used : null;
}

function formatTokenCount(count: number): string {
  if (count < 1_000) return String(count);
  const thousands = Math.round(count / 1_000);
  if (thousands < 1_000) return `${thousands}k`;
  return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** A live Solo's row swipes left to a red Stop, which acts at once as the composer's does. */
function SoloStopSwipeable(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly target: OverviewSubagentStopTarget;
  readonly children: React.ReactNode;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const swipeable = useRef<SwipeableMethods | null>(null);
  const gesture = useRef({ dragged: false, open: false });
  const workflow = props.target.kind === "workflow";
  const canStopWorkflow = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(props.environmentId),
  );
  const canInterrupt = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const stopWorkflow = useAtomCommand(orchestrationEnvironment.stopWorkflow, {
    reportFailure: false,
  });
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const [stopping, setStopping] = useState(false);
  const enabled = (workflow ? canStopWorkflow : canInterrupt) && !stopping;
  const stop = async () => {
    swipeable.current?.close();
    setStopping(true);
    const { target } = props;
    const result = await (
      target.kind === "workflow"
        ? stopWorkflow({ environmentId: props.environmentId, input: target.input })
        : interruptTurn({ environmentId: props.environmentId, input: target.input })
    ).finally(() => setStopping(false));
    if (result._tag === "Failure") {
      Dialog.alert(workflow ? gt`Could not stop workflow` : gt`Could not stop agent`);
    }
  };
  return (
    <ReanimatedSwipeable
      ref={swipeable}
      enabled={enabled}
      friction={2}
      rightThreshold={40}
      overshootRight={false}
      // A clearly sideways swipe, so the sheet's scroll keeps vertical drags.
      failOffsetY={[-12, 12]}
      containerStyle={{ backgroundColor: tokens.card }}
      onSwipeableOpenStartDrag={() => (gesture.current.dragged = true)}
      onSwipeableCloseStartDrag={() => (gesture.current.dragged = true)}
      onSwipeableOpen={() => (gesture.current.open = true)}
      onSwipeableClose={() => (gesture.current.open = false)}
      renderRightActions={() => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Stop ${{ title: props.title }}`}
          onPress={() => void stop()}
          className="items-center justify-center gap-1"
          style={({ pressed }) => ({ width: STOP_ACTION_WIDTH, opacity: pressed ? 0.7 : 1 })}
        >
          <View className="size-[36px] items-center justify-center rounded-full bg-danger">
            <SymbolView name="stop.fill" size={14} tintColorClassName="accent-danger-foreground" />
          </View>
          <Text className="font-t3-medium text-2xs" style={{ color: tokens.cardMuted }}>
            {gt({ context: "verb, stops a running Solo" })`Stop`}
          </Text>
        </Pressable>
      )}
    >
      <SwipeTapGuard
        value={{
          pressIn: () => (gesture.current.dragged = false),
          consume: () => {
            if (gesture.current.dragged) return true;
            if (!gesture.current.open) return false;
            swipeable.current?.close();
            return true;
          },
        }}
      >
        {props.children}
      </SwipeTapGuard>
    </ReanimatedSwipeable>
  );
}
