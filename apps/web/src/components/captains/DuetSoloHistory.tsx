/* oxlint-disable t3code/no-styled-raw-controls, shadcn/no-arbitrary-values, t3code/no-raw-type-classes, t3code/no-dot-separated-text -- Duet drawer tabs and task rows are semantic custom rows with exact channel geometry, not shared button controls. */
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  captainAssignmentsOf,
  captainAssignmentState,
  captainAssignmentStateLabel,
  captainAssignmentTaskStatus,
  captainDelegatedLocalTasks,
  captainForThread,
  type CaptainAssignmentCard,
  type CaptainDelegatedLocalTask,
} from "@t3tools/client-runtime/state/captains";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  type CaptainId,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronLeftIcon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import type { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { useLayoutPane } from "../../layout/layoutPaneContext";
import { cn } from "../../lib/utils";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  useProjects,
  useQuietThreadProjection,
  useQuietThreadShells,
  useServerConfigs,
} from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { serverEnvironment } from "../../state/server";
import { threadFamilies } from "../../state/threads";
import { formatRelativeElapsed } from "../../timestampFormat";
import { usePanelTabSlots } from "../PanelTabBreadcrumb";
import { ProjectFavicon } from "../ProjectFavicon";
import { WorkingStatusShine } from "../WorkingStatusShine";
import { Button } from "../ui/button";
import { CaptainTaskPreview, type CaptainTaskPreviewProps } from "./CaptainTaskPreview";
import { useCaptainTaskStatusLabel } from "./CaptainTaskRing";
import { SoloMoon, useProviderInstanceDriver } from "../chat/SoloMoon";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import {
  captainLocalTaskStatus,
  captainTaskActivityMs,
  captainTaskDetail,
  compareCaptainTasks,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";
import { CaptainAssignmentDetails } from "./CaptainAssignmentDetails";
import { useCaptainAssignments } from "./captainsDirectory";
import { useCaptains } from "./useCaptain";
import { useDuetThreadTrigger } from "./useDuetThreadTrigger";

const DAY_MS = 24 * 60 * 60_000;

const statusColor: Record<CaptainTaskStatus, string> = {
  "needs-input": "var(--duet-needs-input-text, #9f7832)",
  working: "var(--duet-working-text, #d97757)",
  ready: "var(--duet-ready-text, #1e7d2c)",
  failed: "var(--destructive-foreground)",
  stopped: "var(--duet-meta, #838383)",
  scheduled: "var(--duet-meta, #838383)",
  done: "var(--duet-meta, #838383)",
  unknown: "var(--duet-meta, #838383)",
};

function compactElapsed(
  timestampMs: number,
  nowMs: number,
  resolve: ReturnType<typeof useMessages>,
): string {
  return formatRelativeElapsed(Math.max(0, nowMs - timestampMs), resolve).value;
}

function useCaptainDelegatedTasksHistory(
  environmentId: EnvironmentId,
  captainId: CaptainId | undefined,
  historyScope: ThreadId | undefined,
  enabled: boolean,
) {
  const key = JSON.stringify([captainId ?? null, historyScope ?? null]);
  const [request, setRequest] = useState<{ key: string; cursor: string | null } | null>(null);
  const [loadedPages, setLoadedPages] = useState<
    ReadonlyArray<{
      key: string;
      cursor: string | null;
      subagents: ReadonlyArray<OrchestrationV2Subagent>;
    }>
  >([]);
  const cursor = request?.key === key ? request.cursor : null;
  const query = useEnvironmentQuery(
    enabled && captainId !== undefined
      ? serverEnvironment.captainsDelegatedTasksPage(
          {
            environmentId,
            input: { captainId, cursor, limit: 100 },
          },
          { cacheScope: historyScope },
        )
      : null,
  );
  const loadMore = () => {
    const page = query.data;
    if (!page?.hasMore || page.nextCursor === null) return;
    setLoadedPages((current) => [...current, { key, cursor, subagents: page.subagents }]);
    setRequest({ key, cursor: page.nextCursor });
  };
  return {
    subagents: [
      ...loadedPages.filter((page) => page.key === key).flatMap((page) => page.subagents),
      ...(query.data?.subagents ?? []),
    ],
    hasMore: query.data?.hasMore === true && query.data.nextCursor !== null,
    isPending: query.isPending,
    isFirstPagePending: query.isPending && query.data === null && cursor === null,
    loadMore,
    incomplete:
      query.error !== null || (query.data?.hasMore === true && query.data.nextCursor === null),
  };
}

interface BaseTaskRow {
  readonly key: string;
  readonly status: CaptainTaskStatus;
  /** The durable assignment for this row, from servers that track them. */
  readonly assignment?: CaptainAssignmentCard | undefined;
  readonly updatedAtMs: number;
  readonly activityAtMs: number;
  readonly title: string | null;
  readonly detail: string | null;
}

interface LocalTaskRow extends BaseTaskRow {
  readonly kind: "local";
  readonly thread: EnvironmentThreadShell | null;
  readonly subagent: OrchestrationV2Subagent | null;
}

interface RemoteTaskRow extends BaseTaskRow {
  readonly kind: "remote";
  readonly task: OrchestrationV2Subagent;
}

interface AssignmentTaskRow extends BaseTaskRow {
  readonly kind: "assignment";
  readonly assignment: CaptainAssignmentCard;
}

type TaskRow = LocalTaskRow | RemoteTaskRow | AssignmentTaskRow;

/**
 * Overlay durable assignment states onto the shell rows they match, and add assignments no shell
 * covers, such as remote work and earlier conversations' children.
 */
function withAssignments(
  rows: ReadonlyArray<TaskRow>,
  assignments: ReadonlyArray<CaptainAssignmentCard> | null,
  environmentId: EnvironmentId,
): TaskRow[] {
  if (assignments === null) return [...rows];
  const byThread = new Map<string, CaptainAssignmentCard>();
  for (const assignment of assignments) {
    if (assignment.threadId !== null) {
      byThread.set(
        threadKey({ environmentId: assignment.environmentId, threadId: assignment.threadId }),
        assignment,
      );
    }
  }
  const matched = new Set<string>();
  const enriched = rows.map((row): TaskRow => {
    const target =
      row.kind === "local"
        ? { environmentId, threadId: row.thread?.id ?? row.subagent?.childThreadId }
        : row.kind === "remote"
          ? row.task.remoteChild
          : row.assignment;
    const assignment =
      target?.threadId == null
        ? undefined
        : byThread.get(
            threadKey({ environmentId: target.environmentId, threadId: target.threadId }),
          );
    if (assignment === undefined) return row;
    matched.add(assignment.cardKey);
    return {
      ...row,
      assignment,
      status: captainAssignmentTaskStatus(captainAssignmentState(assignment)),
    };
  });
  for (const assignment of assignments) {
    if (matched.has(assignment.cardKey)) continue;
    const activityAtMs = Date.parse(assignment.updatedAt) || 0;
    enriched.push({
      kind: "assignment",
      key: assignment.cardKey,
      assignment,
      status: captainAssignmentTaskStatus(captainAssignmentState(assignment)),
      updatedAtMs: activityAtMs,
      activityAtMs,
      title: assignment.title,
      detail: null,
    });
  }
  return enriched;
}

function localTaskRow(entry: CaptainDelegatedLocalTask): LocalTaskRow | null {
  const { thread, subagent } = entry;
  if (thread === null && subagent === null) return null;
  const status = captainLocalTaskStatus(thread, subagent);
  const activityAtMs = captainTaskActivityMs({ status, thread, subagent });
  return {
    kind: "local",
    key: thread?.id ?? subagent?.childThreadId ?? subagent?.id ?? "unknown",
    thread,
    subagent,
    status,
    updatedAtMs: activityAtMs,
    activityAtMs,
    title: subagent?.title ?? thread?.title ?? null,
    detail: captainTaskDetail({ status, thread, subagent }),
  };
}

function remoteTaskRow(
  task: OrchestrationV2Subagent,
  thread: EnvironmentThreadShell | null,
): RemoteTaskRow {
  const status = captainLocalTaskStatus(thread, task);
  const activityAtMs = captainTaskActivityMs({ status, thread, subagent: task });
  return {
    kind: "remote",
    key: task.id,
    task,
    status,
    updatedAtMs: activityAtMs,
    activityAtMs,
    title: task.title ?? task.remoteChild?.title ?? task.remoteChild?.label ?? null,
    detail: captainTaskDetail({ status, subagent: task }) ?? task.remoteChild?.label ?? null,
  };
}

function dayKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function ProjectMeta({
  project,
}: {
  readonly project: { title: string } & Parameters<typeof ProjectFavicon>[0]["project"];
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <ProjectFavicon project={project} className="size-4" />
      <span className="truncate">{project.title}</span>
    </span>
  );
}

function TaskCardLayout({
  status,
  driver,
  assignment,
  title,
  elapsed,
  detail,
  preview,
  meta,
  openProps,
}: {
  readonly status: CaptainTaskStatus;
  /** The Solo's provider driver; null draws the neutral moon. */
  readonly driver: string | null;
  readonly assignment?: CaptainAssignmentCard | undefined;
  readonly title: string;
  readonly elapsed: string;
  readonly detail: string | null;
  readonly preview?: CaptainTaskPreviewProps | undefined;
  readonly meta?: ReactNode;
  readonly openProps: ReturnType<ReturnType<typeof useSideThreadTrigger>>;
}) {
  const messages = useMessages();
  const taskStatusLabel = useCaptainTaskStatusLabel(status);
  const statusLabel =
    assignment === undefined
      ? taskStatusLabel
      : captainAssignmentStateLabel(captainAssignmentState(assignment), messages);
  return (
    <li className="relative">
      <button
        type="button"
        className="flex w-full cursor-pointer flex-col rounded-lg px-1 py-1 text-left outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.045] duet:rounded-md"
        {...openProps}
      >
        <span className="flex min-w-0 items-center gap-2 duet:gap-2.5">
          <SoloMoon
            driver={driver}
            state={soloMoonState(status)}
            className="size-3.5 shrink-0 duet:size-4"
          />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium leading-[18px] text-foreground duet:text-[14px]">
            {title}
          </span>
          <span className="shrink-0 text-[12px] leading-4 text-(--duet-meta)">{elapsed}</span>
        </span>
        <span className="mt-0.5 block truncate pl-5.5 text-[12.5px] leading-4.5 duet:pl-[26px]">
          <span style={{ color: statusColor[status] }}>
            {status === "working" ? (
              <WorkingStatusShine>{statusLabel}</WorkingStatusShine>
            ) : (
              statusLabel
            )}
          </span>
          {detail ? <span className="text-muted-foreground"> · {detail}</span> : null}
        </span>
        {preview ? <CaptainTaskPreview {...preview} /> : null}
        {meta ? (
          <span className="relative mt-2 block pl-5.5 duet:pl-[26px]">
            <span
              aria-hidden
              className="absolute top-[-9px] left-[7px] hidden h-4 w-3 rounded-bl-md border-b border-l border-(--duet-hairline) duet:block"
            />
            <span
              aria-hidden
              className="absolute top-[-8px] left-[7px] h-4 w-px bg-[#e5e5e5] dark:bg-[#333] duet:hidden"
            />
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-(--duet-hairline) px-2.5 py-1.5 text-[12px] text-muted-foreground duet:py-2">
              {meta}
            </span>
          </span>
        ) : null}
      </button>
      {assignment ? <CaptainAssignmentDetails assignment={assignment} /> : null}
    </li>
  );
}

function LocalTaskCard({
  parent,
  row,
  project,
  nowMs,
}: {
  readonly parent: ScopedThreadRef;
  readonly row: LocalTaskRow;
  readonly project: Parameters<typeof ProjectMeta>[0]["project"] | undefined;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { thread } = row;
  const childThreadId = thread?.id ?? row.subagent?.childThreadId ?? null;
  const openProps = useDuetThreadTrigger(parent, childThreadId);
  const threadDriver = useProviderInstanceDriver(
    thread?.environmentId ?? parent.environmentId,
    thread?.modelSelection?.instanceId,
  );
  const pullRequest =
    thread?.pullRequests[0] ?? thread?.linkedPullRequest ?? thread?.branchPullRequest ?? null;
  const snapshot = pullRequest && "snapshot" in pullRequest ? pullRequest.snapshot : null;
  const diff =
    snapshot?.additions !== undefined && snapshot.deletions !== undefined
      ? { additions: snapshot.additions, deletions: snapshot.deletions }
      : null;
  const resultPreview =
    row.status === "ready" ||
    row.status === "done" ||
    row.status === "failed" ||
    row.status === "stopped"
      ? row.subagent?.result
      : null;
  if (childThreadId === null) return null;
  return (
    <TaskCardLayout
      status={row.status}
      driver={row.subagent?.driver ?? threadDriver}
      assignment={row.assignment}
      title={row.title ?? gt`Subagent`}
      elapsed={compactElapsed(row.activityAtMs, nowMs, messages)}
      detail={row.detail}
      preview={
        resultPreview
          ? {
              environmentId: thread?.environmentId ?? parent.environmentId,
              threadId: childThreadId,
              workspaceRoot: thread?.worktreePath ?? project?.workspaceRoot,
              result: resultPreview,
            }
          : undefined
      }
      openProps={openProps}
      meta={
        project || thread?.branch || pullRequest || diff ? (
          <>
            {project ? <ProjectMeta project={project} /> : null}
            {thread?.branch ? <span className="truncate">{thread.branch}</span> : null}
            {pullRequest ? (
              <span className="rounded-sm border border-(--duet-hairline) px-1 py-0.5 text-[11px]">
                #{pullRequest.number}
              </span>
            ) : null}
            {diff ? (
              <span className="tabular-nums">
                <span className="text-diff-addition-foreground">+{diff.additions}</span>{" "}
                <span className="text-diff-deletion-foreground">−{diff.deletions}</span>
              </span>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}

function RemoteTaskCard({
  parent,
  row,
  nowMs,
}: {
  readonly parent: ScopedThreadRef;
  readonly row: RemoteTaskRow;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const child = row.task.remoteChild;
  const title = row.title ?? gt`Subagent`;
  const linked = useLinkedThreadOpener(parent, child, title, { offerLinkedPanel: true });
  const openProps = useDuetThreadTrigger(parent, null, linked);
  if (!child) return null;
  return (
    <TaskCardLayout
      status={row.status}
      driver={row.task.driver}
      assignment={row.assignment}
      title={title}
      elapsed={compactElapsed(row.activityAtMs, nowMs, messages)}
      detail={row.detail}
      openProps={openProps}
    />
  );
}

function AssignmentTaskCard({
  parent,
  row,
  nowMs,
}: {
  readonly parent: ScopedThreadRef;
  readonly row: AssignmentTaskRow;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { assignment } = row;
  const title = row.title ?? gt`Subagent`;
  const local = assignment.environmentId === parent.environmentId;
  const linked = useLinkedThreadOpener(
    parent,
    local || assignment.threadId === null
      ? undefined
      : { environmentId: assignment.environmentId, threadId: assignment.threadId, label: title },
    title,
    { offerLinkedPanel: true },
  );
  const openProps = useDuetThreadTrigger(
    parent,
    local ? assignment.threadId : null,
    local ? undefined : linked,
  );
  return (
    <TaskCardLayout
      status={row.status}
      driver={null}
      assignment={assignment}
      title={title}
      elapsed={compactElapsed(row.activityAtMs, nowMs, messages)}
      detail={null}
      openProps={openProps}
    />
  );
}

function DrawerEmpty({ children }: { readonly children: ReactNode }) {
  return <p className="py-2 text-left text-[13px] text-muted-foreground">{children}</p>;
}

function TaskRowCard({
  parent,
  row,
  project,
  nowMs,
}: {
  readonly parent: ScopedThreadRef;
  readonly row: TaskRow;
  readonly project: Parameters<typeof ProjectMeta>[0]["project"] | undefined;
  readonly nowMs: number;
}) {
  return row.kind === "local" ? (
    <LocalTaskCard parent={parent} row={row} project={project} nowMs={nowMs} />
  ) : row.kind === "remote" ? (
    <RemoteTaskCard parent={parent} row={row} nowMs={nowMs} />
  ) : (
    <AssignmentTaskCard parent={parent} row={row} nowMs={nowMs} />
  );
}

/**
 * Every piece of work a Duet delegated, newest day first, archived Solos and handoffs included. The
 * profile's Solos list shows what is live; this is where finished work stays reachable.
 */
export function DuetSoloHistory({
  threadRef,
  onClose,
  onBack,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
  /** Returns to the Duet profile this view opened from. */
  readonly onBack?: (() => void) | undefined;
}) {
  const gt = useGT();
  const panelTabSlots = usePanelTabSlots();
  const hideDrawerHeader = panelTabSlots?.showPanelTabs === true;
  const addSurfaceButton = hideDrawerHeader ? null : (panelTabSlots?.addSurfaceButton ?? null);
  const captains = useCaptains(threadRef.environmentId);
  const captain = captainForThread(captains.data, threadRef.threadId);
  const assignmentIndex = useCaptainAssignments();

  // Joined so a Captain snapshot refresh with the same conversations keeps the mounts.
  const conversationIdsKey =
    captain === undefined ? "" : [captain.primaryThreadId, ...captain.earlierThreadIds].join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds each Captain conversation's family rows in shell state while the history is open
  useEffect(() => {
    if (conversationIdsKey === "") return;
    const releases = conversationIdsKey
      .split("\n")
      .map((threadId) =>
        threadFamilies.mount(appAtomRegistry, threadRef.environmentId, ThreadId.make(threadId)),
      );
    return () => {
      for (const release of releases) release();
    };
  }, [conversationIdsKey, threadRef.environmentId]);

  const liveShells = useQuietThreadShells();
  const archived = useArchivedThreadSnapshots([threadRef.environmentId]);
  const archivedShells =
    archived.snapshots.find((entry) => entry.environmentId === threadRef.environmentId)?.snapshot
      .threads ?? [];
  const shells = [
    ...liveShells,
    ...archivedShells.map((thread) => presentThreadShell(threadRef.environmentId, thread)),
  ];
  const projects = useProjects();
  const projectsById = new Map(
    projects
      .filter((project) => project.environmentId === threadRef.environmentId)
      .map((project) => [project.id, project] as const),
  );
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const currentDelegated = (projection?.subagents ?? []).filter(
    (task) => task.origin === "app_owned",
  );
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}Z`);
  const [groupExpansion, setGroupExpansion] = useState<Readonly<Record<string, boolean>>>({});
  const serverConfigs = useServerConfigs();
  const historySupported =
    serverConfigs.get(threadRef.environmentId)?.environment.capabilities
      .captainDelegatedTaskHistory === true;
  const history = useCaptainDelegatedTasksHistory(
    threadRef.environmentId,
    captain?.id,
    captain?.primaryThreadId,
    historySupported && captain !== undefined,
  );
  if (captain === undefined) {
    return (
      <div className="flex h-full flex-col bg-background dark:bg-[#1f1f1f]">
        {hideDrawerHeader ? null : (
          <DrawerHeader
            title={gt`Solo history`}
            onClose={onClose}
            onBack={onBack}
            addSurfaceButton={addSurfaceButton}
          />
        )}
        <DrawerEmpty>
          {captains.data == null && captains.error === null ? (
            <T>Loading Duet…</T>
          ) : (
            <T>This conversation has no Duet profile.</T>
          )}
        </DrawerEmpty>
      </div>
    );
  }

  const delegatedById = new Map<string, OrchestrationV2Subagent>();
  for (const task of history.subagents) delegatedById.set(task.id, task);
  for (const task of currentDelegated) delegatedById.set(task.id, task);
  const delegated = [...delegatedById.values()];
  const historyIncomplete = !historySupported || history.incomplete;
  const shellRows: TaskRow[] = [
    ...captainDelegatedLocalTasks({
      environmentId: threadRef.environmentId,
      captain,
      shells,
      subagents: delegated,
      includeArchived: true,
    }).flatMap((entry) => {
      const row = localTaskRow(entry);
      return row === null ? [] : [row];
    }),
    ...delegated
      .filter((task) => task.remoteChild !== undefined)
      .map((task) =>
        remoteTaskRow(
          task,
          liveShells.find(
            (thread) =>
              thread.environmentId === task.remoteChild?.environmentId &&
              thread.id === task.remoteChild.threadId,
          ) ?? null,
        ),
      ),
  ];
  const visibleRows = withAssignments(
    shellRows,
    captainAssignmentsOf(assignmentIndex, threadRef.environmentId, captain.id),
    threadRef.environmentId,
  ).sort(compareCaptainTasks);

  const groups: Array<{ key: string; label: string; today: boolean; rows: TaskRow[] }> = [];
  const byDay = new Map<string, TaskRow[]>();
  for (const row of visibleRows) {
    const key = dayKey(row.activityAtMs);
    const existing = byDay.get(key);
    if (existing) existing.push(row);
    else byDay.set(key, [row]);
  }
  for (const [key, groupRows] of byDay) {
    const date = new Date(groupRows[0]?.activityAtMs ?? nowMs);
    const ageDays = Math.floor((startOfDay(nowMs) - startOfDay(rowTime(date))) / DAY_MS);
    // A day ahead of this clock is today on a server whose clock runs ahead.
    const today = ageDays <= 0;
    const label = today
      ? gt({ context: "Duet task group" })`Today`
      : ageDays === 1
        ? gt({ context: "Duet task group" })`Yesterday`
        : ageDays < 7
          ? date.toLocaleDateString(undefined, { weekday: "long" })
          : date.toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
              year: date.getFullYear() === new Date(nowMs).getFullYear() ? undefined : "numeric",
            });
    groups.push({ key, label, today, rows: groupRows });
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background dark:bg-[#1f1f1f]"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          (onBack ?? onClose)();
        }
      }}
    >
      {hideDrawerHeader ? (
        onBack ? (
          <div className="mt-3 flex h-[26px] shrink-0 items-center px-4">
            {/* With the panel's tab bar shown there is no header to hold the way back. */}
            <BackToProfileButton onBack={onBack} />
          </div>
        ) : null
      ) : (
        <DrawerHeader
          title={gt`Solo history in #${{ channel: captain.name }}`}
          onClose={onClose}
          onBack={onBack}
          addSurfaceButton={addSurfaceButton}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-4">
        {historyIncomplete ? (
          <div className="mb-2 text-[12px] text-[#737373] dark:text-[#9a9a9a]">
            <T>Some older delegated tasks are not available from this server.</T>
          </div>
        ) : null}
        {visibleRows.length === 0 ? (
          history.isPending ? (
            <DrawerEmpty>
              <T>Loading delegated tasks…</T>
            </DrawerEmpty>
          ) : historyIncomplete || history.hasMore ? null : (
            <DrawerEmpty>
              <T>No delegated tasks yet.</T>
            </DrawerEmpty>
          )
        ) : (
          <div className="flex flex-col gap-3">
            {groups.map((group) => {
              const expanded = groupExpansion[group.key] ?? group.today;
              return (
                <section key={group.key}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    className="mb-2 flex h-6 cursor-pointer items-center gap-1 rounded-full bg-black/[0.045] px-2 text-[12px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:bg-white/[0.055]"
                    onClick={() =>
                      setGroupExpansion((current) => ({
                        ...current,
                        [group.key]: !expanded,
                      }))
                    }
                  >
                    <span>{group.label}</span>
                    <span aria-hidden>·</span>
                    <span>{group.rows.length}</span>
                    <ChevronDownIcon
                      aria-hidden
                      className={cn("size-3 transition-transform", !expanded && "-rotate-90")}
                    />
                  </button>
                  {expanded ? (
                    <ul className="flex flex-col gap-[18px]">
                      {group.rows.map((row) => (
                        <TaskRowCard
                          key={row.key}
                          parent={threadRef}
                          row={row}
                          project={
                            row.kind === "local" && row.thread
                              ? projectsById.get(row.thread.projectId)
                              : undefined
                          }
                          nowMs={nowMs}
                        />
                      ))}
                    </ul>
                  ) : null}
                </section>
              );
            })}
          </div>
        )}
        {history.hasMore ? (
          <button
            type="button"
            disabled={history.isPending}
            className="mt-3 h-7 cursor-pointer rounded-md border border-border px-2 text-[12px] text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-60"
            onClick={history.loadMore}
          >
            <T>Load more</T>
          </button>
        ) : null}
      </div>
    </div>
  );
}

function startOfDay(timestampMs: number): number {
  const date = new Date(timestampMs);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function rowTime(date: Date): number {
  return date.getTime();
}

function BackToProfileButton({ onBack }: { readonly onBack: () => void }) {
  const gt = useGT();
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      className="-ms-1.5 size-7 [-webkit-app-region:no-drag]"
      aria-label={gt`Back to profile`}
      onClick={onBack}
    >
      <ChevronLeftIcon />
    </Button>
  );
}

function DrawerHeader({
  title,
  onClose,
  onBack,
  addSurfaceButton,
}: {
  readonly title: string;
  readonly onClose: () => void;
  readonly onBack?: (() => void) | undefined;
  readonly addSurfaceButton?: ReactNode;
}) {
  const gt = useGT();
  const { trailingEdge } = useLayoutPane();
  return (
    <div
      className={cn(
        "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between gap-2 px-4",
        isElectron && "drag-region",
        isElectron && trailingEdge && "wco:pr-(--workspace-native-controls-inset)",
      )}
    >
      <div className="flex min-w-0 items-center gap-1">
        {onBack ? <BackToProfileButton onBack={onBack} /> : null}
        <h2 className="min-w-0 truncate text-[13px] font-medium text-foreground">{title}</h2>
      </div>
      <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
        {addSurfaceButton}
        <Button
          variant="ghost"
          size="icon-xs"
          className="size-7"
          aria-label={gt`Close Solo history`}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </div>
    </div>
  );
}
