import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import {
  captainAssignmentAttention,
  captainAssignmentAttentionKey,
  captainAssignmentStateLabel,
  captainInboxItems,
  captainOverviewSources,
  captainResultsAwaitingReview,
  fleetChorusStateLabel,
  partitionCaptainOverview,
  summarizeCaptainOverview,
  withCaptainAssignmentInboxItems,
  type CaptainOverviewWork,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { plural, part, useGT, useLocale, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useUnadjustedBottomInset } from "../../components/ui/useBarInset";
import { useNowMinuteMs } from "../../lib/clock";
import { relativeTime } from "../../lib/time";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { ThreadStatusPill, threadStatusPillLabel } from "../threads/thread-list-v2-items";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";
import { useCaptainCreateDestinations } from "./CaptainCreateSheet";
import { captainOverviewRows, type CaptainOverviewRow } from "./captainOverview";
import { CaptainOverviewRecap } from "./CaptainOverviewRecap";
import {
  CaptainOverviewTaskRow,
  CaptainOverviewWorkRow,
  overviewTaskKey,
  useCaptainOverviewTasks,
  type OverviewTask,
  type OverviewWorkTask,
} from "./CaptainOverviewTasks";
import { CaptainEnvironmentNotices } from "./captainSheetSupport";
import { DuetCreature } from "./DuetCreature";
import { DuetNeedsYouSection, LaterNeedsYou } from "./DuetNeedsYouSection";
import { duetNeedsYouQueue, type DuetNeedsYouEntry } from "./duetNavigation";
import { useSoloInbox } from "./useCaptainsDirectory";
import { duetCreatureState, duetRowTrail } from "./duetHomeRow";
import {
  useCaptainAssignments,
  useCaptainsDirectory,
  useFleetChorus,
} from "./useCaptainsDirectory";

type OverviewEntry = (
  | { readonly kind: "heading"; readonly title: string; readonly empty?: string | undefined }
  | { readonly kind: "idle" | "recap"; readonly row: CaptainOverviewRow }
  | {
      readonly kind: "group";
      readonly row: CaptainOverviewRow;
      readonly work: CaptainOverviewWork;
      readonly lane: "in-flight" | "waiting";
    }
  | { readonly kind: "needs-you" }
  | { readonly kind: "task"; readonly task: OverviewTask }
  | { readonly kind: "work"; readonly work: OverviewWorkTask }
) & { readonly key: string };

/** One Duet's heading over its open work: its name opens the conversation. */
function DuetWorkHeading(props: {
  readonly row: CaptainOverviewRow;
  readonly connected: boolean;
  readonly work: CaptainOverviewWork;
  readonly lane: "in-flight" | "waiting";
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { row, work, lane, connected } = props;
  const waiting = lane === "waiting";
  const count = waiting
    ? work.waiting.length > 0
      ? gt`${plural({ count: work.waiting.length }, { one: part`${{ count: work.waiting.length }} waiting to start`, other: part`${{ count: work.waiting.length }} waiting to start` })}`
      : null
    : work.running.length > 0
      ? gt`${{ count: work.running.length }} running`
      : null;
  const background = work.background.filter((line): line is string => line !== null);
  const activity =
    !connected && row.fleetState === undefined
      ? gt`Offline`
      : waiting
        ? work.conversationQueued
          ? captainAssignmentStateLabel("source_queued", m)
          : null
        : work.conversationWorking
          ? gt`Working in conversation`
          : background.length > 0
            ? gt`In the background: ${{ work: background.join(", ") }}`
            : work.background.length > 0
              ? gt`Background work running`
              : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[row.captain.name, count, activity].filter(Boolean).join(", ")}
      onPress={props.onOpen}
      className="mt-2 min-h-[44px] flex-row items-center gap-2.5 rounded-xl px-2 py-1.5 active:bg-subtle"
    >
      <DuetCreature
        captain={row.captain}
        size={26}
        state={duetCreatureState({
          offline: !connected,
          kind:
            row.activity.attention > 0 ? "input" : !waiting && work.working ? "working" : "quiet",
          latestRun: row.activity.primary?.latestRun,
        })}
      />
      <View className="min-w-0 flex-1">
        <View className="flex-row flex-wrap items-baseline gap-x-2">
          <Text className="font-t3-bold text-base text-foreground">{row.captain.name}</Text>
          {count === null ? null : (
            <Text
              className={
                waiting ? "text-xs text-foreground-muted" : "text-xs text-foreground-secondary"
              }
            >
              {count}
            </Text>
          )}
        </View>
        {activity === null ? null : (
          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
            {activity}
          </Text>
        )}
      </View>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}

/** A Duet with nothing under way: a compact row in the low-priority roster. */
function IdleDuetRow(props: {
  readonly row: CaptainOverviewRow;
  readonly connected: boolean;
  readonly showEnvironment: boolean;
  readonly remoteAttention: number;
  readonly nowMs: number;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { row, nowMs } = props;
  const { captain, activity, fleetState, environment } = row;
  const offline = fleetState === undefined && !props.connected;
  const trail = duetRowTrail({
    captain,
    activity: { ...activity, attention: activity.attention + props.remoteAttention },
  });
  const reachability = fleetState === undefined ? null : fleetChorusStateLabel(fleetState, m);
  const showsActivity =
    fleetState === undefined || (fleetState === "ready" && activity.primary !== undefined);
  const status = offline
    ? gt`Offline`
    : !showsActivity
      ? reachability
      : trail.kind === "working"
        ? gt({ context: "Duet state" })`Working`
        : trail.kind === "quiet"
          ? relativeTime(trail.at, nowMs, m)
          : m(threadStatusPillLabel(trail.kind));
  const detail = [captain.role, props.showEnvironment ? environment.label : ""]
    .filter(Boolean)
    .join(" · ");
  const disabled = fleetState !== undefined && fleetState !== "ready";
  const creatureState = duetCreatureState({
    offline: offline || disabled,
    kind: trail.kind,
    latestRun: activity.primary?.latestRun,
  });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      accessibilityLabel={[
        captain.name,
        status,
        reachability === status ? null : reachability,
        detail,
      ]
        .filter(Boolean)
        .join(", ")}
      disabled={disabled}
      onPress={props.onOpen}
      className="min-h-[44px] flex-row items-center gap-2.5 rounded-xl px-2 py-1 active:bg-subtle"
    >
      <DuetCreature captain={captain} size={22} state={creatureState} />
      <View className="min-w-0 flex-1">
        <View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
          <Text className="min-w-0 flex-1 font-t3-medium text-sm text-foreground" numberOfLines={1}>
            {captain.name}
          </Text>
          {showsActivity ? (
            offline || trail.kind === "quiet" || trail.kind === "working" ? (
              <Text className="text-xs text-foreground-muted">{status}</Text>
            ) : (
              <ThreadStatusPill kind={trail.kind} />
            )
          ) : null}
        </View>
        {fleetState !== undefined && reachability !== null && reachability !== status ? (
          <Text className="text-xs text-warning-foreground" numberOfLines={2}>
            {reachability}
          </Text>
        ) : null}
      </View>
      {disabled ? null : (
        <SymbolView name="chevron.right" size={13} tintColorClassName="accent-icon-muted" />
      )}
    </Pressable>
  );
}

export function CaptainsOverviewScreen() {
  const gt = useGT();
  const locale = useLocale();
  const navigation = useNavigation();
  const visible = useIsFocused();
  const {
    environments,
    shells: directoryShells,
    showsEnvironment,
  } = useCaptainsDirectory({ visible });
  const fleet = useFleetChorus();
  const { connected, shells, assignments } = captainOverviewSources(
    useAtomValue(connectedEnvironmentIdsAtom),
    directoryShells,
    useCaptainAssignments(),
  );
  const remoteAttention = captainAssignmentAttention(assignments);
  const canCreate = useCaptainCreateDestinations().length > 0;
  const openLinked = useOpenLinkedThreadRead();
  const nowMs = useNowMinuteMs();
  const bottomInset = useUnadjustedBottomInset();
  const roster = captainOverviewRows(environments, shells, fleet);
  const active = roster.filter(
    (row) => row.hasCaptainRecord && (row.fleetState === undefined || row.fleetState === "ready"),
  );
  const solos = useSoloInbox(visible ? assignments : null);
  const requests = [
    ...withCaptainAssignmentInboxItems(captainInboxItems(environments, shells), assignments),
    ...solos,
  ];
  const needsYou = duetNeedsYouQueue(
    requests,
    captainResultsAwaitingReview(assignments),
    Infinity,
  ).entries;
  const partial = assignments?.partial ?? new Map();
  const duetName = (entry: DuetNeedsYouEntry) =>
    environments
      .find(({ environmentId }) => environmentId === entry.environmentId)
      ?.captains.find(({ id }) => id === entry.captainId)?.name;
  const { works, finished } = useCaptainOverviewTasks(active, assignments, connected, visible);
  const summary = summarizeCaptainOverview([...works.values()]);
  const sections = partitionCaptainOverview(roster, (row) => works.get(row));
  const attentionCount = needsYou.length;
  const showNeedsYou = attentionCount > 0 || partial.size > 0;
  const machineLabel = (environmentId: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === environmentId)?.label;
  const settled = environments.every((environment) => environment.status === "ready");
  const now = new Date(nowMs);
  const hour = now.getHours();
  const greeting = hour < 12 ? gt`Good morning` : hour < 18 ? gt`Good afternoon` : gt`Good evening`;
  const summaryLine = [
    gt`${plural({ count: summary.duetsWorking }, { one: part`${{ count: summary.duetsWorking }} Duet working`, other: part`${{ count: summary.duetsWorking }} Duets working` })}`,
    gt`${plural({ count: summary.tasksRunning }, { one: part`${{ count: summary.tasksRunning }} task running`, other: part`${{ count: summary.tasksRunning }} tasks running` })}`,
    partial.size > 0
      ? gt`${{ count: attentionCount }}+ need you`
      : gt`${plural({ count: attentionCount }, { one: part`${{ count: attentionCount }} needs you`, other: part`${{ count: attentionCount }} need you` })}`,
  ];
  const workEntries = (rows: ReadonlyArray<CaptainOverviewRow>, lane: "in-flight" | "waiting") =>
    rows.flatMap((row): OverviewEntry[] => {
      const work = works.get(row);
      if (work === undefined) return [];
      const key = `${lane}:${captainKey(row.environment.environmentId, row.captain.id)}`;
      const tasks = lane === "waiting" ? work.waiting : [...work.running, ...work.open];
      return [
        { kind: "group", key, row, work, lane },
        ...tasks.map((task) => {
          const entry = { captainRow: row, task };
          return { kind: "work" as const, key: `${key}:${overviewTaskKey(entry)}`, work: entry };
        }),
      ];
    });
  const date = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(now);
  const captainKey = (environmentId: EnvironmentId, captainId: string) =>
    JSON.stringify([environmentId, captainId]);
  const openThread = (environmentId: EnvironmentId, threadId: ThreadId) =>
    navigation.dispatch(StackActions.push("Thread", { environmentId, threadId }));
  const openDuet = (row: CaptainOverviewRow) => {
    if (row.fleetState === undefined) {
      openThread(row.environment.environmentId, row.captain.primaryThreadId);
      return;
    }
    const home = fleet?.status.home;
    if (fleet === null || row.fleetState !== "ready" || home?.threadId == null) return;
    if (fleet.viaEnvironmentId === home.environmentId)
      openThread(home.environmentId, home.threadId);
    else
      openLinked(
        { environmentId: home.environmentId, threadId: home.threadId },
        { viaEnvironmentId: fleet.viaEnvironmentId, label: home.label },
        row.captain.name,
      );
  };

  const entries: OverviewEntry[] = [
    ...(showNeedsYou
      ? [
          {
            kind: "heading" as const,
            key: "needs-you-heading",
            title:
              needsYou.length === 0
                ? gt({ context: "heading for requests waiting on the user" })`Needs you`
                : gt`Needs you · ${{ count: needsYou.length }}`,
          },
          { kind: "needs-you" as const, key: "needs-you" },
        ]
      : []),
    ...(roster.length === 0
      ? [
          {
            kind: "heading" as const,
            key: "duets",
            title: gt`Duets`,
            empty: settled ? gt`No Duets yet.` : undefined,
          },
        ]
      : [
          {
            kind: "heading" as const,
            key: "in-flight",
            title: gt({ context: "heading for delegated work in progress" })`In flight`,
            empty:
              sections.inFlight.length === 0 && settled
                ? gt`No Duet is working right now.`
                : undefined,
          },
          ...workEntries(sections.inFlight, "in-flight"),
          ...(sections.waiting.length === 0
            ? []
            : [
                {
                  kind: "heading" as const,
                  key: "waiting",
                  title: gt`Waiting to start`,
                },
                ...workEntries(sections.waiting, "waiting"),
              ]),
          ...(sections.idle.length === 0
            ? []
            : [
                {
                  kind: "heading" as const,
                  key: "idle",
                  title: gt({ context: "heading for Duets with no work under way" })`Idle`,
                },
                ...sections.idle.map((row) => ({
                  kind: "idle" as const,
                  key: `idle:${captainKey(row.environment.environmentId, row.captain.id)}`,
                  row,
                })),
              ]),
        ]),
    {
      kind: "heading",
      key: "finished",
      title: gt`Recently finished`,
      empty:
        finished.length === 0 && settled ? gt`No delegated tasks finished recently.` : undefined,
    },
    ...finished.map((task) => ({
      kind: "task" as const,
      key: `finished:${overviewTaskKey(task)}`,
      task,
    })),
    {
      kind: "heading",
      key: "recaps",
      title: gt({ context: "heading for Duets' digests" })`Recaps`,
      empty: active.length === 0 && settled ? gt`No recap yet` : undefined,
    },
    ...active.map((row) => ({
      kind: "recap" as const,
      key: `recap:${captainKey(row.environment.environmentId, row.captain.id)}`,
      row,
    })),
  ];

  return (
    <View className="flex-1 bg-screen">
      <AppBar title={gt`Duets overview`} onBack={() => navigation.goBack()} />
      <ScreenContent surface="screen">
        <LegendList
          className="flex-1 bg-screen"
          data={entries}
          keyExtractor={(entry) => entry.key}
          estimatedItemSize={76}
          renderScrollComponent={NativeScrollView}
          keyboardShouldPersistTaps="handled"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{
            width: "100%",
            maxWidth: 720,
            alignSelf: "center",
            paddingHorizontal: 16,
            paddingBottom: bottomInset + 24,
          }}
          ListHeaderComponent={
            <View className="gap-1.5 pt-3 pb-1">
              <Text className="font-t3-medium text-sm text-foreground-muted">{date}</Text>
              <Text
                accessibilityRole="header"
                className="font-t3-bold text-[26px] leading-[32px] text-foreground"
              >
                {greeting}
              </Text>
              <Text
                accessibilityLabel={summaryLine.join(", ")}
                className="text-sm text-foreground-muted"
              >
                {summaryLine.join(" · ")}
              </Text>
              {canCreate ? (
                <Button
                  label={gt`New Duet`}
                  icon="plus"
                  onPress={() => navigation.navigate("CaptainCreate")}
                />
              ) : null}
              <CaptainEnvironmentNotices environments={environments} />
            </View>
          }
          renderItem={({ item }) => {
            switch (item.kind) {
              case "heading":
                return (
                  <View className="mt-5 gap-1 border-t border-border-subtle pt-3 pb-1">
                    <Text
                      accessibilityRole="header"
                      className="font-t3-bold text-xl text-foreground"
                    >
                      {item.title}
                    </Text>
                    {item.empty === undefined ? null : (
                      <Text className="text-sm text-foreground-muted">{item.empty}</Text>
                    )}
                  </View>
                );
              case "group":
                return (
                  <DuetWorkHeading
                    row={item.row}
                    connected={connected.has(item.row.environment.environmentId)}
                    work={item.work}
                    lane={item.lane}
                    onOpen={() => openDuet(item.row)}
                  />
                );
              case "work":
                return (
                  <CaptainOverviewWorkRow
                    work={item.work}
                    machineLabel={machineLabel}
                    nowMs={nowMs}
                    visible={visible}
                  />
                );
              case "idle":
                return (
                  <IdleDuetRow
                    row={item.row}
                    connected={connected.has(item.row.environment.environmentId)}
                    remoteAttention={
                      remoteAttention.get(
                        captainAssignmentAttentionKey(
                          item.row.environment.environmentId,
                          item.row.captain.id,
                        ),
                      ) ?? 0
                    }
                    showEnvironment={showsEnvironment}
                    nowMs={nowMs}
                    onOpen={() => openDuet(item.row)}
                  />
                );
              case "needs-you":
                return (
                  <View>
                    <DuetNeedsYouSection
                      settled={settled}
                      entries={needsYou}
                      partial={partial.size > 0}
                      duetName={duetName}
                    />
                    {[...partial].map(([environmentId, cursor]) => (
                      <LaterNeedsYou
                        key={environmentId}
                        environmentId={environmentId}
                        cursor={cursor}
                        live={assignments}
                        liveRequests={requests}
                        duetName={duetName}
                      />
                    ))}
                  </View>
                );
              case "task":
                return <CaptainOverviewTaskRow task={item.task} nowMs={nowMs} visible={visible} />;
              case "recap":
                return <CaptainOverviewRecap row={item.row} onOpen={() => openDuet(item.row)} />;
            }
          }}
        />
      </ScreenContent>
    </View>
  );
}
