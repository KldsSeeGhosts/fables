import { markdownToPreview } from "@t3tools/client-runtime/markdown-preview";
import {
  fleetChorusStateLabel,
  type captainThreadActivity,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { Captain, EnvironmentId, FleetChorusState } from "@t3tools/contracts";
import { truncate } from "@t3tools/shared/String";
import type { MenuAction } from "@react-native-menu/menu";
import { useGT, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { environmentThreadDetails } from "../../state/threads";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { RelativeTime } from "../../components/RelativeTime";
import { Menu } from "../../components/ui/Menu";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useScrollRowVisibility, type ScrollVisibility } from "../../lib/scroll-visibility";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { markStartup } from "../../lib/startupTiming";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { threadStatusPillLabel } from "../threads/thread-list-v2-items";
import { CaptainTaskRing } from "./CaptainTaskRing";
import { DuetCreature } from "./DuetCreature";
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

function useRosterGlance(enabled: boolean) {
  const [glance, setGlance] = useState(0);
  const glanceOnce = () => {
    if (enabled) setGlance((previous) => previous + 1);
  };
  return { glance, glanceOnce };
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
  const [sectionTop, setSectionTop] = useState(0);
  const renderRow = ({ environment, captain, activity, activityUnknown }: DuetHomeRow) => {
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
  const kind = ready ? (request?.kind ?? trail.kind) : "quiet";
  const waiting = kind === "approval" || kind === "input";
  const visibility = useScrollRowVisibility(
    props.viewport,
    props.sectionTop,
    props.visible && ready && !row.activityUnknown,
  );
  const latestRun = row.activity.primary?.latestRun;
  const creatureState = duetCreatureState({ offline: !ready, kind, latestRun });
  const { glance, glanceOnce } = useRosterGlance(visibility.visible && creatureState === "idle");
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
        onPressIn={glanceOnce}
        onHoverIn={glanceOnce}
        onFocus={glanceOnce}
        className="min-w-24 items-center gap-1.5 rounded-xl px-4 pb-2 pt-2.5"
        style={({ pressed }) => ({
          backgroundColor: props.selected || pressed ? tokens.row : undefined,
        })}
      >
        <View>
          <DuetCreature
            captain={row.captain}
            size={48}
            state={creatureState}
            visible={visibility.visible}
            animateInRoster
            glance={glance}
            completedRunId={latestRun?.status === "completed" ? latestRun.runId : undefined}
          />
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

const NO_PREVIEW_THREAD = Atom.make(null);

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
  const { glance, glanceOnce } = useRosterGlance(visible && creatureState === "idle");
  const lastReply = useAtomValue(
    visible && props.hasHistory
      ? environmentThreadDetails.quietThreadAtom(
          scopeThreadRef(props.environmentId, captain.primaryThreadId),
        )
      : NO_PREVIEW_THREAD,
    (thread) =>
      thread?.projection.messages.findLast(
        (message) => message.role === "assistant" && message.text.trim() !== "",
      )?.text,
  );
  const preview = useMemo(
    () => (lastReply === undefined ? "" : truncate(markdownToPreview(lastReply), 180)),
    [lastReply],
  );
  const statusLabel = {
    attention: gt("Needs you", { $context: "Duet state" }),
    working: gt("Working", { $context: "Duet state" }),
    failed: gt("Failed", { $context: "Duet state" }),
    done: gt("Done", { $context: "Duet state" }),
    quiet: gt("Ready", { $context: "Duet state" }),
    offline: gt("Offline"),
  }[status];
  const statusColor = {
    attention: tokens.needsInputText,
    working: tokens.workingText,
    failed: tokens.failed,
    done: tokens.ready,
    quiet: tokens.cardMuted,
    offline: tokens.cardMuted,
  }[status];
  const requestActionLabel = gt("Open the oldest request for {name}", { name: captain.name });
  const badgeTint = {
    approval: "accent-warning-foreground",
    input: "accent-adaptive-indigo-600-300",
    done: "accent-adaptive-emerald-700-300",
    failed: "accent-danger-foreground",
  };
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
    <View onLayout={visibility.onLayout}>
      <Menu
        title={captain.name}
        actions={details.map((action) => ({ ...action, attributes: { disabled: true } }))}
        shouldOpenOnLongPress
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected }}
          // The project icons are visual only, so the label names the scope.
          accessibilityLabel={[
            captain.name,
            statusLabel,
            scope.kind === "all"
              ? gt("All projects")
              : scope.projects.map(({ title }) => title).join(", ") ||
                gt("{count, plural, =1 {1 project} other {{count} projects}}", {
                  count: scope.total,
                }),
            preview,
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
          onPressIn={glanceOnce}
          onHoverIn={glanceOnce}
          onFocus={glanceOnce}
          className="mx-2 min-h-[62px] flex-row items-center gap-2.5 rounded-xl px-2 py-2"
          style={({ pressed }) => ({
            backgroundColor: selected || pressed ? tokens.row : undefined,
          })}
        >
          <View>
            <DuetCreature
              captain={captain}
              size={44}
              state={creatureState}
              visible={visible}
              animateInRoster
              glance={glance}
              completedRunId={props.completedRunId}
            />
            {props.requestCount > 1 ? (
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
                  {String(props.requestCount)}
                </Text>
              </View>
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
            <View className="min-w-0 flex-row items-center gap-1.5">
              <DuetScopeIcons environmentId={props.environmentId} scope={scope} tokens={tokens} />
              {preview ? (
                <Text
                  className="min-w-0 flex-1 text-[13px]"
                  style={{ color: selected ? tokens.cardMuted : tokens.muted }}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {preview}
                </Text>
              ) : null}
            </View>
          </View>
        </Pressable>
      </Menu>
    </View>
  );
}
