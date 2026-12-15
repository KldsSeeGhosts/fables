import {
  isCaptainThreadId,
  type Captain,
  type CaptainAssignmentsPage,
  type CaptainAssignmentSummary,
  type CaptainDocumentName,
  type CaptainHandoffRecovery,
  type CaptainId,
  type CaptainSnapshot,
  type FleetChorusState,
  type FleetChorusStatus,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2ThreadShell,
  type RuntimeRequestId,
  type ScheduledTask,
  type ScopedThreadRef,
  type SoloDecisionTarget,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { scopeThreadRef } from "../environment/scoped.ts";
import {
  captainOverviewTaskIsInFlight,
  captainSubagentTaskStatus,
  captainThreadTaskStatus,
  type CaptainTaskStatus,
} from "./captainTasks.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import { threadRuntimeIsActive, type EnvironmentThreadShell } from "./models.ts";
import { hasUnseenCompletion, hasUnseenRunFailure } from "./threadSettled.ts";

export type { SoloRequestCard } from "./soloRequests.ts";

export const captainForThread = (snapshot: CaptainSnapshot | null, threadId: ThreadId) =>
  snapshot?.captains.find((captain) => captain.primaryThreadId === threadId);

export function captainAssignmentState(
  assignment: Pick<
    CaptainAssignmentSummary,
    "delivery" | "execution" | "settlement" | "changesRequested" | "statusAvailable"
  > &
    Partial<Pick<CaptainAssignmentSummary, "receiptKey" | "runId">>,
) {
  if (assignment.settlement === "reviewed" || assignment.settlement === "integrated") {
    return assignment.settlement;
  }
  if (assignment.settlement === "result_produced") {
    return assignment.changesRequested ? ("changes_requested" as const) : assignment.settlement;
  }
  if (
    assignment.settlement === "integration_conflicted" ||
    assignment.settlement === "integration_failed"
  ) {
    return "failed";
  }
  if (assignment.delivery === "rejected" || assignment.execution === "failed") return "failed";
  // A delivered remote handoff settles the sender's row with no local run, so its completed
  // execution is the delivery receipt, not a finished recipient run.
  if (
    assignment.execution === "completed" &&
    assignment.receiptKey?.startsWith("peer:") === true &&
    assignment.runId === null
  ) {
    return "delivered";
  }
  if (assignment.execution === "completed" || assignment.execution === "cancelled") {
    return assignment.execution;
  }
  // Nothing has reached its machine yet, so there is no remote status to be stale.
  if (assignment.delivery === "source_queued" && assignment.execution !== "blocked") {
    return "source_queued";
  }
  if (!assignment.statusAvailable) return "unknown";
  if (assignment.execution === "queued") return "destination_accepted";
  return assignment.execution;
}

export function captainPeerAssignmentMessageId(
  assignment: Pick<CaptainAssignmentSummary, "id" | "receiptKey">,
) {
  if (assignment.receiptKey?.startsWith("peer:") === true) return assignment.receiptKey.slice(5);
  if (assignment.id.startsWith("peer:")) return assignment.id.slice(5);
  if (assignment.id.startsWith("incoming-peer:")) return assignment.id.slice(14);
  return null;
}

/**
 * A peer handoff a person may clear without guessing about started work. Delivered and unknown
 * are included: the sender cannot see whether remote work is still queued, old destination
 * projections can be missing, and the server checks the authoritative run before it clears.
 */
export function captainAssignmentCanClearPeerHandoff(
  assignment: Pick<
    CaptainAssignmentSummary,
    | "id"
    | "receiptKey"
    | "sourceThreadId"
    | "delivery"
    | "execution"
    | "settlement"
    | "statusAvailable"
  > &
    Partial<Pick<CaptainAssignmentSummary, "changesRequested" | "runId">>,
) {
  if (assignment.sourceThreadId === null || captainPeerAssignmentMessageId(assignment) === null) {
    return false;
  }
  const state = captainAssignmentState(assignment);
  return (
    state === "source_queued" ||
    state === "destination_accepted" ||
    state === "delivered" ||
    state === "unknown"
  );
}

const escapeKeyPart = (value: string) =>
  value.includes("\\") || value.includes("\0")
    ? value.replaceAll("\\", "\\\\").replaceAll("\0", "\\0")
    : value;
const joinKeyParts = (...parts: ReadonlyArray<string>) => parts.map(escapeKeyPart).join("\0");

export function indexCaptainAssignments(
  pages: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly page: CaptainAssignmentsPage;
    readonly connected: boolean;
  }>,
) {
  type AssignmentCard = CaptainAssignmentSummary & { readonly cardKey: string };
  type Observation = { readonly item: CaptainAssignmentSummary; readonly connected: boolean };
  const observations = new Map<string, { source?: Observation; destinations: Observation[] }>();
  // Servers whose live page dropped open work, with the cursor that pages past it.
  const partial = new Map<EnvironmentId, NonNullable<CaptainAssignmentsPage["nextCursor"]>>();
  for (const { environmentId, page, connected } of pages) {
    if (page.attentionTruncated === true && page.nextCursor !== null) {
      partial.set(environmentId, page.nextCursor);
    }
    for (const item of page.assignments) {
      const soloId =
        item.assignmentId ??
        (item.receiptKey?.startsWith("solo:") === true ? item.receiptKey.slice(5) : undefined);
      const key =
        soloId !== undefined
          ? joinKeyParts(item.ownerEnvironmentId, item.captainId, soloId)
          : item.receiptKey === null
            ? joinKeyParts(environmentId, item.id)
            : joinKeyParts(item.environmentId, item.receiptKey);
      const known = observations.get(key) ?? { destinations: [] };
      if (item.destinationProjection) known.destinations.push({ item, connected });
      else known.source ??= { item, connected };
      observations.set(key, known);
    }
  }
  const byEnvironment = new Map<EnvironmentId, Map<CaptainId, AssignmentCard[]>>();
  const needsYou = new Map<string, AssignmentCard>();
  for (const [cardKey, { source, destinations }] of observations) {
    const destination =
      source?.item.assignmentId === undefined
        ? destinations.reduce<Observation | undefined>(
            (latest, observation) =>
              latest === undefined || observation.item.updatedAt > latest.item.updatedAt
                ? observation
                : latest,
            undefined,
          )
        : destinations.find(
            ({ item }) =>
              item.environmentId === source.item.environmentId &&
              item.threadId === source.item.threadId,
          );
    const identity = source ?? destination;
    if (identity === undefined) continue;
    const execution = destination?.connected ? destination : identity;
    const item = identity.item;
    const settlement =
      destination !== undefined &&
      destination.item.settlement !== "none" &&
      (destination.connected || item.settlement === "none")
        ? destination
        : identity;
    const { changesRequested: _changesRequested, ...summary } = item;
    const terminalAt = [item, execution.item, destination?.item, settlement.item].reduce<
      string | undefined
    >(
      (latest, observation) =>
        observation?.terminalAt !== undefined &&
        (latest === undefined || Date.parse(observation.terminalAt) > Date.parse(latest))
          ? observation.terminalAt
          : latest,
      undefined,
    );
    const assignment = {
      ...summary,
      ...(terminalAt === undefined ? {} : { terminalAt }),
      ...(settlement.item.changesRequested === true ? { changesRequested: true as const } : {}),
      cardKey,
      delivery: destination?.item.delivery ?? item.delivery,
      threadId: execution.item.threadId ?? destination?.item.threadId ?? item.threadId,
      runId: execution.item.runId ?? destination?.item.runId ?? item.runId,
      execution: execution.item.execution,
      statusAvailable:
        execution.connected &&
        execution.item.statusAvailable &&
        (settlement.item.settlement === "none" || settlement.connected),
      settlement: settlement.item.settlement,
      updatedAt:
        item.updatedAt > settlement.item.updatedAt ? item.updatedAt : settlement.item.updatedAt,
      pendingRequest: execution.item.pendingRequest,
    };
    let captains = byEnvironment.get(item.ownerEnvironmentId);
    if (captains === undefined) {
      captains = new Map();
      byEnvironment.set(item.ownerEnvironmentId, captains);
    }
    const bucket = captains.get(item.captainId);
    if (bucket === undefined) captains.set(item.captainId, [assignment]);
    else bucket.push(assignment);
    if (assignment.pendingRequest !== null && assignment.threadId !== null) {
      needsYou.set(
        joinKeyParts(item.environmentId, assignment.threadId, assignment.pendingRequest.id),
        assignment,
      );
    }
  }
  // The overview needs live reports only. Keep the original pages when a cached
  // report was merged with them so it can use the same receipt matching rules.
  return {
    byEnvironment,
    needsYou,
    partial,
    ...(pages.some((page) => !page.connected)
      ? { livePages: pages.filter((page) => page.connected) }
      : {}),
  };
}

export const assignmentEvidenceAvailability = (evidence: { readonly content?: string }) =>
  evidence.content === undefined ? "unavailable" : "captured";

export type CaptainAssignmentIndex = ReturnType<typeof indexCaptainAssignments>;
export type CaptainAssignmentCard = CaptainAssignmentSummary & { readonly cardKey: string };

export function soloJobGroups(assignments: ReadonlyArray<CaptainAssignmentCard>) {
  const jobs = new Map<string, CaptainAssignmentCard[]>();
  for (const assignment of assignments) {
    if (!assignment.id.startsWith("task:") && !assignment.id.startsWith("solo:")) continue;
    const key = JSON.stringify([
      assignment.ownerEnvironmentId,
      assignment.captainId,
      assignment.sourceThreadId,
      assignment.sourceRunId ?? null,
      assignment.sourceRunId ? null : assignment.cardKey,
    ]);
    const group = jobs.get(key);
    if (group) group.push(assignment);
    else jobs.set(key, [assignment]);
  }
  return jobs;
}

export function soloReviewTargets(
  assignment: CaptainAssignmentSummary,
  worker: {
    readonly environmentId: EnvironmentId;
    readonly thread: Pick<OrchestrationV2ThreadShell, "id" | "worktreePath" | "pullRequests">;
    readonly checkpoints: ReadonlyArray<OrchestrationV2Checkpoint>;
  } | null,
) {
  const { environmentId, threadId, runId, linkedResult } = assignment;
  const exact =
    worker?.environmentId === environmentId && worker.thread.id === threadId ? worker : null;
  const record =
    linkedResult && linkedResult.environmentId === environmentId && linkedResult.runId === runId
      ? linkedResult
      : null;
  const diffs =
    exact?.checkpoints.flatMap((checkpoint) => {
      if (
        !threadId ||
        !runId ||
        !exact.thread.worktreePath ||
        checkpoint.threadId !== threadId ||
        checkpoint.runId !== runId ||
        checkpoint.status !== "ready" ||
        checkpoint.conversationOnly ||
        checkpoint.appRunOrdinal === null ||
        checkpoint.files.length === 0
      )
        return [];
      return [
        {
          environmentId,
          threadId,
          runId,
          checkpointId: checkpoint.id,
          scopeId: checkpoint.scopeId,
          worktreePath: exact.thread.worktreePath,
          fromTurnCount: checkpoint.appRunOrdinal - 1,
          toTurnCount: checkpoint.appRunOrdinal,
        },
      ];
    }) ?? [];
  return {
    diffs,
    threadPullRequests: exact?.thread.pullRequests ?? [],
    tests: record?.tests ?? null,
    testsOmitted: record?.testsOmitted ?? null,
    review: record?.review ?? null,
    settlement: assignment.settlement,
  };
}
export type CaptainAssignmentState = ReturnType<typeof captainAssignmentState>;

type CaptainAssignmentSource = {
  readonly environmentId: EnvironmentId;
  readonly page: CaptainAssignmentsPage | null;
  readonly connected: boolean;
};
type CaptainAssignmentSelection = {
  readonly sources: ReadonlyArray<CaptainAssignmentSource>;
  readonly result: CaptainAssignmentIndex | null;
};

const CAPTAIN_ASSIGNMENT_SELECTION_CACHE_SIZE = 8;
const captainAssignmentSelections: CaptainAssignmentSelection[] = [];
const sameAssignmentSource = (left: CaptainAssignmentSource, right: CaptainAssignmentSource) =>
  left.environmentId === right.environmentId &&
  left.page === right.page &&
  left.connected === right.connected;
const sameAssignmentSources = (
  left: ReadonlyArray<CaptainAssignmentSource>,
  right: ReadonlyArray<CaptainAssignmentSource>,
) =>
  left.length === right.length &&
  left.every((source, index) => sameAssignmentSource(source, right[index]!));

/** Index the live pages of servers that track assignments; null when none of them does. */
export function selectCaptainAssignments(
  sources: ReadonlyArray<CaptainAssignmentSource>,
): CaptainAssignmentIndex | null {
  const cachedIndex = captainAssignmentSelections.findIndex(({ sources: cached }) =>
    sameAssignmentSources(cached, sources),
  );
  if (cachedIndex >= 0) {
    const [cached] = captainAssignmentSelections.splice(cachedIndex, 1);
    captainAssignmentSelections.unshift(cached!);
    return cached!.result;
  }
  const pages = sources.flatMap(({ environmentId, page, connected }) =>
    page === null ? [] : [{ environmentId, page, connected }],
  );
  const result = pages.length === 0 ? null : indexCaptainAssignments(pages);
  captainAssignmentSelections.unshift({
    sources: sources.map(({ environmentId, page, connected }) => ({
      environmentId,
      page,
      connected,
    })),
    result,
  });
  if (captainAssignmentSelections.length > CAPTAIN_ASSIGNMENT_SELECTION_CACHE_SIZE) {
    captainAssignmentSelections.pop();
  }
  return result;
}

export const captainAssignmentsOf = (
  index: CaptainAssignmentIndex | null,
  environmentId: EnvironmentId,
  captainId: CaptainId,
): ReadonlyArray<CaptainAssignmentCard> | null =>
  index === null ? null : (index.byEnvironment.get(environmentId)?.get(captainId) ?? []);

/** The task-ring status for an assignment state. */
export function captainAssignmentTaskStatus(state: CaptainAssignmentState) {
  switch (state) {
    case "running":
      return "working" as const;
    case "blocked":
      return "needs-input" as const;
    case "source_queued":
    case "destination_accepted":
      return "scheduled" as const;
    case "completed":
    case "delivered":
    case "result_produced":
      return "ready" as const;
    // The result needs another pass, so it stays open work rather than done.
    case "changes_requested":
      return "scheduled" as const;
    case "reviewed":
    case "integrated":
      return "done" as const;
    case "failed":
      return "failed" as const;
    case "cancelled":
      return "stopped" as const;
    case "unknown":
      return "unknown" as const;
  }
}

export function captainAssignmentStateLabel(state: CaptainAssignmentState, resolve: M = mFallback) {
  switch (state) {
    case "source_queued":
      return resolve(msg({ context: "delegated work not yet accepted by its machine" })`Queued`);
    case "destination_accepted":
      return resolve(msg({ context: "delegated work accepted, not started" })`Accepted`);
    case "running":
      return resolve(msg({ context: "delegated work state" })`Running`);
    case "blocked":
      return resolve(msg({ context: "delegated work state" })`Needs input`);
    case "completed":
      return resolve(msg("Finished, no result recorded"));
    case "delivered":
      return resolve(msg("Delivered"));
    case "failed":
      return resolve(msg({ context: "delegated work state" })`Failed`);
    case "cancelled":
      return resolve(msg({ context: "delegated work state" })`Cancelled`);
    case "unknown":
      return resolve(msg("Offline, status unknown"));
    case "result_produced":
      return resolve(msg("Result ready for review"));
    case "changes_requested":
      return resolve(msg({ context: "delegated work state" })`Changes requested`);
    case "reviewed":
      return resolve(msg({ context: "delegated work state" })`Approved`);
    case "integrated":
      return resolve(msg({ context: "delegated work state" })`Integrated`);
  }
}

const OPEN_TASK_STATUSES: ReadonlySet<CaptainTaskStatus> = new Set([
  "needs-input",
  "working",
  "scheduled",
  "unknown",
]);

/**
 * The finish time used by overview rows. `terminalAt` is the server's stable finish time;
 * `updatedAt` remains the compatibility fallback for assignment pages from older servers.
 */
export function captainAssignmentFinishedMs(
  assignment: Pick<CaptainAssignmentSummary, "terminalAt" | "updatedAt">,
) {
  const terminalMs =
    assignment.terminalAt === undefined ? Number.NaN : Date.parse(assignment.terminalAt);
  if (Number.isFinite(terminalMs)) return terminalMs;
  const updatedMs = Date.parse(assignment.updatedAt);
  return Number.isFinite(updatedMs) ? updatedMs : 0;
}

/** Shells belong to their own machine. Assignment pages can also report linked workers. */
export function captainOverviewSources(
  connectedIds: ReadonlyArray<EnvironmentId>,
  shells: ReadonlyArray<EnvironmentThreadShell>,
  assignments: CaptainAssignmentIndex | null,
) {
  const connected = new Set(connectedIds);
  return {
    connected,
    shells: shells.filter(
      (shell) =>
        connected.has(shell.environmentId) &&
        (shell.connectionPhase === undefined || shell.connectionPhase === "connected"),
    ),
    assignments:
      assignments?.livePages === undefined
        ? assignments
        : selectCaptainAssignments(assignments.livePages),
  };
}

/**
 * One Captain's assignments for the overview: open work, and its latest finished results newest
 * first. Null when the live pages have no rows for this Captain, so the caller keeps the shell view.
 */
export function captainOverviewAssignments(
  index: CaptainAssignmentIndex | null,
  environmentId: EnvironmentId,
  captainId: CaptainId,
  finishedLimit: number,
) {
  const cards = index?.byEnvironment.get(environmentId)?.get(captainId);
  if (cards === undefined) return null;
  const inFlight: CaptainAssignmentCard[] = [];
  const finished: CaptainAssignmentCard[] = [];
  for (const card of cards) {
    if (OPEN_TASK_STATUSES.has(captainAssignmentTaskStatus(captainAssignmentState(card)))) {
      inFlight.push(card);
    } else {
      finished.push(card);
    }
  }
  inFlight.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  finished.sort(
    (a, b) =>
      captainAssignmentFinishedMs(b) - captainAssignmentFinishedMs(a) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
  return { inFlight, finished: finished.slice(0, finishedLimit) };
}

/**
 * Where an open overview task sits. Only started work is `running`; queued or accepted work
 * waits to start, and blocked, unknown or returned work stays `open` without counting as either.
 */
export type CaptainOverviewLane = "running" | "waiting" | "open";

export type CaptainOverviewTask =
  | { readonly lane: CaptainOverviewLane; readonly thread: EnvironmentThreadShell }
  | { readonly lane: CaptainOverviewLane; readonly assignment: CaptainAssignmentCard }
  | { readonly lane: CaptainOverviewLane; readonly subagent: OrchestrationV2Subagent };

function captainAssignmentOverviewLane(state: CaptainAssignmentState): CaptainOverviewLane {
  if (state === "running") return "running";
  return state === "source_queued" || state === "destination_accepted" ? "waiting" : "open";
}

function captainThreadOverviewLane(thread: EnvironmentThreadShell): CaptainOverviewLane {
  if (captainThreadTaskStatus(thread) !== "working") return "open";
  return thread.runtime?.status === "queued" ? "waiting" : "running";
}

function captainSubagentOverviewLane(task: OrchestrationV2Subagent): CaptainOverviewLane {
  if (task.status === "pending") return "waiting";
  return captainSubagentTaskStatus(task) === "working" ? "running" : "open";
}

/** A task's state word on the overview when its task status alone would mislabel it. */
export function captainOverviewTaskState(task: CaptainOverviewTask): CaptainAssignmentState | null {
  if ("assignment" in task) return captainAssignmentState(task.assignment);
  if (task.lane !== "waiting") return null;
  return "thread" in task ? "source_queued" : "destination_accepted";
}

/**
 * One Duet's open work for the overview. Assignment rows replace the shell view on servers that
 * track them; otherwise local child shells come first and a linked delegation already shown by
 * its own shell is skipped, so no task counts twice.
 */
export function captainOverviewWork(input: {
  readonly primary: EnvironmentThreadShell | undefined;
  readonly children: ReadonlyArray<EnvironmentThreadShell>;
  /** The Duet's open assignments, or null when its server does not track them. */
  readonly assignments: ReadonlyArray<CaptainAssignmentCard> | null;
  /** The primary conversation's delegated tasks, when the page subscribed to them. */
  readonly delegations: ReadonlyArray<OrchestrationV2Subagent>;
}) {
  const { primary } = input;
  const tasks: CaptainOverviewTask[] = [];
  if (input.assignments !== null) {
    for (const assignment of input.assignments) {
      const lane = captainAssignmentOverviewLane(captainAssignmentState(assignment));
      tasks.push({ lane, assignment });
    }
  } else {
    const shown = new Set<string>();
    for (const thread of [...input.children].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    )) {
      shown.add(threadKey({ environmentId: thread.environmentId, threadId: thread.id }));
      tasks.push({ lane: captainThreadOverviewLane(thread), thread });
    }
    for (const subagent of input.delegations) {
      const child = subagent.remoteChild;
      if (subagent.origin !== "app_owned" || child === undefined) continue;
      if (!captainOverviewTaskIsInFlight(subagent) || shown.has(threadKey(child))) continue;
      shown.add(threadKey(child));
      tasks.push({ lane: captainSubagentOverviewLane(subagent), subagent });
    }
  }
  // Awaited Solos also hold the conversation, but they are counted as their own tasks.
  // A queued conversation has not started, so it waits instead of counting as working
  // and stays out of the task lists: it is the conversation, not a delegated task.
  const conversationWorking =
    primary !== undefined &&
    primary.archivedAt === null &&
    threadRuntimeIsActive(primary.runtime) &&
    primary.runtime?.status !== "queued" &&
    captainThreadTaskStatus(primary) === "working";
  const conversationQueued =
    primary !== undefined &&
    primary.archivedAt === null &&
    primary.runtime?.status === "queued" &&
    captainThreadTaskStatus(primary) === "working";
  const background =
    primary === undefined || primary.archivedAt !== null
      ? []
      : primary.pendingBackgroundTasks.flatMap((task) =>
          task.kind === "subagent" || task.needsUserAction === true
            ? []
            : [task.description ?? null],
        );
  const running = tasks.filter(({ lane }) => lane === "running");
  const open = tasks.filter(({ lane }) => lane === "open");
  const waiting = tasks.filter(({ lane }) => lane === "waiting");
  return {
    /** The primary conversation itself is taking a turn or holding awaited work. */
    conversationWorking,
    /** The primary conversation is queued and has not started a turn yet. */
    conversationQueued,
    /** Background work the conversation started, by its description when it has one. */
    background,
    running,
    open,
    waiting,
    working: conversationWorking || background.length > 0 || running.length > 0,
  };
}

export type CaptainOverviewWork = ReturnType<typeof captainOverviewWork>;

/** The overview's headline counts: Duets with work under way and the tasks actually running. */
export function summarizeCaptainOverview(duets: ReadonlyArray<CaptainOverviewWork>) {
  let duetsWorking = 0;
  let tasksRunning = 0;
  let tasksWaiting = 0;
  for (const duet of duets) {
    if (duet.working) duetsWorking += 1;
    tasksRunning += duet.running.length;
    tasksWaiting += duet.waiting.length;
  }
  return { duetsWorking, tasksRunning, tasksWaiting };
}

/**
 * The overview's Duet sections. In flight holds Duets with work under way or open work to follow,
 * Waiting to start holds Duets with queued or accepted tasks or a queued conversation,
 * and every other Duet is idle.
 */
export function partitionCaptainOverview<Row>(
  rows: ReadonlyArray<Row>,
  workOf: (row: Row) => CaptainOverviewWork | undefined,
) {
  const inFlight: Row[] = [];
  const waiting: Row[] = [];
  const idle: Row[] = [];
  for (const row of rows) {
    const work = workOf(row);
    const flying = work !== undefined && (work.working || work.open.length > 0);
    const queued = work !== undefined && (work.waiting.length > 0 || work.conversationQueued);
    if (flying) inFlight.push(row);
    if (queued) waiting.push(row);
    if (!flying && !queued) idle.push(row);
  }
  return { inFlight, waiting, idle };
}

const assignmentRequests = (index: CaptainAssignmentIndex, includeLocal = false) =>
  [...index.needsYou.values()].flatMap((assignment) =>
    (includeLocal || assignment.environmentId !== assignment.ownerEnvironmentId) &&
    assignment.threadId !== null &&
    assignment.pendingRequest !== null
      ? [{ assignment, threadId: assignment.threadId, request: assignment.pendingRequest }]
      : [],
  );

export const captainAssignmentAttentionKey = (environmentId: EnvironmentId, captainId: CaptainId) =>
  JSON.stringify([environmentId, captainId]);

/** Remote assignment requests per owning Captain, for counts the local shells cannot see. */
export function captainAssignmentAttention(index: CaptainAssignmentIndex | null) {
  const counts = new Map<string, number>();
  if (index === null) return counts;
  for (const { assignment } of assignmentRequests(index)) {
    const key = captainAssignmentAttentionKey(assignment.ownerEnvironmentId, assignment.captainId);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** The shell inbox plus remote assignment requests it did not already list, newest first. */
export function withCaptainAssignmentInboxItems(
  existing: ReadonlyArray<CaptainInboxItem>,
  index: CaptainAssignmentIndex | null,
): CaptainInboxItem[] {
  if (index === null) return [...existing];
  return [...existing, ...newAssignmentInboxItems(existing, index)].sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title),
  );
}

function newAssignmentInboxItems(
  existing: ReadonlyArray<CaptainInboxItem>,
  index: CaptainAssignmentIndex,
  includeLocal = false,
) {
  const seen = new Set(
    existing.map((item) => JSON.stringify([threadKey(item.threadRef), item.requestId])),
  );
  const items: CaptainInboxItem[] = [];
  for (const { assignment, threadId, request } of assignmentRequests(index, includeLocal)) {
    const threadRef = scopeThreadRef(assignment.environmentId, threadId);
    const key = JSON.stringify([threadKey(threadRef), request.id]);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      kind: request.kind === "user_input" ? "input" : "approval",
      environmentId: assignment.ownerEnvironmentId,
      captainId: assignment.captainId,
      ...(assignment.sourceThreadId ? { sourceThreadId: assignment.sourceThreadId } : {}),
      threadRef,
      requestId: request.id,
      title: assignment.title,
      isChild: true,
      ...(request.createdAt === undefined ? {} : { createdAt: request.createdAt }),
      updatedAt: assignment.updatedAt,
    });
  }
  return items;
}

/** Recorded results that wait on the user's review, newest first. Requested changes are open work. */
export function captainResultsAwaitingReview(
  index: CaptainAssignmentIndex | null,
): CaptainAssignmentCard[] {
  if (index === null) return [];
  const cards: CaptainAssignmentCard[] = [];
  for (const captains of index.byEnvironment.values()) {
    for (const bucket of captains.values()) {
      for (const card of bucket) {
        if (captainAssignmentState(card) === "result_produced") cards.push(card);
      }
    }
  }
  return cards.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Requests and results left out of the live Needs you list. */
export function laterCaptainNeedsYou(
  environmentId: EnvironmentId,
  pages: ReadonlyArray<CaptainAssignmentsPage>,
  live: CaptainAssignmentIndex | null,
  liveRequests: ReadonlyArray<CaptainInboxItem>,
) {
  const known = new Set<string>();
  for (const captains of live?.byEnvironment.values() ?? []) {
    for (const bucket of captains.values()) {
      for (const card of bucket) {
        if (card.settlement !== "none") known.add(card.cardKey);
      }
    }
  }
  const later = indexCaptainAssignments(
    pages.map((page) => ({ environmentId, page, connected: true })),
  );
  return {
    requests: newAssignmentInboxItems(liveRequests, later, true),
    reviews: captainResultsAwaitingReview(later).filter(({ cardKey }) => !known.has(cardKey)),
  };
}

/** A Needs you pager stops at settled history or a cursor that does not advance. */
export function nextCaptainAttentionCursor(
  current: CaptainAssignmentsPage["nextCursor"],
  next: CaptainAssignmentsPage["nextCursor"],
): CaptainAssignmentsPage["nextCursor"] {
  if (!next?.open || (current?.updatedAt === next.updatedAt && current.id === next.id)) return null;
  return next;
}

/** A review or integration lost a race with another client; the caller should read it again. */
export function isStaleAssignmentRevision(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { _tag, code } = error as Record<string, unknown>;
  return _tag === "CaptainError" && code === "conflict";
}

export function parseAssignmentLanding(branch: string, base: string, landed: string) {
  const targetBranch = branch.trim().replace(/^refs\/heads\//u, "");
  const baseCommit = base.trim().toLowerCase();
  const commit = landed.trim().toLowerCase();
  const isCommit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
  return targetBranch !== "" &&
    !targetBranch.startsWith("refs/") &&
    isCommit.test(baseCommit) &&
    isCommit.test(commit)
    ? { targetBranch, baseCommit, commit }
    : null;
}

/**
 * The reset handoff that still needs the user for a Captain's current conversation. Recovered
 * and abandoned handoffs, older conversations' records, and older servers all return undefined.
 */
export const captainUnresolvedHandoff = (
  snapshot: CaptainSnapshot | null,
  captain: Pick<Captain, "id" | "primaryThreadId">,
) =>
  snapshot?.handoffRecoveries?.find(
    (recovery) =>
      recovery.captainId === captain.id &&
      recovery.primaryThreadId === captain.primaryThreadId &&
      (recovery.state === "pending" || recovery.state === "failed"),
  );

export function captainHandoffForThread(snapshot: CaptainSnapshot | null, threadId: ThreadId) {
  const captain = captainForThread(snapshot, threadId);
  return captain?.archivedAt === null ? captainUnresolvedHandoff(snapshot, captain) : undefined;
}

export function captainHandoffRecoveryCopy(
  recovery: Pick<CaptainHandoffRecovery, "state" | "failureCode">,
  resolve: M = mFallback,
) {
  if (recovery.state !== "failed") {
    return {
      title: resolve(msg("Handoff pending")),
      description: resolve(msg("Autonomous work waits for the handoff.")),
    };
  }
  const title = resolve(msg("Handoff failed"));
  switch (recovery.failureCode) {
    case "notes_full":
      return { title, description: resolve(msg("NOTES.md is full; edit it or retry.")) };
    case "write_failed":
      return {
        title,
        description: resolve(msg("Could not save the handoff; retry or abandon it.")),
      };
    default:
      return {
        title,
        description: resolve(msg("Could not prepare the handoff; retry or abandon it.")),
      };
  }
}

export const captainHandoffAbandonCopy = (resolve: M = mFallback) => ({
  title: resolve(msg("Abandon this handoff?")),
  description: resolve(
    msg(
      "This conversation continues without notes from the previous one. Queued messages and autonomous work held for the handoff start running.",
    ),
  ),
  confirm: resolve(msg("Abandon handoff")),
});

export const captainForEarlierConversation = (
  snapshot: CaptainSnapshot | null,
  threadId: ThreadId,
) =>
  snapshot?.captains.find(
    (captain) => captain.archivedAt === null && captain.earlierThreadIds.includes(threadId),
  );

type CaptainRouteRollover = {
  readonly key: string | null;
  readonly wasPrimary: boolean;
  readonly following: ScopedThreadRef | null;
  readonly followedFrom?: ThreadId;
};

export const EMPTY_CAPTAIN_ROUTE_ROLLOVER: CaptainRouteRollover = {
  key: null,
  wasPrimary: false,
  following: null,
};

export function trackCaptainRouteRollover(
  previous: CaptainRouteRollover,
  thread: ScopedThreadRef | null,
  isPrimary: boolean,
  replacement: ThreadId | undefined,
): CaptainRouteRollover {
  const key = thread === null ? null : threadKey(thread);
  if (previous.key !== key) {
    return {
      key,
      wasPrimary: isPrimary,
      following: null,
      ...(thread !== null &&
      previous.following !== null &&
      threadKey(previous.following) === key &&
      previous.key !== null
        ? { followedFrom: parseThreadKey(previous.key).threadId }
        : {}),
    };
  }
  if (thread === null) return previous;
  if (isPrimary && !previous.wasPrimary) return { ...previous, wasPrimary: true };
  if (
    !previous.wasPrimary ||
    replacement === undefined ||
    previous.following?.threadId === replacement
  )
    return previous;
  return { ...previous, following: scopeThreadRef(thread.environmentId, replacement) };
}

const captainChildIsActive = (thread: EnvironmentThreadShell) =>
  threadRuntimeIsActive(thread.runtime) || thread.pendingSubagentRequest != null;

type CaptainConversations = Pick<Captain, "primaryThreadId" | "earlierThreadIds">;

/**
 * Whether `thread` is one of the Captain's conversations or a task one of them delegated,
 * here or on a linked machine. Tasks delegated before a reset still belong to the Captain.
 */
export function isCaptainActivityThread(
  environmentId: EnvironmentId,
  captain: CaptainConversations,
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id" | "lineage" | "delegatedFrom">,
) {
  const owns = (threadId: ThreadId | null | undefined) =>
    threadId === captain.primaryThreadId ||
    (threadId != null && captain.earlierThreadIds.includes(threadId));
  if (thread.environmentId === environmentId) {
    if (thread.id === captain.primaryThreadId) return true;
    if (thread.lineage.relationshipToParent === "subagent" && owns(thread.lineage.parentThreadId))
      return true;
  }
  return (
    thread.delegatedFrom?.environmentId === environmentId && owns(thread.delegatedFrom.threadId)
  );
}

/** Whether `thread` is any Captain's conversation or a task one of them delegated. */
export const isCaptainRelatedThread = (
  thread: Pick<EnvironmentThreadShell, "id" | "lineage" | "delegatedFrom">,
) =>
  isCaptainThreadId(thread.id) ||
  (thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.parentThreadId !== null &&
    isCaptainThreadId(thread.lineage.parentThreadId)) ||
  (thread.delegatedFrom != null && isCaptainThreadId(thread.delegatedFrom.threadId));

/**
 * Each Captain's conversations and the threads under them, bucketed in one pass over the shells
 * so a list of Captains does not rescan every shell per Captain.
 */
export function captainShellsByConversation(
  shells: ReadonlyArray<EnvironmentThreadShell>,
): CaptainConversationIndex {
  // Nested by id rather than by a joined key: large fleets rebuild this often, and a key string
  // per shell was most of each rebuild's garbage.
  const byConversation = new Map<EnvironmentId, Map<ThreadId, EnvironmentThreadShell[]>>();
  const add = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    thread: EnvironmentThreadShell,
  ) => {
    let environment = byConversation.get(environmentId);
    if (environment === undefined) {
      environment = new Map();
      byConversation.set(environmentId, environment);
    }
    const bucket = environment.get(threadId);
    if (bucket) bucket.push(thread);
    else environment.set(threadId, [thread]);
  };
  for (const thread of shells) {
    if (thread.deletedAt !== null) continue;
    if (isCaptainThreadId(thread.id)) add(thread.environmentId, thread.id, thread);
    const parent =
      thread.lineage.relationshipToParent === "subagent" ? thread.lineage.parentThreadId : null;
    if (parent !== null) add(thread.environmentId, parent, thread);
    // A Solo on a linked machine belongs to the conversation that delegated it.
    if (
      thread.delegatedFrom != null &&
      (thread.delegatedFrom.threadId !== parent ||
        thread.delegatedFrom.environmentId !== thread.environmentId)
    ) {
      add(thread.delegatedFrom.environmentId, thread.delegatedFrom.threadId, thread);
    }
  }
  return {
    get: (environmentId, threadId) => byConversation.get(environmentId)?.get(threadId),
  };
}

export interface CaptainConversationIndex {
  readonly get: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => ReadonlyArray<EnvironmentThreadShell> | undefined;
}

const NO_SHELLS: ReadonlyArray<EnvironmentThreadShell> = [];

/** The shells one Captain reads: its conversations and their crews. */
export function captainShells(
  byConversation: CaptainConversationIndex,
  environmentId: EnvironmentId,
  captain: CaptainConversations,
): ReadonlyArray<EnvironmentThreadShell> {
  const primary = byConversation.get(environmentId, captain.primaryThreadId) ?? NO_SHELLS;
  const earlier = captain.earlierThreadIds.flatMap(
    (threadId) => byConversation.get(environmentId, threadId) ?? NO_SHELLS,
  );
  if (earlier.length === 0) return primary;
  return [...new Set([...primary, ...earlier])];
}

const asksUser = (thread: EnvironmentThreadShell) =>
  thread.hasPendingApprovals || thread.hasPendingUserInput;

const childOwnRequestIsLive = (thread: Pick<EnvironmentThreadShell, "runtime">) =>
  threadRuntimeIsActive(thread.runtime) && thread.runtime?.status !== "queued";

export function captainThreadActivity(
  environmentId: EnvironmentId,
  captain: CaptainConversations,
  family: ReadonlyArray<EnvironmentThreadShell>,
) {
  const owned = family.filter(
    (thread) =>
      thread.deletedAt === null && isCaptainActivityThread(environmentId, captain, thread),
  );
  const primary = owned.find(
    (thread) => thread.environmentId === environmentId && thread.id === captain.primaryThreadId,
  );
  const children = owned.filter(
    (thread) => thread !== primary && thread.archivedAt === null && captainChildIsActive(thread),
  );
  const rollup = primary?.pendingSubagentRequest;
  const currentConversation = { primaryThreadId: captain.primaryThreadId, earlierThreadIds: [] };
  const rollupIsRepresented =
    rollup != null &&
    children.some(
      (child) =>
        isCaptainActivityThread(environmentId, currentConversation, child) &&
        (child.pendingSubagentRequest === rollup ||
          (childOwnRequestIsLive(child) &&
            (rollup === "approval" ? child.hasPendingApprovals : child.hasPendingUserInput))),
    );
  return {
    primary,
    children,
    attention:
      children.reduce(
        (total, child) =>
          total +
          Number(childOwnRequestIsLive(child) && asksUser(child)) +
          Number(child.pendingSubagentRequest != null),
        0,
      ) +
      Number(primary !== undefined && asksUser(primary)) +
      Number(rollup != null && !rollupIsRepresented),
    working:
      children.length > 0 ||
      threadRuntimeIsActive(primary?.runtime) ||
      (primary?.pendingBackgroundTasks.length ?? 0) > 0,
  };
}

export type CaptainActivity = ReturnType<typeof captainThreadActivity>;

type DuetStatusThread = Pick<
  EnvironmentThreadShell,
  "hasPendingApprovals" | "hasPendingUserInput" | "pendingSubagentRequest"
>;

/**
 * A Duet row's status, in the regular sidebar's words: an approval outranks a question, both
 * outrank work, and `done` is a completed reply the user has not opened yet. `quiet` rows show
 * their time instead.
 */
export type DuetRowStatus = "approval" | "input" | "working" | "done" | "failed" | "quiet";

export function duetRowStatus(activity: {
  readonly primary:
    | (DuetStatusThread & Pick<EnvironmentThreadShell, "latestRun" | "lastVisitedAt">)
    | undefined;
  readonly children?:
    | ReadonlyArray<DuetStatusThread & Pick<EnvironmentThreadShell, "runtime">>
    | undefined;
  readonly attention: number;
  readonly working: boolean;
}): DuetRowStatus {
  const { primary } = activity;
  if (activity.attention > 0) {
    const needsApproval =
      primary?.hasPendingApprovals ||
      primary?.pendingSubagentRequest === "approval" ||
      activity.children?.some(
        (child) =>
          child.pendingSubagentRequest === "approval" ||
          (child.hasPendingApprovals && childOwnRequestIsLive(child)),
      );
    return needsApproval ? "approval" : "input";
  }
  if (activity.working) return "working";
  if (primary?.lastVisitedAt !== undefined && hasUnseenRunFailure(primary)) return "failed";
  return primary?.latestRun?.status === "completed" && hasUnseenCompletion(primary)
    ? "done"
    : "quiet";
}

type CaptainEnvironment = {
  readonly environmentId: EnvironmentId;
  readonly captains: ReadonlyArray<
    Pick<Captain, "id" | "primaryThreadId" | "archivedAt"> &
      Partial<Pick<Captain, "earlierThreadIds">>
  >;
};

export interface FleetChorusView {
  readonly viaEnvironmentId: EnvironmentId;
  readonly status: FleetChorusStatus;
}

const fleetChorusStateRank: Record<FleetChorusStatus["state"], number> = {
  conflict: 0,
  ready: 1,
  setting_up: 2,
  offline: 3,
  too_old: 4,
  unconfigured: 5,
};

export function fleetChorusStateLabel(state: FleetChorusState, resolve: M = mFallback) {
  switch (state) {
    case "ready":
      return resolve(msg("Fleet coordinator"));
    case "offline":
      return resolve(msg("Home machine offline"));
    case "too_old":
      return resolve(msg("Home machine needs an update"));
    case "unconfigured":
      return resolve(msg("Choose a home in Settings"));
    case "setting_up":
      return resolve(msg("Waiting for the Chorus home to finish setup"));
    case "conflict":
      return resolve(msg("More than one Chorus home"));
  }
}

/**
 * The fleet status to show when a client is connected to several servers. A reachable or
 * conflicting answer wins over a machine that simply has not learned the home yet.
 */
export function selectFleetChorus(
  entries: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly status: FleetChorusStatus | null | undefined;
    readonly connected?: boolean;
  }>,
): FleetChorusView | null {
  const known = entries.flatMap(({ environmentId, status, connected = true }) => {
    if (status == null) return [];
    if (connected) return [{ viaEnvironmentId: environmentId, status }];
    return status.home === null
      ? []
      : [
          {
            viaEnvironmentId: environmentId,
            status: {
              ...status,
              state: "offline" as const,
              localHome: false,
              conflictingHomes: [],
            },
          },
        ];
  });
  if (known.length === 0) return null;
  const localClaims = known.filter(({ status }) => status.localHome && status.home !== null);
  if (localClaims.length > 1) {
    const first = localClaims[0]!;
    return {
      ...first,
      status: {
        ...first.status,
        state: "conflict",
        conflictingHomes: localClaims.map(({ status }) => status.home!.label),
      },
    };
  }
  return known.reduce((best, candidate) =>
    fleetChorusStateRank[candidate.status.state] < fleetChorusStateRank[best.status.state] ||
    (candidate.status.state === "ready" &&
      best.status.state === "ready" &&
      candidate.status.localHome &&
      !best.status.localHome)
      ? candidate
      : best,
  );
}

/** The one synthesized row clients render for the fleet-owned Chorus. */
export function fleetChorusCaptain(status: FleetChorusStatus): Captain {
  const now = status.updatedAt;
  return {
    id: "chorus" as Captain["id"],
    name: "Chorus",
    role: "",
    instructions: "",
    avatar: { preset: "circle", color: "orange" },
    scopedProjectIds: [],
    reportPolicy: "react",
    coordinatorOnly: true,
    kind: "chorus",
    primaryThreadId: status.home?.threadId ?? (`captain:chorus:0` as Captain["primaryThreadId"]),
    earlierThreadIds: [],
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };
}

/** Local Chorus rows are storage details now; clients render the fleet projection instead. */
export function withoutStoredChoruses<T extends Pick<Captain, "kind">>(captains: ReadonlyArray<T>) {
  return captains.filter((captain) => captain.kind !== "chorus");
}

export interface CaptainInboxItem {
  readonly sourceThreadId?: ThreadId;
  readonly decisionTarget?: SoloDecisionTarget;
  readonly kind: "approval" | "input" | "subagent-request";
  readonly environmentId: EnvironmentId;
  readonly captainId: CaptainId;
  readonly threadRef: ScopedThreadRef;
  /** The request to focus when opened. Null when only the thread is known. */
  readonly requestId: RuntimeRequestId | null;
  readonly title: string;
  readonly isChild: boolean;
  readonly createdAt?: string;
  readonly updatedAt: string;
}

type CaptainRequestOrder = Pick<
  CaptainInboxItem,
  "kind" | "title" | "threadRef" | "updatedAt" | "createdAt"
> & {
  readonly requestId: string | null;
};

/** Selects the older of two requests belonging to the same Duet. */
export function selectOlderCaptainRequest<T extends CaptainRequestOrder>(
  current: T | undefined,
  candidate: T,
): T {
  if (current === undefined) return candidate;
  const order =
    (candidate.createdAt ?? candidate.updatedAt).localeCompare(
      current.createdAt ?? current.updatedAt,
    ) ||
    current.title.localeCompare(candidate.title) ||
    threadKey(candidate.threadRef).localeCompare(threadKey(current.threadRef)) ||
    (candidate.requestId ?? "").localeCompare(current.requestId ?? "") ||
    candidate.kind.localeCompare(current.kind);
  return order < 0 ? candidate : current;
}

function* captainAttentionThreads(
  environments: ReadonlyArray<CaptainEnvironment>,
  shells: ReadonlyArray<EnvironmentThreadShell>,
) {
  const primaryThreads = new Map<string, CaptainId>();
  // Every conversation's crew reports to the Captain's current primary, so a reset never hides a waiting task.
  const crewParents = new Map<string, CaptainId>();
  for (const { environmentId, captains } of environments) {
    for (const captain of captains) {
      if (captain.archivedAt !== null) continue;
      primaryThreads.set(
        threadKey({ environmentId, threadId: captain.primaryThreadId }),
        captain.id,
      );
      for (const threadId of [captain.primaryThreadId, ...(captain.earlierThreadIds ?? [])]) {
        crewParents.set(threadKey({ environmentId, threadId }), captain.id);
      }
    }
  }

  for (const thread of shells) {
    if (
      thread.deletedAt !== null ||
      !(thread.hasPendingApprovals || thread.hasPendingUserInput || thread.pendingSubagentRequest)
    )
      continue;

    const { environmentId, id, lineage } = thread;
    const threadRef = scopeThreadRef(environmentId, id);
    const primaryCaptain = primaryThreads.get(threadKey(threadRef));
    if (primaryCaptain !== undefined) {
      yield {
        captainId: primaryCaptain,
        thread,
        threadRef,
        isChild: false,
      };
    } else if (
      thread.archivedAt === null &&
      lineage.relationshipToParent === "subagent" &&
      lineage.parentThreadId !== null
    ) {
      const captainId = crewParents.get(
        threadKey({ environmentId, threadId: lineage.parentThreadId }),
      );
      if (captainId !== undefined) {
        yield { captainId, thread, threadRef, isChild: true };
      }
    }
  }
}

export function captainInboxItems(
  environments: ReadonlyArray<CaptainEnvironment>,
  shells: ReadonlyArray<EnvironmentThreadShell>,
): CaptainInboxItem[] {
  const items: CaptainInboxItem[] = [];
  for (const { captainId, thread, threadRef, isChild } of captainAttentionThreads(
    environments,
    shells,
  )) {
    const { environmentId, title, updatedAt } = thread;
    const item = { environmentId, captainId, threadRef, title, isChild, updatedAt };
    const requestId = thread.pendingRequestId ?? null;
    const request = {
      ...item,
      requestId,
      ...(thread.pendingRequestCreatedAt == null
        ? {}
        : { createdAt: thread.pendingRequestCreatedAt }),
    };
    if (thread.hasPendingApprovals) items.push({ ...request, kind: "approval" });
    if (thread.hasPendingUserInput) items.push({ ...request, kind: "input" });
    if (thread.pendingSubagentRequest != null) {
      items.push({ ...item, requestId: null, kind: "subagent-request" });
    }
  }
  return items.sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title),
  );
}

export interface CaptainDelegatedLocalTask {
  readonly thread: EnvironmentThreadShell | null;
  readonly subagent: OrchestrationV2Subagent | null;
}

/**
 * Every local task a Captain delegated, across its current and earlier conversations. Shell rows
 * carry finished tasks the parent projection pages away; projection rows enrich the shells they
 * match and cover children whose family rows have not loaded yet. Archived children are history,
 * so callers opt into them rather than letting them read as active work.
 */
export function captainDelegatedLocalTasks(input: {
  readonly environmentId: EnvironmentId;
  readonly captain: Pick<Captain, "primaryThreadId" | "earlierThreadIds">;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
  /** Include archived children for history views. Active lists use the default. */
  readonly includeArchived?: boolean;
}): CaptainDelegatedLocalTask[] {
  const conversations = new Set<ThreadId>([
    input.captain.primaryThreadId,
    ...input.captain.earlierThreadIds,
  ]);
  const subagents = new Map<ThreadId, OrchestrationV2Subagent>();
  for (const subagent of input.subagents) {
    if (
      subagent.origin === "app_owned" &&
      subagent.childThreadId !== null &&
      conversations.has(subagent.threadId)
    ) {
      subagents.set(subagent.childThreadId, subagent);
    }
  }

  const rows: CaptainDelegatedLocalTask[] = [];
  const seen = new Set<ThreadId>();
  const shellsById = new Map<ThreadId, EnvironmentThreadShell>();
  for (const thread of input.shells) {
    if (thread.environmentId !== input.environmentId) continue;
    const existing = shellsById.get(thread.id);
    // Archive snapshots can lag the live shell. The live row is the task; the stale copy is not another one.
    if (existing === undefined || (existing.archivedAt !== null && thread.archivedAt === null)) {
      shellsById.set(thread.id, thread);
    }
  }
  for (const thread of shellsById.values()) {
    const parentThreadId = thread.lineage.parentThreadId;
    if (
      thread.environmentId !== input.environmentId ||
      thread.deletedAt !== null ||
      (thread.archivedAt !== null && input.includeArchived !== true) ||
      thread.lineage.relationshipToParent !== "subagent" ||
      parentThreadId === null ||
      !conversations.has(parentThreadId)
    ) {
      continue;
    }
    seen.add(thread.id);
    rows.push({ thread, subagent: subagents.get(thread.id) ?? null });
  }
  for (const [childThreadId, subagent] of subagents) {
    if (!seen.has(childThreadId)) rows.push({ thread: null, subagent });
  }
  return rows;
}

export function captainScheduledTasks(
  tasks: ReadonlyArray<ScheduledTask>,
  captain: Pick<Captain, "primaryThreadId" | "earlierThreadIds">,
): ScheduledTask[] {
  const threads = new Set([captain.primaryThreadId, ...captain.earlierThreadIds]);
  return tasks.filter((task) => task.threadId !== null && threads.has(task.threadId));
}

export function captainDocument(
  snapshot: CaptainSnapshot | null | undefined,
  captainId: CaptainId,
  name: CaptainDocumentName,
) {
  return snapshot?.documents.find(
    (document) => document.captainId === captainId && document.name === name,
  );
}

/** The Captain's delegated tasks that finished most recently, newest first. */
export const captainRecentlyFinishedTasks = (
  subagents: ReadonlyArray<OrchestrationV2Subagent>,
  limit: number,
) =>
  subagents
    .flatMap((task) =>
      task.origin === "app_owned" &&
      task.completedAt !== null &&
      task.status !== "idle" &&
      !captainOverviewTaskIsInFlight(task)
        ? [{ task, completedAt: DateTime.toEpochMillis(task.completedAt) }]
        : [],
    )
    .sort((a, b) => b.completedAt - a.completedAt)
    .slice(0, limit)
    .map(({ task }) => task);

/**
 * Thread keys of every Captain conversation, current and earlier, joined in one sorted string so
 * callers can memoize on it. The Captains shelf lists these instead of their project.
 */
export const captainConversationKeys = (
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly captains: ReadonlyArray<Pick<Captain, "primaryThreadId" | "earlierThreadIds">>;
  }>,
) =>
  environments
    .flatMap(({ environmentId, captains }) =>
      captains.flatMap((captain) =>
        [captain.primaryThreadId, ...captain.earlierThreadIds].map((threadId) =>
          threadKey({ environmentId, threadId }),
        ),
      ),
    )
    .sort()
    .join("\n");
