import { captainDelegatedLocalTasks } from "@t3tools/client-runtime/state/captains";
import {
  captainLocalTaskStatus,
  captainTaskActivityMs,
  captainTaskDetail,
  captainTaskFinishedMs,
  captainTaskIsRecent,
  compareCaptainTasks,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { Captain, EnvironmentId } from "@t3tools/contracts";

export type CaptainTaskRange = "today" | "all";

export interface CaptainTaskRow {
  readonly thread: EnvironmentThreadShell;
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
}): CaptainTaskGroup[] {
  const cutoffMs = input.nowMs - DAY_MS;
  return input.environments.flatMap(({ environmentId, captains }) =>
    captains.flatMap((captain) => {
      if (captain.archivedAt !== null) return [];
      if (input.captainId !== undefined && captain.id !== input.captainId) return [];
      const rows = captainDelegatedLocalTasks({
        environmentId,
        captain,
        shells: input.shells,
        subagents: [],
      })
        .flatMap(({ thread }) => {
          if (thread === null) return [];
          const status = captainLocalTaskStatus(thread, null);
          return [
            {
              thread,
              status,
              detail: captainTaskDetail({ status, thread }),
              updatedAtMs: captainTaskActivityMs({ status, thread }),
            },
          ];
        })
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

export function captainTaskLatestFinishMs(rows: ReadonlyArray<CaptainTaskRow>): number | null {
  let latest: number | null = null;
  for (const { thread } of rows) {
    const finished = captainTaskFinishedMs({ thread });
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
