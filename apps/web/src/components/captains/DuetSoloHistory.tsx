/* oxlint-disable t3code/no-styled-raw-controls, shadcn/no-arbitrary-values, t3code/no-raw-type-classes, t3code/no-dot-separated-text -- Duet drawer tabs and task rows are semantic custom rows with exact channel geometry, not shared button controls. */
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  captainAssignmentsOf,
  captainAssignmentState,
  captainAssignmentStateLabel,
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
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import type { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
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
import { ProjectFavicon } from "../ProjectFavicon";
import { WorkingStatusShine } from "../WorkingStatusShine";
import { CaptainTaskPreview, type CaptainTaskPreviewProps } from "./CaptainTaskPreview";
import { useCaptainTaskStatusLabel } from "./CaptainTaskRing";
import { SoloMoon, useProviderInstanceDriver } from "../chat/SoloMoon";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { Text } from "../ui/text";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import {
  captainLocalTaskStatus,
  captainTaskActivityMs,
  captainTaskDetail,
  compareCaptainTasks,
  withCaptainTaskAssignments,
  type CaptainTaskRow,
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

function localTaskRow(
  entry: CaptainDelegatedLocalTask,
  environmentId: EnvironmentId,
  fallbackTitle: string,
): CaptainTaskRow | null {
  const { thread, subagent } = entry;
  const threadId = thread?.id ?? subagent?.childThreadId;
  if (threadId == null) return null;
  const status = captainLocalTaskStatus(thread, subagent);
  return {
    key: threadId,
    thread,
    subagent,
    target: { environmentId, threadId },
    status,
    updatedAtMs: captainTaskActivityMs({ status, thread, subagent }),
    title: subagent?.title ?? thread?.title ?? fallbackTitle,
    detail: captainTaskDetail({ status, thread, subagent }),
  };
}

function remoteTaskRow(
  task: OrchestrationV2Subagent,
  child: NonNullable<OrchestrationV2Subagent["remoteChild"]>,
  thread: EnvironmentThreadShell | null,
): CaptainTaskRow {
  const status = captainLocalTaskStatus(thread, task);
  return {
    key: task.id,
    thread,
    subagent: task,
    target: child,
    status,
    updatedAtMs: captainTaskActivityMs({ status, thread, subagent: task }),
    title: task.title ?? child.title ?? child.label,
    detail: captainTaskDetail({ status, subagent: task }) ?? child.label,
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
        className="flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 text-left outline-none hover:surface-selected-soft focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        {...openProps}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <SoloMoon driver={driver} state={soloMoonState(status)} className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium leading-[18px] text-foreground">
            {title}
          </span>
          <span className="shrink-0 text-[12px] leading-4 tabular-nums text-muted-foreground">
            {elapsed}
          </span>
        </span>
        <span className="mt-0.5 block truncate pl-[26px] text-[12px] leading-4.5">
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
          <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pl-[26px] text-[12px] text-muted-foreground">
            {meta}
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
  readonly row: CaptainTaskRow;
  readonly project: Parameters<typeof ProjectMeta>[0]["project"] | undefined;
  readonly nowMs: number;
}) {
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
      title={row.title}
      elapsed={compactElapsed(row.updatedAtMs, nowMs, messages)}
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
  task,
  nowMs,
}: {
  readonly parent: ScopedThreadRef;
  readonly row: CaptainTaskRow;
  readonly task: OrchestrationV2Subagent;
  readonly nowMs: number;
}) {
  const messages = useMessages();
  const child = task.remoteChild;
  const { title } = row;
  const linked = useLinkedThreadOpener(parent, child, title, { offerLinkedPanel: true });
  const openProps = useDuetThreadTrigger(parent, null, linked);
  if (!child) return null;
  return (
    <TaskCardLayout
      status={row.status}
      driver={task.driver}
      assignment={row.assignment}
      title={title}
      elapsed={compactElapsed(row.updatedAtMs, nowMs, messages)}
      detail={row.detail}
      openProps={openProps}
    />
  );
}

function AssignmentTaskCard({
  parent,
  row,
  assignment,
  nowMs,
}: {
  readonly parent: ScopedThreadRef;
  readonly row: CaptainTaskRow;
  readonly assignment: CaptainAssignmentCard;
  readonly nowMs: number;
}) {
  const messages = useMessages();
  const { title } = row;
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
      elapsed={compactElapsed(row.updatedAtMs, nowMs, messages)}
      detail={null}
      openProps={openProps}
    />
  );
}

function DrawerEmpty({ children }: { readonly children: ReactNode }) {
  return <p className="px-3.5 py-2 text-left text-[13px] text-muted-foreground">{children}</p>;
}

function TaskRowCard({
  parent,
  row,
  project,
  nowMs,
}: {
  readonly parent: ScopedThreadRef;
  readonly row: CaptainTaskRow;
  readonly project: Parameters<typeof ProjectMeta>[0]["project"] | undefined;
  readonly nowMs: number;
}) {
  if (row.subagent?.remoteChild !== undefined) {
    return <RemoteTaskCard parent={parent} row={row} task={row.subagent} nowMs={nowMs} />;
  }
  if (row.subagent === undefined && row.assignment !== undefined) {
    return (
      <AssignmentTaskCard parent={parent} row={row} assignment={row.assignment} nowMs={nowMs} />
    );
  }
  return <LocalTaskCard parent={parent} row={row} project={project} nowMs={nowMs} />;
}

/**
 * Every piece of work a Duet delegated, newest day first, archived Solos and handoffs included. The
 * details' Solos list shows what is live; this is where finished work stays reachable. The details
 * pane draws its header.
 */
export function DuetSoloHistory({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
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
      <div className="min-h-0 flex-1 px-3">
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
  const shellsByRef = new Map<string, EnvironmentThreadShell>();
  for (const thread of shells) {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    if (!shellsByRef.has(key)) shellsByRef.set(key, thread);
  }
  const fallbackTitle = gt`Subagent`;
  const shellRows = [
    ...captainDelegatedLocalTasks({
      environmentId: threadRef.environmentId,
      captain,
      shells,
      subagents: delegated,
      includeArchived: true,
    }).flatMap((entry) => {
      const row = localTaskRow(entry, threadRef.environmentId, fallbackTitle);
      return row === null ? [] : [row];
    }),
    ...delegated.flatMap((task) => {
      const child = task.remoteChild;
      if (child === undefined) return [];
      return [remoteTaskRow(task, child, shellsByRef.get(threadKey(child)) ?? null)];
    }),
  ];
  const visibleRows = withCaptainTaskAssignments(
    shellRows,
    captainAssignmentsOf(assignmentIndex, threadRef.environmentId, captain.id),
    undefined,
    shellsByRef,
    true,
  ).sort(compareCaptainTasks);

  const groups: Array<{ key: string; label: string; today: boolean; rows: CaptainTaskRow[] }> = [];
  const byDay = new Map<string, CaptainTaskRow[]>();
  for (const row of visibleRows) {
    const key = dayKey(row.updatedAtMs);
    const existing = byDay.get(key);
    if (existing) existing.push(row);
    else byDay.set(key, [row]);
  }
  for (const [key, groupRows] of byDay) {
    const date = new Date(groupRows[0]?.updatedAtMs ?? nowMs);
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
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-5">
        {historyIncomplete ? (
          <div className="mb-2 px-3.5 text-[12px] text-muted-foreground">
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
                  <div className="flex min-h-7 items-center ps-3.5 pe-2.5 text-muted-foreground">
                    <ThreadDetailsControl
                      part="heading"
                      className="min-h-7"
                      aria-expanded={expanded}
                      onClick={() =>
                        setGroupExpansion((current) => ({
                          ...current,
                          [group.key]: !expanded,
                        }))
                      }
                    >
                      <Text variant="meta" emphasis tone="inherit" render={<h3 />}>
                        {group.label}
                      </Text>
                      <ChevronDownIcon
                        aria-hidden
                        className={cn(
                          "-ms-1 size-3.5 shrink-0 transition-[rotate] motion-reduce:transition-none",
                          !expanded && "-rotate-90",
                        )}
                      />
                      <span className="ms-auto text-caption tabular-nums">{group.rows.length}</span>
                    </ThreadDetailsControl>
                  </div>
                  {expanded ? (
                    <ul className="flex flex-col rounded-xl bg-(--details-group-fill,var(--card)) p-1 inset-ring inset-ring-(--details-group-rim,var(--border))">
                      {group.rows.map((row) => (
                        <TaskRowCard
                          key={row.key}
                          parent={threadRef}
                          row={row}
                          project={row.thread ? projectsById.get(row.thread.projectId) : undefined}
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
            className="mt-3 ms-1 h-7 cursor-pointer rounded-md border border-border px-2 text-[12px] text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-60"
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
