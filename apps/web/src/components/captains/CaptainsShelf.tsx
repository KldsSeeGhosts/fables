/* oxlint-disable t3code/no-styled-raw-controls -- The Captains section label doubles as the overview link and matches the Threads label beside it. */
import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { parseScopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  captainAssignmentAttention,
  captainAssignmentAttentionKey,
  captainConversationKeys,
  captainResultsAwaitingReview,
  selectOlderCaptainRequest,
  type CaptainAssignmentCard,
  type CaptainAssignmentIndex,
  type CaptainInboxItem,
  fleetChorusCaptain,
  fleetChorusStateLabel,
  withoutStoredChoruses,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import {
  resolveEnvironmentMachineKind,
  type Captain,
  type ContextMenuSource,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type FleetChorusState,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages, Var, plural, part as gtPart } from "gt-react";
import {
  ClockIcon,
  EllipsisIcon,
  FoldersIcon,
  LayersIcon,
  ListTodoIcon,
  UnplugIcon,
  PlusIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { useDuetNavigation } from "../../hooks/useDuetNavigation";
import { isDuetShellEnabled } from "../../hooks/duetShell";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { readLocalApi } from "../../localApi";
import { hasStartupMark, markStartup } from "../../lib/startupTiming";
import { cn } from "../../lib/utils";
import {
  captainActivityKey,
  useCaptainActivity,
  captainShelfActivity,
  captainShelfStatusRank,
  useCaptainShelfAttention,
  useCaptainShelfRequestItems,
  useCaptainShelfStatusRanks,
  type CaptainShelfActivity,
} from "../../state/captainActivity";
import { useProjects } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { soloSource, useFocusSolo } from "../../state/soloInbox";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectFavicon } from "../ProjectFavicon";
import { RelativeTime } from "../RelativeTime";
import { ThreadHoverCard, ThreadHoverCardPopup } from "../ThreadHoverCard";
import { Button, ContentButton } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";
import {
  RelativeTimeLabel as SidebarRelativeTimeLabel,
  SIDEBAR_STATUSES,
} from "../sidebar/SidebarThreadRow";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CaptainAvatar } from "./CaptainAvatar";
import { ChorusSkyMotion, observeSkyBadge } from "./ChorusSkyMotion";
import { SoloMoon, useProviderInstanceDriver } from "../chat/SoloMoon";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import { CaptainTaskRing } from "./CaptainTaskRing";
import { openThreadDetails } from "../chat/threadDetailsTab";
import { CaptainProfileDialogs, useCaptainProfile } from "./CaptainBriefPanel";
import { CaptainEditorDialog } from "./CaptainEditorDialog";
import { useDuetPrewarm } from "./duetWarmCache";
import {
  useCaptainAssignments,
  useCaptainDestinations,
  useCaptainEnvironments,
  useFleetChorus,
} from "./captainsDirectory";
import { linkedThreadRouteParams } from "../../linkedThreadSurface";
import {
  moveDuet,
  orderDuets,
  type DuetMoveDirection,
} from "@t3tools/client-runtime/state/duet-order";

/** Thread keys of Captain conversations, which the shelf lists instead of their project. */
export function useCaptainConversationKeys(): ReadonlySet<string> {
  const { supporting, results } = useCaptainEnvironments();
  const joined = captainConversationKeys(
    supporting.map(({ environmentId }, index) => ({
      environmentId,
      captains: AsyncResult.getOrElse(results[index]!, () => null)?.captains ?? [],
    })),
  );
  return joined === "" ? NO_CAPTAIN_CONVERSATIONS : new Set(joined.split("\n"));
}

const NO_CAPTAIN_CONVERSATIONS: ReadonlySet<string> = new Set();
const NO_HIDDEN_ROWS: ReadonlySet<string> = new Set();
const NO_REQUEST_ENVIRONMENTS: Parameters<typeof useCaptainShelfRequestItems>[0] = [];
const DUET_ORDER_STORAGE_KEY = "t3code:sidebar:duet-order";
const DUET_ORDER_SCHEMA = Schema.Array(Schema.String);
const DUET_DRAG_MODIFIERS = [restrictToVerticalAxis, restrictToFirstScrollableAncestor];
const DUET_POINTER_ACTIVATION = { activationConstraint: { distance: 6 } };

const duetRowKey = (environmentId: EnvironmentId, captain: Pick<Captain, "id">) =>
  `${environmentId}:${captain.id}`;

class DuetPointerSensor extends PointerSensor {
  static override activators: typeof PointerSensor.activators = [
    {
      eventName: "onPointerDown",
      handler: ({ nativeEvent: event }, { onActivation }) => {
        // Control+primary click is macOS's context-menu gesture. A native menu can
        // consume its release, so it must never leave a pending row drag behind.
        if (!event.isPrimary || event.button !== 0 || event.ctrlKey) return false;
        onActivation?.({ event });
        return true;
      },
    },
  ];
}

/** A 6px status dot with an optional count for requests that need the user. */
function DuetLiveCount({
  tone,
  count,
  partial = false,
  label,
}: {
  tone: "working" | "needs-input";
  count?: number | undefined;
  /** The count is a lower bound: a server left some of it unloaded. */
  partial?: boolean;
  label: string;
}) {
  return (
    <span
      data-duet-live={tone}
      aria-label={label}
      className={cn(
        "flex shrink-0 items-center gap-1 text-caption tabular-nums",
        tone === "working" ? "text-(--duet-working-text)" : "text-(--duet-needs-input-text)",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          tone === "working" ? "bg-(--duet-working)" : "bg-(--duet-needs-input-ring)",
        )}
      />
      {count !== undefined ? <span aria-hidden>{partial ? `${count}+` : count}</span> : null}
    </span>
  );
}

type CaptainActivity = {
  primary?: EnvironmentThreadShell | undefined;
  children?: ReadonlyArray<EnvironmentThreadShell> | undefined;
};

type ScopedProject = ReturnType<typeof useProjects>[number];

const SCOPE_ICON_LIMIT = 3;
const scopeTile =
  "flex size-3.5 shrink-0 items-center justify-center rounded-model-tag bg-muted text-micro leading-none text-muted-foreground";

function ScopeIconTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * A Duet's scope as small project icons: up to three, else two and a "+N" tile. An empty scope
 * is the whole workspace, drawn as one icon.
 */
function DuetScopeIcons({
  scoped,
  total,
}: {
  scoped: ReadonlyArray<ScopedProject>;
  total: number;
}) {
  const gt = useGT();
  if (total === 0) {
    const all = gt`All workspace`;
    return (
      <ScopeIconTooltip label={all}>
        <span role="img" aria-label={all} className={scopeTile}>
          <LayersIcon aria-hidden className="size-2.5" />
        </span>
      </ScopeIconTooltip>
    );
  }
  const shown = scoped.slice(0, total > SCOPE_ICON_LIMIT ? SCOPE_ICON_LIMIT - 1 : SCOPE_ICON_LIMIT);
  const extra = total - shown.length;
  return (
    <span data-duet-scope-icons="" className="flex shrink-0 items-center gap-1">
      {shown.map((project) => (
        <ScopeIconTooltip key={project.id} label={project.title}>
          <span role="img" aria-label={project.title} className="flex shrink-0">
            <ProjectFavicon project={project} className="size-3.5 shrink-0" />
          </span>
        </ScopeIconTooltip>
      ))}
      {extra > 0 ? (
        <span
          role="img"
          aria-label={gt`${plural({ count: extra }, { one: gtPart`${{ count: extra }} more project`, other: gtPart`${{ count: extra }} more projects` })}`}
          className={cn(scopeTile, "w-auto min-w-3.5 px-0.5")}
        >
          +{extra}
        </span>
      ) : null}
    </span>
  );
}

/** The Duet's Solos as mini-moons; the row's status and accessible name keep the words. */
function DuetSoloMoons({
  environmentId,
  solos,
  offline,
}: {
  environmentId: EnvironmentId;
  solos: CaptainShelfActivity["solos"];
  offline: boolean;
}) {
  if (solos.length === 0) return null;
  return (
    <span data-duet-solo-moons="" aria-hidden className="flex shrink-0 items-center gap-1">
      {solos.map((solo) => (
        <ShelfSoloMoon key={solo.id} environmentId={environmentId} solo={solo} offline={offline} />
      ))}
    </span>
  );
}

function ShelfSoloMoon({
  environmentId,
  solo,
  offline,
}: {
  environmentId: EnvironmentId;
  solo: CaptainShelfActivity["solos"][number];
  offline: boolean;
}) {
  const driver = useProviderInstanceDriver(environmentId, solo.providerInstanceId);
  return (
    <SoloMoon
      driver={driver}
      state={soloMoonState(offline ? "offline" : solo.status)}
      className="size-3.5"
    />
  );
}

/** The emblem's needs-you count; the static emblem no longer shows waiting by itself. */
function DuetRequestCount({ count }: { count: number }) {
  return count > 0 ? (
    <span
      aria-hidden
      key={count}
      ref={observeSkyBadge}
      data-duet-request-count={count}
      className="absolute -start-1 -bottom-1 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-(--duet-needs-input) px-1 text-micro leading-none text-(--duet-badge-ink) tabular-nums ring-2 ring-sidebar"
    >
      {count}
    </span>
  ) : null;
}

function DuetChannelRow({
  captain,
  environmentId,
  label,
  machineKind = "server",
  attention,
  working,
  archived,
  status,
  activityUnknown,
  selected,
  activity,
  fleetState,
  requestCount,
  oldestRequest,
  onOpenThread,
  onMenu,
  onOpen,
  children,
}: {
  captain: Captain;
  environmentId: EnvironmentId;
  label: string | undefined;
  machineKind?: EnvironmentMachineKind | undefined;
  attention: number;
  working: boolean;
  archived: boolean;
  status: string;
  activityUnknown: boolean;
  selected: boolean;
  activity: CaptainShelfActivity;
  fleetState?: FleetChorusState | undefined;
  /** Requests and results waiting on the user for this Duet. */
  requestCount: number;
  /** Opens the oldest request; the status label becomes its button. */
  oldestRequest?: CaptainInboxItem | undefined;
  onOpenThread: (threadRef: ScopedThreadRef, request?: string | null) => void;
  onMenu: (position: { x: number; y: number }, source: ContextMenuSource) => void;
  onOpen: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const { name } = captain;
  const projects = useProjects();
  const { backgroundTasks, childCount, leadTitle, primaryTask, lastActiveAt, failurePreview } =
    activity;
  const offline = !archived && activityUnknown && fleetState === undefined;
  const requestKind =
    !archived && !offline && (oldestRequest?.kind === "approval" || oldestRequest?.kind === "input")
      ? oldestRequest.kind
      : undefined;
  const waiting =
    !archived && !offline && (attention > 0 || requestCount > 0 || requestKind !== undefined);
  const busy = !archived && !offline && !waiting && working;
  const statusKind = waiting
    ? (requestKind ?? (activity.status === "approval" ? "approval" : "input"))
    : archived || offline
      ? "quiet"
      : activity.status;
  const statusStyle = statusKind === "quiet" ? null : (SIDEBAR_STATUSES[statusKind] ?? null);
  const rowKey = duetRowKey(environmentId, captain);
  const isChorus = captain.kind === "chorus";
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: rowKey,
    disabled: archived || isChorus,
  });
  const prewarm = useDuetPrewarm(
    isChorus ? null : scopeThreadRef(environmentId, captain.primaryThreadId),
  );
  const handleContextMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    onMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };

  const scoped = projects.filter(
    (project) =>
      project.environmentId === environmentId && captain.scopedProjectIds.includes(project.id),
  );
  const message = useMessages();
  const requestStatus =
    requestKind === undefined
      ? undefined
      : message(SIDEBAR_STATUSES[requestKind]?.label ?? msg("Needs you"));
  const rowStatus =
    waiting && !isChorus ? gt({ context: "Duet status" })`Needs you` : (requestStatus ?? status);
  const projectCount = captain.scopedProjectIds.length;
  const scope =
    fleetState !== undefined
      ? fleetChorusStateLabel(fleetState, message)
      : projectCount === 0
        ? gt`All workspace`
        : projectCount === 1
          ? (scoped[0]?.title ?? gt`1 project`)
          : gt`${{ count: projectCount }} projects`;
  const liveTitle = [oldestRequest?.title, leadTitle, isChorus ? undefined : primaryTask].find(
    (title) => title && title !== name,
  );
  const lead = busy && childCount > 0 ? gt`${{ count: childCount }} running` : null;
  const role = captain.role.trim();
  const details = (
    archived
      ? []
      : [
          lead,
          liveTitle,
          ...(label === undefined ? [] : [label]),
          ...(waiting || busy ? [] : [scope, role]),
        ]
  ).filter((part): part is string => !!part);
  const accessibleLabel =
    fleetState !== undefined && fleetState !== "ready"
      ? gt`${{ name }}, ${{ status: scope }}`
      : details.length === 0
        ? gt`${{ name }}, ${{ status: rowStatus }}`
        : gt`${{ name }}, ${{ status: rowStatus }}, ${{ detail: details.join(", ") }}`;
  const statusColor = waiting
    ? "text-(--duet-needs-input-text)"
    : busy
      ? "text-(--duet-working-text)"
      : statusKind === "done"
        ? "text-(--duet-ready-text)"
        : statusKind === "failed"
          ? "text-(--duet-failed-text)"
          : (statusStyle?.className ?? "text-muted-foreground");
  const showStatus = archived || activityUnknown || statusKind !== "quiet";
  // The label is a sibling button over the row, so the row itself stays one button.
  const requestButton = requestKind !== undefined && oldestRequest !== undefined;

  return (
    <li
      ref={setNodeRef}
      {...prewarm}
      data-duet-channel-card=""
      data-fleet-chorus={fleetState === undefined ? undefined : ""}
      data-duet-waiting-key={requestCount > 0 && !archived ? rowKey : undefined}
      className={cn(
        "group/captain-row relative flex items-center",
        isDragging && "z-20 rounded-lg bg-sidebar shadow-lg",
      )}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      {fleetState === undefined ? null : (
        <span
          aria-hidden
          className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-(--warning)/70"
        />
      )}
      <Tooltip>
        <TooltipTrigger
          render={
            <ContentButton
              variant="duet-channel"
              {...listeners}
              aria-current={selected ? "page" : undefined}
              aria-label={accessibleLabel}
              aria-disabled={fleetState !== undefined && fleetState !== "ready" ? true : undefined}
              onClick={onOpen}
              onContextMenu={handleContextMenu}
              onKeyDown={openContextMenuFromKeyboard}
            />
          }
        >
          <span className="relative flex shrink-0">
            <CaptainAvatar
              avatar={captain.avatar}
              kind={captain.kind}
              size="sidebar"
              captainId={captain.id}
              state={
                archived
                  ? "archived"
                  : offline
                    ? "offline"
                    : waiting
                      ? "waiting"
                      : busy
                        ? "working"
                        : activity.failed
                          ? "failed"
                          : "idle"
              }
            />
            {waiting ? <DuetRequestCount count={Math.max(requestCount, 1)} /> : null}
          </span>
          <span className="grid min-w-0 flex-1 content-center gap-0.5">
            <span className="flex h-[18px] min-w-0 items-center gap-1.5">
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-label",
                  archived && "text-muted-foreground",
                )}
              >
                {name}
              </span>
              {showStatus ? (
                <span
                  data-duet-live={statusKind === "quiet" ? undefined : statusKind}
                  data-duet-offline={offline ? "" : undefined}
                  className={cn("shrink-0 text-meta", statusColor, requestButton && "invisible")}
                >
                  {rowStatus}
                </span>
              ) : lastActiveAt !== undefined ? (
                <span className="shrink-0 text-meta text-muted-foreground tabular-nums">
                  <SidebarRelativeTimeLabel timestamp={lastActiveAt} />
                </span>
              ) : null}
            </span>
            <span className="flex h-4 min-w-0 items-center gap-1.5">
              {archived ? null : fleetState !== undefined ? (
                <>
                  <FoldersIcon aria-hidden className="size-3 shrink-0 text-icon-muted" />
                  <span className="min-w-0 truncate text-meta text-muted-foreground">{scope}</span>
                </>
              ) : (
                <>
                  <DuetScopeIcons scoped={scoped} total={projectCount} />
                  <DuetSoloMoons
                    environmentId={environmentId}
                    solos={activity.solos}
                    offline={offline}
                  />
                </>
              )}
            </span>
          </span>
        </TooltipTrigger>
        <ThreadHoverCardPopup side="right" align="start" sideOffset={8} className="w-64">
          <ThreadHoverCard title={name}>
            <div
              className={cn(
                "flex min-w-0 items-center gap-2",
                waiting
                  ? "text-(--duet-needs-input-text)"
                  : busy
                    ? "text-(--duet-working-text)"
                    : statusStyle !== null
                      ? statusStyle.className
                      : "text-foreground/75",
              )}
            >
              {waiting ? (
                <CaptainTaskRing status="needs-input" className="size-3" />
              ) : busy ? (
                <CaptainTaskRing status="working" className="size-3" />
              ) : statusStyle !== null ? (
                <statusStyle.Icon aria-hidden className="size-3 shrink-0" />
              ) : null}
              <span className="min-w-0 truncate">{lead ?? requestStatus ?? status}</span>
            </div>
            {liveTitle ? (
              <div className="min-w-0 truncate text-foreground/75">{liveTitle}</div>
            ) : null}
            {statusKind === "failed" && failurePreview ? (
              <div className="min-w-0 line-clamp-2">{failurePreview}</div>
            ) : null}
            {role !== "" ? <div className="min-w-0 line-clamp-2">{role}</div> : null}
            {fleetState === undefined && projectCount > 0 ? (
              <div data-duet-hover-projects="" className="grid min-w-0 gap-1">
                {projectCount > 1 ? <div>{scope}</div> : null}
                {scoped.map((project) => (
                  <div key={project.id} className="flex min-w-0 items-center gap-2">
                    <ProjectFavicon project={project} className="size-3 shrink-0" />
                    <span className="min-w-0 truncate">{project.title}</span>
                  </div>
                ))}
                {projectCount > scoped.length ? (
                  <div className="flex min-w-0 items-center gap-2">
                    <FoldersIcon aria-hidden className="size-3 shrink-0" />
                    <span className="min-w-0 truncate">
                      {gt`${plural({ count: projectCount - scoped.length }, { one: gtPart`${{ count: projectCount - scoped.length }} more project`, other: gtPart`${{ count: projectCount - scoped.length }} more projects` })}`}
                    </span>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                {fleetState === undefined ? (
                  <LayersIcon aria-hidden className="size-3 shrink-0" />
                ) : (
                  <FoldersIcon aria-hidden className="size-3 shrink-0" />
                )}
                <span className="min-w-0 truncate">{scope}</span>
              </div>
            )}
            {label !== undefined ? (
              <div className="flex min-w-0 items-center gap-2">
                <EnvironmentMachineIcon
                  aria-hidden
                  kind={machineKind}
                  className="size-3 shrink-0 stroke-muted-foreground"
                />
                <span className="min-w-0 truncate">{label}</span>
              </div>
            ) : null}
            {backgroundTasks > 0 ? (
              <div className="flex min-w-0 items-center gap-2">
                <ListTodoIcon aria-hidden className="size-3 shrink-0" />
                <span className="min-w-0 truncate">
                  {gt`${plural({ count: backgroundTasks }, { one: gtPart`${{ count: backgroundTasks }} background task`, other: gtPart`${{ count: backgroundTasks }} background tasks` })}`}
                </span>
              </div>
            ) : null}
            {archived && captain.archivedAt !== null ? (
              <div className="flex min-w-0 items-center gap-2">
                <ClockIcon aria-hidden className="size-3 shrink-0" />
                <T>
                  Archived{" "}
                  <Var>
                    <RelativeTime timestamp={captain.archivedAt} />
                  </Var>
                </T>
              </div>
            ) : lastActiveAt !== undefined ? (
              <div className="flex min-w-0 items-center gap-2">
                <ClockIcon aria-hidden className="size-3 shrink-0" />
                <T>
                  Active{" "}
                  <Var>
                    <RelativeTime timestamp={lastActiveAt} />
                  </Var>
                </T>
              </div>
            ) : null}
          </ThreadHoverCard>
        </ThreadHoverCardPopup>
      </Tooltip>
      {requestButton ? (
        <DuetRequestButton
          item={oldestRequest}
          captain={captain}
          onOpen={onOpenThread}
          className={cn(
            "absolute end-2 top-1 h-[18px] rounded-row text-meta hover:underline",
            statusColor,
          )}
        >
          {rowStatus}
        </DuetRequestButton>
      ) : null}
      {children}
    </li>
  );
}

const CaptainShelfRow = memo(function CaptainShelfRow({
  captain,
  environmentId,
  label,
  machineKind,
  attention,
  working,
  activity,
  selected,
  fleetState,
  activityUnknown = false,
  requestCount = 0,
  oldestRequest,
  canMoveUp = false,
  canMoveDown = false,
  onMove,
  onOpen,
}: {
  captain: Captain;
  environmentId: EnvironmentId;
  label?: string;
  machineKind?: EnvironmentMachineKind | undefined;
  attention: number;
  working: boolean;
  activity: CaptainShelfActivity;
  selected: boolean;
  fleetState?: FleetChorusState | undefined;
  /** The row has no live view of this Captain's work, as for a Chorus seen only by relay. */
  activityUnknown?: boolean | undefined;
  requestCount?: number | undefined;
  /** The request the status label opens. */
  oldestRequest?: CaptainInboxItem | undefined;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onMove?: ((key: string, direction: DuetMoveDirection) => void) | undefined;
  onOpen: (threadRef: ScopedThreadRef, request?: string | null) => void;
}) {
  const gt = useGT();
  const message = useMessages();
  const isDuet = isDuetShellEnabled();
  const threadRef = scopeThreadRef(environmentId, captain.primaryThreadId);
  const openProfile = () => {
    openThreadDetails(threadRef);
    onOpen(threadRef);
  };
  const profile = useCaptainProfile({
    captain,
    environmentId,
    onDelete: () => {},
  });
  const { current, archived, pending, canUpdate } = profile;
  const openDuetMenu = (position: { x: number; y: number }, source: ContextMenuSource) => {
    const api = readLocalApi();
    if (!api) return;
    void (async () => {
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            { id: "open-profile", label: gt`Open profile` },
            { id: "memory", label: gt`Memory` },
            {
              id: "customize",
              label: current.kind === "chorus" ? gt`Customize Chorus` : gt`Customize Duet`,
              disabled: !canUpdate,
              separatorBefore: true,
            },
            ...(current.kind === "chorus"
              ? []
              : [
                  { id: "move-up" as const, label: gt`Move up`, disabled: !canMoveUp },
                  { id: "move-down" as const, label: gt`Move down`, disabled: !canMoveDown },
                ]),
            {
              id: "archive",
              label: archived ? gt`Restore` : gt`Archive`,
              disabled: pending || !profile.canArchive,
            },
            {
              id: "delete",
              label: gt`Delete`,
              destructive: true,
              disabled: pending || !profile.canDelete,
              separatorBefore: true,
            },
          ],
          position,
          source,
        ),
      );
      if (!profile.isCurrent() || clicked._tag === "Failure" || clicked.value === null) return;
      switch (clicked.value) {
        case "open-profile":
          openProfile();
          return;
        case "memory":
          profile.edit("memory");
          return;
        case "customize":
          profile.edit();
          return;
        case "move-up":
          onMove?.(duetRowKey(environmentId, captain), "up");
          return;
        case "move-down":
          onMove?.(duetRowKey(environmentId, captain), "down");
          return;
        case "archive":
          void profile.changeArchive();
          return;
        case "delete":
          profile.requestDelete();
      }
    })();
  };
  const status = archived
    ? gt`Archived`
    : activityUnknown
      ? fleetState === undefined
        ? gt({ context: "Duet status: its machine is unreachable" })`Offline`
        : gt`Activity unknown`
      : activity.status === "working"
        ? gt({ context: "Duet status" })`Working`
        : activity.status === "quiet"
          ? gt`Ready`
          : message(SIDEBAR_STATUSES[activity.status]?.label ?? msg("Working"));
  const reachability = fleetState === undefined ? null : fleetChorusStateLabel(fleetState, message);
  const rowStatus = fleetState === "ready" ? status : (reachability ?? status);
  const avatarState = archived
    ? "archived"
    : (fleetState === undefined ? activityUnknown : fleetState !== "ready")
      ? "offline"
      : attention > 0
        ? "waiting"
        : working
          ? "working"
          : activity.failed
            ? "failed"
            : "idle";
  const menu = (
    <Menu>
      <MenuTrigger
        render={<Button size="icon-xs" variant="ghost" />}
        aria-label={gt`Actions for ${{ name: current.name }}`}
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={openProfile}>
          <T>Open profile</T>
        </MenuItem>
        <MenuItem onClick={() => profile.edit("memory")}>
          <T>Memory</T>
        </MenuItem>
        <MenuSeparator />
        <MenuItem disabled={!canUpdate} onClick={() => profile.edit()}>
          {isDuet ? (
            current.kind === "chorus" ? (
              <T>Customize Chorus</T>
            ) : (
              <T>Customize Duet</T>
            )
          ) : (
            <T>Edit Duet</T>
          )}
        </MenuItem>
        {isDuet && onMove && current.kind !== "chorus" ? (
          <>
            <MenuItem
              disabled={!canMoveUp}
              onClick={() => onMove(duetRowKey(environmentId, captain), "up")}
            >
              <T>Move up</T>
            </MenuItem>
            <MenuItem
              disabled={!canMoveDown}
              onClick={() => onMove(duetRowKey(environmentId, captain), "down")}
            >
              <T>Move down</T>
            </MenuItem>
          </>
        ) : null}
        <MenuItem
          disabled={pending || !profile.canArchive}
          onClick={() => void profile.changeArchive()}
        >
          {isDuet ? (
            archived ? (
              <T>Restore</T>
            ) : (
              <T>Archive</T>
            )
          ) : archived ? (
            <T>Restore Duet</T>
          ) : (
            <T>Archive Duet</T>
          )}
        </MenuItem>
        {profile.canDelete ? (
          <>
            <MenuSeparator />
            <MenuItem variant="destructive" disabled={pending} onClick={profile.requestDelete}>
              {isDuet ? <T>Delete</T> : <T>Delete Duet</T>}
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );

  if (isDuet) {
    return (
      <DuetChannelRow
        captain={current}
        environmentId={environmentId}
        label={label}
        machineKind={machineKind}
        attention={attention}
        working={working}
        archived={archived}
        status={status}
        activityUnknown={activityUnknown}
        selected={selected}
        activity={activity}
        fleetState={fleetState}
        requestCount={requestCount}
        oldestRequest={oldestRequest}
        onOpenThread={onOpen}
        onMenu={fleetState === undefined ? openDuetMenu : () => {}}
        onOpen={() => onOpen(threadRef)}
      >
        {profile.editing !== null || profile.error !== null || profile.confirmDelete ? (
          <CaptainProfileDialogs profile={profile} />
        ) : null}
      </DuetChannelRow>
    );
  }

  return (
    <li
      className={cn(
        "group/captain-row relative flex items-center",
        fleetState !== undefined && "border-s-2 border-(--warning)/70",
        selected && "surface-sidebar-row-selected rounded-row",
      )}
    >
      <ContentButton
        variant="inset-row-multiline"
        aria-current={selected ? "page" : undefined}
        aria-label={
          fleetState === "ready" && reachability !== null
            ? gt`${{ name: current.name }}, ${{ status }}, ${{ detail: reachability }}`
            : gt`${{ name: current.name }}, ${{ status: rowStatus }}`
        }
        aria-disabled={fleetState !== undefined && fleetState !== "ready" ? true : undefined}
        onClick={() => onOpen(threadRef)}
      >
        <CaptainAvatar avatar={current.avatar} kind={current.kind} state={avatarState} />
        <span className="grid min-w-0 flex-1">
          <span className="truncate text-label">{current.name}</span>
          <span
            className={cn(
              "truncate text-micro",
              !archived && attention > 0
                ? "text-warning-foreground"
                : !archived && working
                  ? "text-info-foreground"
                  : "text-muted-foreground",
            )}
          >
            {rowStatus}
          </span>
          {fleetState === "ready" ? (
            <span className="truncate text-micro text-muted-foreground">{reachability}</span>
          ) : null}
        </span>
        {label ? (
          <span className="max-w-20 truncate text-micro text-muted-foreground">{label}</span>
        ) : null}
      </ContentButton>
      <div className="shrink-0 opacity-0 transition-opacity group-focus-within/captain-row:opacity-100 group-hover/captain-row:opacity-100">
        {fleetState === undefined ? menu : null}
      </div>
      {profile.editing !== null || profile.error !== null || profile.confirmDelete ? (
        <CaptainProfileDialogs profile={profile} />
      ) : null}
    </li>
  );
});

const EMPTY_ACTIVITY = captainShelfActivity({ attention: 0, working: false });

type CaptainShelfRowProps = Parameters<typeof CaptainShelfRow>[0];

/** A row that reads its Captain's activity itself, so that activity re-renders only this row. */
const LiveCaptainShelfRow = memo(function LiveCaptainShelfRow({
  activityKey,
  remoteAttention,
  activityUnknown = false,
  ...props
}: Omit<CaptainShelfRowProps, "attention" | "working" | "activity"> & {
  activityKey: string;
  remoteAttention: number;
}) {
  const live = useCaptainActivity(activityKey);
  const activity = live ?? EMPTY_ACTIVITY;
  return (
    <CaptainShelfRow
      {...props}
      attention={(activityUnknown ? 0 : (live?.attention ?? 0)) + remoteAttention}
      working={!activityUnknown && activity.working}
      activity={
        remoteAttention > 0 && activity.status !== "approval"
          ? { ...activity, status: "input" }
          : activity
      }
      activityUnknown={activityUnknown || live === null}
    />
  );
});

function CaptainShelfAttention({
  keys,
  waitingKeys,
  count,
}: {
  keys: string;
  waitingKeys: string;
  count: number;
}) {
  const gt = useGT();
  const attention = count + useCaptainShelfAttention(keys, waitingKeys);
  return attention > 0 ? (
    <DuetLiveCount
      tone="needs-input"
      count={attention}
      label={gt`${plural({ count: attention }, { one: gtPart`${{ count: attention }} Duet needs input`, other: gtPart`${{ count: attention }} Duets need input` })}`}
    />
  ) : null;
}

interface DuetNavigation {
  /** Recorded results that wait on the user's review. */
  readonly assignments: CaptainAssignmentIndex | null;
  readonly reviews: ReadonlyArray<CaptainAssignmentCard>;
}

type ChorusMedallionProps = {
  captain: Captain;
  environmentId: EnvironmentId;
  fleetState: FleetChorusState | undefined;
  activity: CaptainShelfActivity;
  activityUnknown: boolean;
  requestCount: number;
  oldestRequest: CaptainInboxItem | undefined;
  onOpenThread: (threadRef: ScopedThreadRef, request?: string | null) => void;
  selected: boolean;
  onOpen: () => void;
};

const chorusBadge =
  "absolute -end-0.75 -bottom-0.75 flex size-4.5 items-center justify-center rounded-full ring-2 ring-sidebar";

function ChorusMedallion({
  captain,
  environmentId,
  fleetState,
  activity,
  activityUnknown,
  requestCount,
  oldestRequest,
  onOpenThread,
  selected,
  onOpen,
}: ChorusMedallionProps) {
  const gt = useGT();
  const message = useMessages();
  const homeLabel = useEnvironment(environmentId)?.label;
  const ready = fleetState === undefined || fleetState === "ready";
  const requestKind = oldestRequest?.kind;
  const kind = ready
    ? requestKind === "approval" || requestKind === "input"
      ? requestKind
      : activity.status
    : "quiet";
  const waiting = kind === "approval" || kind === "input";
  const status = !ready
    ? fleetChorusStateLabel(fleetState, message)
    : activityUnknown && !waiting
      ? gt`Activity unknown`
      : kind === "working"
        ? gt({ context: "Duet status" })`Working`
        : kind === "quiet"
          ? gt`Ready`
          : message(SIDEBAR_STATUSES[kind]?.label ?? msg("Working"));
  const StatusIcon = kind === "quiet" ? null : (SIDEBAR_STATUSES[kind]?.Icon ?? null);
  const badge =
    fleetState === "offline" ? (
      <span
        data-chorus-badge="offline"
        className={cn(
          chorusBadge,
          "bg-sidebar text-dim-foreground inset-ring inset-ring-(--duet-hairline,var(--border))",
        )}
      >
        <UnplugIcon aria-hidden className="size-[11px]" />
      </span>
    ) : !ready ? (
      <span
        data-chorus-badge="warning"
        className={cn(
          chorusBadge,
          "bg-sidebar text-micro leading-none text-warning-foreground inset-ring inset-ring-(--duet-hairline,var(--border))",
        )}
      >
        !
      </span>
    ) : waiting ? (
      <span
        key={requestCount}
        ref={observeSkyBadge}
        data-chorus-badge={kind}
        className={cn(
          chorusBadge,
          "bg-(--duet-needs-input) text-micro leading-none text-(--duet-badge-ink) tabular-nums",
        )}
      >
        {Math.max(requestCount, 1)}
      </span>
    ) : null;
  return (
    // The shooting star's band bleeds past the group's inset to the sidebar edges.
    <div
      data-sidebar-row="shelf:chorus"
      className="relative -mx-(--sidebar-content-inset) -mt-(--sidebar-content-inset) px-(--sidebar-content-inset) pt-(--sidebar-content-inset)"
    >
      <ChorusSkyMotion
        online={ready}
        activity={
          activityUnknown || !ready
            ? null
            : activity.working
              ? `working:${activity.childCount}`
              : activity.status === "done"
                ? "answered"
                : null
        }
      />
      <div className="relative mx-2.5 mt-1 mb-2 h-24 overflow-hidden rounded-xl">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-current={selected ? "page" : undefined}
                aria-label={gt`${{ name: captain.name }}, ${{ status }}`}
                aria-disabled={ready ? undefined : true}
                onClick={onOpen}
                className="relative flex size-full cursor-pointer flex-col items-center pt-2.5 outline-none hover:bg-sidebar-row-hover/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-(--duet-row-active)/60"
              />
            }
          >
            <span className="relative flex">
              <CaptainAvatar
                avatar={captain.avatar}
                kind={captain.kind}
                size="profile"
                captainId={captain.id}
                idleRepeat
                state={
                  !ready
                    ? "offline"
                    : waiting
                      ? "waiting"
                      : kind === "working"
                        ? "working"
                        : activity.failed
                          ? "failed"
                          : "idle"
                }
              />
              {oldestRequest === undefined ? badge : null}
            </span>
            <span
              className={cn(
                "mt-1.5 max-w-40 truncate text-label",
                ready ? "text-foreground" : "text-dim-foreground",
              )}
            >
              {captain.name}
            </span>
          </TooltipTrigger>
          <ThreadHoverCardPopup side="right" align="start" sideOffset={8} className="w-56">
            <ThreadHoverCard title={captain.name}>
              <div className="flex min-w-0 items-center gap-2 text-foreground/75">
                {StatusIcon ? <StatusIcon aria-hidden className="size-3 shrink-0" /> : null}
                <span className="min-w-0 truncate">{status}</span>
              </div>
              {homeLabel ? (
                <div className="min-w-0 truncate">{gt`Chorus runs on ${{ machine: homeLabel }}`}</div>
              ) : null}
              {activity.leadTitle && activity.leadTitle !== captain.name ? (
                <div className="min-w-0 truncate">{activity.leadTitle}</div>
              ) : null}
            </ThreadHoverCard>
          </ThreadHoverCardPopup>
        </Tooltip>
        {oldestRequest !== undefined ? (
          <span className="pointer-events-none absolute inset-x-0 top-2.5 flex justify-center">
            <span className="relative size-14">
              <DuetRequestButton
                item={oldestRequest}
                captain={captain}
                onOpen={onOpenThread}
                className="pointer-events-auto absolute -end-0.75 -bottom-0.75 size-4.5 rounded-full [&>span]:inset-0"
              >
                {badge}
              </DuetRequestButton>
            </span>
          </span>
        ) : null}
      </div>
    </div>
  );
}

function LiveChorusMedallion({
  activityKey,
  ...props
}: Omit<ChorusMedallionProps, "activity" | "activityUnknown"> & { activityKey: string }) {
  const live = useCaptainActivity(activityKey);
  return (
    <ChorusMedallion {...props} activity={live ?? EMPTY_ACTIVITY} activityUnknown={live === null} />
  );
}

/** Opens a Duet's oldest request, in place or through its host's link for a remote worker. */
function DuetRequestButton({
  item,
  captain,
  onOpen,
  className,
  children,
}: {
  item: CaptainInboxItem;
  captain: Captain;
  onOpen: (threadRef: ScopedThreadRef, request?: string | null) => void;
  className: string;
  children: ReactNode;
}) {
  const gt = useGT();
  const remote = item.environmentId !== item.threadRef.environmentId;
  const source = soloSource(item);
  const parent = scopeThreadRef(item.environmentId, source ?? captain.primaryThreadId);
  const focus = useFocusSolo(parent);
  const linked = useLinkedThreadOpener(
    parent,
    remote ? { ...item.threadRef, label: item.title } : undefined,
    item.title,
  );
  return (
    <button
      type="button"
      data-duet-open-request={item.kind}
      aria-label={gt`Open the oldest request for ${{ name: captain.name }}`}
      onClick={() => {
        if (source && item.decisionTarget) {
          focus({ target: item.decisionTarget });
          onOpen(parent);
        } else if (linked?.mode === "linked") linked.open("main");
        else onOpen(item.threadRef, item.requestId);
      }}
      className={cn(
        "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** A static reminder at the list's foot while a waiting Duet is scrolled out of view. */
function DuetHiddenWaitingPill({ count, onReveal }: { count: number; onReveal: () => void }) {
  const gt = useGT();
  return (
    <div className="pointer-events-none sticky bottom-0 z-10 h-8">
      <div className="absolute inset-x-0 bottom-2 flex justify-center">
        <button
          type="button"
          data-duet-hidden-waiting={count}
          onClick={onReveal}
          className="pointer-events-auto flex h-6 cursor-pointer items-center gap-1.5 rounded-full border border-(--duet-hairline) bg-sidebar px-2.5 text-meta text-(--duet-needs-input-text) shadow-sm outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span aria-hidden className="size-1.5 rounded-full bg-(--duet-needs-input-ring)" />
          {gt`${{ count }} needs you`}
        </button>
      </div>
    </div>
  );
}

/**
 * Captains are the sidebar's one channel list: the header opens the Captains overview, and each
 * row opens that Captain's conversation.
 */
export function CaptainShelfList({
  rows,
  activeThread,
  attention: attentionTotal,
  overviewActive = false,
  onOpen,
  onOpenOverview,
  onCreate,
  navigation,
}: {
  rows: ReadonlyArray<
    {
      environmentId: EnvironmentId;
      label?: string;
      machineKind?: EnvironmentMachineKind | undefined;
      captain: Captain;
      attention: number;
      working: boolean;
      fleetState?: FleetChorusState | undefined;
      activityUnknown?: boolean | undefined;
      /** Set to read this row's activity live instead of from the props above. */
      activityKey?: string | undefined;
      /** Requests on this Captain's assignments on other machines, which no local shell shows. */
      remoteAttention?: number | undefined;
    } & CaptainActivity
  >;
  activeThread: ScopedThreadRef | null;
  /** Captains waiting on the user, counting their delegated threads; defaults to the rows'. */
  attention?: number | undefined;
  overviewActive?: boolean;
  onOpen: (threadRef: ScopedThreadRef, request?: string | null) => void;
  onOpenOverview?: (() => void) | undefined;
  onCreate?: (() => void) | undefined;
  /** Set to lead with the Chorus medallion and show what waits on each Duet's own row. */
  navigation?: DuetNavigation | undefined;
}) {
  const gt = useGT();
  const isDuet = isDuetShellEnabled();
  const attention =
    attentionTotal ??
    rows.reduce(
      (count, row) =>
        count +
        Number(
          row.activityKey === undefined &&
            row.captain.archivedAt === null &&
            row.attention + (row.remoteAttention ?? 0) > 0,
        ),
      0,
    );
  const attentionKeys = rows
    .flatMap((row) =>
      row.captain.archivedAt === null && row.activityKey !== undefined && !row.activityUnknown
        ? [row.activityKey]
        : [],
    )
    .join("\n");
  const waitingKeys = rows
    .flatMap((row) =>
      row.captain.archivedAt === null &&
      row.activityKey !== undefined &&
      !row.activityUnknown &&
      (row.remoteAttention ?? 0) > 0
        ? [row.activityKey]
        : [],
    )
    .join("\n");
  const [savedDuetOrder, setSavedDuetOrder] = useLocalStorage(
    DUET_ORDER_STORAGE_KEY,
    [] as Array<string>,
    DUET_ORDER_SCHEMA,
  );
  const sensors = useSensors(useSensor(DuetPointerSensor, DUET_POINTER_ACTIVATION));
  const rowEntries = rows.map((row) => ({
    key: duetRowKey(row.environmentId, row.captain),
    archived: row.captain.archivedAt !== null,
    row,
  }));
  const chorusRowEntries = rowEntries.filter(({ row }) => row.captain.kind === "chorus");
  const duetRowEntries = rowEntries.filter(({ row }) => row.captain.kind !== "chorus");
  const listRef = useRef<HTMLLIElement>(null);
  const hasDuets = isDuet && duetRowEntries.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the first visible Duet list after React commits its rows
  useEffect(() => {
    if (!hasDuets || hasStartupMark("first-duet-list")) return;
    const frame = requestAnimationFrame(() => {
      if (listRef.current?.checkVisibility?.({ visibilityProperty: true })) {
        markStartup("first-duet-list", { detail: "live" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [hasDuets]);
  const requestItems = useCaptainShelfRequestItems(
    navigation
      ? rows
          .filter(({ activityUnknown }) => !activityUnknown)
          .map(({ environmentId, captain }) => ({ environmentId, captains: [captain] }))
      : NO_REQUEST_ENVIRONMENTS,
    navigation?.assignments ?? null,
  );
  const waitingByRow = new Map<
    string,
    { oldestRequest: CaptainInboxItem | undefined; requests: number; reviews: number }
  >();
  const waitingOf = (key: string) => {
    let entry = waitingByRow.get(key);
    if (entry === undefined) {
      entry = { oldestRequest: undefined, requests: 0, reviews: 0 };
      waitingByRow.set(key, entry);
    }
    return entry;
  };
  for (const item of requestItems) {
    const waiting = waitingOf(duetRowKey(item.environmentId, { id: item.captainId }));
    waiting.requests += 1;
    waiting.oldestRequest = selectOlderCaptainRequest(waiting.oldestRequest, item);
  }
  for (const card of navigation?.reviews ?? []) {
    waitingOf(duetRowKey(card.ownerEnvironmentId, { id: card.captainId })).reviews += 1;
  }
  const waitingCount = (key: string) => {
    const entry = waitingByRow.get(key);
    return entry === undefined ? 0 : entry.requests + entry.reviews;
  };
  const savedKeys = new Set(savedDuetOrder);
  const liveOrderKeys = isDuet
    ? duetRowEntries.flatMap(({ key, archived, row }) =>
        !archived && !savedKeys.has(key) && !row.activityUnknown && row.activityKey !== undefined
          ? [row.activityKey]
          : [],
      )
    : [];
  const liveRanks = useCaptainShelfStatusRanks(liveOrderKeys);
  const rankByActivity = new Map(liveOrderKeys.map((key, index) => [key, liveRanks[index]!]));
  const defaultDuetEntries = isDuet
    ? duetRowEntries
        .map((entry) => {
          const { key, archived, row } = entry;
          const { activityKey, activityUnknown, remoteAttention = 0 } = row;
          const rank =
            archived || savedKeys.has(key)
              ? 0
              : activityUnknown
                ? captainShelfStatusRank.offline
                : remoteAttention > 0 || waitingCount(key) > 0
                  ? captainShelfStatusRank.input
                  : activityKey === undefined
                    ? captainShelfStatusRank[captainShelfActivity(row).status]
                    : rankByActivity.get(activityKey)!;
          return { ...entry, rank };
        })
        .sort((a, b) => a.rank - b.rank)
    : duetRowEntries;
  const orderedDuetEntries = isDuet
    ? orderDuets(defaultDuetEntries, savedDuetOrder)
    : defaultDuetEntries;
  const orderedRows = [
    ...chorusRowEntries.filter((entry) => !entry.archived),
    ...orderedDuetEntries,
    ...chorusRowEntries.filter((entry) => entry.archived),
  ].map(({ row }) => row);
  const chorusRow = navigation
    ? orderedRows.find((row) => row.captain.kind === "chorus" && row.captain.archivedAt === null)
    : undefined;
  const chorusKey =
    chorusRow === undefined ? undefined : duetRowKey(chorusRow.environmentId, chorusRow.captain);
  const chorusRequest =
    chorusKey !== undefined &&
    (chorusRow?.fleetState === undefined || chorusRow.fleetState === "ready")
      ? waitingByRow.get(chorusKey)?.oldestRequest
      : undefined;
  const fleetWaiting = [...waitingByRow].reduce(
    (count, [key, entry]) =>
      count +
      entry.reviews +
      (key === chorusKey && chorusRequest !== undefined ? 0 : entry.requests),
    0,
  );
  const fleetPartial = (navigation?.assignments?.partial.size ?? 0) > 0;
  const waitingRowKeys = navigation
    ? orderedDuetEntries
        .filter(({ key, archived }) => !archived && waitingCount(key) > 0)
        .map(({ key }) => key)
        .join("\n")
    : "";
  const [hiddenWaiting, setHiddenWaiting] = useState<ReadonlySet<string>>(NO_HIDDEN_ROWS);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks which waiting rows the sidebar scroller has clipped
  useEffect(() => {
    const list = listRef.current;
    if (list === null || waitingRowKeys === "" || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) =>
        setHiddenWaiting((previous) => {
          const next = new Set(previous);
          for (const entry of entries) {
            const key = (entry.target as HTMLElement).dataset.duetWaitingKey;
            if (key === undefined) continue;
            if (entry.intersectionRatio >= 0.5) next.delete(key);
            else next.add(key);
          }
          return next;
        }),
      { threshold: [0, 0.5, 1] },
    );
    for (const row of list.querySelectorAll<HTMLElement>("[data-duet-waiting-key]")) {
      observer.observe(row);
    }
    return () => observer.disconnect();
  }, [waitingRowKeys]);
  const hiddenWaitingKeys = waitingRowKeys
    .split("\n")
    .filter((key) => key !== "" && hiddenWaiting.has(key));
  const hiddenWaitingCount = hiddenWaitingKeys.reduce((count, key) => count + waitingCount(key), 0);
  const revealHiddenWaiting = () => {
    const key = hiddenWaitingKeys[0];
    if (key === undefined) return;
    listRef.current
      ?.querySelector(`[data-duet-waiting-key="${globalThis.CSS.escape(key)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };
  const orderedKeys = orderedDuetEntries.map(({ key }) => key);
  const activeRowEntries = orderedDuetEntries.filter((entry) => !entry.archived);
  const activeCount = activeRowEntries.length;
  const activeIndexByKey = new Map(activeRowEntries.map((entry, index) => [entry.key, index]));
  const handleMoveDuet = (key: string, direction: DuetMoveDirection) => {
    const nextOrder = moveDuet(defaultDuetEntries, savedDuetOrder, key, direction);
    if (nextOrder !== null) setSavedDuetOrder(nextOrder);
  };
  const duetName = (id: UniqueIdentifier | undefined) =>
    orderedRows.find((row) => duetRowKey(row.environmentId, row.captain) === id)?.captain.name ??
    "";
  const duetDragAnnouncements: Announcements = {
    onDragStart: ({ active }) => gt`Picked up ${{ name: duetName(active.id) }}.`,
    onDragOver: ({ active, over }) =>
      over
        ? gt`${{ name: duetName(active.id) }} is over ${{ target: duetName(over.id) }}.`
        : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? gt`${{ name: duetName(active.id) }} was moved to ${{ target: duetName(over.id) }}.`
        : gt`${{ name: duetName(active.id) }} was dropped.`,
    onDragCancel: ({ active }) => gt`Moving ${{ name: duetName(active.id) }} was cancelled.`,
  };
  const handleDuetDragEnd = (event: DragEndEvent) => {
    if (event.over === null || event.active.id === event.over.id) return;
    const activeIndex = orderedKeys.indexOf(String(event.active.id));
    const overIndex = orderedKeys.indexOf(String(event.over.id));
    if (activeIndex === -1 || overIndex === -1) return;
    setSavedDuetOrder(arrayMove(orderedKeys, activeIndex, overIndex));
  };

  const heading = (
    <>
      <span className="truncate">
        <T>Duets</T>
      </span>
      {navigation ? (
        fleetWaiting > 0 || fleetPartial ? (
          <DuetLiveCount
            tone="needs-input"
            count={fleetWaiting}
            partial={fleetPartial}
            label={
              fleetPartial
                ? gt`${{ count: fleetWaiting }}+ waiting on you`
                : gt`${{ count: fleetWaiting }} waiting on you`
            }
          />
        ) : null
      ) : (
        <CaptainShelfAttention keys={attentionKeys} waitingKeys={waitingKeys} count={attention} />
      )}
    </>
  );
  const renderRow = ({
    captain,
    environmentId,
    label,
    machineKind,
    attention,
    working,
    fleetState,
    activityUnknown,
    activityKey,
    remoteAttention = 0,
    ...activity
  }: (typeof orderedRows)[number]) => {
    const key = duetRowKey(environmentId, captain);
    const activeIndex = activeIndexByKey.get(key);
    const waiting = waitingByRow.get(key);
    const shared = {
      captain,
      environmentId,
      ...(label !== undefined ? { label } : {}),
      machineKind,
      selected:
        activeThread?.environmentId === environmentId &&
        activeThread.threadId === captain.primaryThreadId,
      fleetState,
      activityUnknown,
      requestCount: waitingCount(key),
      oldestRequest: waiting?.oldestRequest,
      canMoveUp: activeIndex !== undefined && activeIndex > 0,
      canMoveDown: activeIndex !== undefined && activeIndex < activeCount - 1,
      ...(captain.kind === "chorus" ? {} : { onMove: handleMoveDuet }),
      onOpen,
    };
    return activityKey !== undefined &&
      (!activityUnknown || (isDuet && captain.kind !== "chorus")) ? (
      <LiveCaptainShelfRow
        key={key}
        {...shared}
        activityKey={activityKey}
        remoteAttention={remoteAttention}
      />
    ) : (
      <CaptainShelfRow
        key={key}
        {...shared}
        attention={attention + remoteAttention}
        working={working}
        activity={captainShelfActivity({
          ...activity,
          attention: attention + remoteAttention,
          working,
        })}
      />
    );
  };
  const listedRows =
    chorusRow === undefined ? orderedRows : orderedRows.filter((row) => row !== chorusRow);
  const rowsList =
    listedRows.length > 0 ? <ul className="space-y-px">{listedRows.map(renderRow)}</ul> : null;

  let medallion: ReactNode = null;
  if (chorusRow !== undefined) {
    const key = duetRowKey(chorusRow.environmentId, chorusRow.captain);
    const props = {
      captain: chorusRow.captain,
      environmentId: chorusRow.environmentId,
      fleetState: chorusRow.fleetState,
      requestCount: waitingByRow.get(key)?.requests ?? 0,
      oldestRequest: chorusRequest,
      onOpenThread: onOpen,
      selected:
        activeThread?.environmentId === chorusRow.environmentId &&
        activeThread.threadId === chorusRow.captain.primaryThreadId,
      onOpen: () =>
        onOpen(scopeThreadRef(chorusRow.environmentId, chorusRow.captain.primaryThreadId)),
    };
    medallion =
      chorusRow.activityKey !== undefined && !chorusRow.activityUnknown ? (
        <LiveChorusMedallion {...props} activityKey={chorusRow.activityKey} />
      ) : (
        <ChorusMedallion
          {...props}
          activityUnknown={chorusRow.activityUnknown ?? false}
          activity={captainShelfActivity({
            primary: chorusRow.primary,
            children: chorusRow.children,
            attention: chorusRow.attention,
            working: chorusRow.working,
          })}
        />
      );
  }
  const headingLinksOverview = onOpenOverview !== undefined;

  return (
    <li ref={listRef} className="mb-1 list-none">
      {medallion}
      <div
        data-sidebar-row="shelf:captains"
        className="group/captains-label mt-1 flex h-7 items-center justify-between gap-1 ps-2 pe-1"
      >
        {headingLinksOverview ? (
          <button
            type="button"
            data-captains-overview-link=""
            aria-current={overviewActive ? "page" : undefined}
            onClick={onOpenOverview}
            className="-ms-1 flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-row px-1 text-meta text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:text-sidebar-foreground"
          >
            {heading}
          </button>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 text-meta text-sidebar-muted-foreground">
            {heading}
          </span>
        )}
        {onCreate ? (
          <span className="flex items-center opacity-60 focus-within:opacity-100 group-hover/captains-label:opacity-100">
            <SidebarHeaderIconButton size="label" label={gt`New Duet`} onClick={onCreate}>
              <PlusIcon />
            </SidebarHeaderIconButton>
          </span>
        ) : null}
      </div>
      {isDuet ? (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={DUET_DRAG_MODIFIERS}
          onDragEnd={handleDuetDragEnd}
          accessibility={{ announcements: duetDragAnnouncements }}
        >
          <SortableContext items={orderedKeys} strategy={verticalListSortingStrategy}>
            {rowsList}
          </SortableContext>
        </DndContext>
      ) : (
        rowsList
      )}
      {hiddenWaitingCount > 0 ? (
        <DuetHiddenWaitingPill count={hiddenWaitingCount} onReveal={revealHiddenWaiting} />
      ) : waitingRowKeys !== "" ? (
        <div aria-hidden className="h-8" />
      ) : null}
    </li>
  );
}

export const CaptainsShelf = memo(function CaptainsShelf({
  primaryEnvironmentId,
  activeThreadKey,
  overviewActive,
  onOpen,
  onOpenOverview,
}: {
  primaryEnvironmentId: EnvironmentId | null;
  activeThreadKey: string | null;
  overviewActive: boolean;
  onOpen: (threadRef: ScopedThreadRef, request?: string | null) => void;
  onOpenOverview: () => void;
}) {
  const { supporting, results } = useCaptainEnvironments();
  const fleet = useFleetChorus();
  const navigate = useNavigate();
  const { destinations, destination } = useCaptainDestinations(primaryEnvironmentId);
  const home = fleet?.status.home ?? null;
  const homeIndex =
    home === null
      ? -1
      : supporting.findIndex((entry) => entry.environmentId === home.environmentId);
  const homeCaptain =
    homeIndex === -1
      ? undefined
      : AsyncResult.getOrElse(results[homeIndex]!, () => null)?.captains.find(
          (captain) => captain.primaryThreadId === home?.threadId,
        );
  // Only a connected home's own shells are current; a relay descriptor or a cache is not.
  const chorusLive =
    homeCaptain !== undefined &&
    fleet?.status.state === "ready" &&
    fleet.viaEnvironmentId === home?.environmentId &&
    supporting[homeIndex]!.connection.phase === "connected";
  const chorusKey =
    chorusLive && home !== null
      ? captainActivityKey({
          environmentId: home.environmentId,
          captain: homeCaptain,
          liveOnly: true,
        })
      : null;
  const [creating, setCreating] = useState(false);
  const assignments = useCaptainAssignments();
  const remoteAttention = captainAssignmentAttention(assignments);
  const duetNavigation = useDuetNavigation();
  if (supporting.length === 0) return null;

  const environments = supporting.map(({ environmentId }, index) => ({
    environmentId,
    captains: withoutStoredChoruses(
      AsyncResult.getOrElse(results[index]!, () => null)?.captains ?? [],
    ),
  }));
  const storedRows = supporting
    .flatMap(({ environmentId, label, serverConfig, connection }, index) =>
      environments[index]!.captains.map((captain) => ({
        environmentId,
        // An unreachable machine is named in the hover card even when it is the only one.
        ...(supporting.length > 1 || connection.phase !== "connected" ? { label } : {}),
        machineKind: resolveEnvironmentMachineKind(serverConfig ?? null),
        captain,
        attention: 0,
        working: false,
        activityKey: captainActivityKey({ environmentId, captain }),
        activityUnknown: connection.phase !== "connected",
        remoteAttention:
          remoteAttention.get(captainAssignmentAttentionKey(environmentId, captain.id)) ?? 0,
      })),
    )
    .toSorted(
      (a, b) => Number(a.captain.archivedAt !== null) - Number(b.captain.archivedAt !== null),
    );
  const fleetRow =
    fleet === null
      ? null
      : {
          environmentId: fleet.status.home?.environmentId ?? fleet.viaEnvironmentId,
          captain: homeCaptain ?? fleetChorusCaptain(fleet.status),
          attention: 0,
          working: false,
          fleetState: fleet.status.state,
          activityUnknown: chorusKey === null,
          ...(chorusKey === null ? {} : { activityKey: chorusKey }),
        };
  const rows = fleetRow === null ? storedRows : [fleetRow, ...storedRows];
  const openFleet = (request?: string | null) => {
    const home = fleet?.status.home;
    if (fleet === null || home?.threadId == null || fleet.status.state !== "ready") return;
    if (fleet.viaEnvironmentId === home.environmentId) {
      onOpen(scopeThreadRef(home.environmentId, home.threadId), request);
      return;
    }
    void navigate({
      to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
      params: linkedThreadRouteParams({
        viaEnvironmentId: fleet.viaEnvironmentId,
        environmentId: home.environmentId,
        threadId: home.threadId,
      }),
    });
  };

  return (
    <>
      <CaptainShelfList
        rows={rows}
        activeThread={activeThreadKey === null ? null : parseScopedThreadKey(activeThreadKey)}
        overviewActive={overviewActive}
        onOpen={(threadRef, request) => {
          if (
            fleetRow !== null &&
            threadRef.threadId === fleetRow.captain.primaryThreadId &&
            threadRef.environmentId === fleetRow.environmentId
          ) {
            openFleet(request);
            return;
          }
          onOpen(threadRef, request);
        }}
        onOpenOverview={onOpenOverview}
        onCreate={destination ? () => setCreating(true) : undefined}
        navigation={
          duetNavigation
            ? {
                assignments,
                reviews: captainResultsAwaitingReview(assignments),
              }
            : undefined
        }
      />
      {creating && destination ? (
        <CaptainEditorDialog
          destination={destination}
          destinations={destinations}
          onClose={() => setCreating(false)}
          onSave={(environmentId, captain) => {
            setCreating(false);
            onOpen(scopeThreadRef(environmentId, captain.primaryThreadId));
          }}
        />
      ) : null}
    </>
  );
});
