import {
  captainAssignmentAttention,
  captainAssignmentAttentionKey,
  withCaptainAssignmentInboxItems,
  captainInboxItems,
  captainResultsAwaitingReview,
  captainThreadActivity,
  fleetChorusCaptain,
  fleetChorusStateLabel,
  selectOlderCaptainRequest,
  withoutStoredChoruses,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { Captain, EnvironmentId, FleetChorusState } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import type { ScrollVisibility } from "../../lib/scroll-visibility";
import { useScrollRowVisibility } from "../../lib/scroll-visibility";
import { cn } from "../../lib/cn";
import { useHomeRouteVisible } from "../home/home-route-visibility";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { CaptainOrb } from "./CaptainOrb";
import { orderCaptainHomeRows } from "./captainHomeOrder";
import { captainShells, captainShellsByConversation } from "./captainShellIndex";
import { duetInboxGroups } from "./captainInbox";
import { DuetHomeSection, duetWaitingKey, type DuetRowWaiting } from "./DuetHomeSection";
import {
  useCaptainAssignments,
  useCaptainsDirectory,
  useFleetChorus,
} from "./useCaptainsDirectory";
import { threadStatusPillLabel } from "../threads/thread-list-v2-items";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";
import { duetRowTrail } from "./duetHomeRow";
import { useDuetShell } from "./useDuetShell";
import { useDuetNavigation } from "./useDuetNavigation";
import { duetNeedsYouQueue, shortDuetRoster } from "./duetNavigation";
import { useEnvironments } from "../../state/environments";

/** Home shows this many Duets, plus any that wait on the user, before the full list. */
const ROSTER_LIMIT = 5;

type CaptainHomeRow = {
  readonly environment: { readonly environmentId: EnvironmentId; readonly label: string };
  readonly captain: Captain;
  readonly own: ReadonlyArray<EnvironmentThreadShell>;
  readonly activity: ReturnType<typeof captainThreadActivity>;
  readonly fleetState?: FleetChorusState | undefined;
  readonly activityUnknown?: boolean;
};

/** Captains above the thread list: who is working, who waits on you, and the way to each. */
export function CaptainsHomeSection(props: {
  readonly hidden: boolean;
  readonly viewport: ScrollVisibility;
  readonly environmentId: EnvironmentId | null;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selectedThreadKey: string | null;
}) {
  const gt = useGT();
  const message = useMessages();
  const isDuet = useDuetShell();
  const duetNavigation = useDuetNavigation();
  const { presentationById } = useEnvironments();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const visible = useHomeRouteVisible();
  const [sectionTop, setSectionTop] = useState(0);
  const { environments, shells, showsEnvironment } = useCaptainsDirectory({
    visible: visible && !props.hidden,
  });
  const fleet = useFleetChorus();
  const openLinkedThreadRead = useOpenLinkedThreadRead();
  const assignments = useCaptainAssignments();
  if (props.hidden) return null;
  const remoteAttention = captainAssignmentAttention(assignments);
  const byConversation = captainShellsByConversation(shells);
  const storedRows: CaptainHomeRow[] = environments.flatMap((environment) =>
    withoutStoredChoruses(environment.captains)
      .filter(
        () => props.environmentId === null || environment.environmentId === props.environmentId,
      )
      .map((captain) => {
        const own = captainShells(byConversation, environment.environmentId, captain);
        const activity = captainThreadActivity(environment.environmentId, captain, own);
        // Requests on this Duet's work on other machines, which no local shell shows.
        const remote =
          remoteAttention.get(
            captainAssignmentAttentionKey(environment.environmentId, captain.id),
          ) ?? 0;
        return {
          environment,
          captain,
          activityUnknown:
            duetNavigation &&
            presentationById.get(environment.environmentId)?.connection.phase !== "connected",
          own,
          activity: { ...activity, attention: activity.attention + remote },
        };
      }),
  );
  const homeCaptain =
    fleet?.status.home == null
      ? undefined
      : environments
          .flatMap((environment) =>
            environment.captains.map((captain) => ({
              environment,
              captain,
              own: captainShells(byConversation, environment.environmentId, captain),
            })),
          )
          .find(
            ({ environment, captain }) =>
              environment.environmentId === fleet.status.home?.environmentId &&
              captain.primaryThreadId === fleet.status.home.threadId,
          );
  const homeEnvironmentId = fleet?.status.home?.environmentId ?? fleet?.viaEnvironmentId;
  const fleetRow: CaptainHomeRow | null =
    fleet === null || homeEnvironmentId === undefined
      ? null
      : {
          environment: {
            environmentId: homeEnvironmentId,
            label: fleet.status.home?.label ?? "",
          },
          captain: homeCaptain?.captain ?? fleetChorusCaptain(fleet.status),
          own: homeCaptain?.own ?? [],
          activity:
            homeCaptain === undefined ||
            fleet.status.state !== "ready" ||
            fleet.viaEnvironmentId !== homeEnvironmentId
              ? { primary: undefined, children: [], attention: 0, working: false }
              : captainThreadActivity(
                  homeCaptain.environment.environmentId,
                  homeCaptain.captain,
                  captainShells(
                    byConversation,
                    homeCaptain.environment.environmentId,
                    homeCaptain.captain,
                  ),
                ),
          fleetState: fleet.status.state,
        };
  const rows = orderCaptainHomeRows(fleetRow === null ? storedRows : [fleetRow, ...storedRows]);
  const openFleet = () => {
    const home = fleet?.status.home;
    if (fleet === null || home?.threadId == null || fleet.status.state !== "ready") return;
    if (fleet.viaEnvironmentId === home.environmentId) {
      selectDetail({
        name: "Thread",
        params: {
          environmentId: String(home.environmentId),
          threadId: String(home.threadId),
        },
      });
      return;
    }
    openLinkedThreadRead(
      { environmentId: home.environmentId, threadId: home.threadId },
      { viaEnvironmentId: fleet.viaEnvironmentId, label: home.label },
      "Chorus",
    );
  };
  if (rows.length === 0 && environments.length === 0) return null;
  const openOverview = () => navigation.dispatch(StackActions.push("CaptainsOverview"));
  const overview = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("Duets overview")}
      onPress={openOverview}
      className="mx-4 min-h-11 flex-row items-center gap-2 rounded-lg active:bg-subtle"
    >
      <SymbolView name="square.grid.2x2" size={14} tintColorClassName="accent-icon-muted" />
      <Text className="font-t3-medium text-sm text-foreground">{gt("Duets overview")}</Text>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
  if (rows.length === 0 && !duetNavigation) return overview;
  const shellInbox = captainInboxItems(
    environments,
    rows.flatMap(({ own, activityUnknown }) => (activityUnknown ? [] : own)),
  );
  const inbox = withCaptainAssignmentInboxItems(shellInbox, assignments);
  if (isDuet) {
    const queue = duetNavigation
      ? duetNeedsYouQueue(inbox, captainResultsAwaitingReview(assignments), Infinity)
      : null;
    const byDuet = new Map<string, DuetRowWaiting>();
    for (const entry of queue?.entries ?? []) {
      const key = duetWaitingKey(entry.environmentId, entry.captainId);
      const current = byDuet.get(key);
      byDuet.set(key, {
        oldest:
          entry.kind === "review"
            ? current?.oldest
            : selectOlderCaptainRequest(current?.oldest, entry),
        count: (current?.count ?? 0) + 1,
        requests: (current?.requests ?? 0) + Number(entry.kind !== "review"),
      });
    }
    const chorusKey =
      fleetRow?.fleetState === "ready" && fleetRow.captain.archivedAt === null
        ? duetWaitingKey(fleetRow.environment.environmentId, fleetRow.captain.id)
        : undefined;
    const roster = duetNavigation
      ? shortDuetRoster(rows, ROSTER_LIMIT, props.selectedThreadKey, ({ environment, captain }) =>
          byDuet.has(duetWaitingKey(environment.environmentId, captain.id)),
        )
      : null;
    return (
      <>
        {queue === null ? overview : null}
        <DuetHomeSection
          viewport={props.viewport}
          visible={visible}
          rows={roster?.rows ?? rows}
          {...(queue === null
            ? {}
            : {
                navigation: {
                  byDuet,
                  total: (queue?.entries ?? []).reduce(
                    (count, entry) =>
                      count +
                      Number(
                        entry.kind === "review" ||
                          duetWaitingKey(entry.environmentId, entry.captainId) !== chorusKey,
                      ),
                    0,
                  ),
                  partial: (assignments?.partial.size ?? 0) > 0,
                },
              })}
          hasCachedDuets={environments.some(
            ({ environmentId, snapshot, captains }) =>
              (props.environmentId === null || props.environmentId === environmentId) &&
              snapshot === null &&
              captains.some(({ kind }) => kind !== "chorus"),
          )}
          waiting={duetInboxGroups(inbox).reduce((count, group) => count + group.items.length, 0)}
          showsEnvironment={showsEnvironment}
          projects={props.projects}
          selectedThreadKey={props.selectedThreadKey}
          onOpenFleet={openFleet}
        />
        {roster === null ? null : (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                roster.hidden > 0
                  ? gt("All Duets, {count} more", { count: roster.hidden })
                  : gt("All Duets")
              }
              onPress={openOverview}
              className="mx-4 min-h-11 flex-row items-center gap-2 rounded-lg active:bg-subtle"
            >
              <SymbolView name="square.grid.2x2" size={14} tintColorClassName="accent-icon-muted" />
              <Text className="font-t3-medium text-sm text-foreground">
                {roster.hidden > 0
                  ? gt("All Duets · {count} more", { count: roster.hidden })
                  : gt("All Duets")}
              </Text>
              <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
            </Pressable>
          </>
        )}
      </>
    );
  }
  const waiting = inbox.length;
  return (
    <View
      className="gap-1 px-2 pb-3 pt-2"
      onLayout={(event) => setSectionTop(event.nativeEvent.layout.y)}
    >
      <View className="flex-row items-center gap-2 px-2 pb-1">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Duets overview")}
          onPress={openOverview}
          className="min-h-11 min-w-0 flex-1 flex-row items-center gap-1.5"
        >
          <Text className="font-t3-medium text-xs text-foreground-muted">{gt("Duets")}</Text>
          <SymbolView name="chevron.right" size={10} tintColorClassName="accent-icon-muted" />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            waiting > 0 ? gt("Inbox, {count} waiting", { count: waiting }) : gt("Inbox")
          }
          hitSlop={6}
          onPress={() => navigation.navigate("CaptainsInbox")}
          className={cn(
            "flex-row items-center gap-1 rounded-full px-2.5 py-1",
            waiting > 0 ? "bg-warning/20" : "bg-subtle",
          )}
        >
          <SymbolView
            name="bell.badge"
            size={12}
            tintColorClassName={waiting > 0 ? "accent-warning-foreground" : "accent-icon-muted"}
          />
          <Text
            className={cn(
              "font-t3-medium text-xs",
              waiting > 0 ? "text-warning-foreground" : "text-foreground-muted",
            )}
          >
            {waiting > 0 ? String(waiting) : gt("Inbox")}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Duet tasks")}
          hitSlop={6}
          onPress={() => navigation.navigate("CaptainTasks", {})}
          className="flex-row items-center gap-1 rounded-full bg-subtle px-2.5 py-1"
        >
          <SymbolView name="list.number" size={12} tintColorClassName="accent-icon-muted" />
          <Text className="font-t3-medium text-xs text-foreground-muted">
            {gt("Tasks", { $context: "noun, a Duet's delegated tasks" })}
          </Text>
        </Pressable>
      </View>
      {rows.map(({ environment, captain, activity, fleetState }) => {
        const trail = duetRowTrail({ captain, activity });
        const state =
          trail.kind === "done" || trail.kind === "failed"
            ? message(threadStatusPillLabel(trail.kind))
            : fleetState !== undefined
              ? fleetChorusStateLabel(fleetState, message)
              : captain.archivedAt !== null
                ? gt("Archived")
                : activity.attention > 0
                  ? gt(
                      "{count, plural, one {{count} request waits on you} other {{count} requests wait on you}}",
                      { count: activity.attention },
                    )
                  : activity.children.length > 0
                    ? gt(
                        "{count, plural, one {Solos on {count} task} other {Solos on {count} tasks}}",
                        {
                          count: activity.children.length,
                        },
                      )
                    : activity.working
                      ? gt("Working", { $context: "Duet state" })
                      : captain.role.trim() || null;
        const detail =
          showsEnvironment && fleetState === undefined
            ? [state, environment.label].filter((part) => part !== null).join(" · ")
            : state;
        const disabled = fleetState !== undefined && fleetState !== "ready";
        return (
          <StandardCaptainRow
            key={`${environment.environmentId}:${captain.id}`}
            viewport={props.viewport}
            sectionTop={sectionTop}
            visible={visible}
            captain={captain}
            completedRunId={
              activity.primary?.latestRun?.status === "completed"
                ? activity.primary.latestRun.runId
                : undefined
            }
            working={activity.working}
            attention={activity.attention}
            detail={detail}
            fleet={fleetState !== undefined}
            disabled={disabled}
            onPress={() => {
              if (fleetState !== undefined) {
                openFleet();
                return;
              }
              selectDetail({
                name: "Thread",
                params: {
                  environmentId: String(environment.environmentId),
                  threadId: String(captain.primaryThreadId),
                },
              });
            }}
          />
        );
      })}
    </View>
  );
}

function StandardCaptainRow(props: {
  readonly viewport: ScrollVisibility;
  readonly sectionTop: number;
  readonly visible: boolean;
  readonly captain: Captain;
  readonly completedRunId: string | undefined;
  readonly working: boolean;
  readonly attention: number;
  readonly detail: string | null;
  readonly fleet: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const { captain, detail, working, attention, disabled } = props;
  const visibility = useScrollRowVisibility(props.viewport, props.sectionTop, props.visible);
  const [glance, setGlance] = useState(0);
  const canGlance =
    visibility.visible && !disabled && !working && attention === 0 && captain.archivedAt === null;
  if (!canGlance && glance !== 0) setGlance(0);
  const glanceOnce = () => {
    if (canGlance) setGlance((previous) => previous + 1);
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      accessibilityLabel={[captain.name, detail].filter(Boolean).join(", ")}
      onLayout={visibility.onLayout}
      onPress={props.onPress}
      onPressIn={glanceOnce}
      onHoverIn={glanceOnce}
      onFocus={glanceOnce}
      className={cn(
        "flex-row items-center gap-3 rounded-xl px-2 py-2 active:bg-subtle",
        props.fleet && "border-l-2 border-warning-border pl-1.5",
      )}
    >
      <CaptainOrb
        captain={captain}
        working={working}
        attention={attention}
        motion={{
          visible: visibility.visible && !disabled && captain.archivedAt === null,
          glance,
          completedRunId: props.completedRunId,
        }}
      />
      <View className="min-w-0 flex-1">
        <Text className="font-t3-medium text-base text-foreground" numberOfLines={1}>
          {captain.name}
        </Text>
        {detail ? (
          <Text
            className={cn(
              "text-xs",
              attention > 0 ? "text-warning-foreground" : "text-foreground-muted",
            )}
            numberOfLines={1}
          >
            {detail}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
