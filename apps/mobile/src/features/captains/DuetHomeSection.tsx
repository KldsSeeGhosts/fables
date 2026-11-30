import {
  fleetChorusStateLabel,
  type captainThreadActivity,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { Captain, EnvironmentId, FleetChorusState } from "@t3tools/contracts";
import type { MenuAction } from "@react-native-menu/menu";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { Pressable, View, type LayoutChangeEvent } from "react-native";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { RelativeTime } from "../../components/RelativeTime";
import { Menu } from "../../components/ui/Menu";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { WorkingStatusShine } from "../../components/WorkingStatusShine";
import { useScrollRowVisibility, type ScrollVisibility } from "../../lib/scroll-visibility";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { markStartup } from "../../lib/startupTiming";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { ThreadStatusPill, threadStatusPillLabel } from "../threads/thread-list-v2-items";
import { CaptainTaskRing } from "./CaptainTaskRing";
import { DuetCreature } from "./DuetCreature";
import {
  duetRowProjects,
  duetRowTrail,
  type DuetRowProjects,
  type DuetRowTrail,
} from "./duetHomeRow";
import type { DuetNeedsYouEntry } from "./duetNavigation";
import { useOpenDuetNeedsYouEntry } from "./DuetNeedsYouSection";
import type { DuetTokens } from "./duetTokens";
import { useDuetTokens } from "./useDuetTokens";

export interface DuetHomeRow {
  readonly environment: { readonly environmentId: EnvironmentId; readonly label: string };
  readonly captain: Captain;
  readonly activity: ReturnType<typeof captainThreadActivity>;
  readonly fleetState?: FleetChorusState | undefined;
  readonly activityUnknown?: boolean;
}

/** The row's state in words, so it reads without its colour. */
function useTrailLabel() {
  const gt = useGT();
  const m = useMessages();
  return (trail: DuetRowTrail) =>
    trail.kind === "working"
      ? gt("Working", { $context: "Duet state" })
      : trail.kind === "quiet"
        ? null
        : m(threadStatusPillLabel(trail.kind));
}

function Trail(props: {
  readonly trail: DuetRowTrail;
  readonly label: string | null;
  readonly tokens: DuetTokens;
  readonly visible: boolean;
}) {
  const { trail, tokens } = props;
  if (trail.kind === "quiet") {
    return (
      <Text style={{ fontSize: 12, lineHeight: 16, color: tokens.placeholder }}>
        <RelativeTime timestamp={trail.at} />
      </Text>
    );
  }
  if (trail.kind === "working") {
    return (
      <View className="flex-row items-center gap-1">
        <CaptainTaskRing status="working" size={13} visible={props.visible} />
        <WorkingStatusShine
          visible={props.visible}
          className="font-t3-medium"
          style={{ fontSize: 13, lineHeight: 18, color: tokens.workingText }}
        >
          {props.label ?? ""}
        </WorkingStatusShine>
      </View>
    );
  }
  return <ThreadStatusPill kind={trail.kind} />;
}

/** Duets above the threads, as desktop's sidebar draws them: creature, name, status or time. */
/** What waits on one Duet: its oldest request, and every request and result to review. */
export interface DuetRowWaiting {
  readonly oldest: DuetNeedsYouEntry | undefined;
  readonly count: number;
  readonly requests: number;
}

export const duetWaitingKey = (environmentId: EnvironmentId, captainId: Captain["id"]) =>
  `${environmentId}:${captainId}`;

const NO_WAITING: ReadonlyMap<string, DuetRowWaiting> = new Map();

export function DuetHomeSection(props: {
  readonly rows: ReadonlyArray<DuetHomeRow>;
  readonly viewport: ScrollVisibility;
  readonly visible: boolean;
  readonly hasCachedDuets: boolean;
  readonly waiting: number;
  /**
   * Duet navigation: Chorus leads as a medallion, each Duet row carries what waits on it, and
   * the Duets label counts the fleet's total and opens the full list.
   */
  readonly navigation?: {
    readonly byDuet: ReadonlyMap<string, DuetRowWaiting>;
    readonly total: number;
    readonly partial: boolean;
  };
  readonly showsEnvironment: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selectedThreadKey: string | null;
  readonly onOpenFleet: () => void;
}) {
  const gt = useGT();
  const message = useMessages();
  const trailLabel = useTrailLabel();
  const tokens = useDuetTokens();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const [sectionTop, setSectionTop] = useState(0);
  const renderRow = ({
    environment,
    captain,
    activity,
    fleetState,
    activityUnknown,
  }: DuetHomeRow) => {
    const scope = duetRowProjects(environment.environmentId, captain, props.projects);
    const scopeText =
      fleetState !== undefined
        ? fleetChorusStateLabel(fleetState, message)
        : captain.archivedAt !== null
          ? gt("Archived")
          : scope.kind === "all"
            ? gt("All projects")
            : scope.projects.map(({ title }) => title).join(", ") ||
              gt("{count, plural, =1 {1 project} other {{count} projects}}", {
                count: scope.total,
              });
    const waiting =
      captain.archivedAt === null
        ? (props.navigation?.byDuet ?? NO_WAITING).get(
            duetWaitingKey(environment.environmentId, captain.id),
          )
        : undefined;
    const request = waiting?.oldest;
    const trail =
      request?.kind === "approval" || request?.kind === "input"
        ? { kind: request.kind }
        : duetRowTrail({ captain, activity });
    const status = trailLabel(trail);
    const offlineLabel = activityUnknown
      ? gt("Offline", { $context: "Duet status: its machine is unreachable" })
      : null;
    const threadKey = scopedThreadKey(environment.environmentId, captain.primaryThreadId);
    const selected = threadKey === props.selectedThreadKey;
    const disabled = fleetState !== undefined && fleetState !== "ready";
    const channel = (openRequest?: () => void) => (
      <DuetChannelRow
        key={`${environment.environmentId}:${captain.id}`}
        environmentId={environment.environmentId}
        viewport={props.viewport}
        sectionTop={sectionTop}
        visible={props.visible}
        captain={captain}
        completedRunId={
          activity.primary?.latestRun?.status === "completed"
            ? activity.primary.latestRun.runId
            : undefined
        }
        selected={selected}
        disabled={disabled}
        activityUnknown={activityUnknown === true}
        trail={trail}
        trailLabel={status}
        offlineLabel={offlineLabel}
        tokens={tokens}
        fleet={fleetState !== undefined}
        scope={scope}
        scopeText={scopeText}
        machine={props.showsEnvironment || activityUnknown === true ? environment.label : undefined}
        waiting={waiting}
        openRequest={openRequest}
        onLayout={(event) => {
          const { y, height } = event.nativeEvent.layout;
          rowLayouts.set(duetWaitingKey(environment.environmentId, captain.id), {
            y,
            height,
          });
        }}
        accessibilityLabel={
          // The fleet row already names its state; a remote Chorus has no shell to read.
          [captain.name, offlineLabel, offlineLabel && !request ? null : status, scopeText]
            .filter(Boolean)
            .join(", ")
        }
        onPress={() => {
          if (fleetState !== undefined) {
            props.onOpenFleet();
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
    if (request === undefined || request.kind === "review") return channel();
    if (request.threadRef.environmentId !== request.environmentId) {
      return (
        <LinkedRequestRow key={threadKey} entry={request}>
          {channel}
        </LinkedRequestRow>
      );
    }
    return channel(() =>
      selectDetail({
        name: "Thread",
        params: {
          environmentId: String(request.threadRef.environmentId),
          threadId: String(request.threadRef.threadId),
          ...(request.requestId === null ? {} : { request: request.requestId }),
        },
      }),
    );
  };
  const chorus =
    props.navigation === undefined
      ? undefined
      : props.rows.find((row) => row.fleetState !== undefined && row.captain.archivedAt === null);
  const rows = chorus === undefined ? props.rows : props.rows.filter((row) => row !== chorus);
  const waitingKeys = rows.flatMap(({ environment, captain }) => {
    const key = duetWaitingKey(environment.environmentId, captain.id);
    return captain.archivedAt === null && (props.navigation?.byDuet.get(key)?.count ?? 0) > 0
      ? [key]
      : [];
  });
  // Row positions only feed the pill below, so they live outside React state.
  const [rowLayouts] = useState(() => new Map<string, { y: number; height: number }>());
  const openInbox = () => navigation.navigate("CaptainsInbox");
  return (
    <View
      className="pb-2"
      onLayout={(event) => {
        if (props.visible && event.nativeEvent.layout.height > 0) {
          markStartup("first-duet-list", props.hasCachedDuets ? "cached" : "live");
          if (props.hasCachedDuets) markStartup("first-cached-duet-list");
        }
        setSectionTop(event.nativeEvent.layout.y);
      }}
    >
      {chorus === undefined ? null : (
        <ChorusMedallion
          row={chorus}
          tokens={tokens}
          visible={props.visible}
          viewport={props.viewport}
          sectionTop={sectionTop}
          selected={
            scopedThreadKey(chorus.environment.environmentId, chorus.captain.primaryThreadId) ===
            props.selectedThreadKey
          }
          waiting={props.navigation?.byDuet.get(
            duetWaitingKey(chorus.environment.environmentId, chorus.captain.id),
          )}
          onPress={props.onOpenFleet}
        />
      )}
      <View className="h-11 flex-row items-center gap-1.5 pl-4 pr-1.5">
        {props.navigation === undefined ? (
          <Text
            className="min-w-0 flex-1 font-t3-medium"
            style={{ fontSize: 13, color: tokens.muted }}
          >
            {gt("Duets")}
          </Text>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              props.navigation.total > 0 || props.navigation.partial
                ? gt("Duets, {count} waiting on you", {
                    count: `${props.navigation.total}${props.navigation.partial ? "+" : ""}`,
                  })
                : gt("Duets, nothing waiting on you")
            }
            onPress={openInbox}
            className="h-11 min-w-0 flex-1 flex-row items-center gap-1.5"
          >
            <Text className="font-t3-medium" style={{ fontSize: 13, color: tokens.muted }}>
              {gt("Duets")}
            </Text>
            {props.navigation.total > 0 || props.navigation.partial ? (
              <View className="flex-row items-center gap-1">
                <View
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: tokens.needsInputRing }}
                />
                <Text
                  className="font-t3-medium"
                  style={{ fontSize: 13, color: tokens.needsInputText }}
                >
                  {`${props.navigation.total}${props.navigation.partial ? "+" : ""}`}
                </Text>
              </View>
            ) : null}
          </Pressable>
        )}
        {props.navigation !== undefined ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              props.waiting > 0
                ? gt("Inbox, {count} waiting", { count: props.waiting })
                : gt("Inbox")
            }
            onPress={openInbox}
            className="h-11 justify-center"
          >
            <View
              className="h-[30px] flex-row items-center gap-1 rounded-full px-[11px]"
              style={{
                borderWidth: 1,
                borderColor: props.waiting > 0 ? tokens.needsInputRing : tokens.hairline,
              }}
            >
              <SymbolView
                name="bell.badge"
                size={13}
                tintColor={props.waiting > 0 ? tokens.needsInputText : tokens.pillForeground}
              />
              <Text
                className="font-t3-medium"
                style={{
                  fontSize: 13,
                  color: props.waiting > 0 ? tokens.needsInputText : tokens.pillForeground,
                }}
              >
                {props.waiting > 0 ? String(props.waiting) : gt("Inbox")}
              </Text>
            </View>
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Duet tasks")}
          onPress={() => navigation.navigate("CaptainTasks", {})}
          className="h-11 justify-center"
        >
          <View
            className="h-[30px] flex-row items-center gap-1 rounded-full px-[11px]"
            style={{ borderWidth: 1, borderColor: tokens.hairline }}
          >
            <SymbolView name="list.number" size={13} tintColor={tokens.pillForeground} />
            <Text className="font-t3-medium" style={{ fontSize: 13, color: tokens.pillForeground }}>
              {gt("Tasks", { $context: "noun, a Duet's delegated tasks" })}
            </Text>
          </View>
        </Pressable>
      </View>
      {rows.map(renderRow)}
      {waitingKeys.length > 0 && props.navigation ? (
        <DuetHiddenWaitingPill
          waitingKeys={waitingKeys}
          byDuet={props.navigation.byDuet}
          viewport={props.viewport}
          rowLayouts={rowLayouts}
          sectionTop={sectionTop}
          tokens={tokens}
          onPress={openInbox}
        />
      ) : null}
    </View>
  );
}

function LinkedRequestRow(props: {
  readonly entry: DuetNeedsYouEntry;
  readonly children: (openRequest?: () => void) => React.ReactNode;
}) {
  return props.children(useOpenDuetNeedsYouEntry(props.entry, props.entry.environmentId, false));
}

function DuetHiddenWaitingPill(props: {
  readonly waitingKeys: ReadonlyArray<string>;
  readonly byDuet: ReadonlyMap<string, DuetRowWaiting>;
  readonly viewport: ScrollVisibility;
  readonly rowLayouts: ReadonlyMap<string, { y: number; height: number }>;
  readonly sectionTop: number;
  readonly tokens: DuetTokens;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const count = useSyncExternalStore(props.viewport.subscribe, () =>
    props.waitingKeys.reduce((total, key) => {
      const layout = props.rowLayouts.get(key);
      return layout === undefined ||
        props.viewport.isVisible(
          props.sectionTop + layout.y,
          props.sectionTop + layout.y + layout.height,
        )
        ? total
        : total + (props.byDuet.get(key)?.count ?? 0);
    }, 0),
  );
  if (count === 0) return null;
  return (
    <View className="items-center pt-1">
      <Pressable
        accessibilityRole="button"
        onPress={props.onPress}
        className="h-8 flex-row items-center gap-1.5 rounded-full px-3"
        style={{ borderWidth: 1, borderColor: props.tokens.hairline }}
      >
        <View
          className="h-1.5 w-1.5 rounded-full"
          style={{ backgroundColor: props.tokens.needsInputRing }}
        />
        <Text
          className="font-t3-medium"
          style={{ fontSize: 13, color: props.tokens.needsInputText }}
        >
          {gt("{count} needs you", { count })}
        </Text>
      </Pressable>
    </View>
  );
}

const CHORUS_BADGE: Record<Exclude<DuetRowTrail["kind"], "quiet">, AppSymbolName> = {
  working: "circle.dashed",
  approval: "exclamationmark.shield",
  input: "questionmark.bubble",
  done: "checkmark.circle",
  failed: "exclamationmark.circle",
};

/** Chorus leads Home as one centered disc with its name; its state is a corner badge. */
function ChorusMedallion(props: {
  readonly row: DuetHomeRow;
  readonly tokens: DuetTokens;
  readonly visible: boolean;
  readonly viewport: ScrollVisibility;
  readonly sectionTop: number;
  readonly selected: boolean;
  readonly waiting: DuetRowWaiting | undefined;
  readonly onPress: () => void;
}) {
  const { row, tokens } = props;
  const gt = useGT();
  const message = useMessages();
  const trailLabel = useTrailLabel();
  const ready = row.fleetState === undefined || row.fleetState === "ready";
  const trail = duetRowTrail({ captain: row.captain, activity: row.activity });
  const request = ready ? props.waiting?.oldest : undefined;
  const openRequest = useOpenDuetNeedsYouEntry(request, row.environment.environmentId, false);
  const kind =
    ready && request !== undefined && request.kind !== "review"
      ? request.kind
      : ready
        ? trail.kind
        : "quiet";
  const waiting = kind === "approval" || kind === "input";
  const visibility = useScrollRowVisibility(
    props.viewport,
    props.sectionTop,
    props.visible && ready,
  );
  const status = !ready
    ? fleetChorusStateLabel(row.fleetState!, message)
    : row.activityUnknown
      ? gt("Activity unknown")
      : (trailLabel(kind === "quiet" ? trail : { kind }) ?? gt("Ready"));
  const count = props.waiting?.requests ?? 0;
  const requestActionLabel = gt("Open the oldest request for {name}", { name: row.captain.name });
  const badgeColor =
    kind === "working"
      ? tokens.working
      : kind === "done"
        ? tokens.ready
        : kind === "failed"
          ? tokens.failed
          : tokens.placeholder;
  return (
    <View className="items-center pb-1 pt-2" onLayout={visibility.onLayout}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: props.selected, disabled: !ready }}
        accessibilityLabel={`${row.captain.name}, ${status}`}
        accessibilityActions={
          openRequest ? [{ name: "openRequest", label: requestActionLabel }] : undefined
        }
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "openRequest") openRequest?.();
        }}
        disabled={!ready}
        onPress={props.onPress}
        className="min-w-24 items-center gap-1.5 rounded-xl px-4 pb-2 pt-2.5"
        style={({ pressed }) => ({
          backgroundColor: props.selected || pressed ? tokens.row : undefined,
        })}
      >
        <View>
          <View style={ready ? undefined : { opacity: 0.42 }}>
            <DuetCreature
              captain={row.captain}
              size={48}
              disc
              state={waiting ? "waiting" : kind === "working" ? "working" : "idle"}
              visible={visibility.visible}
            />
          </View>
          {!ready || kind !== "quiet" ? (
            <Pressable
              accessible={false}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              onPress={openRequest}
              disabled={openRequest === undefined}
              hitSlop={8}
              className="absolute h-[18px] min-w-[18px] items-center justify-center rounded-full px-0.5"
              style={{
                right: -4,
                bottom: -4,
                backgroundColor: waiting ? tokens.needsInput : tokens.sidebar,
                borderWidth: 2,
                borderColor: tokens.sidebar,
              }}
            >
              {waiting && count > 1 ? (
                <Text
                  allowFontScaling={false}
                  className="font-t3-bold"
                  style={{ fontSize: 10, color: tokens.badgeForeground }}
                >
                  {String(count)}
                </Text>
              ) : (
                <SymbolView
                  name={kind === "quiet" ? "wifi.slash" : CHORUS_BADGE[kind]}
                  size={11}
                  tintColor={waiting ? tokens.badgeForeground : badgeColor}
                />
              )}
            </Pressable>
          ) : null}
        </View>
        <Text
          className="font-t3-medium"
          style={{ fontSize: 14, lineHeight: 19, color: tokens.foreground }}
          numberOfLines={1}
        >
          {row.captain.name}
        </Text>
      </Pressable>
    </View>
  );
}

const SCOPE_ICON_LIMIT = 3;

/** Up to three project icons, else two and a "+N" tile; every project is one icon. */
function DuetScopeIcons(props: {
  readonly environmentId: EnvironmentId;
  readonly scope: DuetRowProjects<EnvironmentProject>;
  readonly tokens: DuetTokens;
}) {
  const { scope, tokens } = props;
  const tile = {
    backgroundColor: tokens.bubble,
    borderWidth: 1,
    borderColor: tokens.hairline,
  };
  if (scope.kind === "all") {
    return (
      <View className="h-4 w-4 items-center justify-center rounded" style={tile}>
        <SymbolView name="square.grid.2x2" size={10} tintColor={tokens.icon} />
      </View>
    );
  }
  const shown = scope.projects.slice(
    0,
    scope.total > SCOPE_ICON_LIMIT ? SCOPE_ICON_LIMIT - 1 : SCOPE_ICON_LIMIT,
  );
  const extra = scope.total - shown.length;
  return (
    <View className="flex-row items-center gap-1">
      {shown.map((project) => (
        <ProjectFavicon
          key={project.id}
          environmentId={props.environmentId}
          faviconPath={project.faviconPath}
          projectIcon={project.projectIcon}
          size={16}
          projectTitle={project.title}
          workspaceRoot={project.workspaceRoot}
        />
      ))}
      {extra > 0 ? (
        <View className="h-4 min-w-4 items-center justify-center rounded px-0.5" style={tile}>
          <Text
            allowFontScaling={false}
            className="font-t3-bold"
            style={{ fontSize: 9, color: tokens.pillForeground }}
          >
            {`+${extra}`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function DuetChannelRow(props: {
  readonly viewport: ScrollVisibility;
  readonly sectionTop: number;
  readonly visible: boolean;
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly completedRunId: string | undefined;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly activityUnknown: boolean;
  readonly trail: DuetRowTrail;
  readonly trailLabel: string | null;
  readonly offlineLabel: string | null;
  readonly tokens: DuetTokens;
  readonly fleet: boolean;
  readonly scope: DuetRowProjects<EnvironmentProject>;
  readonly scopeText: string;
  /** The machine, named in the long-press details when it matters. */
  readonly machine: string | undefined;
  readonly waiting: DuetRowWaiting | undefined;
  readonly openRequest: (() => void) | undefined;
  readonly onLayout: (event: LayoutChangeEvent) => void;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
}) {
  const { captain, disabled, scope, selected, tokens, trail } = props;
  const gt = useGT();
  const environmentId = props.environmentId;
  const { openRequest } = props;
  const requestCount = props.waiting?.count ?? 0;
  const offline = props.activityUnknown && !props.fleet;
  const visibility = useScrollRowVisibility(props.viewport, props.sectionTop, props.visible);
  const visible =
    visibility.visible && !disabled && !props.activityUnknown && captain.archivedAt === null;
  const [glance, setGlance] = useState(0);
  const canGlance = visible && trail.kind === "quiet";
  if (!canGlance && glance !== 0) setGlance(0);
  const glanceOnce = () => {
    if (canGlance) setGlance((previous) => previous + 1);
  };
  const requestLabel = openRequest !== undefined;
  const requestActionLabel = gt("Open the oldest request for {name}", { name: captain.name });
  const showScopeText =
    props.fleet || captain.archivedAt !== null || scope.kind === "all" || scope.total === 1;
  const details: MenuAction[] = [
    ...(scope.kind === "all"
      ? [{ id: "all", title: gt("All projects"), image: "square.grid.2x2" }]
      : scope.projects.map((project) => ({
          id: `project:${project.id}`,
          title: project.title,
          image: "folder",
        }))),
    ...(props.machine === undefined
      ? []
      : [{ id: "machine", title: props.machine, image: "desktopcomputer" }]),
  ];
  return (
    <View
      onLayout={(event) => {
        visibility.onLayout(event);
        props.onLayout(event);
      }}
    >
      <Menu
        title={captain.name}
        actions={details.map((action) => ({ ...action, attributes: { disabled: true } }))}
        shouldOpenOnLongPress
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected, disabled }}
          disabled={disabled}
          accessibilityLabel={props.accessibilityLabel}
          accessibilityActions={
            requestLabel ? [{ name: "openRequest", label: requestActionLabel }] : undefined
          }
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === "openRequest") openRequest?.();
          }}
          onPress={props.onPress}
          onPressIn={glanceOnce}
          onHoverIn={glanceOnce}
          onFocus={glanceOnce}
          className="mx-2 min-h-[60px] flex-row items-center gap-3 rounded-[10px] pl-2 pr-2.5"
          style={({ pressed }) => ({
            backgroundColor: selected || pressed ? tokens.row : undefined,
          })}
        >
          {!props.fleet ? null : (
            <View
              className="absolute bottom-3 left-1 top-3 w-0.5 rounded-full"
              style={{ backgroundColor: tokens.needsInput }}
            />
          )}
          <View style={offline ? { opacity: 0.42 } : undefined}>
            <DuetCreature
              captain={captain}
              size={32}
              state={
                trail.kind === "approval" || trail.kind === "input"
                  ? "waiting"
                  : trail.kind === "working"
                    ? "working"
                    : "idle"
              }
              archived={captain.archivedAt !== null}
              visible={visible}
              glance={glance}
              completedRunId={props.completedRunId}
            />
            {requestCount > 1 && captain.archivedAt === null ? (
              <View
                className="absolute -bottom-1 -right-1 h-4 min-w-4 items-center justify-center rounded-full px-0.5"
                style={{
                  backgroundColor: tokens.needsInput,
                  borderWidth: 2,
                  borderColor: tokens.sidebar,
                }}
              >
                <Text
                  allowFontScaling={false}
                  className="font-t3-bold"
                  style={{ fontSize: 9, color: tokens.badgeForeground }}
                >
                  {String(requestCount)}
                </Text>
              </View>
            ) : null}
          </View>
          <View className="min-w-0 flex-1">
            <View className="flex-row items-center gap-2">
              <Text
                className="min-w-0 flex-1 font-t3-medium"
                style={{ fontSize: 16, lineHeight: 21, color: tokens.foreground }}
                numberOfLines={1}
              >
                {captain.name}
              </Text>
              {requestLabel ? (
                <Pressable
                  accessible={false}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  hitSlop={8}
                  onPress={openRequest}
                >
                  <Trail trail={trail} label={props.trailLabel} tokens={tokens} visible={visible} />
                </Pressable>
              ) : offline ? (
                <View className="flex-row items-center gap-1">
                  <SymbolView name="wifi.slash" size={12} tintColor={tokens.placeholder} />
                  <Text style={{ fontSize: 12, lineHeight: 16, color: tokens.placeholder }}>
                    {props.offlineLabel}
                  </Text>
                </View>
              ) : props.activityUnknown ? (
                <Text className="shrink text-xs text-foreground-muted">{props.offlineLabel}</Text>
              ) : (
                <Trail trail={trail} label={props.trailLabel} tokens={tokens} visible={visible} />
              )}
            </View>
            <View className="mt-px flex-row items-center gap-1.5">
              {props.fleet || captain.archivedAt !== null ? null : (
                <DuetScopeIcons environmentId={environmentId} scope={scope} tokens={tokens} />
              )}
              {offline && requestLabel ? (
                <Text className="shrink-0 text-xs text-foreground-muted">{props.offlineLabel}</Text>
              ) : null}
              {showScopeText ? (
                <Text
                  className="min-w-0 flex-1"
                  style={{ fontSize: 13, lineHeight: 18, color: tokens.meta }}
                  numberOfLines={1}
                >
                  {props.scopeText}
                </Text>
              ) : null}
            </View>
          </View>
        </Pressable>
      </Menu>
    </View>
  );
}
