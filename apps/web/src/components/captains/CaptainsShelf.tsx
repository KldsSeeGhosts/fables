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
  type CaptainAssignmentIndex,
  fleetAvailability,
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
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ClockIcon,
  EllipsisIcon,
  FoldersIcon,
  InboxIcon,
  ListTodoIcon,
  PlusIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { useDuetNavigation } from "../../hooks/useDuetNavigation";
import { useDuetShell } from "../../hooks/useDuetShell";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { hasStartupMark, markStartup } from "../../lib/startupTiming";
import { cn } from "../../lib/utils";
import {
  captainActivityKey,
  useCaptainActivity,
  captainShelfActivity,
  useCaptainShelfAttention,
  useCaptainShelfRequests,
  type CaptainShelfActivity,
} from "../../state/captainActivity";
import { useProjects } from "../../state/entities";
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
  SidebarStatusLabel,
} from "../sidebar/SidebarThreadRow";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { CaptainAvatar } from "./CaptainAvatar";
import { captainPaletteOf } from "@t3tools/client-runtime/state/captain-palette";
import { CaptainTaskRing } from "./CaptainTaskRing";
import { captainBriefTabAtom, openCaptainTasks, type CaptainDrawerTab } from "./captainBriefTab";
import { CaptainProfileDialogs, useCaptainProfile } from "./CaptainBriefPanel";
import { CaptainEditorDialog } from "./CaptainEditorDialog";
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
const DUET_ORDER_STORAGE_KEY = "t3code:sidebar:duet-order";
const DUET_ORDER_SCHEMA = Schema.Array(Schema.String);
const DUET_DRAG_MODIFIERS = [restrictToVerticalAxis, restrictToFirstScrollableAncestor];
const DUET_POINTER_ACTIVATION = { activationConstraint: { distance: 6 } };

const duetRowKey = (environmentId: EnvironmentId, captain: Pick<Captain, "id">) =>
  `${environmentId}:${captain.id}`;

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

/**
 * A Duet channel is a 48px two-line row: creature and name first, then its scope.
 */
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
  onMenu: (position: { x: number; y: number }, source: ContextMenuSource) => void;
  onOpen: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const { name } = captain;
  const projects = useProjects();
  const { backgroundTasks, childCount, leadTitle, lastActiveAt } = activity;
  const waiting = !archived && attention > 0;
  const busy = !archived && !waiting && working;
  const statusKind = archived ? "quiet" : activity.status;
  const pill = statusKind === "quiet" ? null : SIDEBAR_STATUSES[statusKind];
  const rowKey = duetRowKey(environmentId, captain);
  const isChorus = captain.kind === "chorus";
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: rowKey,
    disabled: archived || isChorus,
  });
  const handleContextMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    onMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };

  const scoped = projects.filter(
    (project) =>
      project.environmentId === environmentId && captain.scopedProjectIds.includes(project.id),
  );
  const message = useMessages();
  const scope =
    fleetState !== undefined
      ? fleetChorusStateLabel(fleetState, message)
      : captain.scopedProjectIds.length === 0
        ? gt("All workspace")
        : captain.scopedProjectIds.length === 1
          ? (scoped[0]?.title ?? gt("1 project"))
          : gt("{count} projects", { count: captain.scopedProjectIds.length });
  // A conversation titled after its Duet adds nothing to the row.
  const liveTitle = leadTitle === name ? undefined : leadTitle;
  const lead = busy && childCount > 0 ? gt("{count} running", { count: childCount }) : null;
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
      ? gt("{name}, {status}", { name, status: scope })
      : details.length === 0
        ? gt("{name}, {status}", { name, status })
        : gt("{name}, {status}, {detail}", { name, status, detail: details.join(", ") });
  const detailText = archived ? null : scope;
  const trailing = busy ? (
    <SidebarStatusLabel
      environmentId={environmentId}
      compact
      kind="working"
      label={status}
      workingStartedAt={null}
    />
  ) : statusKind !== "quiet" ? (
    <span data-duet-live={statusKind} className="flex">
      <SidebarStatusLabel
        environmentId={environmentId}
        compact
        kind={statusKind}
        label={status}
        workingStartedAt={null}
      />
    </span>
  ) : !archived && activityUnknown && (fleetState === undefined || fleetState === "ready") ? (
    <span className="text-meta text-placeholder">{status}</span>
  ) : !archived && lastActiveAt !== undefined ? (
    <span className="text-meta text-placeholder tabular-nums">
      <SidebarRelativeTimeLabel timestamp={lastActiveAt} />
    </span>
  ) : null;

  return (
    <li
      ref={setNodeRef}
      data-duet-channel-card=""
      data-fleet-chorus={fleetState === undefined ? undefined : ""}
      data-duet-palette={captainPaletteOf(captain.avatar)}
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
          <CaptainAvatar
            avatar={captain.avatar}
            size="sidebar"
            state={
              archived || (activityUnknown && fleetState === undefined)
                ? "archived"
                : waiting
                  ? "waiting"
                  : busy
                    ? "working"
                    : "idle"
            }
          />
          <span className="grid min-w-0 flex-1 content-center gap-0.5">
            <span className="flex h-[18px] min-w-0 items-center gap-2">
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-label",
                  archived && "text-muted-foreground",
                )}
              >
                {name}
              </span>
              {trailing ? <span className="flex shrink-0">{trailing}</span> : null}
            </span>
            <span className="flex h-4 min-w-0 items-center gap-1.5 text-meta leading-4 text-muted-foreground">
              {archived ? (
                <span className="shrink-0 text-muted-foreground">{status}</span>
              ) : scoped.length === 1 ? (
                <ProjectFavicon project={scoped[0]!} className="size-3.5 shrink-0" />
              ) : (
                <FoldersIcon aria-hidden className="size-3 shrink-0 text-icon-muted" />
              )}
              <span className="min-w-0 flex-1 truncate">{detailText}</span>
              {label !== undefined ? (
                <span role="img" aria-label={label} className="flex shrink-0 pl-1 text-placeholder">
                  <EnvironmentMachineIcon
                    aria-hidden
                    kind={machineKind}
                    className="size-3 shrink-0"
                  />
                </span>
              ) : null}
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
                    : pill !== null
                      ? pill.className
                      : "text-foreground/75",
              )}
            >
              {waiting ? (
                <CaptainTaskRing status="needs-input" className="size-3" />
              ) : busy ? (
                <CaptainTaskRing status="working" className="size-3" />
              ) : pill !== null ? (
                <pill.Icon aria-hidden className="size-3 shrink-0" />
              ) : null}
              <span className="min-w-0 truncate">{lead ?? status}</span>
            </div>
            {liveTitle ? (
              <div className="min-w-0 truncate text-foreground/75">{liveTitle}</div>
            ) : null}
            {role !== "" ? <div className="min-w-0 line-clamp-2">{role}</div> : null}
            <div className="flex min-w-0 items-center gap-2">
              {scoped.length === 1 ? (
                <ProjectFavicon project={scoped[0]!} className="size-3 shrink-0" />
              ) : (
                <FoldersIcon aria-hidden className="size-3 shrink-0" />
              )}
              <span className="min-w-0 truncate">{scope}</span>
            </div>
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
                  {gt(
                    "{count, plural, one {{count} background task} other {{count} background tasks}}",
                    { count: backgroundTasks },
                  )}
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
      {children}
    </li>
  );
}

function CaptainShelfRow({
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
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onMove?: ((key: string, direction: DuetMoveDirection) => void) | undefined;
  onOpen: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const message = useMessages();
  const isDuet = useDuetShell();
  const threadRef = scopeThreadRef(environmentId, captain.primaryThreadId);
  const openView = (tab: CaptainDrawerTab) => {
    appAtomRegistry.set(captainBriefTabAtom(threadRef), "brief");
    openCaptainTasks(threadRef, tab);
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
            { id: "open-tasks", label: gt("Open Tasks") },
            { id: "memory", label: gt("Memory") },
            {
              id: "customize",
              label: current.kind === "chorus" ? gt("Customize Chorus") : gt("Customize Duet"),
              disabled: !canUpdate,
              separatorBefore: true,
            },
            ...(current.kind === "chorus"
              ? []
              : [
                  { id: "move-up" as const, label: gt("Move up"), disabled: !canMoveUp },
                  { id: "move-down" as const, label: gt("Move down"), disabled: !canMoveDown },
                ]),
            {
              id: "archive",
              label: archived ? gt("Restore") : gt("Archive"),
              disabled: pending || !profile.canArchive,
            },
            {
              id: "delete",
              label: gt("Delete"),
              destructive: true,
              disabled: pending || !profile.canDelete,
              separatorBefore: true,
            },
          ],
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      switch (clicked.value) {
        case "open-tasks":
          openView("today");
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
    ? gt("Archived")
    : activityUnknown
      ? gt("Activity unknown")
      : activity.status === "working"
        ? gt("Working", { $context: "Duet status" })
        : activity.status === "quiet"
          ? gt("Ready")
          : message(SIDEBAR_STATUSES[activity.status].label);
  const reachability = fleetState === undefined ? null : fleetChorusStateLabel(fleetState, message);
  const rowStatus = fleetState === "ready" ? status : (reachability ?? status);
  const avatarState = archived
    ? "archived"
    : attention > 0
      ? "waiting"
      : working
        ? "working"
        : "idle";
  const menu = (
    <Menu>
      <MenuTrigger
        render={<Button size="icon-xs" variant="ghost" />}
        aria-label={gt("Actions for {name}", { name: current.name })}
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => openView("today")}>
          <T>Open Tasks</T>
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
        onMenu={fleetState === undefined ? openDuetMenu : () => {}}
        onOpen={() => onOpen(threadRef)}
      >
        <CaptainProfileDialogs profile={profile} />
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
            ? gt("{name}, {status}, {detail}", { name: current.name, status, detail: reachability })
            : gt("{name}, {status}", { name: current.name, status: rowStatus })
        }
        aria-disabled={fleetState !== undefined && fleetState !== "ready" ? true : undefined}
        onClick={() => onOpen(threadRef)}
      >
        <CaptainAvatar avatar={current.avatar} state={avatarState} />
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
      <CaptainProfileDialogs profile={profile} />
    </li>
  );
}

const EMPTY_ACTIVITY = captainShelfActivity({ attention: 0, working: false });

type CaptainShelfRowProps = Parameters<typeof CaptainShelfRow>[0];

/** A row that reads its Captain's activity itself, so that activity re-renders only this row. */
function LiveCaptainShelfRow({
  activityKey,
  remoteAttention,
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
      attention={(live?.attention ?? 0) + remoteAttention}
      working={live?.working ?? false}
      activity={
        remoteAttention > 0 && activity.status !== "approval"
          ? { ...activity, status: "input" }
          : activity
      }
      activityUnknown={live === null}
    />
  );
}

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
      label={gt(
        "{count, plural, one {{count} Duet needs input} other {{count} Duets need input}}",
        {
          count: attention,
        },
      )}
    />
  ) : null;
}

interface DuetNavigation {
  /** Recorded results that wait on the user's review. */
  readonly assignments: CaptainAssignmentIndex | null;
  readonly reviews: number;
  readonly fleet: { readonly online: number; readonly total: number };
}

/** Needs you: every pending request on a Duet's work plus each result awaiting review. */
function DuetNeedsYouRow({
  environments,
  assignments,
  reviews,
  active,
  onOpen,
}: {
  environments: Parameters<typeof useCaptainShelfRequests>[0];
  assignments: CaptainAssignmentIndex | null;
  reviews: number;
  active: boolean;
  onOpen: (() => void) | undefined;
}) {
  const gt = useGT();
  const requests = useCaptainShelfRequests(environments, assignments);
  const count = requests + reviews;
  const partial = (assignments?.partial.size ?? 0) > 0;
  return (
    <div data-sidebar-row="shelf:needs-you" className="mt-1">
      <ContentButton
        variant="inset-row"
        data-duet-needs-you={count}
        aria-current={active ? "page" : undefined}
        aria-label={
          partial
            ? gt(
                "Needs you: {requests, plural, one {{requests} request} other {{requests} requests}}, {reviews}+ results to review",
                { requests, reviews },
              )
            : gt(
                "Needs you: {requests, plural, one {{requests} request} other {{requests} requests}}, {reviews, plural, one {{reviews} result to review} other {{reviews} results to review}}",
                { requests, reviews },
              )
        }
        onClick={onOpen}
      >
        <InboxIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
        <span className="min-w-0 flex-1 truncate text-label">
          <T>Needs you</T>
        </span>
        {count > 0 ? (
          <DuetLiveCount tone="needs-input" count={count} partial={partial} label="" />
        ) : null}
      </ContentButton>
    </div>
  );
}

/** Fleet availability, kept apart from Duet activity: an offline machine is not an idle Duet. */
function DuetFleetAvailability({ online, total }: { online: number; total: number }) {
  const gt = useGT();
  if (total < 2 && online === total) return null;
  return (
    <p data-duet-fleet-availability="" className="mt-1 ps-2 text-meta text-muted-foreground">
      {gt(
        "{total, plural, one {{online} of {total} machine online} other {{online} of {total} machines online}}",
        { online, total },
      )}
    </p>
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
  onOpen: (threadRef: ScopedThreadRef) => void;
  onOpenOverview?: (() => void) | undefined;
  onCreate?: (() => void) | undefined;
  /** Set to lead with Chorus and Needs you, and keep fleet availability on its own line. */
  navigation?: DuetNavigation | undefined;
}) {
  const gt = useGT();
  const isDuet = useDuetShell();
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
  const sensors = useSensors(useSensor(PointerSensor, DUET_POINTER_ACTIVATION));
  const rowEntries = rows.map((row) => ({
    key: duetRowKey(row.environmentId, row.captain),
    archived: row.captain.archivedAt !== null,
    row,
  }));
  const chorusRowEntries = rowEntries.filter(({ row }) => row.captain.kind === "chorus");
  const duetRowEntries = rowEntries.filter(({ row }) => row.captain.kind !== "chorus");
  const orderedDuetEntries = isDuet ? orderDuets(duetRowEntries, savedDuetOrder) : duetRowEntries;
  const orderedRowEntries = [
    ...chorusRowEntries.filter((entry) => !entry.archived),
    ...orderedDuetEntries,
    ...chorusRowEntries.filter((entry) => entry.archived),
  ];
  const orderedRows = orderedRowEntries.map(({ row }) => row);
  const listRef = useRef<HTMLLIElement>(null);
  const hasDuets = isDuet && orderedDuetEntries.length > 0;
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
  const orderedKeys = orderedDuetEntries.map(({ key }) => key);
  const activeRowEntries = orderedDuetEntries.filter((entry) => !entry.archived);
  const activeCount = activeRowEntries.length;
  const activeIndexByKey = new Map(activeRowEntries.map((entry, index) => [entry.key, index]));
  const handleMoveDuet = (key: string, direction: DuetMoveDirection) => {
    const nextOrder = moveDuet(duetRowEntries, savedDuetOrder, key, direction);
    if (nextOrder !== null) setSavedDuetOrder(nextOrder);
  };
  const duetName = (id: UniqueIdentifier | undefined) =>
    orderedRows.find((row) => duetRowKey(row.environmentId, row.captain) === id)?.captain.name ??
    "";
  const duetDragAnnouncements: Announcements = {
    onDragStart: ({ active }) => gt("Picked up {name}.", { name: duetName(active.id) }),
    onDragOver: ({ active, over }) =>
      over
        ? gt("{name} is over {target}.", { name: duetName(active.id), target: duetName(over.id) })
        : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? gt("{name} was moved to {target}.", {
            name: duetName(active.id),
            target: duetName(over.id),
          })
        : gt("{name} was dropped.", { name: duetName(active.id) }),
    onDragCancel: ({ active }) => gt("Moving {name} was cancelled.", { name: duetName(active.id) }),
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
      {navigation ? null : (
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
      canMoveUp: activeIndex !== undefined && activeIndex > 0,
      canMoveDown: activeIndex !== undefined && activeIndex < activeCount - 1,
      ...(captain.kind === "chorus" ? {} : { onMove: handleMoveDuet }),
      onOpen,
    };
    return activityKey !== undefined && !activityUnknown ? (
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
  const leadRows = navigation
    ? orderedRows.filter((row) => row.captain.kind === "chorus" && row.captain.archivedAt === null)
    : [];
  const listedRows = navigation
    ? orderedRows.filter((row) => !leadRows.includes(row))
    : orderedRows;
  const rowsList =
    listedRows.length > 0 ? <ul className="space-y-px">{listedRows.map(renderRow)}</ul> : null;

  const lead = navigation ? (
    <>
      {leadRows.length > 0 ? <ul className="space-y-px">{leadRows.map(renderRow)}</ul> : null}
      <DuetNeedsYouRow
        environments={rows
          .filter(({ activityUnknown }) => !activityUnknown)
          .map(({ environmentId, captain }) => ({ environmentId, captains: [captain] }))}
        assignments={navigation.assignments}
        reviews={navigation.reviews}
        active={overviewActive}
        onOpen={onOpenOverview}
      />
    </>
  ) : null;
  const headingLinksOverview = onOpenOverview !== undefined && navigation === undefined;

  return (
    <li ref={listRef} className="mb-1 list-none">
      {isDuet ? null : lead}
      {isDuet && lead !== null ? (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={DUET_DRAG_MODIFIERS}
        >
          {lead}
        </DndContext>
      ) : null}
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
            <SidebarHeaderIconButton size="label" label={gt("New Duet")} onClick={onCreate}>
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
      {navigation ? <DuetFleetAvailability {...navigation.fleet} /> : null}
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
  onOpen: (threadRef: ScopedThreadRef) => void;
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
        ...(supporting.length > 1 ? { label } : {}),
        machineKind: resolveEnvironmentMachineKind(serverConfig ?? null),
        captain,
        attention: 0,
        working: false,
        activityKey: captainActivityKey({ environmentId, captain }),
        activityUnknown: duetNavigation && connection.phase !== "connected",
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
  const openFleet = () => {
    const home = fleet?.status.home;
    if (fleet === null || home?.threadId == null || fleet.status.state !== "ready") return;
    if (fleet.viaEnvironmentId === home.environmentId) {
      onOpen(scopeThreadRef(home.environmentId, home.threadId));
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
        onOpen={(threadRef) => {
          if (
            fleetRow !== null &&
            threadRef.threadId === fleetRow.captain.primaryThreadId &&
            threadRef.environmentId === fleetRow.environmentId
          ) {
            openFleet();
            return;
          }
          onOpen(threadRef);
        }}
        onOpenOverview={onOpenOverview}
        onCreate={destination ? () => setCreating(true) : undefined}
        navigation={
          duetNavigation
            ? {
                assignments,
                reviews: captainResultsAwaitingReview(assignments).length,
                fleet: fleetAvailability(supporting.map(({ connection }) => connection)),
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
