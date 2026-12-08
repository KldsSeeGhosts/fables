import { soloStatusNamedBySection, type SoloSection } from "@t3tools/client-runtime/soloRowMeta";
import { CaptainId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { WorkingStatusShine } from "../../components/WorkingStatusShine";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useNowMinuteMs } from "../../lib/clock";
import {
  createScrollVisibility,
  useScrollRowVisibility,
  useScrollSectionOffset,
  type ScrollVisibility,
} from "../../lib/scroll-visibility";
import { CAPTAIN_TASK_STATUS_LABELS } from "./captainLabels";
import {
  captainAssignmentState,
  captainAssignmentStateLabel,
  captainAssignmentTaskStatus,
} from "@t3tools/client-runtime/state/captains";
import {
  duetFinishedExpansionKey,
  foldCaptainFinishedTasks,
  pageCaptainWorkingTasks,
  toggleExpandedDuetKey,
  type CaptainTaskStatus,
  captainTaskGroups,
  type CaptainTaskRange,
  type CaptainTaskRow,
} from "@t3tools/client-runtime/state/captain-tasks";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { relativeTime } from "../../lib/time";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SymbolView } from "../../components/ui/AppSymbol";
import {
  captainTasksEmptyState,
  captainTaskLatestFinishMs,
  captainTaskSections,
} from "./captainTaskList";
import { CaptainAssignmentDetails } from "./CaptainAssignmentDetails";
import { CaptainOrb } from "./CaptainOrb";
import { CaptainScratchLineageSection } from "./CaptainScratchLineageSection";
import { DuetCreature } from "./DuetCreature";
import type { DuetTokens } from "./duetTokens";
import { useDuetTokens } from "./useDuetTokens";
import { soloRowModelName, SoloRowTime, SoloSpeedBolt } from "./SoloRowMeta";
import { SoloMoon } from "./SoloMoon";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import { useEnvironmentServerConfig } from "../../state/entities";
import {
  CaptainEnvironmentNotices,
  useCaptainDelegations,
  useCaptainFamilies,
  useOpenThreadFromSheet,
} from "./captainSheetSupport";
import { useCaptainAssignments, useCaptainsDirectory } from "./useCaptainsDirectory";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";
import { useOpenDuetSolo } from "../threads/useOpenDuetSolo";
import { useAssignmentThreadTargets } from "./useAssignmentThreadTargets";
import { useCaptainScratchLineage } from "./useCaptainScratchLineage";
import { duetShellEnabled } from "./duetShell";
import { useCaptainArchivedShells } from "./useDuetSolos";

export type CaptainTasksParams = {
  readonly environmentId?: string;
  readonly captainId?: string;
  /** The conversation the sheet opened from, whose linked Scratch work it lists. */
  readonly conversationThreadId?: string;
  readonly initialRange?: CaptainTaskRange;
  readonly assignmentCardKey?: string;
};

const RANGES = [
  { value: "today", label: msg({ context: "tab, tasks from the last day" })`Today` },
  { value: "all", label: msg({ context: "tab, every delegated task" })`All` },
] as const satisfies ReadonlyArray<{
  readonly value: CaptainTaskRange;
  readonly label: string | Msg;
}>;

type TaskRowProps = {
  readonly row: CaptainTaskRow;
  readonly environmentId: EnvironmentId;
  readonly visible: boolean;
  readonly onOpen: () => void;
};

function useRowStatusLabel(row: CaptainTaskRow) {
  const m = useMessages();
  const assignmentState =
    row.assignment === undefined ? null : captainAssignmentState(row.assignment);
  return assignmentState !== null && captainAssignmentTaskStatus(assignmentState) === row.status
    ? captainAssignmentStateLabel(assignmentState, m)
    : m(CAPTAIN_TASK_STATUS_LABELS[row.status]);
}

function TaskRow(props: TaskRowProps) {
  const tokens = useDuetTokens();
  const status = useRowStatusLabel(props.row);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.row.title}, ${status}`}
      onPress={props.onOpen}
      className="flex-row items-start gap-3 rounded-xl px-3 py-2.5 active:bg-subtle"
    >
      <View className="pt-0.5">
        <TaskMoon row={props.row} environmentId={props.environmentId} active={props.visible} />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <Text className="min-w-0 flex-1 font-t3-medium text-sm text-foreground" numberOfLines={1}>
            {props.row.title}
          </Text>
          <Text className="text-xs text-foreground-muted">
            <SoloRowTime row={props.row} />
          </Text>
        </View>
        <View className="flex-row items-center gap-1">
          <Text className="min-w-0 shrink text-xs text-foreground-muted" numberOfLines={1}>
            {props.row.detail ? `${status} · ${props.row.detail}` : status}
          </Text>
          <SoloSpeedBolt row={props.row} tint={tokens.meta} />
        </View>
      </View>
    </Pressable>
  );
}

function TaskRowViewport(props: {
  viewport: ScrollVisibility;
  offset: number;
  visible: boolean;
  children: (visible: boolean) => React.ReactNode;
}) {
  const row = useScrollRowVisibility(props.viewport, props.offset, props.visible, 192);
  return (
    <View onLayout={row.onLayout} style={row.nearby ? undefined : { height: row.height ?? 64 }}>
      {row.nearby ? props.children(row.visible) : null}
    </View>
  );
}

function TaskMoon(props: { row: CaptainTaskRow; environmentId: EnvironmentId; active: boolean }) {
  const instance = props.row.thread?.providerInstanceId;
  const provider = useEnvironmentServerConfig(props.environmentId)?.providers.find(
    (candidate) => candidate.instanceId === instance,
  );
  return (
    <SoloMoon
      driver={props.row.subagent?.driver ?? provider?.driver ?? instance}
      size={28}
      disc
      active={props.active}
      state={soloMoonState(props.row.status)}
    />
  );
}

function statusColor(status: CaptainTaskStatus, tokens: DuetTokens) {
  switch (status) {
    case "needs-input":
      return tokens.needsInputText;
    case "working":
      return tokens.workingText;
    case "ready":
      return tokens.readyText;
    case "failed":
      return tokens.failedText;
    default:
      return tokens.meta;
  }
}

function DuetTaskRow(
  props: TaskRowProps & { readonly first: boolean; readonly section: SoloSection },
) {
  const tokens = useDuetTokens();
  const m = useMessages();
  const status = useRowStatusLabel(props.row);
  // A plain status its section heading already says gives way to the model; a specific
  // assignment state, such as one in review, stays.
  const shownStatus =
    soloStatusNamedBySection(props.row.status, props.section) &&
    status === m(CAPTAIN_TASK_STATUS_LABELS[props.row.status])
      ? (soloRowModelName(props.row) ?? status)
      : status;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.row.title}, ${status}`}
      onPress={props.onOpen}
      className="min-h-16 flex-row items-start gap-3 py-[11px] pl-4 pr-2.5"
      style={({ pressed }) => ({ backgroundColor: pressed ? tokens.row : undefined })}
    >
      {props.first ? null : (
        <View
          className="absolute right-0 top-0 h-px"
          style={{ left: 44, backgroundColor: tokens.hairline }}
        />
      )}
      <View className="pt-0.5">
        <TaskMoon row={props.row} environmentId={props.environmentId} active={props.visible} />
      </View>
      <View className="min-w-0 flex-1">
        <View className="flex-row items-baseline gap-2">
          <Text
            className="min-w-0 flex-1 font-t3-medium"
            style={{ fontSize: 15, lineHeight: 20, color: tokens.foreground }}
            numberOfLines={1}
          >
            {props.row.title}
          </Text>
          <Text style={{ fontSize: 12, color: tokens.meta }}>
            <SoloRowTime row={props.row} />
          </Text>
        </View>
        {props.row.status === "working" ? (
          <View className="flex-row items-center">
            <WorkingStatusShine
              visible={props.visible}
              style={{ fontSize: 13, lineHeight: 18, color: tokens.workingText }}
              numberOfLines={1}
            >
              {shownStatus}
            </WorkingStatusShine>
            <SoloSpeedBolt row={props.row} tint={tokens.workingText} className="ms-1" />
            {props.row.detail ? (
              <Text
                className="min-w-0 flex-1"
                style={{ fontSize: 13, lineHeight: 18, color: tokens.meta }}
                numberOfLines={1}
              >
                {` · ${props.row.detail}`}
              </Text>
            ) : null}
          </View>
        ) : (
          <View className="flex-row items-center">
            <Text
              style={{ fontSize: 13, lineHeight: 18, color: statusColor(props.row.status, tokens) }}
            >
              {shownStatus}
            </Text>
            <SoloSpeedBolt row={props.row} tint={tokens.meta} className="ms-1" />
            {props.row.detail ? (
              <Text
                className="min-w-0 flex-1"
                style={{ fontSize: 13, lineHeight: 18, color: tokens.meta }}
                numberOfLines={1}
              >
                {` · ${props.row.detail}`}
              </Text>
            ) : null}
          </View>
        )}
      </View>
      <View className="self-center">
        <SymbolView name="chevron.right" size={14} tintColor={tokens.icon} />
      </View>
    </Pressable>
  );
}

function DuetSectionHeading(props: { readonly children: string }) {
  const tokens = useDuetTokens();
  return (
    <Text className="px-4 pb-1 pt-3.5 font-t3-medium" style={{ fontSize: 13, color: tokens.muted }}>
      {props.children}
    </Text>
  );
}

/** Delegated tasks, grouped by Captain, or one Captain's when opened from its conversation. */
export function CaptainTasksSheet(props: StaticScreenProps<CaptainTasksParams>) {
  const { environmentId, captainId, assignmentCardKey } = props.route.params ?? {};
  if (environmentId !== undefined && captainId !== undefined && assignmentCardKey !== undefined) {
    return (
      <CaptainResultSheet
        environmentId={environmentId}
        captainId={captainId}
        cardKey={assignmentCardKey}
      />
    );
  }
  return <CaptainTasksList {...props} />;
}

function CaptainResultSheet({
  environmentId,
  captainId,
  cardKey,
}: {
  environmentId: string;
  captainId: string;
  cardKey: string;
}) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const assignments = useCaptainAssignments();
  const assignment = assignments?.byEnvironment
    .get(EnvironmentId.make(environmentId))
    ?.get(CaptainId.make(captainId))
    ?.find((card) => card.cardKey === cardKey);
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={assignment?.title ?? gt`Result to review`}
        onClose={() => navigation.goBack()}
      />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="pt-2"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {assignment?.threadId != null && assignment.runId !== null ? (
            <CaptainAssignmentDetails assignment={assignment} inset={16} initiallyOpen />
          ) : (
            <Text className="px-4 text-sm text-foreground-muted">
              {gt`This result is unavailable.`}
            </Text>
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

function CaptainTasksList({ route }: StaticScreenProps<CaptainTasksParams>) {
  const navigation = useNavigation();
  const visible = useIsFocused();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const isDuet = duetShellEnabled;
  const m = useMessages();
  const nowMs = useNowMinuteMs();
  const [range, setRange] = useState<CaptainTaskRange>(route.params?.initialRange ?? "today");
  const [viewport] = useState(createScrollVisibility);
  const directory = useCaptainsDirectory();
  const environments = directory.environments.filter(
    ({ environmentId }) =>
      route.params?.environmentId === undefined || environmentId === route.params.environmentId,
  );
  const listed = environments.map(({ environmentId, captains }) => ({
    environmentId,
    captains: captains.filter(
      (captain) => route.params?.captainId === undefined || captain.id === route.params.captainId,
    ),
  }));
  const families = useCaptainFamilies(listed);
  const assignments = useCaptainAssignments();
  const single = route.params?.captainId !== undefined;
  const scratchEnvironmentId =
    single && route.params?.environmentId !== undefined
      ? EnvironmentId.make(route.params.environmentId)
      : null;
  const scratchThreadId =
    scratchEnvironmentId !== null && route.params?.conversationThreadId !== undefined
      ? ThreadId.make(route.params.conversationThreadId)
      : null;
  const subagents = useCaptainDelegations(scratchEnvironmentId, scratchThreadId);
  const archivedShells = useCaptainArchivedShells(range === "all" ? scratchEnvironmentId : null);
  const groups = captainTaskGroups({
    environments: listed,
    assignments,
    shells: [...archivedShells, ...directory.shells],
    range,
    nowMs,
    captainId: route.params?.captainId,
    includeFailures: isDuet,
    includeArchived: range === "all",
    lineage:
      scratchEnvironmentId !== null && scratchThreadId !== null
        ? { environmentId: scratchEnvironmentId, threadId: scratchThreadId, subagents }
        : undefined,
  });
  const fallbackTitle = gt`Duet tasks`;
  const title = single
    ? (listed.flatMap(({ captains }) => captains)[0]?.name ?? fallbackTitle)
    : fallbackTitle;
  const openThread = useOpenThreadFromSheet();
  const openDuetSolo = useOpenDuetSolo();
  const openTask = (row: CaptainTaskRow) => {
    if (row.target !== null && !openDuetSolo(row.target, row.title)) {
      openThread(row.target.environmentId, row.target.threadId);
    }
  };
  const scratchRows = useCaptainScratchLineage(scratchEnvironmentId, scratchThreadId);
  const emptyState = captainTasksEmptyState({
    loading: families === "pending" || environments.some(({ status }) => status === "loading"),
    environments,
    range,
    scratchRows: scratchRows.length,
  });
  const emptyText =
    emptyState === "loading"
      ? gt`Loading tasks…`
      : emptyState === "today"
        ? gt`Nothing delegated today.`
        : emptyState === "all"
          ? gt`No delegated tasks yet.`
          : null;
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={title}
        subtitle={isDuet && single ? gt`Solo tasks` : undefined}
        onClose={() => navigation.goBack()}
      />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          onScroll={({ nativeEvent }) =>
            viewport.update(nativeEvent.contentOffset.y, nativeEvent.layoutMeasurement.height)
          }
          scrollEventThrottle={16}
          onLayout={(event) => viewport.layout(event.nativeEvent.layout.height, 0)}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="px-2 pt-2"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          <View className="px-2 pb-2">
            <SegmentedControl
              options={RANGES.map((option) => ({ ...option, label: m(option.label) }))}
              selected={range}
              onSelect={setRange}
              role="tab"
              size="compact"
            />
          </View>
          <CaptainEnvironmentNotices environments={environments} />
          {families === "failed" ? (
            <Text className="px-3 pb-2 text-xs text-danger-foreground">
              {gt`Some finished tasks could not load.`}
            </Text>
          ) : null}
          {scratchEnvironmentId !== null && scratchThreadId !== null ? (
            <CaptainScratchLineageSection
              environmentId={scratchEnvironmentId}
              conversationThreadId={scratchThreadId}
              rows={scratchRows}
              isDuet={isDuet}
            />
          ) : null}
          {groups.length === 0 ? (
            emptyText === null ? null : (
              <Text className="px-5 py-8 text-center text-sm text-foreground-muted">
                {emptyText}
              </Text>
            )
          ) : (
            groups.map((group) => (
              <CaptainTaskGroup
                key={`${group.environmentId}:${group.captain.id}`}
                group={group}
                range={range}
                nowMs={nowMs}
                single={single}
                isDuet={isDuet}
                visible={visible}
                viewport={viewport}
                environmentLabel={
                  directory.showsEnvironment
                    ? environments.find(
                        ({ environmentId }) => environmentId === group.environmentId,
                      )?.label
                    : undefined
                }
                onOpen={openTask}
              />
            ))
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

type TaskGroupProps = {
  readonly group: ReturnType<typeof captainTaskGroups>[number];
  readonly range: CaptainTaskRange;
  readonly nowMs: number;
  readonly single: boolean;
  readonly isDuet: boolean;
  readonly visible: boolean;
  readonly viewport: ScrollVisibility;
  readonly environmentLabel: string | undefined;
  readonly onOpen: (row: CaptainTaskRow) => void;
};

function CaptainTaskGroup(props: TaskGroupProps) {
  const { captain, rows, environmentId } = props.group;
  const openLinkedRead = useOpenLinkedThreadRead();
  const openDuetSolo = useOpenDuetSolo();
  const assignmentTarget = useAssignmentThreadTargets(
    environmentId,
    rows.map((row) => row.target),
  );
  // Remote assignments open like peer-linked Solos, through the Duet host's link when needed.
  const openRow = (row: CaptainTaskRow) => {
    const target = assignmentTarget(row.target);
    if (target?.linked === undefined) {
      props.onOpen(row);
      return;
    }
    if (openDuetSolo(target, row.title)) return;
    openLinkedRead(target, target.linked, row.title, {
      replace: true,
      source: { environmentId: String(environmentId), threadId: String(captain.primaryThreadId) },
    });
  };
  const layout = useScrollSectionOffset();
  const tokens = useDuetTokens();
  const finished = useDuetFinishedExpanded(
    duetFinishedExpansionKey(props.group.environmentId, captain.id),
  );
  const name = props.environmentLabel
    ? `${captain.name} · ${props.environmentLabel}`
    : captain.name;
  return (
    <View className={props.isDuet ? "-mx-2 pb-3" : "pb-3"} onLayout={layout.onLayout}>
      {props.single ? null : props.isDuet ? (
        <View className="flex-row items-center gap-2 px-4 pb-1 pt-3">
          <DuetCreature captain={captain} size={18} />
          <Text
            className="min-w-0 flex-1 font-t3-medium"
            style={{ fontSize: 13, color: tokens.foreground }}
          >
            {name}
          </Text>
        </View>
      ) : (
        <View className="flex-row items-center gap-2 px-3 pb-1 pt-2">
          <CaptainOrb captain={captain} size={20} />
          <Text className="min-w-0 flex-1 font-t3-medium text-xs text-foreground-muted">
            {name}
          </Text>
        </View>
      )}
      {props.isDuet
        ? captainTaskSections(rows).map((section) => (
            <DuetTaskSection
              key={section.kind}
              environmentId={environmentId}
              section={section}
              // All is the full history, so only Today folds finished Solos.
              finishedExpanded={props.range === "all" || finished.expanded}
              onToggleFinished={props.range === "all" ? undefined : finished.toggle}
              nowMs={props.nowMs}
              offset={layout.offset}
              visible={props.visible}
              viewport={props.viewport}
              onOpen={openRow}
            />
          ))
        : rows.map((row) => (
            <TaskRowViewport
              key={row.key}
              viewport={props.viewport}
              offset={layout.offset}
              visible={props.visible}
            >
              {(visible) => (
                <>
                  <TaskRow
                    environmentId={environmentId}
                    row={row}
                    visible={visible}
                    onOpen={() => openRow(row)}
                  />
                  {row.assignment ? (
                    <CaptainAssignmentDetails assignment={row.assignment} inset={42} />
                  ) : null}
                </>
              )}
            </TaskRowViewport>
          ))}
    </View>
  );
}

/** Whether a Duet's Today list shows every finished Solo, remembered per Duet. */
function useDuetFinishedExpanded(key: string) {
  const expanded = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.expandedDuetFinished ?? []).includes(key)
      : undefined,
  );
  const save = useAtomCommand(saveMobilePreferences);
  // Transforms read optimistic state so same-frame presses toggle twice.
  const toggle = () => {
    if (expanded === undefined) return;
    void save({
      transform: (current) => ({
        expandedDuetFinished: toggleExpandedDuetKey(current.expandedDuetFinished, key),
      }),
    });
  };
  return { expanded: expanded ?? false, toggle } as const;
}

function DuetTaskSection(props: {
  readonly environmentId: EnvironmentId;
  readonly section: ReturnType<typeof captainTaskSections>[number];
  readonly finishedExpanded: boolean;
  readonly onToggleFinished: (() => void) | undefined;
  readonly nowMs: number;
  readonly offset: number;
  readonly visible: boolean;
  readonly viewport: ScrollVisibility;
  readonly onOpen: (row: CaptainTaskRow) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const tokens = useDuetTokens();
  const layout = useScrollSectionOffset(props.offset);
  const [extra, setExtra] = useState(0);
  const { section } = props;
  const { visible: rows, hiddenCount: hiddenRunning } =
    section.kind === "running"
      ? pageCaptainWorkingTasks(section.rows, (row) => row.status, extra)
      : {
          visible: foldCaptainFinishedTasks(section.rows, props.finishedExpanded).visible,
          hiddenCount: 0,
        };
  const latestMs = section.kind === "finished" ? captainTaskLatestFinishMs(section.rows) : null;
  const finishedLabel = gt`Finished · ${{ count: section.rows.length }}`;
  return (
    <View onLayout={layout.onLayout}>
      {section.kind === "finished" && props.onToggleFinished !== undefined ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: props.finishedExpanded }}
          accessibilityLabel={finishedLabel}
          onPress={props.onToggleFinished}
          className="flex-row items-center gap-2 pb-1 pl-4 pr-2.5 pt-3.5"
        >
          <Text
            className="min-w-0 flex-1 font-t3-medium"
            style={{ fontSize: 13, color: tokens.muted }}
          >
            {finishedLabel}
          </Text>
          {latestMs !== null ? (
            <Text style={{ fontSize: 12, color: tokens.meta }}>
              {gt({
                context: "when the most recent Solo task finished",
              })`latest ${{ elapsed: relativeTime(new Date(latestMs).toISOString(), props.nowMs, m) }}`}
            </Text>
          ) : null}
          <SymbolView
            name={props.finishedExpanded ? "chevron.down" : "chevron.right"}
            size={12}
            tintColor={tokens.icon}
          />
        </Pressable>
      ) : (
        <DuetSectionHeading>
          {section.kind === "running"
            ? gt`Running · ${{ count: section.rows.length }}`
            : finishedLabel}
        </DuetSectionHeading>
      )}
      {rows.map((row, index) => (
        <TaskRowViewport
          key={row.key}
          viewport={props.viewport}
          offset={layout.offset}
          visible={props.visible}
        >
          {(visible) => (
            <>
              <DuetTaskRow
                environmentId={props.environmentId}
                row={row}
                section={section.kind === "running" ? "working" : "finished"}
                first={index === 0}
                visible={visible}
                onOpen={() => props.onOpen(row)}
              />
              {row.assignment ? (
                <CaptainAssignmentDetails assignment={row.assignment} inset={44} />
              ) : null}
            </>
          )}
        </TaskRowViewport>
      ))}
      {hiddenRunning > 0 ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setExtra((count) => count + hiddenRunning)}
          className="py-2.5 pl-4 pr-2.5"
        >
          <Text style={{ fontSize: 13, color: tokens.muted }}>
            {gt`Show ${{ count: hiddenRunning }} more`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
