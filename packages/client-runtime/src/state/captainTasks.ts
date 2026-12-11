import {
  captainAssignmentsOf,
  captainAssignmentState,
  captainAssignmentTaskStatus,
  captainDelegatedLocalTasks,
  captainShells,
  captainShellsByConversation,
  isCaptainActivityThread,
  type CaptainAssignmentCard,
  type CaptainAssignmentIndex,
  type CaptainAssignmentState,
} from "./captains.ts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { threadRuntimeIsActive } from "./shell.ts";
import {
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  type Captain,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ThreadId,
} from "@t3tools/contracts";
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
  | "pendingBackgroundTasks"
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
  // A finished provider turn still holds the thread while awaited background work runs, so its
  // completed run must not read as ready work for the Duet's Solo count.
  if (
    thread.archivedAt === null &&
    thread.runtime?.status === "idle" &&
    backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? [])
  ) {
    return "working";
  }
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
  // Accepted but not started, such as a Solo its machine has not begun yet.
  if (task.status === "pending") return "scheduled";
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

/** The child's live requests take priority. Settlement closes the work and preserves a failure. */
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
  const followsDelegation =
    subagent != null && !captainChildRunSupersedesDelegation(thread, subagent);
  if (thread?.settledAt != null) {
    const outcome = followsDelegation ? subagent.status : thread.latestRun?.status;
    return outcome === "failed" ? "failed" : "done";
  }
  if (followsDelegation) {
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
) =>
  status === "needs-input" ||
  status === "working" ||
  status === "scheduled" ||
  updatedAtMs >= cutoffMs;

/** Newest activity first; status decides whether a task is recent, not where it sorts. */
export const compareCaptainTasks = (
  a: { readonly updatedAtMs: number },
  b: { readonly updatedAtMs: number },
) => b.updatedAtMs - a.updatedAtMs;

export function foldCaptainFinishedTasks<Row>(
  rows: ReadonlyArray<Row>,
  expanded: boolean,
): { readonly visible: ReadonlyArray<Row>; readonly folded: number } {
  return expanded ? { visible: rows, folded: 0 } : { visible: [], folded: rows.length };
}

function captainProfileTasks(rows: ReadonlyArray<CaptainTaskRow>): ReadonlyArray<CaptainTaskRow> {
  const needsInput: CaptainTaskRow[] = [];
  const working: CaptainTaskRow[] = [];
  const queued: CaptainTaskRow[] = [];
  for (const row of rows) {
    if (row.status === "needs-input") needsInput.push(row);
    else if (row.status === "working") working.push(row);
    else if (row.status === "scheduled") queued.push(row);
  }
  return [...needsInput, ...working, ...queued];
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
  /** Its assignment recorded a result the user has not reviewed; a finished status alone is not one. */
  readonly resultReady?: true;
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
  readonly includeArchived?: boolean;
  readonly assignmentSourceThreadId?: ThreadId;
}): CaptainTaskGroup[] {
  const cutoffMs = input.nowMs - DAY_MS;
  const shellsByConversation = captainShellsByConversation(input.shells);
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
      const ownShells = captainShells(shellsByConversation, environmentId, captain);
      const projectedRows = captainDelegatedLocalTasks({
        environmentId,
        captain,
        shells: ownShells,
        subagents,
        includeArchived: input.includeArchived === true,
      }).flatMap(({ thread, subagent }): CaptainTaskRow[] => {
        const threadId = thread?.id ?? subagent?.childThreadId;
        if (threadId == null) return [];
        const known = thread ?? shellsByRef.get(threadKey({ environmentId, threadId }));
        if (
          known &&
          (known.deletedAt !== null ||
            (known.source !== undefined && isProviderNativeSubagentThread(known.source)))
        )
          return [];
        if (known?.archivedAt != null && input.includeArchived !== true) return [];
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
      const linkedRows = new Map<string, CaptainTaskRow>();
      if (
        lineage !== undefined &&
        (lineage.threadId === captain.primaryThreadId ||
          captain.earlierThreadIds.includes(lineage.threadId))
      ) {
        for (const subagent of subagents) {
          const target = subagent.remoteChild;
          if (
            subagent.origin !== "app_owned" ||
            target === undefined ||
            subagent.threadId !== lineage.threadId
          )
            continue;
          const key = threadKey(target);
          const thread = shellsByRef.get(key) ?? null;
          if (
            thread?.deletedAt != null ||
            (thread?.archivedAt != null && input.includeArchived !== true)
          )
            continue;
          const status = captainLocalTaskStatus(thread, subagent);
          linkedRows.set(key, {
            key,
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
      for (const thread of ownShells) {
        if (
          thread.environmentId === environmentId ||
          thread.connectionPhase !== "connected" ||
          thread.deletedAt !== null ||
          (thread.archivedAt !== null && input.includeArchived !== true) ||
          !isCaptainActivityThread(environmentId, captain, thread)
        )
          continue;
        const target = { environmentId: thread.environmentId, threadId: thread.id };
        const key = threadKey(target);
        if (linkedRows.has(key)) continue;
        const status = captainLocalTaskStatus(thread, null);
        linkedRows.set(key, {
          key,
          title: thread.title,
          thread,
          target,
          status,
          detail: captainTaskDetail({ status, thread }),
          updatedAtMs: captainTaskActivityMs({ status, thread }),
        });
      }
      const rows = withCaptainTaskAssignments(
        [...projectedRows, ...linkedRows.values()],
        captainAssignmentsOf(input.assignments ?? null, environmentId, captain.id)?.filter(
          (assignment) =>
            input.assignmentSourceThreadId === undefined ||
            assignment.sourceThreadId === input.assignmentSourceThreadId,
        ) ?? null,
        lineage?.threadId,
        shellsByRef,
        input.includeArchived === true,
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

export function selectDuetSolos(input: {
  readonly captain: Captain;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly assignments: CaptainAssignmentIndex | null;
  readonly lineage: TaskLineage;
}) {
  const { captain, lineage } = input;
  const rows = captainTaskGroups({
    ...input,
    environments: [
      {
        environmentId: lineage.environmentId,
        captains: [{ ...captain, primaryThreadId: lineage.threadId, earlierThreadIds: [] }],
      },
    ],
    assignmentSourceThreadId: lineage.threadId,
    range: "all",
    nowMs: 0,
    includeArchived: true,
  }).flatMap(({ rows }) => rows);
  return {
    rows,
    visible: captainProfileTasks(rows),
    ...summarizeDuetSolos(rows.map(({ status }) => status)),
  };
}

/**
 * Solos from a Duet's earlier conversations that still wait on the user. The Duet's status counts
 * them, so its current conversation lists them beside its own Solos.
 */
export function selectEarlierWaitingSolos(input: {
  readonly captain: Captain;
  readonly environmentId: EnvironmentId;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly exclude: ReadonlyArray<CaptainTaskRow>;
}): CaptainTaskRow[] {
  if (input.captain.earlierThreadIds.length === 0) return [];
  const shown = new Set(input.exclude.map(({ key }) => key));
  return captainTaskGroups({
    environments: [{ environmentId: input.environmentId, captains: [input.captain] }],
    shells: input.shells,
    range: "all",
    nowMs: 0,
  })
    .flatMap(({ rows }) => rows)
    .filter((row) => row.status === "needs-input" && !shown.has(row.key));
}

/** A Solo the Duet is still waiting on. Everything else is history that folds into Lineage. */
export const isActiveDuetSoloStatus = (status: CaptainTaskStatus) =>
  status === "working" || status === "needs-input" || status === "scheduled";

export function summarizeDuetSolos(statuses: ReadonlyArray<CaptainTaskStatus>) {
  let working = 0;
  let needsInput = 0;
  for (const status of statuses) {
    if (status === "working") working++;
    if (status === "needs-input") needsInput++;
  }
  return {
    total: statuses.length,
    active: statuses.filter(isActiveDuetSoloStatus).length,
    working,
    needsInput,
  };
}

const DUET_TODAY_LIMIT = 10;

/** Today's finished Solos by local calendar day, newest first. */
export function selectTodaySolos<
  Row extends Pick<CaptainTaskRow, "status" | "updatedAtMs" | "thread" | "subagent"> &
    Partial<Pick<CaptainTaskRow, "assignment">>,
>(rows: ReadonlyArray<Row>, nowMs: number): ReadonlyArray<Row & { readonly finishedAtMs: number }> {
  const now = DateTime.makeZonedUnsafe(nowMs, { timeZone: DateTime.zoneMakeLocal() });
  const startMs = DateTime.toEpochMillis(DateTime.startOf(now, "day"));
  const endMs = DateTime.toEpochMillis(DateTime.startOf(DateTime.add(now, { days: 1 }), "day"));
  const finished = rows.flatMap((row) => {
    if (row.status === "unknown" || isActiveDuetSoloStatus(row.status)) return [];
    // A delivered peer handoff is a delivery receipt, not a finished Solo. Tasks and History
    // label it Delivered; the Solo-only Today list must not call it Done or Result ready.
    if (row.assignment !== undefined && captainAssignmentState(row.assignment) === "delivered")
      return [];
    const finishedAtMs = captainTaskFinishedMs(row) ?? row.updatedAtMs;
    // A remote receipt without a finish time has updatedAtMs 0.
    return finishedAtMs > 0 && finishedAtMs >= startMs && finishedAtMs < endMs
      ? [{ ...row, finishedAtMs }]
      : [];
  });
  return finished
    .sort((left, right) => right.finishedAtMs - left.finishedAtMs)
    .slice(0, DUET_TODAY_LIMIT);
}

/**
 * Overlay assignment states onto the shell rows they match, and add assignments no shell covers.
 */
export function withCaptainTaskAssignments(
  rows: ReadonlyArray<CaptainTaskRow>,
  assignments: ReadonlyArray<CaptainAssignmentCard> | null,
  lineageThreadId: ThreadId | undefined,
  shellsByRef: ReadonlyMap<string, EnvironmentThreadShell>,
  includeArchived: boolean,
): CaptainTaskRow[] {
  if (assignments === null) return [...rows];
  // A direct peer handoff is one receipt per message, so several can target the same Duet
  // thread. They keep their own rows instead of collapsing by destination thread.
  const isDirectPeer = (assignment: CaptainAssignmentCard) =>
    assignment.receiptKey?.startsWith("peer:") === true ||
    assignment.id.startsWith("peer:") ||
    assignment.id.startsWith("incoming-peer:");
  const byThread = new Map<string, CaptainAssignmentCard>();
  for (const assignment of assignments) {
    if (isDirectPeer(assignment)) continue;
    if (assignment.threadId !== null) {
      const key = threadKey({
        environmentId: assignment.environmentId,
        threadId: assignment.threadId,
      });
      const previous = byThread.get(key);
      if (previous === undefined || assignment.updatedAt >= previous.updatedAt)
        byThread.set(key, assignment);
    }
  }
  const matched = new Set<string>();
  const enriched = rows.map((row): CaptainTaskRow => {
    const assignment = row.target === null ? undefined : byThread.get(threadKey(row.target));
    if (assignment === undefined) return row;
    matched.add(assignment.cardKey);
    const state = captainAssignmentState(assignment);
    if (
      row.subagent != null ||
      row.thread?.archivedAt != null ||
      (row.thread?.connectionPhase === "connected" &&
        row.thread.delegatedFrom?.environmentId === assignment.ownerEnvironmentId &&
        row.thread.delegatedFrom?.threadId === assignment.sourceThreadId &&
        (row.status !== "done" ||
          row.thread.settledAt !== null ||
          state === "destination_accepted" ||
          state === "unknown")) ||
      (lineageThreadId !== undefined &&
        row.thread?.lineage.parentThreadId === lineageThreadId &&
        (row.thread.latestRun !== null || row.thread.settledAt !== null || row.status !== "done"))
    )
      return withResultReady(row, state);
    return withResultReady(
      { ...row, assignment, status: captainAssignmentTaskStatus(state) },
      state,
    );
  });
  for (const assignment of assignments) {
    if (matched.has(assignment.cardKey)) continue;
    const target =
      assignment.threadId === null
        ? null
        : { environmentId: assignment.environmentId, threadId: assignment.threadId };
    const directPeer = isDirectPeer(assignment);
    if (!directPeer && target !== null && byThread.get(threadKey(target)) !== assignment) continue;
    const shell = target === null ? undefined : shellsByRef.get(threadKey(target));
    if (shell && (shell.deletedAt !== null || (shell.archivedAt !== null && !includeArchived)))
      continue;
    if (directPeer) {
      // The recipient shell's latest run says nothing about this receipt, so the row keeps the
      // assignment's own title, state and time. Navigation still uses the target.
      const state = captainAssignmentState(assignment);
      enriched.push({
        key: assignment.cardKey,
        title: assignment.title,
        thread: null,
        target,
        assignment,
        status: captainAssignmentTaskStatus(state),
        detail: null,
        updatedAtMs: Date.parse(assignment.updatedAt) || 0,
      });
      continue;
    }
    const state = captainAssignmentState(assignment);
    const assignmentStatus = captainAssignmentTaskStatus(state);
    const known = shell?.connectionPhase === "connected" && shell.deletedAt === null ? shell : null;
    // The parent projection can omit linked Solos. Their launch receipt may still say queued.
    const adopted =
      (state === "destination_accepted" || state === "unknown") &&
      known?.delegatedFrom?.environmentId === assignment.ownerEnvironmentId &&
      known.delegatedFrom.threadId === assignment.sourceThreadId;
    const finished =
      !adopted &&
      (assignmentStatus === "ready" ||
        assignmentStatus === "done" ||
        assignmentStatus === "failed" ||
        assignmentStatus === "stopped");
    const thread = adopted || finished ? known : null;
    const status =
      adopted && thread !== null ? captainLocalTaskStatus(thread, null) : assignmentStatus;
    // A remote receipt's updatedAt is its machine's last status answer, not when the work ended.
    const remoteCheckOnly =
      thread === null && finished && assignment.environmentId !== assignment.ownerEnvironmentId;
    enriched.push(
      withResultReady(
        {
          key: assignment.cardKey,
          title: thread?.title ?? assignment.title,
          thread,
          target,
          assignment,
          status,
          detail: captainTaskDetail({ status, thread }),
          updatedAtMs:
            thread !== null
              ? ((finished ? captainTaskFinishedMs({ thread }) : null) ??
                captainTaskActivityMs({ status, thread }))
              : remoteCheckOnly
                ? 0
                : Date.parse(assignment.updatedAt) || 0,
        },
        state,
      ),
    );
  }
  return enriched;
}

const withResultReady = (row: CaptainTaskRow, state: CaptainAssignmentState): CaptainTaskRow =>
  state === "result_produced" && (row.status === "ready" || row.status === "done")
    ? { ...row, resultReady: true }
    : row;
