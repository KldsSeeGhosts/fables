import {
  CaptainId,
  EnvironmentId,
  NodeId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  type Captain,
  type CaptainAssignmentSummary,
  type CaptainSnapshot,
  type OrchestrationV2Subagent,
  type ScheduledTask,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { selectDuetProfile } from "./duetProfile.ts";
import {
  fleetChorusCaptain,
  selectFleetChorus,
  withoutStoredChoruses,
  assignmentEvidenceAvailability,
  captainAssignmentAttention,
  captainAssignmentState,
  captainAssignmentStateLabel,
  captainAssignmentCanClearPeerHandoff,
  captainOverviewAssignments,
  captainPeerAssignmentMessageId,
  captainOverviewSources,
  captainOverviewTaskState,
  captainOverviewWork,
  partitionCaptainOverview,
  summarizeCaptainOverview,
  captainResultsAwaitingReview,
  laterCaptainNeedsYou,
  nextCaptainAttentionCursor,
  captainAssignmentTaskStatus,
  indexCaptainAssignments,
  isStaleAssignmentRevision,
  selectCaptainAssignments,
  selectOlderCaptainRequest,
  withCaptainAssignmentInboxItems,
  captainConversationKeys,
  captainDelegatedLocalTasks,
  captainDocument,
  captainHandoffForThread,
  captainHandoffRecoveryCopy,
  captainUnresolvedHandoff,
  captainInboxItems,
  captainRecentlyFinishedTasks,
  captainScheduledTasks,
  captainShells,
  captainShellsByConversation,
  captainThreadActivity,
  duetRowStatus,
  isCaptainActivityThread,
  isCaptainRelatedThread,
} from "./captains.ts";

it("keeps delivery and settlement distinct when live status is unavailable", () => {
  const accepted = {
    delivery: "destination_accepted",
    statusAvailable: true,
    settlement: "none",
  } as const;
  expect(captainAssignmentState({ ...accepted, execution: "queued" })).toBe("destination_accepted");
  expect(
    captainAssignmentState({ ...accepted, delivery: "source_queued", execution: "queued" }),
  ).toBe("source_queued");
  expect(
    captainAssignmentState({
      ...accepted,
      delivery: "source_queued",
      execution: "unknown",
      statusAvailable: false,
    }),
  ).toBe("source_queued");
  expect(
    captainAssignmentState({ ...accepted, execution: "running", statusAvailable: false }),
  ).toBe("unknown");
  expect(captainAssignmentState({ ...accepted, execution: "blocked" })).toBe("blocked");
  expect(captainAssignmentState({ ...accepted, execution: "failed", statusAvailable: false })).toBe(
    "failed",
  );
  expect(captainAssignmentState({ ...accepted, execution: "cancelled" })).toBe("cancelled");
  expect(captainAssignmentState({ ...accepted, execution: "completed" })).toBe("completed");
  expect(
    captainAssignmentState({ ...accepted, execution: "completed", settlement: "result_produced" }),
  ).toBe("result_produced");
  expect(
    captainAssignmentState({ ...accepted, execution: "completed", settlement: "reviewed" }),
  ).toBe("reviewed");
  expect(
    captainAssignmentState({
      ...accepted,
      execution: "completed",
      settlement: "reviewed",
      statusAvailable: false,
    }),
  ).toBe("reviewed");
  for (const settlement of ["integration_conflicted", "integration_failed"] as const) {
    expect(captainAssignmentState({ ...accepted, execution: "completed", settlement })).toBe(
      "failed",
    );
  }
  expect(captainAssignmentTaskStatus("unknown")).toBe("unknown");
  expect(captainAssignmentTaskStatus("source_queued")).toBe("scheduled");
  expect(captainAssignmentTaskStatus("result_produced")).toBe("ready");
  expect(
    captainAssignmentState({
      ...accepted,
      execution: "completed",
      settlement: "result_produced",
      changesRequested: true,
    }),
  ).toBe("changes_requested");
  expect(captainAssignmentTaskStatus("changes_requested")).not.toBe("done");
  expect(captainAssignmentStateLabel("changes_requested")).toBe("Changes requested");
  expect(isStaleAssignmentRevision({ _tag: "CaptainError", code: "conflict", message: "" })).toBe(
    true,
  );
  expect(isStaleAssignmentRevision({ _tag: "CaptainError", code: "not_found" })).toBe(false);
  expect(assignmentEvidenceAvailability({})).toBe("unavailable");
  expect(assignmentEvidenceAvailability({ content: "patch\n" })).toBe("captured");
});

it("identifies peer handoffs that may offer Clear without trusting started work", () => {
  const base = {
    id: "peer:11111111-1111-4111-8111-111111111111",
    receiptKey: "peer:11111111-1111-4111-8111-111111111111",
    sourceThreadId: ThreadId.make("captain:fleet:0"),
    delivery: "destination_accepted",
    execution: "queued",
    settlement: "none",
    statusAvailable: true,
  } as const;
  const messageId = "11111111-1111-4111-8111-111111111111";
  expect(captainPeerAssignmentMessageId(base)).toBe(messageId);
  expect(captainPeerAssignmentMessageId({ ...base, receiptKey: null })).toBe(messageId);
  expect(
    captainPeerAssignmentMessageId({
      ...base,
      id: `incoming-peer:${messageId}`,
      receiptKey: null,
    }),
  ).toBe(messageId);
  expect(captainPeerAssignmentMessageId({ ...base, id: "task:not-peer", receiptKey: null })).toBe(
    null,
  );

  expect(captainAssignmentCanClearPeerHandoff(base)).toBe(true);
  const delivered = { ...base, execution: "completed", runId: null } as const;
  expect(captainAssignmentState(delivered)).toBe("delivered");
  expect(captainAssignmentCanClearPeerHandoff(delivered)).toBe(true);
  expect(
    captainAssignmentCanClearPeerHandoff({
      ...base,
      delivery: "source_queued",
      statusAvailable: false,
    }),
  ).toBe(true);
  expect(captainAssignmentCanClearPeerHandoff({ ...base, statusAvailable: false })).toBe(true);
  expect(
    captainAssignmentCanClearPeerHandoff({
      ...base,
      execution: "running",
      statusAvailable: false,
    }),
  ).toBe(true);
  expect(captainAssignmentCanClearPeerHandoff({ ...base, execution: "running" })).toBe(false);
  expect(captainAssignmentCanClearPeerHandoff({ ...base, execution: "completed" })).toBe(false);
  expect(captainAssignmentCanClearPeerHandoff({ ...base, sourceThreadId: null })).toBe(false);
  expect(
    captainAssignmentCanClearPeerHandoff({ ...base, id: "task:not-peer", receiptKey: null }),
  ).toBe(false);
});

it("labels a sender-only delivered peer handoff Delivered, still closed", () => {
  const home = EnvironmentId.make("delivered-home");
  const remote = EnvironmentId.make("delivered-remote");
  const duet = CaptainId.make("delivered-duet");
  const senderOnly = {
    id: "peer:handoff-delivered",
    captainId: duet,
    ownerEnvironmentId: home,
    sourceThreadId: ThreadId.make("captain:delivered-duet:1"),
    receiptKey: "peer:handoff-delivered",
    destinationProjection: false,
    environmentId: remote,
    threadId: ThreadId.make("captain:release:1"),
    runId: null,
    title: "Handoff to release",
    delivery: "destination_accepted",
    execution: "completed",
    settlement: "none",
    statusAvailable: true,
    pendingRequest: null,
    updatedAt: "2026-12-08T10:00:00.000Z",
  } satisfies CaptainAssignmentSummary;
  const index = indexCaptainAssignments([
    { environmentId: home, page: { assignments: [senderOnly], nextCursor: null }, connected: true },
  ]);
  const card = index.byEnvironment.get(home)?.get(duet)?.[0];
  expect(card).toBeDefined();
  const state = captainAssignmentState(card!);
  expect(state).toBe("delivered");
  expect(captainAssignmentStateLabel(state)).toBe("Delivered");
  expect(captainAssignmentTaskStatus(state)).toBe("ready");
  const overview = captainOverviewAssignments(index, home, duet, 3);
  expect(overview?.inFlight).toEqual([]);
  expect(overview?.finished).toHaveLength(1);
  // The same completed execution with a real recipient run stays Finished.
  const finished = {
    ...senderOnly,
    id: "incoming-peer:handoff-delivered",
    destinationProjection: true,
    runId: RunId.make("release-run"),
  } satisfies CaptainAssignmentSummary;
  expect(captainAssignmentState(finished)).toBe("completed");
  expect(captainAssignmentStateLabel(captainAssignmentState(finished))).toBe(
    "Finished, no result recorded",
  );
});

it("reuses the assignment index while source pages keep their identity", () => {
  const home = EnvironmentId.make("memo-home");
  const captainId = CaptainId.make("memo-duet");
  const row = {
    id: "task:memo",
    captainId,
    ownerEnvironmentId: home,
    sourceThreadId: ThreadId.make("captain:memo-duet:0"),
    receiptKey: null,
    destinationProjection: false,
    environmentId: home,
    threadId: ThreadId.make("memo-worker"),
    runId: RunId.make("memo-run"),
    title: "Memoized task",
    delivery: "destination_accepted",
    execution: "running",
    settlement: "none",
    statusAvailable: true,
    pendingRequest: null,
    updatedAt: "2026-10-01T08:00:00.000Z",
  } satisfies CaptainAssignmentSummary;
  const page = { assignments: [row], nextCursor: null };
  const source = { environmentId: home, page, connected: true };

  const first = selectCaptainAssignments([source]);
  expect(selectCaptainAssignments([{ ...source }])).toBe(first);
  expect(selectCaptainAssignments([{ environmentId: home, page, connected: true }])).toBe(first);

  const disconnected = selectCaptainAssignments([{ ...source, connected: false }]);
  expect(disconnected).not.toBe(first);
  expect(selectCaptainAssignments([{ ...source, page: { ...page } }])).not.toBe(first);
  const other = { ...source, environmentId: EnvironmentId.make("memo-other") };
  expect(selectCaptainAssignments([other])).not.toBe(first);
  expect(selectCaptainAssignments([source, other])).not.toBe(
    selectCaptainAssignments([other, source]),
  );
  expect(selectCaptainAssignments([{ ...source }])).toBe(first);
});

it("escapes delimiter characters in assignment identity keys", () => {
  const delimiter = String.fromCharCode(0);
  const home = EnvironmentId.make("key-home");
  const assignmentId = ThreadId.make("shared-solo");
  const base = {
    sourceThreadId: ThreadId.make("captain:key:0"),
    receiptKey: null,
    destinationProjection: false,
    environmentId: home,
    threadId: ThreadId.make("key-worker"),
    runId: null,
    title: "Keyed task",
    delivery: "destination_accepted",
    execution: "running",
    settlement: "none",
    statusAvailable: true,
    pendingRequest: null,
    updatedAt: "2026-10-01T08:00:00.000Z",
    assignmentId,
  } as const;
  const first = {
    ...base,
    id: "task:first-key",
    ownerEnvironmentId: EnvironmentId.make(`a${delimiter}b`),
    captainId: CaptainId.make("c"),
  } satisfies CaptainAssignmentSummary;
  const second = {
    ...base,
    id: "task:second-key",
    ownerEnvironmentId: EnvironmentId.make("a"),
    captainId: CaptainId.make(`b${delimiter}c`),
  } satisfies CaptainAssignmentSummary;

  const index = indexCaptainAssignments([
    {
      environmentId: home,
      page: { assignments: [first, second], nextCursor: null },
      connected: true,
    },
  ]);

  expect(index.byEnvironment.get(first.ownerEnvironmentId)?.get(first.captainId)).toMatchObject([
    { id: first.id },
  ]);
  expect(index.byEnvironment.get(second.ownerEnvironmentId)?.get(second.captainId)).toMatchObject([
    { id: second.id },
  ]);
});

it("splits the overview by assignment state and falls back for servers without the summary", () => {
  const home = EnvironmentId.make("owner");
  const legacy = EnvironmentId.make("legacy");
  const duet = CaptainId.make("duet");
  const base = {
    id: "task:integrated",
    captainId: duet,
    ownerEnvironmentId: home,
    sourceThreadId: ThreadId.make("captain:duet:1"),
    receiptKey: null,
    destinationProjection: false,
    environmentId: home,
    threadId: ThreadId.make("integrated"),
    runId: RunId.make("run"),
    title: "Integrated",
    delivery: "destination_accepted",
    execution: "completed",
    settlement: "integrated",
    statusAvailable: true,
    pendingRequest: null,
    updatedAt: "2026-10-01T09:00:00.000Z",
  } satisfies CaptainAssignmentSummary;
  const remote = {
    ...base,
    id: "route:remote",
    receiptKey: "route:remote",
    environmentId: EnvironmentId.make("worker"),
    threadId: ThreadId.make("remote"),
    title: "Remote",
    execution: "running",
    settlement: "none",
    updatedAt: "2026-10-01T08:00:00.000Z",
  } satisfies CaptainAssignmentSummary;
  const index = selectCaptainAssignments([
    {
      environmentId: home,
      page: { assignments: [base, remote], nextCursor: null },
      connected: true,
    },
    { environmentId: legacy, page: null, connected: true },
  ]);
  const overview = captainOverviewAssignments(index, home, duet, 3);
  expect(overview?.inFlight.map(({ title }) => title)).toEqual(["Remote"]);
  const fromHost = captainOverviewSources([home], [], index);
  expect(captainOverviewAssignments(fromHost.assignments, home, duet, 3)?.inFlight).toEqual(
    overview?.inFlight,
  );
  const cached = {
    environmentId: home,
    connected: false,
    page: {
      assignments: [
        remote,
        {
          ...base,
          delivery: "source_queued" as const,
          execution: "queued" as const,
          settlement: "none" as const,
        },
      ],
      nextCursor: null,
    },
  };
  const offline = captainOverviewSources([], [], selectCaptainAssignments([cached]));
  expect(captainOverviewAssignments(offline.assignments, home, duet, 3)).toBeNull();
  const fromWorker = captainOverviewSources(
    [remote.environmentId],
    [],
    selectCaptainAssignments([
      cached,
      {
        environmentId: remote.environmentId,
        connected: true,
        page: { assignments: [{ ...remote, destinationProjection: true }], nextCursor: null },
      },
    ]),
  );
  expect(captainOverviewAssignments(fromWorker.assignments, home, duet, 3)?.inFlight).toMatchObject(
    [{ title: "Remote", execution: "running", statusAvailable: true }],
  );
  expect(overview?.finished.map(({ title }) => title)).toEqual(["Integrated"]);
  expect(captainAssignmentTaskStatus(captainAssignmentState(overview!.finished[0]!))).toBe("done");
  expect(captainOverviewAssignments(index, home, duet, 0)?.finished).toEqual([]);
  expect(captainOverviewAssignments(index, legacy, duet, 3)).toBeNull();
  expect(captainOverviewAssignments(index, home, CaptainId.make("missing"), 3)).toBeNull();
  for (const connected of [true, false]) {
    const terminal = (
      [
        ["none", "completed"],
        ["reviewed", "reviewed"],
        ["integrated", "integrated"],
        ["integration_conflicted", "failed"],
        ["integration_failed", "failed"],
      ] as const
    ).map(([settlement, state]) => ({
      row: { ...base, id: `task:${settlement}`, settlement, statusAvailable: !connected },
      state,
    }));
    const stale = selectCaptainAssignments([
      {
        environmentId: home,
        page: {
          assignments: [
            ...terminal.map(({ row }) => row),
            { ...remote, statusAvailable: !connected },
          ],
          nextCursor: null,
        },
        connected,
      },
    ]);
    const staleOverview = captainOverviewAssignments(stale, home, duet, terminal.length);
    expect(staleOverview?.finished.map(captainAssignmentState)).toEqual(
      terminal.map(({ state }) => state),
    );
    expect(staleOverview?.inFlight.map(({ id }) => id)).toEqual([remote.id]);
    expect(staleOverview?.inFlight.map(captainAssignmentState)).toEqual(["unknown"]);
  }
  expect(captainOverviewAssignments(null, home, duet, 3)).toBeNull();
});

it("orders finished overview assignments by terminal time, not refreshed metadata", () => {
  const home = EnvironmentId.make("terminal-home");
  const worker = EnvironmentId.make("terminal-worker");
  const duet = CaptainId.make("terminal-duet");
  const row = (id: string, title: string, updatedAt: string, terminalAt?: string) =>
    ({
      id,
      captainId: duet,
      ownerEnvironmentId: home,
      sourceThreadId: ThreadId.make("captain:terminal-duet:0"),
      receiptKey: null,
      destinationProjection: false,
      environmentId: worker,
      threadId: ThreadId.make(`${id}-thread`),
      runId: RunId.make(`${id}-run`),
      title,
      delivery: "destination_accepted",
      execution: "completed",
      settlement: "none",
      statusAvailable: true,
      pendingRequest: null,
      ...(terminalAt === undefined ? {} : { terminalAt }),
      updatedAt,
    }) satisfies CaptainAssignmentSummary;
  const stale = row(
    "task:stale",
    "Stale scratch",
    "2026-12-13T15:00:00.000Z",
    "2026-12-02T06:30:00.000Z",
  );
  const recent = row(
    "task:recent",
    "True recent",
    "2026-12-13T14:00:00.000Z",
    "2026-12-13T13:30:00.000Z",
  );
  const index = selectCaptainAssignments([
    {
      environmentId: home,
      page: { assignments: [stale, recent], nextCursor: null },
      connected: true,
    },
  ]);
  expect(
    captainOverviewAssignments(index, home, duet, 1)?.finished.map(({ title }) => title),
  ).toEqual(["True recent"]);
  expect(
    captainOverviewAssignments(index, home, duet, 2)?.finished.map(({ title }) => title),
  ).toEqual(["True recent", "Stale scratch"]);
});

it("uses the newest exact terminal time when source and destination observations merge", () => {
  const home = EnvironmentId.make("merge-terminal-home");
  const worker = EnvironmentId.make("merge-terminal-worker");
  const duet = CaptainId.make("merge-terminal-duet");
  const sourceThreadId = ThreadId.make("captain:merge-terminal-duet:0");
  const scratchThreadId = ThreadId.make("merge-terminal-scratch");
  const acceptedAt = "2026-12-02T05:00:00.000Z";
  const completedAt = "2026-12-02T06:30:00.000Z";
  const base = {
    captainId: duet,
    ownerEnvironmentId: home,
    sourceThreadId,
    receiptKey: `scratch:${scratchThreadId}`,
    environmentId: worker,
    threadId: scratchThreadId,
    runId: RunId.make("merge-terminal-run"),
    title: "Merged scratch",
    delivery: "destination_accepted",
    execution: "completed",
    settlement: "none",
    statusAvailable: true,
    pendingRequest: null,
  } as const;
  const source = {
    ...base,
    id: "scratch:request",
    destinationProjection: false,
    terminalAt: acceptedAt,
    updatedAt: "2026-12-13T15:00:00.000Z",
  } satisfies CaptainAssignmentSummary;
  const destination = {
    ...base,
    id: "incoming-scratch:command",
    destinationProjection: true,
    terminalAt: completedAt,
    updatedAt: completedAt,
  } satisfies CaptainAssignmentSummary;
  const index = indexCaptainAssignments([
    { environmentId: home, page: { assignments: [source], nextCursor: null }, connected: true },
    {
      environmentId: worker,
      page: { assignments: [destination], nextCursor: null },
      connected: true,
    },
  ]);
  expect(index.byEnvironment.get(home)?.get(duet)?.[0]?.terminalAt).toBe(completedAt);
});

it("counts results awaiting review across 25 Duets and 100 tasks from one index pass", () => {
  const home = EnvironmentId.make("owner");
  const settlements = ["result_produced", "reviewed", "none", "integrated"] as const;
  const assignments = Array.from({ length: 100 }, (_, index) => ({
    id: `task:${index}`,
    captainId: CaptainId.make(`duet-${index % 25}`),
    ownerEnvironmentId: home,
    sourceThreadId: ThreadId.make(`captain:duet-${index % 25}:1`),
    receiptKey: null,
    destinationProjection: false,
    environmentId: home,
    threadId: ThreadId.make(`worker-${index}`),
    runId: RunId.make(`run-${index}`),
    title: `Task ${index}`,
    delivery: "destination_accepted" as const,
    execution: "completed" as const,
    settlement: settlements[index % 4]!,
    statusAvailable: true,
    pendingRequest: null,
    updatedAt: `2026-10-01T08:${String(index % 60).padStart(2, "0")}:00.000Z`,
    ...(index === 4 ? { changesRequested: true as const } : {}),
  })) satisfies CaptainAssignmentSummary[];
  const index = selectCaptainAssignments([
    { environmentId: home, page: { assignments, nextCursor: null }, connected: true },
  ]);
  const reviews = captainResultsAwaitingReview(index);
  // 25 recorded results, less the one with requested changes, which stays open work.
  expect(reviews).toHaveLength(24);
  expect(reviews.every((card) => captainAssignmentState(card) === "result_produced")).toBe(true);
  expect(reviews.map(({ updatedAt }) => updatedAt)).toEqual(
    reviews.map(({ updatedAt }) => updatedAt).toSorted((a, b) => b.localeCompare(a)),
  );
  expect(captainResultsAwaitingReview(null)).toEqual([]);
});

it("pages omitted requests and reviews once and stops at settled history", () => {
  const home = EnvironmentId.make("owner");
  const result = (index: number) =>
    ({
      id: `task:${index}`,
      captainId: CaptainId.make("duet"),
      ownerEnvironmentId: home,
      sourceThreadId: ThreadId.make("captain:duet:1"),
      receiptKey: null,
      destinationProjection: false,
      environmentId: home,
      threadId: ThreadId.make(`worker-${index}`),
      runId: RunId.make(`run-${index}`),
      title: `Result ${index}`,
      delivery: "destination_accepted",
      execution: "completed",
      settlement: "result_produced",
      statusAvailable: true,
      pendingRequest: null,
      updatedAt: "2026-10-01T08:00:00.000Z",
    }) satisfies CaptainAssignmentSummary;
  const cursor = { open: true, updatedAt: "2026-10-01T08:00:00.000Z", id: "task:1" };
  const live = selectCaptainAssignments([
    {
      environmentId: home,
      page: { assignments: [result(1)], nextCursor: cursor, attentionTruncated: true },
      connected: true,
    },
  ]);
  expect([...live!.partial]).toEqual([[home, cursor]]);
  expect(
    selectCaptainAssignments([
      { environmentId: home, page: { assignments: [], nextCursor: cursor }, connected: true },
    ])!.partial.size,
  ).toBe(0);
  const pendingRequest = { id: RuntimeRequestId.make("approval-3"), kind: "command" } as const;
  const pending = { ...result(3), settlement: "none" as const, pendingRequest };
  const remote = EnvironmentId.make("worker");
  const source = {
    ...result(4),
    environmentId: remote,
    receiptKey: "solo:4",
    settlement: "none" as const,
  };
  const withSource = indexCaptainAssignments([
    { environmentId: home, page: { assignments: [source], nextCursor: null }, connected: true },
  ]);
  const destination = {
    ...source,
    settlement: "result_produced" as const,
    destinationProjection: true,
  };
  expect(
    laterCaptainNeedsYou(
      remote,
      [{ assignments: [destination], nextCursor: null }],
      withSource,
      [],
    ).reviews.map(({ title }) => title),
  ).toEqual(["Result 4"]);
  const later = laterCaptainNeedsYou(
    home,
    [
      { assignments: [result(1), pending], nextCursor: cursor },
      { assignments: [result(2), pending], nextCursor: null },
    ],
    live,
    [],
  );
  expect(later.reviews.map(({ title }) => title)).toEqual(["Result 2"]);
  expect(later.requests.map(({ requestId }) => requestId)).toEqual([pendingRequest.id]);
  expect(
    laterCaptainNeedsYou(home, [{ assignments: [pending], nextCursor: null }], live, later.requests)
      .requests,
  ).toEqual([]);
  expect(nextCaptainAttentionCursor(null, cursor)).toEqual(cursor);
  expect(nextCaptainAttentionCursor(cursor, cursor)).toBeNull();
  expect(nextCaptainAttentionCursor(cursor, { ...cursor, id: "task:2", open: false })).toBeNull();
});

it("joins the worker's exact request to the original receipt once across pages and environments", () => {
  const home = EnvironmentId.make("owner");
  const remote = EnvironmentId.make("executor");
  const fourth = CaptainId.make("fourth");
  const item = {
    id: "route:request",
    captainId: fourth,
    ownerEnvironmentId: home,
    sourceThreadId: ThreadId.make("captain:fourth:1"),
    receiptKey: "route:message",
    destinationProjection: false,
    environmentId: remote,
    threadId: ThreadId.make("worker"),
    runId: RunId.make("run"),
    title: "Patch",
    delivery: "destination_accepted",
    execution: "running",
    settlement: "none",
    statusAvailable: false,
    pendingRequest: null,
    updatedAt: "2026-10-01T08:00:00.000Z",
  } satisfies CaptainAssignmentSummary;
  const pendingRequest = {
    id: RuntimeRequestId.make("approval"),
    kind: "command",
    createdAt: "2026-10-01T07:00:00.000Z",
  } as const;
  const destination = {
    ...item,
    id: "incoming-route:message",
    destinationProjection: true,
    execution: "blocked",
    statusAvailable: true,
    pendingRequest,
  } satisfies CaptainAssignmentSummary;
  const page = (environmentId: EnvironmentId, row: CaptainAssignmentSummary, connected = true) => ({
    environmentId,
    connected,
    page: { assignments: [row], nextCursor: null },
  });
  const { byEnvironment, needsYou } = indexCaptainAssignments([
    page(remote, destination),
    page(home, item),
    page(home, item),
  ]);
  expect(byEnvironment.get(home)?.get(fourth)).toMatchObject([
    { ...item, execution: "blocked", statusAvailable: true, pendingRequest },
  ]);
  expect([...needsYou.values()].map((row) => row.pendingRequest)).toEqual([pendingRequest]);
  const offline = indexCaptainAssignments([page(home, item), page(remote, destination, false)]);
  expect(offline.byEnvironment.get(home)?.get(fourth)?.[0]?.statusAvailable).toBe(false);
  const lostAcknowledgment = indexCaptainAssignments([
    page(home, { ...item, delivery: "source_queued", runId: null, threadId: null }),
    page(remote, destination),
  ]);
  expect(lostAcknowledgment.byEnvironment.get(home)?.get(fourth)).toMatchObject([
    { ...item, execution: "blocked", statusAvailable: true, pendingRequest },
  ]);
  expect([...lostAcknowledgment.needsYou.keys()]).toEqual([...needsYou.keys()]);
  const remoteRequest = selectCaptainAssignments([
    { environmentId: home, page: { assignments: [item], nextCursor: null }, connected: true },
    { environmentId: remote, page: null, connected: true },
    {
      environmentId: remote,
      page: { assignments: [destination], nextCursor: null },
      connected: true,
    },
  ]);
  expect(selectCaptainAssignments([{ environmentId: home, page: null, connected: true }])).toBe(
    null,
  );
  expect([...captainAssignmentAttention(remoteRequest)]).toEqual([
    [JSON.stringify([home, fourth]), 1],
  ]);
  const inbox = withCaptainAssignmentInboxItems([], remoteRequest);
  expect(inbox).toMatchObject([
    { kind: "approval", environmentId: home, captainId: fourth, isChild: true, title: "Patch" },
  ]);
  expect(inbox[0]?.threadRef).toEqual({ environmentId: remote, threadId: item.threadId });
  expect(inbox[0]?.requestId).toBe(pendingRequest.id);
  expect(inbox[0]?.createdAt).toBe(pendingRequest.createdAt);
  expect(withCaptainAssignmentInboxItems(inbox, remoteRequest)).toEqual(inbox);
  expect(withCaptainAssignmentInboxItems(inbox, null)).toEqual(inbox);
  const destinationOnly = indexCaptainAssignments([page(remote, destination)]);
  expect(captainOverviewAssignments(destinationOnly, home, fourth, 3)?.inFlight).toHaveLength(1);
  expect(destinationOnly.byEnvironment.get(home)?.get(fourth)?.[0]?.cardKey).toBe(
    byEnvironment.get(home)?.get(fourth)?.[0]?.cardKey,
  );
});
it("keeps a Solo restart under the owner and only uses the latest attempt's destination", () => {
  const home = EnvironmentId.make("home");
  const first = EnvironmentId.make("first");
  const second = EnvironmentId.make("second");
  const captainId = CaptainId.make("duet");
  const originalThread = ThreadId.make("initial-solo");
  const restartedThread = ThreadId.make("restart-solo");
  const source = {
    id: "source",
    captainId,
    ownerEnvironmentId: home,
    sourceThreadId: ThreadId.make("captain:duet:0"),
    environmentId: second,
    assignmentId: originalThread,
    receiptKey: "solo:restart-solo",
    destinationProjection: false,
    threadId: restartedThread,
    runId: null,
    title: "Solo",
    delivery: "destination_accepted",
    execution: "queued",
    settlement: "none",
    statusAvailable: true,
    pendingRequest: null,
    updatedAt: "2026-10-02T00:00:00.000Z",
  } satisfies CaptainAssignmentSummary;
  const original = {
    ...source,
    id: "first-destination",
    assignmentId: undefined,
    receiptKey: "solo:initial-solo",
    destinationProjection: true,
    environmentId: first,
    threadId: originalThread,
    execution: "running",
    updatedAt: "2026-10-03T00:00:00.000Z",
  } as const;
  const restarted = {
    ...source,
    id: "second-destination",
    destinationProjection: true,
    execution: "completed",
  } as const;
  const page = (environmentId: EnvironmentId, row: CaptainAssignmentSummary) => ({
    environmentId,
    connected: true,
    page: { assignments: [row], nextCursor: null },
  });
  const { assignmentId: _legacy, ...oldPeer } = original;
  const pages = [page(first, oldPeer), page(home, source)];
  expect(indexCaptainAssignments(pages).byEnvironment.get(home)?.get(captainId)).toMatchObject([
    { threadId: restartedThread, execution: "queued" },
  ]);
  expect(
    indexCaptainAssignments([...pages, page(second, restarted)])
      .byEnvironment.get(home)
      ?.get(captainId),
  ).toMatchObject([{ threadId: restartedThread, execution: "completed" }]);
  const sourceReceipt = {
    ...source,
    execution: "completed",
    settlement: "result_produced",
    changesRequested: true,
  } as const;
  const receiptPages = [page(first, oldPeer), page(home, sourceReceipt), page(second, restarted)];
  expect(
    indexCaptainAssignments(receiptPages).byEnvironment.get(home)?.get(captainId),
  ).toMatchObject([
    { threadId: restartedThread, settlement: "result_produced", changesRequested: true },
  ]);
  receiptPages[2] = page(second, { ...restarted, settlement: "integrated" });
  const landed = indexCaptainAssignments(receiptPages).byEnvironment.get(home)?.get(captainId)?.[0];
  expect(landed?.settlement).toBe("integrated");
  expect(landed?.changesRequested).toBeUndefined();
});

it("merges a remote peer handoff into one card", () => {
  const home = EnvironmentId.make("home");
  const remote = EnvironmentId.make("remote");
  const duet = CaptainId.make("duet");
  const sourceThread = ThreadId.make("captain:duet:1");
  const recipientThread = ThreadId.make("captain:release:1");
  const runId = RunId.make("run-1");

  const source = {
    id: "peer:handoff-1",
    captainId: duet,
    ownerEnvironmentId: home,
    sourceThreadId: sourceThread,
    receiptKey: "peer:handoff-1",
    destinationProjection: false,
    environmentId: remote,
    threadId: recipientThread,
    runId: null,
    title: "Handoff to release",
    delivery: "destination_accepted",
    execution: "completed",
    settlement: "none",
    statusAvailable: true,
    pendingRequest: null,
    updatedAt: "2026-12-08T10:00:00.000Z",
  } satisfies CaptainAssignmentSummary;

  const destination = {
    id: "incoming-peer:handoff-1",
    captainId: duet,
    ownerEnvironmentId: home,
    sourceThreadId: sourceThread,
    receiptKey: "peer:handoff-1",
    destinationProjection: true,
    environmentId: remote,
    threadId: recipientThread,
    runId,
    title: "Handoff to release",
    delivery: "destination_accepted",
    execution: "running",
    settlement: "none",
    statusAvailable: true,
    pendingRequest: null,
    updatedAt: "2026-12-08T10:01:00.000Z",
  } satisfies CaptainAssignmentSummary;

  const index = indexCaptainAssignments([
    { environmentId: home, page: { assignments: [source], nextCursor: null }, connected: true },
    {
      environmentId: remote,
      page: { assignments: [destination], nextCursor: null },
      connected: true,
    },
  ]);

  const cards = index.byEnvironment.get(home)?.get(duet);
  expect(cards).toHaveLength(1);
  expect(cards?.[0]).toMatchObject({
    id: "peer:handoff-1",
    delivery: "destination_accepted",
    threadId: recipientThread,
    runId,
    execution: "running",
  });
});

import { threadKey } from "./entities.ts";
import { scopeThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

const task = (
  id: string,
  status: OrchestrationV2Subagent["status"],
  completedAt: string | null,
  origin: OrchestrationV2Subagent["origin"] = "app_owned",
) =>
  ({
    id: NodeId.make(id),
    origin,
    status,
    completedAt: completedAt === null ? null : DateTime.makeUnsafe(completedAt),
  }) as OrchestrationV2Subagent;

it("lists finished delegated tasks newest first, up to the limit", () => {
  const finished = captainRecentlyFinishedTasks(
    [
      task("old", "completed", "2026-11-24T09:00:00.000Z"),
      task("failed", "failed", "2026-11-24T11:00:00.000Z"),
      task("running", "running", null),
      task("native", "completed", "2026-11-24T12:00:00.000Z", "provider_native"),
      task("cancelled", "cancelled", "2026-11-24T10:00:00.000Z"),
    ],
    2,
  );
  expect(finished.map(({ id }) => id)).toEqual(["failed", "cancelled"]);
});

it("keys every current and earlier Captain conversation by environment", () => {
  const environmentId = EnvironmentId.make("environment");
  const captain = {
    primaryThreadId: ThreadId.make("captain:maria:1"),
    earlierThreadIds: [ThreadId.make("captain:maria:0")],
  };
  expect(captainConversationKeys([])).toBe("");
  expect(captainConversationKeys([{ environmentId, captains: [captain] }]).split("\n")).toEqual([
    threadKey({ environmentId, threadId: ThreadId.make("captain:maria:0") }),
    threadKey({ environmentId, threadId: ThreadId.make("captain:maria:1") }),
  ]);
});

const environmentId = EnvironmentId.make("local");
const remoteId = EnvironmentId.make("remote");
const earlierAt = "2026-11-24T08:00:00.000Z";
const laterAt = "2026-11-24T09:00:00.000Z";
const maria = {
  id: CaptainId.make("maria"),
  name: "Maria",
  role: "",
  instructions: "",
  avatar: { preset: "circle", color: "blue" },
  scopedProjectIds: [],
  reportPolicy: "react",
  coordinatorOnly: false,
  kind: "duet",
  primaryThreadId: ThreadId.make("captain:maria:1"),
  earlierThreadIds: [ThreadId.make("captain:maria:0")],
  createdAt: earlierAt,
  updatedAt: laterAt,
  archivedAt: null,
} satisfies Captain;

it("chooses the useful fleet Chorus projection and hides stored Chorus rows", () => {
  const homeThreadId = ThreadId.make("captain:chorus:0");
  const status = {
    home: { environmentId: remoteId, label: "Studio", threadId: homeThreadId },
    localHome: false,
    conflictingHomes: [],
    updatedAt: laterAt,
  };
  const unconfigured = {
    ...status,
    state: "unconfigured" as const,
    home: null,
  };
  const offline = { ...status, state: "offline" as const };
  const ready = { ...status, state: "ready" as const };

  expect(
    selectFleetChorus([
      { environmentId, status: unconfigured },
      { environmentId: remoteId, status: offline },
    ])?.status.state,
  ).toBe("offline");
  expect(
    selectFleetChorus([
      { environmentId, status: unconfigured },
      { environmentId: remoteId, status: ready },
    ]),
  ).toEqual({ viaEnvironmentId: remoteId, status: ready });
  expect(selectFleetChorus([{ environmentId, status: ready }])?.viaEnvironmentId).toBe(
    environmentId,
  );
  expect(
    selectFleetChorus([
      { environmentId, status: unconfigured },
      { environmentId: remoteId, status: { ...ready, localHome: true }, connected: false },
    ])?.status.state,
  ).toBe("offline");
  expect(
    selectFleetChorus([
      {
        environmentId,
        status: {
          ...ready,
          home: { ...status.home, environmentId, label: "Local" },
          localHome: true,
        },
      },
      { environmentId: remoteId, status: { ...ready, localHome: true } },
    ])?.status,
  ).toMatchObject({ state: "conflict", conflictingHomes: ["Local", "Studio"] });
  expect(fleetChorusCaptain(ready)).toMatchObject({
    id: "chorus",
    kind: "chorus",
    primaryThreadId: homeThreadId,
  });
  expect(withoutStoredChoruses([{ kind: "chorus" as const }, { kind: "duet" as const }])).toEqual([
    { kind: "duet" },
  ]);
});

it("collects pending attention from current Captain conversations and active children", () => {
  const archived = {
    id: CaptainId.make("archived"),
    primaryThreadId: ThreadId.make("captain:archived:0"),
    archivedAt: earlierAt,
  };
  const environments = [
    { environmentId, captains: [maria, archived] },
    { environmentId: remoteId, captains: [maria] },
  ];
  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const primary = { ...base, id: maria.primaryThreadId, title: "Maria", updatedAt: earlierAt };
  const child = {
    ...base,
    id: ThreadId.make("child"),
    title: "Plan",
    updatedAt: laterAt,
    lineage: {
      rootThreadId: primary.id,
      parentThreadId: primary.id,
      relationshipToParent: "subagent" as const,
    },
  };
  const shells = [
    { ...primary, hasPendingApprovals: true },
    { ...primary, environmentId: remoteId, pendingSubagentRequest: "approval" as const },
    { ...primary, id: maria.earlierThreadIds[0]!, hasPendingApprovals: true },
    { ...primary, id: archived.primaryThreadId, hasPendingApprovals: true },
    { ...child, hasPendingUserInput: true },
    {
      ...child,
      id: ThreadId.make("audit"),
      title: "Audit",
      hasPendingApprovals: true,
      pendingRequestId: RuntimeRequestId.make("audit-approval"),
    },
    { ...child, id: ThreadId.make("idle") },
    { ...child, id: ThreadId.make("archived"), archivedAt: laterAt, hasPendingUserInput: true },
    { ...child, id: ThreadId.make("deleted"), deletedAt: laterAt, hasPendingUserInput: true },
    { ...child, environmentId: EnvironmentId.make("unrelated"), hasPendingUserInput: true },
  ];
  expect(captainInboxItems(environments, shells)).toEqual([
    {
      kind: "approval",
      environmentId,
      captainId: maria.id,
      threadRef: { environmentId, threadId: ThreadId.make("audit") },
      requestId: RuntimeRequestId.make("audit-approval"),
      title: "Audit",
      isChild: true,
      updatedAt: laterAt,
    },
    {
      kind: "input",
      environmentId,
      captainId: maria.id,
      threadRef: { environmentId, threadId: child.id },
      requestId: null,
      title: "Plan",
      isChild: true,
      updatedAt: laterAt,
    },
    {
      kind: "approval",
      environmentId,
      captainId: maria.id,
      threadRef: { environmentId, threadId: primary.id },
      requestId: null,
      title: "Maria",
      isChild: false,
      updatedAt: earlierAt,
    },
    {
      kind: "subagent-request",
      environmentId: remoteId,
      captainId: maria.id,
      threadRef: { environmentId: remoteId, threadId: primary.id },
      requestId: null,
      title: "Maria",
      isChild: false,
      updatedAt: earlierAt,
    },
  ]);
});

it("picks the oldest request by creation time even when its thread was updated last", () => {
  const olderId = RuntimeRequestId.make("older-approval");
  const newerId = RuntimeRequestId.make("newer-input");
  const primary = scopeThreadShell(environmentId, {
    ...v2ThreadShell,
    id: maria.primaryThreadId,
    title: "Same title",
    updatedAt: DateTime.makeUnsafe("2026-11-24T11:00:00.000Z"),
    pendingRuntimeRequest: {
      id: olderId,
      kind: "command",
      createdAt: DateTime.makeUnsafe(earlierAt),
    },
  });
  const child = scopeThreadShell(environmentId, {
    ...v2ThreadShell,
    id: ThreadId.make("child"),
    title: "Same title",
    updatedAt: DateTime.makeUnsafe("2026-11-24T10:00:00.000Z"),
    lineage: {
      rootThreadId: primary.id,
      parentThreadId: primary.id,
      relationshipToParent: "subagent",
    },
    pendingRuntimeRequest: {
      id: newerId,
      kind: "user_input",
      createdAt: DateTime.makeUnsafe(laterAt),
    },
  });
  const [older, newer] = captainInboxItems(
    [{ environmentId, captains: [maria] }],
    [primary, child],
  );
  expect(selectOlderCaptainRequest(older!, newer!).requestId).toBe(olderId);
  expect(selectOlderCaptainRequest(newer!, older!).requestId).toBe(olderId);

  const { createdAt: _olderCreatedAt, ...legacyOlder } = older!;
  const { createdAt: _newerCreatedAt, ...legacyNewer } = newer!;
  expect(selectOlderCaptainRequest(legacyOlder, legacyNewer).requestId).toBe(newerId);
  expect(selectOlderCaptainRequest(legacyOlder, newer!).requestId).toBe(newerId);
  const tiedOlder = { ...legacyOlder, title: legacyNewer.title, updatedAt: legacyNewer.updatedAt };
  expect(selectOlderCaptainRequest(tiedOlder, legacyNewer)).toEqual(
    selectOlderCaptainRequest(legacyNewer, tiedOlder),
  );
});

it("keeps a pre-reset task's pending request on the Captain after it switches conversations", () => {
  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const earlier = maria.earlierThreadIds[0]!;
  const primary = { ...base, id: maria.primaryThreadId, title: "Maria", updatedAt: earlierAt };
  const oldChild = {
    ...base,
    id: ThreadId.make("old-child"),
    title: "Release check",
    updatedAt: laterAt,
    hasPendingApprovals: true,
    runtime: { ...base.runtime!, status: "waiting" as const },
    lineage: {
      rootThreadId: earlier,
      parentThreadId: earlier,
      relationshipToParent: "subagent" as const,
    },
  };
  const environments = [{ environmentId, captains: [maria] }];
  const archivedConversation = {
    ...primary,
    id: earlier,
    archivedAt: laterAt,
  };
  const shells = [primary, archivedConversation, oldChild];

  expect(captainInboxItems(environments, shells)).toEqual([
    {
      kind: "approval",
      environmentId,
      captainId: maria.id,
      threadRef: { environmentId, threadId: oldChild.id },
      requestId: null,
      title: "Release check",
      isChild: true,
      updatedAt: laterAt,
    },
  ]);
  const index = captainShellsByConversation(shells);
  const activity = captainThreadActivity(
    environmentId,
    maria,
    captainShells(index, environmentId, maria),
  );
  expect(activity.children.map((thread) => thread.id)).toEqual([oldChild.id]);
  expect(activity.attention).toBe(1);
});

it("lists shell tasks from every Captain conversation and projection tasks whose shells are not loaded", () => {
  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const currentChild = {
    ...base,
    id: ThreadId.make("current-child"),
    archivedAt: null,
    deletedAt: null,
    lineage: {
      rootThreadId: maria.primaryThreadId,
      parentThreadId: maria.primaryThreadId,
      relationshipToParent: "subagent" as const,
    },
  };
  const earlierChild = {
    ...currentChild,
    id: ThreadId.make("earlier-child"),
    lineage: {
      rootThreadId: maria.earlierThreadIds[0]!,
      parentThreadId: maria.earlierThreadIds[0]!,
      relationshipToParent: "subagent" as const,
    },
  };
  const unrelated = {
    ...currentChild,
    id: ThreadId.make("unrelated"),
    lineage: {
      rootThreadId: v2ThreadShell.id,
      parentThreadId: v2ThreadShell.id,
      relationshipToParent: "subagent" as const,
    },
  };
  const enriched = {
    ...task("enriched", "completed", laterAt),
    threadId: maria.primaryThreadId,
    childThreadId: currentChild.id,
  } as OrchestrationV2Subagent;
  const missingShell = {
    ...task("missing-shell", "running", null),
    threadId: maria.primaryThreadId,
    childThreadId: ThreadId.make("missing-child"),
  } as OrchestrationV2Subagent;
  const rows = captainDelegatedLocalTasks({
    environmentId,
    captain: maria,
    shells: [currentChild, earlierChild, unrelated],
    subagents: [enriched, missingShell],
  });

  expect(rows).toEqual([
    { thread: currentChild, subagent: enriched },
    { thread: earlierChild, subagent: null },
    { thread: null, subagent: missingShell },
  ]);

  const archivedChild = {
    ...currentChild,
    id: ThreadId.make("archived-child"),
    archivedAt: laterAt,
  };
  const historyRows = captainDelegatedLocalTasks({
    environmentId,
    captain: maria,
    shells: [archivedChild],
    subagents: [],
    includeArchived: true,
  });
  expect(historyRows).toEqual([{ thread: archivedChild, subagent: null }]);
  expect(
    captainDelegatedLocalTasks({
      environmentId,
      captain: maria,
      shells: [archivedChild],
      subagents: [],
    }),
  ).toEqual([]);
});

it("dedupes overlapping archived and live shells with live precedence", () => {
  const liveChild = {
    ...scopeThreadShell(environmentId, v2ThreadShell),
    id: ThreadId.make("overlap-child"),
    archivedAt: null,
    deletedAt: null,
    lineage: {
      rootThreadId: maria.primaryThreadId,
      parentThreadId: maria.primaryThreadId,
      relationshipToParent: "subagent" as const,
    },
  };
  const archivedCopy = { ...liveChild, archivedAt: laterAt };
  expect(
    captainDelegatedLocalTasks({
      environmentId,
      captain: maria,
      shells: [archivedCopy, liveChild],
      subagents: [],
      includeArchived: true,
    }),
  ).toEqual([{ thread: liveChild, subagent: null }]);
});

it("lists current and earlier tasks for the Captain, and gives the profile only current tasks", () => {
  const scheduledTask = (id: string, threadId: ThreadId | null): ScheduledTask => ({
    id: ScheduledTaskId.make(id),
    title: id,
    prompt: "Prepare a brief",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "08:00" },
    projectId: v2ThreadShell.projectId,
    threadId,
    workspaceStrategy: { type: "root" },
    modelSelection: v2ThreadShell.modelSelection,
    runtimeMode: v2ThreadShell.runtimeMode,
    interactionMode: v2ThreadShell.interactionMode,
    createdBy: "user",
    creationSource: "web",
    createdAt: earlierAt,
    updatedAt: earlierAt,
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  });
  const current = scheduledTask("current", maria.primaryThreadId);
  const earlier = scheduledTask("earlier", maria.earlierThreadIds[0]!);
  expect(
    captainScheduledTasks(
      [
        current,
        scheduledTask("elsewhere", v2ThreadShell.id),
        scheduledTask("unbound", null),
        earlier,
      ],
      maria,
    ),
  ).toEqual([current, earlier]);

  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const primary = { ...base, id: maria.primaryThreadId, hasPendingUserInput: true };
  const sources = {
    environmentId,
    captainId: maria.id,
    access: "read-only" as const,
    captains: [maria],
    shells: captainShellsByConversation([
      primary,
      { ...primary, id: earlier.threadId!, hasPendingApprovals: true },
      { ...primary, environmentId: remoteId, hasPendingApprovals: true },
    ]),
    continuity: {
      summary: {
        captainId: maria.id,
        documents: [{ name: "NOTES.md" as const, hasContent: true }],
        memoryCount: 2,
        essentialMemoryCount: 1,
      },
    },
    scheduledTasks: { tasks: [current, earlier], timeZone: "America/Detroit" },
  };
  const profile = selectDuetProfile(sources);
  expect(profile).toMatchObject({
    access: "read-only",
    profile: {
      name: maria.name,
      status: "input",
      continuity: { documentCount: 1, memoryCount: 2 },
      automations: {
        canOperate: false,
        timeZone: "America/Detroit",
        tasks: [
          {
            id: current.id,
            destination: { environmentId, threadId: maria.primaryThreadId, mode: "continue" },
            canRunNow: false,
          },
        ],
      },
    },
  });
  expect(
    selectDuetProfile({ ...sources, access: "read-write" }).profile?.automations?.tasks[0]
      ?.canRunNow,
  ).toBe(true);
  expect(selectDuetProfile({ ...sources, access: "unavailable" })).toMatchObject({
    access: "unavailable",
    profile: { name: maria.name, status: "unavailable", continuity: null, automations: null },
  });
  expect(
    selectDuetProfile({ ...sources, continuity: null, scheduledTasks: { tasks: [] } }).profile,
  ).toMatchObject({
    continuity: null,
    automations: { tasks: [] },
  });
});

it("finds a named document belonging to the selected Captain", () => {
  const digest = {
    captainId: maria.id,
    name: "DIGEST.md",
    content: "Today's brief",
    revision: 1,
    updatedAt: earlierAt,
  } as const;
  const snapshot: CaptainSnapshot = {
    captains: [],
    documents: [
      { ...digest, captainId: CaptainId.make("other") },
      { ...digest, name: "NOTES.md" },
      digest,
    ],
    memories: [],
    handoffRecoveries: [],
  };
  expect(captainDocument(snapshot, maria.id, "DIGEST.md")).toBe(digest);
  expect(captainDocument(snapshot, maria.id, "CREW.md")).toBeUndefined();
  expect(captainDocument(null, maria.id, "DIGEST.md")).toBeUndefined();
});

it("shows only the unresolved handoff of a Captain's current conversation", () => {
  const base = {
    captainId: maria.id,
    previousThreadId: maria.earlierThreadIds[0]!,
    primaryThreadId: maria.primaryThreadId,
    reason: "manual",
    regenerationRequired: false,
    failureCode: null,
    failureMessage: null,
    factsGeneratedAt: null,
    attempts: 0,
    createdAt: earlierAt,
    updatedAt: laterAt,
  } as const;
  const snapshotWith = (
    ...handoffRecoveries: NonNullable<CaptainSnapshot["handoffRecoveries"]>
  ): CaptainSnapshot => ({ captains: [maria], documents: [], memories: [], handoffRecoveries });
  const pending = { ...base, state: "pending" } as const;
  expect(captainUnresolvedHandoff(snapshotWith(pending), maria)).toBe(pending);
  const failed = { ...base, state: "failed" } as const;
  const snapshot = snapshotWith({ ...failed, captainId: CaptainId.make("other") }, failed);
  expect(captainHandoffForThread(snapshot, maria.primaryThreadId)).toBe(failed);
  expect(captainHandoffForThread(snapshot, maria.earlierThreadIds[0]!)).toBeUndefined();
  expect(captainHandoffForThread(snapshot, ThreadId.make("solo"))).toBeUndefined();
  expect(
    captainHandoffForThread(
      { ...snapshot, captains: [{ ...maria, archivedAt: laterAt }] },
      maria.primaryThreadId,
    ),
  ).toBeUndefined();
  for (const state of ["recovered", "abandoned"] as const) {
    expect(captainUnresolvedHandoff(snapshotWith({ ...base, state }), maria)).toBeUndefined();
  }
  const stale = { ...pending, primaryThreadId: maria.earlierThreadIds[0]! };
  expect(captainUnresolvedHandoff(snapshotWith(stale), maria)).toBeUndefined();
  expect(
    captainUnresolvedHandoff({ captains: [], documents: [], memories: [] }, maria),
  ).toBeUndefined();
});

it("explains each handoff failure in one sentence", () => {
  expect(captainHandoffRecoveryCopy({ state: "failed", failureCode: "notes_full" })).toEqual({
    title: "Handoff failed",
    description: "NOTES.md is full; edit it or retry.",
  });
  expect(captainHandoffRecoveryCopy({ state: "pending", failureCode: null }).title).toBe(
    "Handoff pending",
  );
  expect(
    captainHandoffRecoveryCopy({ state: "failed", failureCode: "preparation_failed" }).description,
  ).toBe("Could not prepare the handoff; retry or abandon it.");
});

it("counts a Solo the Captain delegated to a linked machine as its running work", () => {
  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const primary = { ...base, id: maria.primaryThreadId };
  const linkedSolo = {
    ...scopeThreadShell(remoteId, v2ThreadShell),
    id: ThreadId.make("linked-solo"),
    runtime: { ...base.runtime!, status: "running" as const },
    delegatedFrom: { environmentId, threadId: maria.primaryThreadId, title: "Maria" },
  };
  const elsewhere = {
    ...linkedSolo,
    id: ThreadId.make("other-solo"),
    delegatedFrom: { environmentId, threadId: ThreadId.make("captain:other:0"), title: "Other" },
  };

  const index = captainShellsByConversation([
    primary,
    {
      ...linkedSolo,
      lineage: {
        ...linkedSolo.lineage,
        parentThreadId: maria.primaryThreadId,
        relationshipToParent: "subagent",
      },
    },
    elsewhere,
  ]);
  const family = captainShells(index, environmentId, maria);
  const activity = captainThreadActivity(environmentId, maria, family);
  expect(activity.children.map((thread) => thread.id)).toEqual([linkedSolo.id]);
  expect(activity.working).toBe(true);
  expect(isCaptainActivityThread(environmentId, maria, linkedSolo)).toBe(true);
  expect(isCaptainActivityThread(environmentId, maria, elsewhere)).toBe(false);
  expect(isCaptainRelatedThread(elsewhere)).toBe(true);
  expect(isCaptainRelatedThread({ ...base, id: ThreadId.make("plain") })).toBe(false);
});

it("indexes a Solo that is both a subagent and delegated from the same conversation once", () => {
  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const primary = { ...base, id: maria.primaryThreadId };
  const solo = {
    ...base,
    id: ThreadId.make("local-solo"),
    hasPendingApprovals: true,
    runtime: { ...base.runtime!, status: "running" as const },
    lineage: {
      ...base.lineage,
      parentThreadId: maria.primaryThreadId,
      relationshipToParent: "subagent" as const,
    },
    delegatedFrom: { environmentId, threadId: maria.primaryThreadId, title: "Maria" },
  };
  const index = captainShellsByConversation([primary, solo]);
  const family = captainShells(index, environmentId, { ...maria, earlierThreadIds: [] });
  expect(family).toEqual([primary, solo]);
  expect(captainThreadActivity(environmentId, maria, family).attention).toBe(1);
});

it("counts a child's approval once, not again where it rolls up onto the Captain", () => {
  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const primary = {
    ...base,
    id: maria.primaryThreadId,
    pendingSubagentRequest: "approval" as const,
  };
  const linkedSolo = {
    ...scopeThreadShell(remoteId, v2ThreadShell),
    id: ThreadId.make("linked-solo"),
    hasPendingApprovals: true,
    runtime: { ...base.runtime!, status: "waiting" as const },
    delegatedFrom: { environmentId, threadId: maria.primaryThreadId, title: "Maria" },
  };

  expect(captainThreadActivity(environmentId, maria, [primary, linkedSolo]).attention).toBe(1);
  const localSolo = {
    ...base,
    id: ThreadId.make("local-solo"),
    hasPendingApprovals: true,
    runtime: linkedSolo.runtime,
    lineage: {
      rootThreadId: maria.primaryThreadId,
      parentThreadId: maria.primaryThreadId,
      relationshipToParent: "subagent" as const,
    },
  };
  expect(captainThreadActivity(environmentId, maria, [primary, localSolo]).attention).toBe(1);
  expect(
    captainThreadActivity(environmentId, maria, [
      { ...primary, hasPendingUserInput: true },
      linkedSolo,
    ]).attention,
  ).toBe(2);
  expect(
    captainThreadActivity(environmentId, maria, [
      primary,
      { ...linkedSolo, hasPendingApprovals: false, hasPendingUserInput: true },
    ]).attention,
  ).toBe(2);
  expect(
    captainThreadActivity(environmentId, maria, [
      primary,
      {
        ...linkedSolo,
        hasPendingApprovals: false,
        hasPendingUserInput: true,
        pendingSubagentRequest: "approval",
      },
    ]).attention,
  ).toBe(2);
  expect(
    captainThreadActivity(environmentId, maria, [
      primary,
      {
        ...linkedSolo,
        delegatedFrom: { ...linkedSolo.delegatedFrom, threadId: maria.earlierThreadIds[0]! },
      },
    ]).attention,
  ).toBe(2);
  // With the child out of view, the rolled-up request still reaches the Captain.
  expect(captainThreadActivity(environmentId, maria, [primary]).attention).toBe(1);
  expect(captainThreadActivity(environmentId, maria, [base]).attention).toBe(0);
  expect(
    captainThreadActivity(environmentId, maria, [
      { ...primary, pendingSubagentRequest: null },
      {
        ...linkedSolo,
        hasPendingApprovals: false,
        hasPendingUserInput: true,
        runtime: { ...linkedSolo.runtime, status: "completed" },
      },
    ]),
  ).toMatchObject({ children: [], attention: 0, working: false });
});

it("moves a Duet from Working to Done until the user opens it", () => {
  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const doneAt = "2026-11-24T10:00:00.000Z";
  const run = {
    runId: "run:maria" as never,
    requestedAt: earlierAt,
    startedAt: earlierAt,
    assistantMessageId: null,
  };
  const primary = {
    ...base,
    id: maria.primaryThreadId,
    lastVisitedAt: laterAt,
    latestRun: { ...run, status: "running" as const, completedAt: null },
    runtime: { ...base.runtime!, status: "running" as const },
  };
  const status = (shell: EnvironmentThreadShell) =>
    duetRowStatus(captainThreadActivity(environmentId, maria, [shell]));

  expect(status(primary)).toBe("working");
  const finished = {
    ...primary,
    latestRun: { ...run, status: "completed" as const, completedAt: doneAt },
    runtime: null,
  };
  expect(status(finished)).toBe("done");
  // Opening the Duet advances the same server watermark the thread sidebar reads.
  expect(status({ ...finished, lastVisitedAt: doneAt })).toBe("quiet");
  const rolledOver = {
    ...maria,
    primaryThreadId: ThreadId.make("captain:maria:2"),
    earlierThreadIds: [maria.primaryThreadId, ...maria.earlierThreadIds],
  };
  expect(duetRowStatus(captainThreadActivity(environmentId, rolledOver, [finished]))).toBe("quiet");
  const newPrimary = { ...primary, id: rolledOver.primaryThreadId, latestRun: null, runtime: null };
  expect(
    duetRowStatus(captainThreadActivity(environmentId, rolledOver, [finished, newPrimary])),
  ).toBe("quiet");
});

it("ranks Approval over Input over Working over Done over quiet", () => {
  const unseen = {
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    latestRun: {
      runId: "run:maria" as never,
      status: "completed" as const,
      requestedAt: null,
      startedAt: null,
      completedAt: laterAt,
      assistantMessageId: null,
    },
    lastVisitedAt: earlierAt,
  };
  const question = { ...unseen, hasPendingUserInput: true };
  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const approval = {
    ...unseen,
    hasPendingApprovals: true,
    runtime: { ...base.runtime!, status: "waiting" as const },
  };
  const all = { attention: 2, working: true };
  expect(duetRowStatus({ primary: question, children: [approval], ...all })).toBe("approval");
  expect(
    duetRowStatus({
      primary: question,
      children: [{ ...approval, runtime: { ...approval.runtime, status: "queued" } }],
      ...all,
    }),
  ).toBe("input");
  expect(
    duetRowStatus({
      primary: unseen,
      children: [{ ...unseen, pendingSubagentRequest: "approval", runtime: null }],
      ...all,
    }),
  ).toBe("approval");
  expect(duetRowStatus({ primary: question, ...all })).toBe("input");
  expect(duetRowStatus({ primary: unseen, attention: 0, working: true })).toBe("working");
  expect(duetRowStatus({ primary: unseen, attention: 0, working: false })).toBe("done");
  expect(
    duetRowStatus({ primary: { ...unseen, lastVisitedAt: laterAt }, attention: 0, working: false }),
  ).toBe("quiet");
});

it("shows unseen failures separately and keeps stopped or unvisited completions quiet", () => {
  const ended = (status: "failed" | "cancelled" | "interrupted" | "rolled_back") => ({
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    latestRun: {
      runId: "run:maria" as never,
      status,
      requestedAt: null,
      startedAt: null,
      completedAt: laterAt,
      assistantMessageId: null,
    },
    lastVisitedAt: earlierAt,
  });
  const quiet = { attention: 0, working: false };
  for (const status of ["cancelled", "interrupted", "rolled_back"] as const) {
    expect(duetRowStatus({ primary: ended(status), ...quiet })).toBe("quiet");
  }
  const failed = ended("failed");
  expect(duetRowStatus({ primary: failed, ...quiet })).toBe("failed");
  expect(duetRowStatus({ primary: { ...failed, lastVisitedAt: null }, ...quiet })).toBe("failed");
  const { lastVisitedAt: _failedVisit, ...failedWithoutVisitTracking } = failed;
  expect(duetRowStatus({ primary: failedWithoutVisitTracking, ...quiet })).toBe("quiet");
  expect(duetRowStatus({ primary: { ...failed, lastVisitedAt: laterAt }, ...quiet })).toBe("quiet");
  const unvisited = { ...failed, latestRun: { ...failed.latestRun, status: "completed" as const } };
  // Servers without visit tracking, and threads never opened, carry no watermark to compare.
  const { lastVisitedAt: _, ...neverVisited } = unvisited;
  expect(duetRowStatus({ primary: neverVisited, ...quiet })).toBe("quiet");
  expect(duetRowStatus({ primary: { ...unvisited, lastVisitedAt: null }, ...quiet })).toBe("quiet");
  expect(duetRowStatus({ primary: { ...unvisited, latestRun: null }, ...quiet })).toBe("quiet");
  expect(duetRowStatus({ primary: undefined, ...quiet })).toBe("quiet");
});

it("counts running tasks apart from accepted ones and each task once across sources", () => {
  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const running = (id: string, environment = environmentId) => ({
    ...scopeThreadShell(environment, v2ThreadShell),
    id: ThreadId.make(id),
    runtime: { ...base.runtime!, status: "running" as const },
    updatedAt: laterAt,
  });
  const assignment = (id: string, patch: Partial<CaptainAssignmentSummary>) =>
    ({
      id,
      captainId: maria.id,
      ownerEnvironmentId: environmentId,
      sourceThreadId: maria.primaryThreadId,
      receiptKey: null,
      destinationProjection: false,
      environmentId,
      threadId: ThreadId.make(id),
      runId: null,
      title: id,
      delivery: "destination_accepted",
      execution: "running",
      settlement: "none",
      statusAvailable: true,
      pendingRequest: null,
      updatedAt: laterAt,
      cardKey: id,
      ...patch,
    }) satisfies CaptainAssignmentSummary & { cardKey: string };
  const linked = (id: string, status: OrchestrationV2Subagent["status"], threadId = id) =>
    ({
      ...task(id, status, null),
      remoteChild: { environmentId: remoteId, threadId: ThreadId.make(threadId), label: "Windows" },
    }) as OrchestrationV2Subagent;

  // Ye: one running assignment plus open work that is neither running nor waiting.
  const ye = captainOverviewWork({
    primary: undefined,
    children: [running("ignored-under-assignments")],
    assignments: [
      assignment("ye-running", {}),
      assignment("ye-blocked", { execution: "blocked" }),
      assignment("ye-offline", { statusAvailable: false }),
      assignment("ye-changes", {
        execution: "completed",
        settlement: "result_produced",
        changesRequested: true,
      }),
    ],
    delegations: [],
  });
  // Comfy: three running local Solos from an older server without assignment rows.
  const comfy = captainOverviewWork({
    primary: undefined,
    children: [running("comfy-1"), running("comfy-2"), running("comfy-3")],
    assignments: null,
    delegations: [],
  });
  // Caelestia: a linked Solo shown by its own shell and by the delegation counts once.
  const caelestia = captainOverviewWork({
    primary: undefined,
    children: [running("cael-1"), running("cael-shared", remoteId)],
    assignments: null,
    delegations: [
      linked("cael-shared", "running"),
      linked("cael-remote", "running"),
      linked("cael-pending", "pending"),
      linked("cael-done", "completed"),
    ],
  });
  // Fleet: two Accepted rows wait to start and never count as running.
  const fleet = captainOverviewWork({
    primary: undefined,
    children: [],
    assignments: [
      assignment("fleet-1", { execution: "queued" }),
      assignment("fleet-2", { delivery: "source_queued", execution: "queued" }),
    ],
    delegations: [],
  });
  const idle = captainOverviewWork({
    primary: { ...base, id: maria.primaryThreadId },
    children: [],
    assignments: [],
    delegations: [],
  });

  expect(ye.running.length).toBe(1);
  expect(ye.open.map((row) => ("assignment" in row ? row.assignment.id : null))).toEqual([
    "ye-blocked",
    "ye-offline",
    "ye-changes",
  ]);
  expect(comfy.running.length).toBe(3);
  expect(
    [...caelestia.running, ...caelestia.waiting].map((row) =>
      "thread" in row ? row.thread.id : "subagent" in row ? row.subagent.id : null,
    ),
  ).toEqual(["cael-1", "cael-shared", "cael-remote", "cael-pending"]);
  expect(fleet.running).toEqual([]);
  expect(fleet.waiting.length).toBe(2);
  expect(fleet.working).toBe(false);
  expect(idle.working).toBe(false);
  expect(summarizeCaptainOverview([ye, comfy, caelestia, fleet, idle])).toEqual({
    duetsWorking: 3,
    tasksRunning: 7,
    tasksWaiting: 3,
  });
  const works = new Map(Object.entries({ ye, comfy, caelestia, fleet, idle }));
  // A Duet with only blocked work stays in flight without counting as working.
  const blocked = captainOverviewWork({
    primary: undefined,
    children: [],
    assignments: [assignment("blocked-only", { execution: "blocked" })],
    delegations: [],
  });
  works.set("blocked", blocked);
  expect(blocked.working).toBe(false);
  expect(
    partitionCaptainOverview([...works.keys(), "unloaded"], (name) => works.get(name)),
  ).toEqual({
    inFlight: ["ye", "comfy", "caelestia", "blocked"],
    waiting: ["caelestia", "fleet"],
    idle: ["idle", "unloaded"],
  });
});

it("counts a Duet working in its own conversation or background work without a Solo", () => {
  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const primary = { ...base, id: maria.primaryThreadId };
  const turn = captainOverviewWork({
    primary: { ...primary, runtime: { ...base.runtime!, status: "running" } },
    children: [],
    assignments: [],
    delegations: [],
  });
  expect(turn).toMatchObject({ conversationWorking: true, working: true, running: [] });

  const background = captainOverviewWork({
    primary: {
      ...primary,
      pendingBackgroundTasks: [
        { taskId: "test", kind: "command", description: "npm test" },
        { taskId: "solo", kind: "subagent" },
        { taskId: "login", kind: "command", description: "Sign in", needsUserAction: true },
        { taskId: "raw", kind: "command", command: "npm run raw-command-line" },
      ],
    },
    children: [],
    assignments: null,
    delegations: [],
  });
  expect(background).toMatchObject({ conversationWorking: false, working: true });
  // A command without a description stays a generic background entry, never the raw line.
  expect(background.background).toEqual(["npm test", null]);

  const asking = captainOverviewWork({
    primary: {
      ...primary,
      hasPendingUserInput: true,
      runtime: { ...base.runtime!, status: "waiting" },
    },
    children: [],
    assignments: [],
    delegations: [],
  });
  expect(asking.working).toBe(false);
  expect(summarizeCaptainOverview([turn, background, asking])).toEqual({
    duetsWorking: 2,
    tasksRunning: 0,
    tasksWaiting: 0,
  });

  // A queued conversation has not started: it waits, counts as neither a working Duet
  // nor a task, and adds no task row, in the shell view and the assignment view alike.
  const queuedPrimary = { ...primary, runtime: { ...base.runtime!, status: "queued" as const } };
  for (const assignments of [null, []] as const) {
    const queued = captainOverviewWork({
      primary: queuedPrimary,
      children: [],
      assignments,
      delegations: [],
    });
    expect(queued).toMatchObject({
      conversationWorking: false,
      conversationQueued: true,
      working: false,
      running: [],
      waiting: [],
    });
    expect(summarizeCaptainOverview([queued])).toEqual({
      duetsWorking: 0,
      tasksRunning: 0,
      tasksWaiting: 0,
    });
    expect(partitionCaptainOverview(["queued"], () => queued)).toEqual({
      inFlight: [],
      waiting: ["queued"],
      idle: [],
    });
  }

  // Concurrent real work still runs: a running child keeps the Duet in flight as well.
  const queuedWithChild = captainOverviewWork({
    primary: queuedPrimary,
    children: [
      {
        ...base,
        id: ThreadId.make("queued-primary-running-child"),
        runtime: { ...base.runtime!, status: "running" as const },
        updatedAt: laterAt,
      },
    ],
    assignments: null,
    delegations: [],
  });
  expect(queuedWithChild).toMatchObject({
    conversationWorking: false,
    conversationQueued: true,
    working: true,
  });
  expect(queuedWithChild.running).toHaveLength(1);
  expect(partitionCaptainOverview(["queued"], () => queuedWithChild)).toEqual({
    inFlight: ["queued"],
    waiting: ["queued"],
    idle: [],
  });

  // A queued child in the local fallback waits with the Queued state word, like the primary.
  const queuedChild = captainOverviewWork({
    primary: undefined,
    children: [
      {
        ...base,
        id: ThreadId.make("queued-child"),
        runtime: { ...base.runtime!, status: "queued" as const },
        updatedAt: laterAt,
      },
    ],
    assignments: null,
    delegations: [],
  });
  expect(queuedChild.waiting).toHaveLength(1);
  expect(queuedChild.waiting[0]).toMatchObject({ lane: "waiting" });
  expect(captainOverviewTaskState(queuedChild.waiting[0]!)).toBe("source_queued");
  expect(captainAssignmentStateLabel("source_queued")).toBe("Queued");
});

it("counts only connected overview shells, including a live Solo whose Duet is offline", () => {
  const base = scopeThreadShell(environmentId, v2ThreadShell);
  const primary = {
    ...base,
    id: maria.primaryThreadId,
    runtime: { ...base.runtime!, status: "running" as const },
    pendingBackgroundTasks: [{ taskId: "test", kind: "command" as const, description: "Tests" }],
  };
  const worker = {
    ...scopeThreadShell(remoteId, v2ThreadShell),
    id: ThreadId.make("linked-solo"),
    delegatedFrom: { environmentId, threadId: maria.primaryThreadId, title: "Maria" },
    runtime: primary.runtime,
  };
  const work = (ids: EnvironmentId[]) => {
    const { shells } = captainOverviewSources(ids, [primary, worker], null);
    const activity = captainThreadActivity(environmentId, maria, shells);
    return captainOverviewWork({ ...activity, assignments: null, delegations: [] });
  };
  expect(work([])).toMatchObject({
    conversationWorking: false,
    background: [],
    running: [],
    working: false,
  });
  expect(work([environmentId])).toMatchObject({
    conversationWorking: true,
    background: ["Tests"],
    running: [],
    working: true,
  });
  expect(work([remoteId])).toMatchObject({
    conversationWorking: false,
    background: [],
    running: [{ thread: worker }],
    working: true,
  });
});
