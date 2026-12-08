import { markdownToPreview } from "@t3tools/client-runtime/markdown-preview";
import {
  fleetChorusStateLabel,
  type captainThreadActivity,
} from "@t3tools/client-runtime/state/captains";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type {
  Captain,
  EnvironmentId,
  FleetChorusState,
  OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";
import { truncate } from "@t3tools/shared/String";
import { RegistryContext } from "@effect/atom-react";
import { MaskedView } from "@expo/ui/community/masked-view";
import type { MenuAction } from "@react-native-menu/menu";
import { useGT, useMessages, plural, part } from "gt-react-native";
import { useContext, use, useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";

import { Atom } from "effect/reactivity";
import { environmentThreadDetails } from "../../state/threads";
import { warmDuetThread } from "../../state/duet-warm-cache";
import { RelativeTime } from "../../components/RelativeTime";
import { Menu } from "../../components/ui/Menu";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useScrollRowVisibility, type ScrollVisibility } from "../../lib/scroll-visibility";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { markStartup } from "../../lib/startupTiming";
import { usePaneRole } from "../../components/ui/Pane";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { threadStatusPillLabel } from "../threads/thread-list-v2-items";
import { CaptainTaskRing } from "./CaptainTaskRing";
import { LayeredDuetEmblem } from "./LayeredDuetEmblem";
import { ChorusSkyMotion, NightSkyCountBadge } from "./ChorusSkyMotion";
import {
  duetCreatureState,
  duetRowProjects,
  duetRowTrail,
  duetHomeStatus,
  DUET_HOME_STATUS_RANK,
  type DuetRowProjects,
  type DuetRowTrail,
} from "./duetHomeRow";
import type { DuetNeedsYouEntry } from "./duetNavigation";
import { useOpenDuetNeedsYouEntry } from "./DuetNeedsYouSection";
import { duetHomeListHorizontalPadding } from "./duetShell";
import type { DuetTokens } from "./duetTokens";
import { CHORUS_GLOW, CHORUS_WASH, CHORUS_WASH_TOP } from "./chorusSky";
import { DuetColumnSkyContext } from "./DuetSidebarSky";
import { useChorusSky } from "./useChorusSky";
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
      ? gt({ context: "Duet state" })`Working`
      : trail.kind === "quiet"
        ? null
        : m(threadStatusPillLabel(trail.kind));
}

/** A press-in counter; each press plays one short emblem lift. */
function useEmblemGlance() {
  const [glance, setGlance] = useState(0);
  return { glance, glanceOnce: () => setGlance((previous) => previous + 1) };
}

/** Duets above the threads, as desktop's sidebar draws them: creature, name, status or time. */
/** What waits on one Duet: its oldest request, and every request and result to review. */
export interface DuetRowWaiting {
  readonly oldest: Exclude<DuetNeedsYouEntry, { kind: "review" }> | undefined;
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
  readonly navigation?: {
    readonly byDuet: ReadonlyMap<string, DuetRowWaiting>;
  };
  readonly showsEnvironment: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selectedThreadKey: string | null;
  readonly onOpenFleet: () => void;
}) {
  const tokens = useDuetTokens();
  const selectDetail = useSelectWorkspaceDetail();
  const registry = useContext(RegistryContext);
  const [sectionTop, setSectionTop] = useState(0);
  const warmRow = (row: DuetHomeRow) => {
    warmDuetThread(registry, {
      environmentId: row.environment.environmentId,
      threadId: row.captain.primaryThreadId,
    });
  };
  const renderRow = (row: DuetHomeRow) => {
    const { environment, captain, activity, activityUnknown } = row;
    const scope = duetRowProjects(environment.environmentId, captain, props.projects);
    const waiting = (props.navigation?.byDuet ?? NO_WAITING).get(
      duetWaitingKey(environment.environmentId, captain.id),
    );
    const request = waiting?.oldest;
    const trail = request ? { kind: request.kind } : duetRowTrail({ captain, activity });
    const status = duetHomeStatus(trail.kind, activityUnknown === true, waiting?.count ?? 0);
    const thread = activity.primary;
    const threadKey = scopedThreadKey(environment.environmentId, captain.primaryThreadId);
    const selected = threadKey === props.selectedThreadKey;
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
        latestRun={activity.primary?.latestRun}
        selected={selected}
        status={status}
        trailKind={trail.kind}
        requestCount={waiting?.count ?? 0}
        hasHistory={thread !== undefined && thread.visibleItemCount > 0}
        updatedAt={request?.updatedAt ?? thread?.updatedAt ?? captain.updatedAt}
        tokens={tokens}
        scope={scope}
        machine={props.showsEnvironment || activityUnknown === true ? environment.label : undefined}
        openRequest={openRequest}
        onPressIn={() => warmRow(row)}
        onPress={() => {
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
    if (request === undefined) return channel();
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
  const chorus = props.rows.find((row) => row.fleetState !== undefined);
  const rows = props.rows
    .filter((row) => row !== chorus && row.captain.archivedAt === null)
    .map((row) => {
      const waiting = props.navigation?.byDuet.get(
        duetWaitingKey(row.environment.environmentId, row.captain.id),
      );
      const trail = duetRowTrail(row);
      return {
        row,
        rank: DUET_HOME_STATUS_RANK[
          duetHomeStatus(
            waiting?.oldest?.kind ?? trail.kind,
            row.activityUnknown === true,
            waiting?.count ?? 0,
          )
        ],
        at: waiting?.oldest?.updatedAt ?? row.activity.primary?.updatedAt ?? row.captain.updatedAt,
      };
    })
    .sort((left, right) => left.rank - right.rank || right.at.localeCompare(left.at));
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
          onPressIn={() => warmRow(chorus)}
          onPress={props.onOpenFleet}
        />
      )}
      {rows.map(({ row }) => renderRow(row))}
    </View>
  );
}

function LinkedRequestRow(props: {
  readonly entry: DuetNeedsYouEntry;
  readonly children: (openRequest?: () => void) => React.ReactNode;
}) {
  return props.children(useOpenDuetNeedsYouEntry(props.entry, props.entry.environmentId, false));
}

const CHORUS_BADGE: Record<Exclude<DuetRowTrail["kind"], "quiet">, AppSymbolName> = {
  working: "circle.dashed",
  approval: "exclamationmark.shield",
  input: "questionmark.bubble",
  done: "checkmark.circle",
  failed: "exclamationmark.circle",
};

const BAND_FILL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;

/**
 * The band fades in under the header and into the list over its last third, so neither edge
 * is a hard line against the sky.
 */
function ChorusBandFade() {
  return (
    <Svg width="100%" height="100%">
      <Defs>
        <LinearGradient id="chorusBandFade" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="white" stopOpacity={0} />
          <Stop offset="0.15" stopColor="white" stopOpacity={1} />
          <Stop offset="0.7" stopColor="white" stopOpacity={1} />
          <Stop offset="1" stopColor="white" stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#chorusBandFade)" />
    </Svg>
  );
}

/** The band's sky: PR 40's wash ramp and centered glow, behind the stars. */
function ChorusBandWash(props: { readonly color: string }) {
  return (
    <Svg
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={BAND_FILL}
    >
      <Defs>
        <LinearGradient id="chorusBandWash" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={props.color} stopOpacity={CHORUS_WASH_TOP} />
          <Stop offset="0.24" stopColor={props.color} stopOpacity={CHORUS_WASH} />
          <Stop offset="0.6" stopColor={props.color} stopOpacity={CHORUS_WASH} />
          <Stop offset="1" stopColor={props.color} stopOpacity={0} />
        </LinearGradient>
        <RadialGradient id="chorusBandGlow" cx="50%" cy="55%" rx="75%" ry="50%" fx="50%" fy="55%">
          <Stop offset="0" stopColor={props.color} stopOpacity={CHORUS_GLOW} />
          <Stop offset="1" stopColor={props.color} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#chorusBandWash)" />
      <Rect width="100%" height="100%" fill="url(#chorusBandGlow)" />
    </Svg>
  );
}

/** Chorus leads Home as one centered disc with its name; its state is a corner badge. */
function ChorusMedallion(props: {
  readonly row: DuetHomeRow;
  readonly tokens: DuetTokens;
  readonly visible: boolean;
  readonly viewport: ScrollVisibility;
  readonly sectionTop: number;
  readonly selected: boolean;
  readonly waiting: DuetRowWaiting | undefined;
  readonly onPressIn?: () => void;
  readonly onPress: () => void;
}) {
  const { row, tokens } = props;
  const gt = useGT();
  const message = useMessages();
  const sky = useChorusSky();
  const trailLabel = useTrailLabel();
  const ready = row.fleetState === undefined || row.fleetState === "ready";
  const trail = duetRowTrail({ captain: row.captain, activity: row.activity });
  const request = ready ? props.waiting?.oldest : undefined;
  const openRequest = useOpenDuetNeedsYouEntry(request, row.environment.environmentId, false);
  const kind = ready ? (request?.kind ?? trail.kind) : "quiet";
  const waiting = kind === "approval" || kind === "input";
  const visibility = useScrollRowVisibility(props.viewport, props.sectionTop, props.visible);
  const latestRun = row.activity.primary?.latestRun;
  const creatureState = duetCreatureState({ offline: !ready, kind, latestRun });
  const { glance, glanceOnce } = useEmblemGlance();
  const status = !ready
    ? fleetChorusStateLabel(row.fleetState!, message)
    : row.activityUnknown
      ? gt`Activity unknown`
      : (trailLabel(kind === "quiet" ? trail : { kind }) ?? gt`Ready`);
  const count = props.waiting?.requests ?? 0;
  const requestActionLabel = gt`Open the oldest request for ${{ name: row.captain.name }}`;
  const badgeColor =
    kind === "working"
      ? tokens.working
      : kind === "done"
        ? tokens.ready
        : kind === "failed"
          ? tokens.failed
          : tokens.placeholder;
  // The band bleeds past the list's own padding so its wash reaches the surface's edges.
  // When the column already paints the sky, the band's own wash would double it and stop
  // hard at the column edge, so the column sky's glow carries this area instead.
  const columnSky = use(DuetColumnSkyContext);
  const sidebar = usePaneRole() === "sidebar";
  const primaryColumn = use(NativePrimaryColumnContext);
  const { width: viewportWidth } = useWindowDimensions();
  const gutter = duetHomeListHorizontalPadding({
    sidebar,
    sidebarSurface: sidebar && primaryColumn !== null,
    viewportWidth,
  });
  return (
    <View
      className="items-center pb-1 pt-2"
      style={{ marginHorizontal: -gutter }}
      onLayout={visibility.onLayout}
    >
      <MaskedView pointerEvents="none" style={BAND_FILL} maskElement={<ChorusBandFade />}>
        <View style={BAND_FILL}>
          {columnSky ? null : <ChorusBandWash color={sky.color} />}
          <ChorusSkyMotion
            ready={ready}
            visible={visibility.visible}
            foreground={tokens.foreground}
            activity={
              latestRun?.status === "running" || latestRun?.status === "completed"
                ? `${latestRun.runId}:${latestRun.status}`
                : creatureState === "working"
                  ? "routing"
                  : null
            }
          />
        </View>
      </MaskedView>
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
        onPressIn={() => {
          props.onPressIn?.();
          glanceOnce();
        }}
        className="min-w-24 items-center gap-1.5 rounded-xl px-4 pb-2 pt-2.5"
        style={({ pressed }) => ({
          backgroundColor: props.selected || pressed ? tokens.row : undefined,
        })}
      >
        <View>
          <LayeredDuetEmblem
            captain={row.captain}
            active={visibility.visible && !row.activityUnknown}
            state={creatureState}
            size={48}
            glance={glance}
            idleRepeat
          />
          {!ready || kind !== "quiet" ? (
            <Pressable
              accessible={false}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              onPress={openRequest}
              disabled={openRequest === undefined}
              hitSlop={8}
              className="absolute h-[18px] min-w-[18px] "
              style={{
                right: -4,
                bottom: -4,
              }}
            >
              <NightSkyCountBadge
                active={visibility.visible && waiting && !row.activityUnknown}
                count={Math.max(count, 1)}
                className="h-[18px] min-w-[18px] items-center justify-center rounded-full px-0.5"
                style={{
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
              </NightSkyCountBadge>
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
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          className="absolute inset-0 rounded-xl"
          style={{ borderWidth: 1, borderColor: sky.ring }}
        />
      </Pressable>
    </View>
  );
}

const NO_PREVIEW = Atom.make("");
const previewsByMessage = new WeakMap<OrchestrationV2ConversationMessage, string>();
const duetPreviewAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    // Let a hidden row keep its excerpt without retaining the detail atom and its projection.
    const thread = get(environmentThreadDetails.quietThreadAtom(parseThreadKey(key)));
    const message = thread?.projection.messages.findLast(
      (candidate) => candidate.role === "assistant" && candidate.text.trim() !== "",
    );
    if (message === undefined) return "";
    const cached = previewsByMessage.get(message);
    if (cached !== undefined) return cached;
    const preview = truncate(markdownToPreview(message.text), 180);
    previewsByMessage.set(message, preview);
    return preview;
  }).pipe(Atom.setIdleTTL(0)),
);

function DuetChannelRow(props: {
  readonly viewport: ScrollVisibility;
  readonly sectionTop: number;
  readonly visible: boolean;
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly completedRunId: string | undefined;
  readonly latestRun: { readonly status: string } | null | undefined;
  readonly selected: boolean;
  readonly status: ReturnType<typeof duetHomeStatus>;
  readonly trailKind: DuetRowTrail["kind"];
  readonly requestCount: number;
  readonly hasHistory: boolean;
  readonly updatedAt: string;
  readonly tokens: DuetTokens;
  readonly scope: DuetRowProjects<EnvironmentProject>;
  /** The machine, named in the long-press details when it matters. */
  readonly machine: string | undefined;
  readonly openRequest: (() => void) | undefined;
  readonly onPressIn?: () => void;
  readonly onPress: () => void;
}) {
  const { captain, scope, selected, tokens, status, openRequest } = props;
  const gt = useGT();
  const visibility = useScrollRowVisibility(props.viewport, props.sectionTop, props.visible);
  const offline = status === "offline";
  const visible = visibility.visible && !offline;
  const creatureState = duetCreatureState({
    offline,
    kind: status === "attention" ? "input" : status === "offline" ? "quiet" : status,
    latestRun: props.latestRun,
  });
  const { glance, glanceOnce } = useEmblemGlance();
  const hasServerPreview = captain.lastAssistantExcerpt !== undefined;
  const preview = useAtomValueWhileVisible(
    !hasServerPreview && !offline && props.hasHistory
      ? duetPreviewAtom(
          threadKey({ environmentId: props.environmentId, threadId: captain.primaryThreadId }),
        )
      : NO_PREVIEW,
    visible,
    { hiddenInitialValue: "" },
  );
  const displayedPreview = captain.lastAssistantExcerpt ?? preview;
  const statusLabel = {
    attention: gt({ context: "Duet state" })`Needs you`,
    working: gt({ context: "Duet state" })`Working`,
    failed: gt({ context: "Duet state" })`Failed`,
    done: gt({ context: "Duet state" })`Done`,
    quiet: gt({ context: "Duet state" })`Ready`,
    offline: gt`Offline`,
  }[status];
  const statusColor = {
    attention: tokens.needsInputText,
    working: tokens.workingText,
    failed: tokens.failedText,
    done: tokens.readyText,
    quiet: tokens.cardMuted,
    offline: tokens.cardMuted,
  }[status];
  const requestActionLabel = gt`Open the oldest request for ${{ name: captain.name }}`;
  const badgeTint = {
    approval: "accent-warning-foreground",
    input: "accent-adaptive-indigo-600-300",
    done: "accent-adaptive-emerald-700-300",
    failed: "accent-danger-foreground",
  };
  const details: MenuAction[] = [
    ...(scope.kind === "all"
      ? [{ id: "all", title: gt`All projects`, image: "square.grid.2x2" }]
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
    <View onLayout={visibility.onLayout}>
      <Menu
        title={captain.name}
        actions={details.map((action) => ({ ...action, attributes: { disabled: true } }))}
        shouldOpenOnLongPress
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected }}
          accessibilityLabel={[
            captain.name,
            statusLabel,
            scope.kind === "all"
              ? gt`All projects`
              : scope.projects.map(({ title }) => title).join(", ") ||
                gt`${plural({ count: scope.total }, { "=1": "1 project", other: part`${{ count: scope.total }} projects` })}`,
            displayedPreview,
          ]
            .filter(Boolean)
            .join(", ")}
          accessibilityActions={
            openRequest ? [{ name: "openRequest", label: requestActionLabel }] : undefined
          }
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === "openRequest") openRequest?.();
          }}
          onPress={props.onPress}
          onPressIn={() => {
            props.onPressIn?.();
            glanceOnce();
          }}
          className="mx-2 min-h-[62px] flex-row items-center gap-2.5 rounded-xl px-2 py-2"
          style={({ pressed }) => ({
            backgroundColor: selected || pressed ? tokens.row : undefined,
          })}
        >
          <View>
            <LayeredDuetEmblem
              captain={captain}
              active={visible}
              state={creatureState}
              archived={captain.archivedAt !== null}
              size={44}
              glance={glance}
            />
            {props.requestCount > 1 ? (
              <NightSkyCountBadge
                active={visible}
                count={props.requestCount}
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
                  {String(props.requestCount)}
                </Text>
              </NightSkyCountBadge>
            ) : null}
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row items-center gap-2">
              <Text className="min-w-0 flex-1 font-t3-semibold text-[15px]" numberOfLines={1}>
                {captain.name}
              </Text>
              <Pressable
                accessible={false}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                disabled={!openRequest}
                hitSlop={8}
                onPress={openRequest}
                className="flex-row items-center gap-1"
              >
                {status === "working" ? (
                  <CaptainTaskRing status="working" size={13} visible={visible} />
                ) : offline ? (
                  <SymbolView name="wifi.slash" size={12} tintColor={tokens.placeholder} />
                ) : props.trailKind !== "quiet" && props.trailKind !== "working" ? (
                  <SymbolView
                    name={CHORUS_BADGE[props.trailKind]}
                    size={10}
                    tintColorClassName={badgeTint[props.trailKind]}
                    type="monochrome"
                  />
                ) : null}
                {status === "quiet" ? (
                  <Text className="text-xs" style={{ color: tokens.cardMuted }}>
                    <RelativeTime timestamp={props.updatedAt} />
                  </Text>
                ) : (
                  <Text className="font-t3-semibold text-xs" style={{ color: statusColor }}>
                    {statusLabel}
                  </Text>
                )}
              </Pressable>
            </View>
            {displayedPreview ? (
              <Text
                className="text-[13px]"
                style={{ color: selected ? tokens.cardMuted : tokens.muted }}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {displayedPreview}
              </Text>
            ) : null}
          </View>
        </Pressable>
      </Menu>
    </View>
  );
}
