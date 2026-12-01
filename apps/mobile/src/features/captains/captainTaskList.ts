import {
  captainAssignmentsOf,
  captainAssignmentState,
  captainAssignmentTaskStatus,
  captainDelegatedLocalTasks,
  type CaptainAssignmentCard,
  type CaptainAssignmentIndex,
} from "@t3tools/client-runtime/state/captains";
import {
  captainProfileTasks,
  captainLocalTaskStatus,
  captainTaskActivityMs,
  captainTaskDetail,
  captainTaskFinishedMs,
  captainTaskIsRecent,
  compareCaptainTasks,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { Captain, EnvironmentId, OrchestrationV2Subagent, ThreadId } from "@t3tools/contracts";

import {
  subagentThreadTarget,
  type SubagentThreadTarget,
} from "../threads/threadAgentsPresentation";

export type CaptainTaskRange = "today" | "all";

export interface CaptainTaskRow {
  readonly key: string;
  readonly title: string;
  /** Null for an assignment no local shell covers, such as remote work. */
  readonly thread: EnvironmentThreadShell | null;
  readonly target: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null;
  readonly assignment?: CaptainAssignmentCard | undefined;
  readonly subagent?: OrchestrationV2Subagent | null;
  readonly status: CaptainTaskStatus;
  readonly detail: string | null;
  readonly updatedAtMs: number;
}

export interface CaptainTaskGroup {
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly rows: ReadonlyArray<CaptainTaskRow>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

interface TaskLineage {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
}

/**
 * Each Captain's delegated tasks, newest activity first. Today keeps open work whatever its age and
 * outcomes from the last day; Captains with nothing to list are left out. Idle crew threads are
 * in `shells` only while their conversations' families are mounted (`useCaptainFamilies`).
 */
export function captainTaskGroups(input: {
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly captains: ReadonlyArray<Captain>;
  }>;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly range: CaptainTaskRange;
  readonly nowMs: number;
  readonly captainId?: string | undefined;
  readonly includeFailures?: boolean;
  /** Durable assignments from servers that track them; null keeps the shell-only view. */
  readonly assignments?: CaptainAssignmentIndex | null;
  readonly lineage?: TaskLineage | undefined;
}): CaptainTaskGroup[] {
  const cutoffMs = input.nowMs - DAY_MS;
  const shellsByRef = new Map(
    input.shells.map((thread) => [
      threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
      thread,
    ]),
  );
  return input.environments.flatMap(({ environmentId, captains }) =>
    captains.flatMap((captain) => {
      if (captain.archivedAt !== null) return [];
      if (input.captainId !== undefined && captain.id !== input.captainId) return [];
      const lineage = input.lineage?.environmentId === environmentId ? input.lineage : undefined;
      const subagents = lineage?.subagents ?? [];
      const projectedRows = captainDelegatedLocalTasks({
        environmentId,
        captain,
        shells: input.shells,
        subagents,
      }).flatMap(({ thread, subagent }): CaptainTaskRow[] => {
        const threadId = thread?.id ?? subagent?.childThreadId;
        if (threadId == null) return [];
        const status = captainLocalTaskStatus(thread, subagent);
        return [
          {
            key: threadId,
            title: thread?.title ?? subagent?.title ?? threadId,
            thread,
            subagent,
            target: { environmentId, threadId },
            status,
            detail: captainTaskDetail({ status, thread, subagent }),
            updatedAtMs: captainTaskActivityMs({ status, thread, subagent }),
          },
        ];
      });
      if (
        lineage !== undefined &&
        (lineage.threadId === captain.primaryThreadId ||
          captain.earlierThreadIds.includes(lineage.threadId))
      ) {
        for (const subagent of subagents) {
          const target = subagent.remoteChild;
          if (subagent.origin !== "app_owned" || target === undefined) continue;
          const key = threadKey(target);
          const thread = shellsByRef.get(key) ?? null;
          const status = captainLocalTaskStatus(thread, subagent);
          projectedRows.push({
            key: subagent.id,
            title: target.title ?? subagent.title ?? target.threadId,
            thread,
            subagent,
            target,
            status,
            detail: captainTaskDetail({ status, thread, subagent }),
            updatedAtMs: captainTaskActivityMs({ status, thread, subagent }),
          });
        }
      }
      const rows = withAssignments(
        projectedRows,
        captainAssignmentsOf(input.assignments ?? null, environmentId, captain.id),
        lineage?.threadId,
        shellsByRef,
      )
        .filter(
          (row) =>
            input.range === "all" ||
            (input.includeFailures === true && row.status === "failed") ||
            captainTaskIsRecent(row.status, row.updatedAtMs, cutoffMs),
        )
        .sort(compareCaptainTasks);
      return rows.length === 0 ? [] : [{ environmentId, captain, rows }];
    }),
  );
}

export function captainProfileTaskRows(input: {
  readonly captain: Captain;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly assignments: CaptainAssignmentIndex | null;
  readonly lineage: TaskLineage;
}) {
  const { captain, lineage } = input;
  const rows = captainTaskGroups({
    ...input,
    environments: [
      { environmentId: lineage.environmentId, captains: [{ ...captain, earlierThreadIds: [] }] },
    ],
    range: "all",
    nowMs: 0,
  })
    .flatMap(({ rows }) => rows)
    .filter(
      (row) => row.assignment === undefined || row.assignment.sourceThreadId === lineage.threadId,
    );
  return { rows, visible: captainProfileTasks(rows, (row) => row.status) };
}

/**
 * Overlay assignment states onto the shell rows they match, and add assignments no shell covers.
 * Offline work stays unknown, never done.
 */
function withAssignments(
  rows: ReadonlyArray<CaptainTaskRow>,
  assignments: ReadonlyArray<CaptainAssignmentCard> | null,
  lineageThreadId: ThreadId | undefined,
  shellsByRef: ReadonlyMap<string, EnvironmentThreadShell>,
): CaptainTaskRow[] {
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
  const enriched = rows.map((row) => {
    const assignment = row.target === null ? undefined : byThread.get(threadKey(row.target));
    if (assignment === undefined) return row;
    matched.add(assignment.cardKey);
    if (
      row.subagent != null ||
      (lineageThreadId !== undefined &&
        row.thread?.lineage.parentThreadId === lineageThreadId &&
        (row.thread.latestRun !== null || row.thread.settledAt !== null || row.status !== "done"))
    )
      return row;
    return {
      ...row,
      assignment,
      status: captainAssignmentTaskStatus(captainAssignmentState(assignment)),
    };
  });
  for (const assignment of assignments) {
    if (matched.has(assignment.cardKey)) continue;
    const target =
      assignment.threadId === null
        ? null
        : { environmentId: assignment.environmentId, threadId: assignment.threadId };
    const shell = target === null ? undefined : shellsByRef.get(threadKey(target));
    const state = captainAssignmentState(assignment);
    // The parent projection can omit linked Solos. Their launch receipt may still say queued.
    const thread =
      (state === "destination_accepted" || state === "unknown") &&
      shell?.connectionPhase === "connected" &&
      shell.deletedAt === null &&
      shell.settledAt !== null &&
      shell.delegatedFrom?.environmentId === assignment.ownerEnvironmentId &&
      shell.delegatedFrom.threadId === assignment.sourceThreadId
        ? shell
        : null;
    const status =
      thread === null ? captainAssignmentTaskStatus(state) : captainLocalTaskStatus(thread, null);
    enriched.push({
      key: assignment.cardKey,
      title: thread?.title ?? assignment.title,
      thread,
      target,
      assignment,
      status,
      detail: captainTaskDetail({ status, thread }),
      updatedAtMs:
        thread === null
          ? Date.parse(assignment.updatedAt) || 0
          : captainTaskActivityMs({ status, thread }),
    });
  }
  return enriched;
}

export function captainTaskLatestFinishMs(rows: ReadonlyArray<CaptainTaskRow>): number | null {
  let latest: number | null = null;
  for (const { thread, subagent } of rows) {
    const finished = captainTaskFinishedMs({ thread, subagent });
    if (finished !== null && Number.isFinite(finished) && (latest === null || finished > latest)) {
      latest = finished;
    }
  }
  return latest;
}

export interface CaptainTaskSection {
  readonly kind: "running" | "finished";
  readonly rows: ReadonlyArray<CaptainTaskRow>;
}

const RUNNING_RANK: Partial<Record<CaptainTaskStatus, number>> = {
  "needs-input": 0,
  working: 1,
  scheduled: 2,
  // Offline work may still be running there, so it never reads as finished.
  unknown: 3,
};

/**
 * The Duet shell's Running and Finished sections. Running puts what needs input first, then
 * work in progress; each section keeps the newest-first order within a status.
 */
export function captainTaskSections(
  rows: ReadonlyArray<CaptainTaskRow>,
): ReadonlyArray<CaptainTaskSection> {
  const running = rows
    .filter((row) => RUNNING_RANK[row.status] !== undefined)
    .sort((a, b) => RUNNING_RANK[a.status]! - RUNNING_RANK[b.status]! || compareCaptainTasks(a, b));
  const finished = rows
    .filter((row) => RUNNING_RANK[row.status] === undefined)
    .sort(compareCaptainTasks);
  return [
    { kind: "running" as const, rows: running },
    { kind: "finished" as const, rows: finished },
  ].filter((section) => section.rows.length > 0);
}

/**
 * What the sheet says when it lists no tasks. Failed environments explain themselves in their
 * notices, and linked Scratch rows already fill the sheet, so neither gets an empty line.
 */
export function captainTasksEmptyState(input: {
  readonly loading: boolean;
  readonly environments: ReadonlyArray<{ readonly status: string }>;
  readonly range: CaptainTaskRange;
  readonly scratchRows: number;
}): "loading" | CaptainTaskRange | null {
  if (input.loading) return "loading";
  if (
    input.environments.length > 0 &&
    input.environments.every(({ status }) => status === "failed")
  ) {
    return null;
  }
  return input.scratchRows > 0 ? null : input.range;
}

/**
 * Where an assignment's thread opens from its Duet's host: there directly, on a worker this app
 * is connected to, or as a read through the host's link, like a peer-linked Solo.
 */
export function assignmentThreadTarget(
  viaEnvironmentId: EnvironmentId,
  target: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null,
  label: string,
  ownConnection: (environmentId: EnvironmentId) => { readonly connected: boolean } | undefined,
  isLinked: (environmentId: EnvironmentId) => boolean,
): SubagentThreadTarget | null {
  if (target === null || target.environmentId === viaEnvironmentId) return target;
  return subagentThreadTarget(
    { childThreadId: null, remoteChild: { ...target, label } },
    viaEnvironmentId,
    ownConnection,
    isLinked,
  );
}
