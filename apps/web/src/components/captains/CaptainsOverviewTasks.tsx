import {
  captainAssignmentState,
  captainAssignmentStateLabel,
  captainAssignmentTaskStatus,
  captainRecentlyFinishedTasks,
  type CaptainAssignmentCard,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { formatRelativeElapsed } from "../../timestampFormat";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { useQuietThreadProjection } from "../../state/entities";
import { Badge } from "../ui/badge";
import { ContentButton } from "../ui/button";
import { useCaptainTaskStatusLabel } from "./CaptainTaskRing";
import { SoloMoon, useProviderInstanceDriver } from "../chat/SoloMoon";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import {
  captainOverviewTaskIsInFlight,
  captainSubagentTaskStatus,
  captainTaskActivityMs,
  captainTaskDetail,
  captainThreadTaskStatus,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";

const elapsedAt = (epochMs: number, nowMs: number, resolve: ReturnType<typeof useMessages>) =>
  formatRelativeElapsed(Math.max(0, nowMs - epochMs), resolve).value;

function OverviewTaskRow({
  status,
  driver,
  title,
  captainName,
  elapsed,
  detail,
  stateLabel,
  disabled = false,
  onOpen,
}: {
  readonly status: CaptainTaskStatus;
  /** The Solo's provider driver; null draws the neutral moon. */
  readonly driver: string | null;
  readonly title: string;
  readonly captainName: string;
  readonly elapsed: string;
  readonly detail?: string | null;
  /** A durable assignment state, which says more than the task status. */
  readonly stateLabel?: string;
  readonly disabled?: boolean;
  readonly onOpen: () => void;
}) {
  const taskStatusLabel = useCaptainTaskStatusLabel(status);
  const statusLabel = stateLabel ?? taskStatusLabel;
  return (
    <li>
      <ContentButton
        variant="inset-row-multiline"
        data-duet-overview-task-row=""
        disabled={disabled}
        className="min-h-11 items-center"
        onClick={onOpen}
      >
        <SoloMoon driver={driver} state={soloMoonState(status)} disc size={28} className="size-7" />
        <span className="sr-only">{statusLabel}</span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-label text-foreground">{title}</span>
            <Badge size="sm" variant="secondary" className="max-w-28">
              <span className="truncate">{captainName}</span>
            </Badge>
            <span className="shrink-0 text-meta tabular-nums text-muted-foreground">{elapsed}</span>
          </span>
          <span className="mt-0.5 flex min-w-0 gap-2 text-meta text-muted-foreground">
            <span data-duet-task-status={status} className="shrink-0 whitespace-nowrap">
              {statusLabel}
            </span>
            {detail ? <span className="min-w-0 truncate">{detail}</span> : null}
          </span>
        </span>
      </ContentButton>
    </li>
  );
}

function OverviewLocalTaskRow({
  thread,
  captainName,
  nowMs,
  onOpen,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly captainName: string;
  readonly nowMs: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const messages = useMessages();
  const status = captainThreadTaskStatus(thread);
  const driver = useProviderInstanceDriver(thread.environmentId, thread.providerInstanceId);
  return (
    <OverviewTaskRow
      status={status}
      driver={driver}
      title={thread.title}
      captainName={captainName}
      elapsed={elapsedAt(captainTaskActivityMs({ status, thread }), nowMs, messages)}
      detail={captainTaskDetail({ status, thread })}
      onOpen={() => onOpen(thread.id)}
    />
  );
}

export function OverviewLocalTaskRows({
  threads,
  captainName,
  nowMs,
  onOpen,
}: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly captainName: string;
  readonly nowMs: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  return threads.map((thread) => (
    <OverviewLocalTaskRow
      key={thread.id}
      thread={thread}
      captainName={captainName}
      nowMs={nowMs}
      onOpen={onOpen}
    />
  ));
}

function OverviewRemoteSubagentRow({
  parent,
  task,
  captainName,
  nowMs,
}: {
  readonly parent: ScopedThreadRef;
  readonly task: OrchestrationV2Subagent;
  readonly captainName: string;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const child = task.remoteChild;
  const title = task.title ?? child?.title ?? child?.label ?? gt`Subagent`;
  const opener = useLinkedThreadOpener(parent, child, title);
  if (!child) return null;
  const status = captainSubagentTaskStatus(task);
  return (
    <OverviewTaskRow
      status={status}
      driver={task.driver}
      title={title}
      captainName={captainName}
      elapsed={elapsedAt(captainTaskActivityMs({ status, subagent: task }), nowMs, messages)}
      detail={captainTaskDetail({ status, subagent: task }) ?? child.label ?? null}
      disabled={opener === null}
      onOpen={() => opener?.open("primary")}
    />
  );
}

function OverviewFinishedLocalRow({
  task,
  captainName,
  nowMs,
  onOpen,
}: {
  readonly task: OrchestrationV2Subagent;
  readonly captainName: string;
  readonly nowMs: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const childThreadId = task.childThreadId;
  const status = captainSubagentTaskStatus(task);
  return (
    <OverviewTaskRow
      status={status}
      driver={task.driver}
      title={task.title ?? gt`Subagent`}
      captainName={captainName}
      elapsed={elapsedAt(captainTaskActivityMs({ status, subagent: task }), nowMs, messages)}
      detail={captainTaskDetail({ status, subagent: task })}
      disabled={childThreadId === null}
      onOpen={() => {
        if (childThreadId !== null) onOpen(childThreadId);
      }}
    />
  );
}

const delegatedTasks = (subagents: ReadonlyArray<OrchestrationV2Subagent> | undefined) =>
  (subagents ?? []).filter((task) => task.origin === "app_owned");

/** Running and waiting linked delegated-task counts for one Captain. */
export function useOverviewRemoteTaskCounts(parent: ScopedThreadRef | null) {
  const delegated = delegatedTasks(useQuietThreadProjection(parent)?.projection.subagents);
  let running = 0;
  let waiting = 0;
  for (const task of delegated) {
    if (!task.remoteChild || !isOrchestrationV2WorkActive(task.status)) continue;
    if (task.status === "waiting") waiting += 1;
    else running += 1;
  }
  return { running, waiting };
}

/** Active delegated tasks running in linked environments for one Captain. */
export function OverviewRemoteActiveTaskRows({
  parent,
  captainName,
  nowMs,
}: {
  readonly parent: ScopedThreadRef;
  readonly captainName: string;
  readonly nowMs: number;
}) {
  const delegated = delegatedTasks(useQuietThreadProjection(parent)?.projection.subagents);
  return delegated.flatMap((task) =>
    task.remoteChild && captainOverviewTaskIsInFlight(task)
      ? [
          <OverviewRemoteSubagentRow
            key={task.id}
            parent={parent}
            task={task}
            captainName={captainName}
            nowMs={nowMs}
          />,
        ]
      : [],
  );
}

/** Recently finished delegated tasks for one Captain, local and linked. */
export function OverviewFinishedTaskRows({
  parent,
  captainName,
  nowMs,
  limit,
  onOpen,
}: {
  readonly parent: ScopedThreadRef;
  readonly captainName: string;
  readonly nowMs: number;
  readonly limit: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const delegated = delegatedTasks(useQuietThreadProjection(parent)?.projection.subagents);
  return captainRecentlyFinishedTasks(delegated, limit).map((task) =>
    task.remoteChild ? (
      <OverviewRemoteSubagentRow
        key={task.id}
        parent={parent}
        task={task}
        captainName={captainName}
        nowMs={nowMs}
      />
    ) : (
      <OverviewFinishedLocalRow
        key={task.id}
        task={task}
        captainName={captainName}
        nowMs={nowMs}
        onOpen={onOpen}
      />
    ),
  );
}

function OverviewAssignmentRow({
  parent,
  assignment,
  captainName,
  nowMs,
  onOpen,
}: {
  readonly parent: ScopedThreadRef;
  readonly assignment: CaptainAssignmentCard;
  readonly captainName: string;
  readonly nowMs: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const messages = useMessages();
  const { threadId, title } = assignment;
  const local = assignment.environmentId === parent.environmentId;
  const opener = useLinkedThreadOpener(
    parent,
    local || threadId === null
      ? undefined
      : { environmentId: assignment.environmentId, threadId, label: title },
    title,
  );
  const state = captainAssignmentState(assignment);
  return (
    <OverviewTaskRow
      status={captainAssignmentTaskStatus(state)}
      driver={null}
      stateLabel={captainAssignmentStateLabel(state, messages)}
      title={title}
      captainName={captainName}
      elapsed={elapsedAt(Date.parse(assignment.updatedAt) || nowMs, nowMs, messages)}
      disabled={threadId === null || (!local && opener === null)}
      onOpen={() => {
        if (threadId === null) return;
        if (local) onOpen(threadId);
        else opener?.open("primary");
      }}
    />
  );
}

/** One Captain's assignment rows, opened directly on its host or through a linked read. */
export function OverviewAssignmentRows({
  parent,
  assignments,
  captainName,
  nowMs,
  onOpen,
}: {
  readonly parent: ScopedThreadRef;
  readonly assignments: ReadonlyArray<CaptainAssignmentCard>;
  readonly captainName: string;
  readonly nowMs: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  return assignments.map((assignment) => (
    <OverviewAssignmentRow
      key={assignment.cardKey}
      parent={parent}
      assignment={assignment}
      captainName={captainName}
      nowMs={nowMs}
      onOpen={onOpen}
    />
  ));
}

/** A list whose quiet empty line appears only when none of its row components render. */
export function OverviewTaskList({
  empty,
  children,
}: {
  readonly empty: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <>
      <ul className="peer flex flex-col gap-1">{children}</ul>
      <p className="hidden text-body text-muted-foreground peer-empty:block">{empty}</p>
    </>
  );
}
