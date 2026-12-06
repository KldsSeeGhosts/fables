import {
  captainTaskFinishedMs,
  compareCaptainTasks,
  type CaptainTaskRange,
  type CaptainTaskRow,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import {
  subagentThreadTarget,
  type SubagentThreadTarget,
} from "@t3tools/client-runtime/state/thread-subagents";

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
