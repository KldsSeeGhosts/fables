import type { EnvironmentThreadShell } from "./models.ts";
import { threadRuntimeIsActive } from "./shell.ts";
import { isOrchestrationV2WorkActive, type OrchestrationV2Subagent } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

/** One status vocabulary for a Captain's task, shared by the Tasks drawer, its header and chat. */
export type CaptainTaskStatus =
  | "needs-input"
  | "working"
  | "ready"
  | "failed"
  | "stopped"
  | "scheduled"
  | "done"
  | "unknown";

type TaskThread = Pick<
  EnvironmentThreadShell,
  | "hasPendingUserInput"
  | "hasPendingApprovals"
  | "pendingSubagentRequest"
  | "runtime"
  | "latestRun"
  | "settledAt"
  | "archivedAt"
>;

type TaskSubagent = Partial<
  Pick<OrchestrationV2Subagent, "status" | "startedAt" | "completedAt" | "updatedAt">
>;

const dateTimeMs = (value: DateTime.Utc | null | undefined) =>
  value == null ? null : DateTime.toEpochMillis(value);

const firstTimeMs = (...values: ReadonlyArray<DateTime.Utc | null | undefined>): number | null => {
  for (const value of values) {
    const millis = dateTimeMs(value);
    if (millis !== null) return millis;
  }
  return null;
};

/**
 * A follow-up run in the child, not the delegation that created it, when its request came after
 * the parent record's outcome. The request time is the only ordering the shell and projection share.
 */
function captainChildRunSupersedesDelegation(
  thread: Pick<EnvironmentThreadShell, "latestRun"> | null | undefined,
  subagent: TaskSubagent | null | undefined,
): boolean {
  if (!thread || !subagent) return false;
  const requestedAt = Date.parse(thread.latestRun?.requestedAt ?? "");
  if (!Number.isFinite(requestedAt)) return false;
  const delegatedAt = firstTimeMs(subagent.completedAt, subagent.startedAt, subagent.updatedAt);
  return delegatedAt !== null && requestedAt > delegatedAt;
}

/** A task the client has no shell for is unknown, never ready or done. */
export function captainThreadTaskStatus(thread: TaskThread | null | undefined): CaptainTaskStatus {
  if (!thread) return "unknown";
  // An archived task cannot use an answer or continue, so stale requests and runs are history.
  if (thread.archivedAt === null) {
    if (thread.hasPendingUserInput || thread.hasPendingApprovals || thread.pendingSubagentRequest) {
      return "needs-input";
    }
    if (threadRuntimeIsActive(thread.runtime)) return "working";
  } else if (threadRuntimeIsActive(thread.runtime) || thread.latestRun?.status === "running") {
    return "stopped";
  }
  if (thread.settledAt !== null) return "done";
  switch (thread.latestRun?.status) {
    case "completed":
      return "ready";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
    case "rolled_back":
      return "stopped";
    default:
      return "done";
  }
}

/** Status of a linked task whose child thread lives on another environment. */
export function captainSubagentTaskStatus(
  task: Pick<OrchestrationV2Subagent, "status" | "remoteChild">,
): CaptainTaskStatus {
  if (task.status === "waiting") return "needs-input";
  if (isOrchestrationV2WorkActive(task.status)) return "working";
  switch (task.status) {
    case "completed":
      return "ready";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
    default:
      return "done";
  }
}

export function captainOverviewTaskIsInFlight(task: OrchestrationV2Subagent): boolean {
  return isOrchestrationV2WorkActive(task.status) || captainSubagentTaskStatus(task) === "unknown";
}

/**
 * Status of a local task. The child's shell is live, so its requests and runs win; a settled shell
 * is done; otherwise the parent's record of the delegation decides.
 */
export function captainLocalTaskStatus(
  thread: TaskThread | null | undefined,
  subagent:
    | (Pick<OrchestrationV2Subagent, "status"> &
        Partial<Pick<OrchestrationV2Subagent, "startedAt" | "completedAt" | "updatedAt">>)
    | null
    | undefined,
): CaptainTaskStatus {
  const live = captainThreadTaskStatus(thread);
  if (live === "needs-input" || live === "working") return live;
  if (thread?.settledAt != null) return "done";
  if (subagent && !captainChildRunSupersedesDelegation(thread, subagent)) {
    // Archive freezes the child. A still-open parent record is stale there, while its terminal
    // outcome remains useful when the archived shell has no run detail of its own.
    if (
      thread?.archivedAt != null &&
      (subagent.status === "waiting" || isOrchestrationV2WorkActive(subagent.status))
    ) {
      return live;
    }
    return captainSubagentTaskStatus(subagent);
  }
  return live;
}

/** Task results are markdown, but a one-line detail renders as plain text. */
const plainLine = (line: string) =>
  line
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`+)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=[^\w*]|$)/g, "$1$2")
    .trim();

const firstLine = (text: string | null | undefined) =>
  text
    ?.split("\n")
    .map(plainLine)
    .find((line) => line !== "" && !/^(?:[-*_=]{3,}|`{3,}.*)$/.test(line)) ?? null;

/** The muted detail after the status word: progress while working, a result when finished, else the branch. */
export function captainTaskDetail(input: {
  readonly status: CaptainTaskStatus;
  readonly thread?:
    | Pick<EnvironmentThreadShell, "branch" | "runtime" | "latestRun">
    | null
    | undefined;
  readonly subagent?:
    | (Pick<OrchestrationV2Subagent, "progress" | "result"> &
        Partial<Pick<OrchestrationV2Subagent, "startedAt" | "completedAt" | "updatedAt">>)
    | null
    | undefined;
}): string | null {
  const childRun = captainChildRunSupersedesDelegation(input.thread, {
    status: "completed",
    ...input.subagent,
  });
  if (input.status === "working") {
    return (childRun ? null : firstLine(input.subagent?.progress)) ?? input.thread?.branch ?? null;
  }
  if (
    input.status === "ready" ||
    input.status === "failed" ||
    input.status === "stopped" ||
    input.status === "done"
  ) {
    return (
      (childRun ? null : firstLine(input.subagent?.result)) ??
      firstLine(input.thread?.runtime?.lastError) ??
      input.thread?.branch ??
      null
    );
  }
  return input.thread?.branch ?? null;
}

/** The task's actual finish time, independent of later settlement or metadata updates. */
export function captainTaskFinishedMs(input: {
  readonly thread?: Pick<EnvironmentThreadShell, "latestRun"> | null;
  readonly subagent?:
    | (Pick<OrchestrationV2Subagent, "completedAt"> &
        Partial<Pick<OrchestrationV2Subagent, "status" | "startedAt" | "updatedAt">>)
    | null
    | undefined;
}): number | null {
  const childRun = input.thread?.latestRun;
  const childFinishedMs =
    childRun?.completedAt == null || childRun.completedAtFallback === true
      ? null
      : Date.parse(childRun.completedAt);
  if (captainChildRunSupersedesDelegation(input.thread, input.subagent)) {
    return childFinishedMs;
  }
  if (input.subagent?.completedAt != null) {
    return DateTime.toEpochMillis(input.subagent.completedAt);
  }
  return childFinishedMs;
}

/** The time a task age describes: work started, outcomes finished, and requests last changed. */
export function captainTaskActivityMs(input: {
  readonly status: CaptainTaskStatus;
  readonly thread?: Pick<
    EnvironmentThreadShell,
    "createdAt" | "updatedAt" | "settledAt" | "latestRun"
  > | null;
  readonly subagent?:
    | Pick<OrchestrationV2Subagent, "startedAt" | "completedAt" | "updatedAt">
    | null
    | undefined;
}): number {
  if (input.status === "done" && input.thread?.settledAt != null) {
    return Date.parse(input.thread.settledAt);
  }
  const { subagent } = input;
  if (captainChildRunSupersedesDelegation(input.thread, subagent)) {
    const run = input.thread?.latestRun;
    if (input.status === "working") {
      return (
        Date.parse(run?.startedAt ?? run?.requestedAt ?? "") ||
        Date.parse(input.thread?.updatedAt ?? "") ||
        0
      );
    }
    if (
      input.status === "ready" ||
      input.status === "failed" ||
      input.status === "stopped" ||
      input.status === "done"
    ) {
      return Date.parse(run?.completedAt ?? "") || Date.parse(input.thread?.updatedAt ?? "") || 0;
    }
    return Date.parse(input.thread?.updatedAt ?? input.thread?.createdAt ?? "") || 0;
  }
  if (subagent) {
    if (input.status === "working" && subagent.startedAt != null) {
      return DateTime.toEpochMillis(subagent.startedAt);
    }
    if (
      (input.status === "ready" ||
        input.status === "failed" ||
        input.status === "stopped" ||
        input.status === "done") &&
      subagent.completedAt != null
    ) {
      return DateTime.toEpochMillis(subagent.completedAt);
    }
    return DateTime.toEpochMillis(subagent.updatedAt);
  }
  return Date.parse(input.thread?.updatedAt ?? input.thread?.createdAt ?? "") || 0;
}

/** Recent keeps open work regardless of age and finished work from the last day. */
export const captainTaskIsRecent = (
  status: CaptainTaskStatus,
  updatedAtMs: number,
  cutoffMs: number,
) => status === "needs-input" || status === "working" || updatedAtMs >= cutoffMs;

/** Newest activity first; status decides whether a task is recent, not where it sorts. */
export const compareCaptainTasks = (
  a: { readonly updatedAtMs: number },
  b: { readonly updatedAtMs: number },
) => b.updatedAtMs - a.updatedAtMs;

/**
 * How a Duet folds its finished Solos behind one summary line. Failures stay pinned in view so
 * collapsing never hides work that needs a look; the rest show only when expanded.
 */
export function foldCaptainFinishedTasks<Row>(
  rows: ReadonlyArray<Row>,
  statusOf: (row: Row) => CaptainTaskStatus,
  expanded: boolean,
): { readonly visible: ReadonlyArray<Row>; readonly folded: number } {
  if (expanded) return { visible: rows, folded: 0 };
  const visible = rows.filter((row) => statusOf(row) === "failed");
  return { visible, folded: rows.length - visible.length };
}

/** The Profile previews the same rows as collapsed Lineage. All tasks holds the history. */
export function captainProfileTasks<Row>(
  rows: ReadonlyArray<Row>,
  statusOf: (row: Row) => CaptainTaskStatus,
): ReadonlyArray<Row> {
  const needsInput: Row[] = [];
  const working: Row[] = [];
  const finished: Row[] = [];
  for (const row of rows) {
    const status = statusOf(row);
    if (status === "needs-input") needsInput.push(row);
    else if (status === "working") working.push(row);
    else finished.push(row);
  }
  return [
    ...needsInput,
    ...working,
    ...foldCaptainFinishedTasks(finished, statusOf, false).visible,
  ];
}

/** Working Solos shown before "Show more"; one leftover row is shown rather than hidden. */
const CAPTAIN_WORKING_VISIBLE_LIMIT = 6;

export const captainWorkingVisibleCount = (total: number, limit = CAPTAIN_WORKING_VISIBLE_LIMIT) =>
  total <= limit + 1 ? total : limit;

export function pageCaptainWorkingTasks<Row>(
  rows: ReadonlyArray<Row>,
  statusOf: (row: Row) => CaptainTaskStatus,
  extra = 0,
) {
  const workingCount = rows.filter((row) => statusOf(row) !== "needs-input").length;
  const limit = captainWorkingVisibleCount(workingCount, CAPTAIN_WORKING_VISIBLE_LIMIT + extra);
  if (limit === workingCount) return { visible: rows, hiddenCount: 0 };
  let remaining = limit;
  return {
    visible: rows.filter((row) => statusOf(row) === "needs-input" || remaining-- > 0),
    hiddenCount: workingCount - limit,
  };
}

const EXPANDED_DUET_LIMIT = 100;

export const duetFinishedExpansionKey = (environmentId: string, captainId: string) =>
  JSON.stringify([environmentId, captainId]);

export function normalizeExpandedDuetKeys(value: unknown): ReadonlyArray<string> {
  if (!Array.isArray(value)) return [];
  const keys = new Set<string>();
  for (let index = value.length - 1; index >= 0 && keys.size < EXPANDED_DUET_LIMIT; index--) {
    const key: unknown = value[index];
    if (typeof key === "string" && key.length > 0 && key.length <= 1024) keys.add(key);
  }
  return [...keys].reverse();
}

export function toggleExpandedDuetKey(value: unknown, key: string): ReadonlyArray<string> {
  const keys = normalizeExpandedDuetKeys(value);
  return keys.includes(key)
    ? keys.filter((entry) => entry !== key)
    : normalizeExpandedDuetKeys([...keys, key]);
}
