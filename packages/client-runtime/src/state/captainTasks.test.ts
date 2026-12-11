import {
  CaptainId,
  EnvironmentId,
  RunId,
  ThreadId,
  type Captain,
  type CaptainAssignmentSummary,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import { captainAssignmentsOf, indexCaptainAssignments } from "./captains.ts";
import type { CaptainTaskRow } from "./captainTasks.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  captainLocalTaskStatus,
  captainOverviewTaskIsInFlight,
  captainSubagentTaskStatus,
  captainTaskDetail,
  captainTaskFinishedMs,
  captainTaskIsRecent,
  captainThreadTaskStatus,
  captainWorkingVisibleCount,
  compareCaptainTasks,
  duetFinishedExpansionKey,
  foldCaptainFinishedTasks,
  normalizeExpandedDuetKeys,
  pageCaptainWorkingTasks,
  selectDuetSolos,
  selectEarlierWaitingSolos,
  selectTodaySolos,
  summarizeDuetSolos,
  toggleExpandedDuetKey,
  withCaptainTaskAssignments,
} from "./captainTasks.ts";

const idle = {
  hasPendingUserInput: false,
  hasPendingApprovals: false,
  pendingSubagentRequest: null,
  runtime: null,
  latestRun: null,
  settledAt: null,
  archivedAt: null,
  pendingBackgroundTasks: [],
} satisfies Parameters<typeof captainThreadTaskStatus>[0];

const withRun = (status: string) =>
  ({
    ...idle,
    latestRun: { status } as EnvironmentThreadShell["latestRun"],
  }) satisfies Parameters<typeof captainThreadTaskStatus>[0];

const childWithRun = (
  status: string,
  requestedAt: string,
  completedAt: string | null,
  extra: Partial<Parameters<typeof captainThreadTaskStatus>[0]> = {},
) =>
  ({
    ...idle,
    ...extra,
    latestRun: {
      status,
      requestedAt,
      startedAt: requestedAt,
      completedAt,
    } as EnvironmentThreadShell["latestRun"],
  }) satisfies Parameters<typeof captainThreadTaskStatus>[0];

const delegation = (
  status: string,
  startedAt: string,
  completedAt: string | null,
  updatedAt = completedAt ?? startedAt,
) =>
  ({
    status,
    startedAt: DateTime.makeUnsafe(startedAt),
    completedAt: completedAt === null ? null : DateTime.makeUnsafe(completedAt),
    updatedAt: DateTime.makeUnsafe(updatedAt),
  }) as OrchestrationV2Subagent;

describe("captainThreadTaskStatus", () => {
  it("never reports a failed or stopped run as done or ready", () => {
    expect(captainThreadTaskStatus(withRun("failed"))).toBe("failed");
    expect(captainThreadTaskStatus(withRun("cancelled"))).toBe("stopped");
    expect(captainThreadTaskStatus(withRun("interrupted"))).toBe("stopped");
    expect(captainThreadTaskStatus(withRun("completed"))).toBe("ready");
  });

  it("puts a pending request ahead of everything and treats settled work as done", () => {
    expect(captainThreadTaskStatus({ ...withRun("failed"), hasPendingApprovals: true })).toBe(
      "needs-input",
    );
    expect(captainThreadTaskStatus({ ...withRun("completed"), settledAt: "2026-11-25" })).toBe(
      "done",
    );
  });

  it("is unknown when the task's thread is not loaded", () => {
    expect(captainThreadTaskStatus(null)).toBe("unknown");
    expect(captainThreadTaskStatus(undefined)).toBe("unknown");
  });

  it("treats an archived task's stale request and active-looking run as history", () => {
    expect(
      captainThreadTaskStatus({
        ...withRun("running"),
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
        hasPendingUserInput: true,
        archivedAt: "2026-11-25T00:00:00.000Z",
      }),
    ).toBe("stopped");
    expect(
      captainThreadTaskStatus({
        ...withRun("completed"),
        hasPendingApprovals: true,
        archivedAt: "2026-11-25T00:00:00.000Z",
      }),
    ).toBe("ready");
  });

  it("treats an idle thread holding awaited background work as working", () => {
    const heldRuntime = { status: "idle" } as EnvironmentThreadShell["runtime"];
    expect(
      captainThreadTaskStatus({
        ...withRun("completed"),
        runtime: heldRuntime,
        pendingBackgroundTasks: [{ kind: "command", awaited: true, taskId: "release-wait" }],
      }),
    ).toBe("working");
    expect(
      captainThreadTaskStatus({
        ...withRun("completed"),
        runtime: heldRuntime,
        pendingBackgroundTasks: [{ kind: "command", taskId: "dev-server" }],
      }),
    ).toBe("ready");
    expect(
      captainThreadTaskStatus({
        ...withRun("completed"),
        runtime: heldRuntime,
        pendingBackgroundTasks: [{ kind: "command", awaited: true, taskId: "release-wait" }],
        archivedAt: "2026-11-25T00:00:00.000Z",
      }),
    ).toBe("ready");
  });
});

describe("captainSubagentTaskStatus", () => {
  it("treats a recorded remote failure as finished", () => {
    const remoteChild = {
      environmentId: EnvironmentId.make("worker"),
      threadId: ThreadId.make("solo"),
      label: "Worker",
    } satisfies NonNullable<OrchestrationV2Subagent["remoteChild"]>;
    const task = { status: "failed", remoteChild } as OrchestrationV2Subagent;
    expect(captainSubagentTaskStatus(task)).toBe("failed");
    expect(captainOverviewTaskIsInFlight(task)).toBe(false);
    const confirmed = { ...task, remoteChild: { ...remoteChild, stoppedThere: true } };
    expect(captainSubagentTaskStatus(confirmed)).toBe("failed");
    expect(captainOverviewTaskIsInFlight(confirmed)).toBe(false);
  });

  it("maps linked task outcomes to the same vocabulary", () => {
    expect(captainSubagentTaskStatus({ status: "pending" })).toBe("scheduled");
    expect(captainSubagentTaskStatus({ status: "running" })).toBe("working");
    expect(captainSubagentTaskStatus({ status: "waiting" })).toBe("needs-input");
    expect(captainSubagentTaskStatus({ status: "completed" })).toBe("ready");
    expect(captainSubagentTaskStatus({ status: "failed" })).toBe("failed");
    expect(captainSubagentTaskStatus({ status: "cancelled" })).toBe("stopped");
  });
});

describe("captainLocalTaskStatus", () => {
  it("lets the child's live request or run win over the parent's record", () => {
    expect(
      captainLocalTaskStatus(
        { ...withRun("completed"), hasPendingApprovals: true },
        {
          status: "completed",
        },
      ),
    ).toBe("needs-input");
    expect(
      captainLocalTaskStatus(
        { ...idle, runtime: { status: "running" } as EnvironmentThreadShell["runtime"] },
        { status: "completed" },
      ),
    ).toBe("working");
  });

  it("preserves failed outcomes when the child is settled", () => {
    const settled = { ...idle, settledAt: "2026-11-25" };
    expect(captainLocalTaskStatus(settled, { status: "completed" })).toBe("done");
    expect(captainLocalTaskStatus(settled, { status: "failed" })).toBe("failed");
    expect(
      captainLocalTaskStatus({ ...withRun("failed"), settledAt: settled.settledAt }, null),
    ).toBe("failed");
  });

  it("uses the parent's record when the child has no newer run", () => {
    expect(captainLocalTaskStatus(idle, { status: "failed" })).toBe("failed");
    expect(captainLocalTaskStatus(null, { status: "running" })).toBe("working");
    expect(captainLocalTaskStatus(withRun("completed"), null)).toBe("ready");
  });

  it("uses a newer child run's outcome instead of the original delegation", () => {
    const delegated = delegation(
      "completed",
      "2026-11-25T09:00:00.000Z",
      "2026-11-25T10:00:00.000Z",
    );
    const failedFollowUp = childWithRun(
      "failed",
      "2026-11-25T11:00:00.000Z",
      "2026-11-25T12:00:00.000Z",
    );
    const interruptedFollowUp = childWithRun(
      "interrupted",
      "2026-11-25T11:00:00.000Z",
      "2026-11-25T12:00:00.000Z",
    );
    expect(captainLocalTaskStatus(failedFollowUp, delegated)).toBe("failed");
    expect(captainLocalTaskStatus(interruptedFollowUp, delegated)).toBe("stopped");
    expect(captainTaskFinishedMs({ thread: failedFollowUp, subagent: delegated })).toBe(
      Date.parse("2026-11-25T12:00:00.000Z"),
    );
  });

  it("does not treat an older shell's update time as a recorded finish time", () => {
    const thread = {
      ...childWithRun("completed", "2026-11-25T11:00:00.000Z", "2026-11-25T13:00:00.000Z"),
      latestRun: {
        ...childWithRun("completed", "2026-11-25T11:00:00.000Z", "2026-11-25T13:00:00.000Z")
          .latestRun!,
        completedAtFallback: true as const,
      },
    };
    expect(captainTaskFinishedMs({ thread, subagent: null })).toBeNull();
  });

  it("keeps live child requests and work ahead of a terminal delegation", () => {
    const delegated = delegation(
      "completed",
      "2026-11-25T09:00:00.000Z",
      "2026-11-25T10:00:00.000Z",
    );
    const runningFollowUp = childWithRun("running", "2026-11-25T11:00:00.000Z", null, {
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const requestingFollowUp = childWithRun(
      "failed",
      "2026-11-25T11:00:00.000Z",
      "2026-11-25T12:00:00.000Z",
      { pendingSubagentRequest: "approval" },
    );
    expect(captainLocalTaskStatus(runningFollowUp, delegated)).toBe("working");
    expect(captainLocalTaskStatus(requestingFollowUp, delegated)).toBe("needs-input");
    expect(captainTaskFinishedMs({ thread: runningFollowUp, subagent: delegated })).toBeNull();
  });

  it("does not let a stale open delegation make an archived task active", () => {
    const archived = {
      ...idle,
      archivedAt: "2026-11-25T13:00:00.000Z",
    };
    expect(captainLocalTaskStatus(archived, { status: "waiting" })).not.toBe("needs-input");
    expect(captainLocalTaskStatus(archived, { status: "running" })).not.toBe("working");
  });
});

describe("captainTaskFinishedMs", () => {
  it("prefers the delegation completion and otherwise uses the child run's completion", () => {
    const completedAt = "2026-11-25T10:00:00.000Z";
    expect(
      captainTaskFinishedMs({
        thread: {
          latestRun: { completedAt: "2026-11-25T09:00:00.000Z" },
        } as never,
        subagent: { completedAt: DateTime.makeUnsafe(completedAt) },
      }),
    ).toBe(Date.parse(completedAt));
    expect(
      captainTaskFinishedMs({
        thread: {
          latestRun: { completedAt },
        } as never,
      }),
    ).toBe(Date.parse(completedAt));
    expect(captainTaskFinishedMs({ thread: { latestRun: null } as never })).toBeNull();
  });
});

describe("captainTaskIsRecent and compareCaptainTasks", () => {
  it("keeps open work whatever its age and drops old outcomes", () => {
    expect(captainTaskIsRecent("needs-input", 0, 100)).toBe(true);
    expect(captainTaskIsRecent("working", 0, 100)).toBe(true);
    expect(captainTaskIsRecent("scheduled", 0, 100)).toBe(true);
    expect(captainTaskIsRecent("failed", 0, 100)).toBe(false);
    expect(captainTaskIsRecent("failed", 200, 100)).toBe(true);
  });

  it("orders by newest activity first regardless of status", () => {
    const tasks = [
      { id: "done", status: "done", updatedAtMs: 9 },
      { id: "ready-old", status: "ready", updatedAtMs: 1 },
      { id: "working", status: "working", updatedAtMs: 2 },
      { id: "ready-new", status: "ready", updatedAtMs: 5 },
      { id: "ask", status: "needs-input", updatedAtMs: 0 },
      { id: "failed", status: "failed", updatedAtMs: 3 },
    ] as const;
    expect([...tasks].sort(compareCaptainTasks).map((task) => task.id)).toEqual([
      "done",
      "ready-new",
      "failed",
      "working",
      "ready-old",
      "ask",
    ]);
  });
});

describe("captainTaskDetail", () => {
  it("shows the first line of a markdown result as plain text", () => {
    expect(
      captainTaskDetail({
        status: "ready",
        subagent: {
          result: "\n# Fixed the **probe**\nMore",
        },
      }),
    ).toBe("Fixed the probe");
    expect(
      captainTaskDetail({
        status: "ready",
        subagent: {
          result: "---\nCommitted `47ad049` on [t3/tasks](https://example.com) for _review_.",
        },
      }),
    ).toBe("Committed 47ad049 on t3/tasks for review.");
  });

  it("does not reuse the original delegation result for a newer child outcome", () => {
    const thread = childWithRun("failed", "2026-11-25T11:00:00.000Z", "2026-11-25T12:00:00.000Z");
    const subagent = {
      ...delegation("completed", "2026-11-25T09:00:00.000Z", "2026-11-25T10:00:00.000Z"),
      result: "Original success",
      progress: "Original progress",
    };
    expect(
      captainTaskDetail({
        status: "failed",
        thread: { ...thread, branch: "child branch", runtime: null },
        subagent,
      }),
    ).toBe("child branch");
  });
});

describe("foldCaptainFinishedTasks", () => {
  const rows = [
    { id: "a", status: "done" },
    { id: "b", status: "failed" },
    { id: "c", status: "stopped" },
  ] as const;
  it("folds failures with other finished outcomes while collapsed", () => {
    expect(foldCaptainFinishedTasks(rows, false)).toEqual({
      visible: [],
      folded: 3,
    });
  });

  it("shows every row when expanded", () => {
    expect(foldCaptainFinishedTasks(rows, true)).toEqual({ visible: rows, folded: 0 });
  });
});

describe("selectTodaySolos", () => {
  const zone = DateTime.zoneMakeLocal();
  const at = (day: number, hour: number, minute = 0) =>
    DateTime.toEpochMillis(
      DateTime.makeZonedUnsafe(
        { year: 2026, month: 12, day, hour, minute },
        { timeZone: zone, adjustForTimeZone: true },
      ),
    );
  const nowMs = at(10, 18);
  const row = (key: string, status: CaptainTaskRow["status"], updatedAtMs: number) => ({
    key,
    status,
    updatedAtMs,
    thread: null,
  });

  it("lists only today's finished Solos, newest first", () => {
    const rows = [
      row("morning", "done", at(10, 9)),
      row("yesterday", "done", at(9, 23, 59)),
      row("afternoon", "failed", at(10, 15)),
      row("working", "working", at(10, 16)),
      row("waiting", "needs-input", at(10, 17)),
      row("scheduled", "scheduled", at(10, 17)),
      row("ready", "ready", at(10, 12)),
      row("midnight", "stopped", at(10, 0)),
      row("tomorrow", "done", at(11, 0)),
      row("loading", "unknown", at(10, 12)),
      row("unchecked-remote", "done", 0),
    ];
    expect(selectTodaySolos(rows, nowMs).map(({ key }) => key)).toEqual([
      "afternoon",
      "ready",
      "morning",
      "midnight",
    ]);
  });

  it("leaves delivered peer handoffs out of the Solo-only list", () => {
    const assignment = (execution: string, runId: string | null) =>
      ({
        delivery: "destination_accepted",
        execution,
        settlement: "none",
        statusAvailable: true,
        receiptKey: "peer:handoff",
        runId,
      }) as unknown as CaptainTaskRow["assignment"];
    const rows = [
      {
        ...row("delivered-handoff", "ready", at(10, 10)),
        assignment: assignment("completed", null),
      },
      {
        ...row("completed-handoff", "ready", at(10, 11)),
        assignment: assignment("completed", "run-1"),
      },
      row("finished-solo", "done", at(10, 12)),
    ];
    expect(selectTodaySolos(rows, nowMs).map(({ key }) => key)).toEqual([
      "finished-solo",
      "completed-handoff",
    ]);
  });

  it("counts only working Solos as running", () => {
    expect(summarizeDuetSolos(["working", "scheduled", "needs-input", "ready", "done"])).toEqual({
      total: 5,
      active: 3,
      working: 1,
      needsInput: 1,
    });
  });

  it("uses the actual finish time when activity was recorded later", () => {
    const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
    const startedAt = iso(at(9, 20));
    const finishedAtMs = at(10, 8);
    const rows = [
      {
        ...row("settled-today", "done", at(10, 16)),
        subagent: delegation("completed", startedAt, iso(at(9, 23))),
      },
      {
        ...row("finished-this-morning", "done", at(10, 16)),
        subagent: delegation("completed", startedAt, iso(finishedAtMs)),
      },
      row("finished-this-afternoon", "done", at(10, 14)),
    ];
    expect(
      selectTodaySolos(rows, nowMs).map(({ key, finishedAtMs }) => ({ key, finishedAtMs })),
    ).toEqual([
      { key: "finished-this-afternoon", finishedAtMs: at(10, 14) },
      { key: "finished-this-morning", finishedAtMs },
    ]);
  });

  it("keeps the ten newest", () => {
    const rows = Array.from({ length: 14 }, (_, index) =>
      row(`solo-${index}`, "done", at(10, 1, index)),
    );
    const today = selectTodaySolos(rows, nowMs);
    expect(today).toHaveLength(10);
    expect(today[0]?.key).toBe("solo-13");
    expect(today.at(-1)?.key).toBe("solo-4");
  });
});

describe("captainWorkingVisibleCount", () => {
  it("shows a single leftover row instead of a Show 1 more control", () => {
    expect(captainWorkingVisibleCount(7)).toBe(7);
    expect(captainWorkingVisibleCount(8)).toBe(6);
    expect(captainWorkingVisibleCount(3)).toBe(3);
  });

  it("caps working rows without hiding any rows that need input", () => {
    const attention = Array.from({ length: 8 }, () => "needs-input" as const);
    const work = Array.from({ length: 8 }, () => "working" as const);
    const page = (rows: Array<"needs-input" | "working">) =>
      pageCaptainWorkingTasks(rows, (status) => status);
    expect(page([...attention, ...work])).toEqual({
      visible: [...attention, ...work.slice(0, 6)],
      hiddenCount: 2,
    });
    expect(page([...attention, "needs-input", ...work.slice(1)])).toEqual({
      visible: [...attention, "needs-input", ...work.slice(1)],
      hiddenCount: 0,
    });
  });
});

describe("selectDuetSolos", () => {
  const environmentId = EnvironmentId.make("home");
  const duetCaptain: Captain = {
    id: CaptainId.make("duet-1"),
    name: "Duet",
    role: "",
    instructions: "",
    avatar: { preset: "circle", color: "blue" },
    scopedProjectIds: [],
    reportPolicy: "react",
    coordinatorOnly: false,
    kind: "duet",
    primaryThreadId: ThreadId.make("captain:duet-1:1"),
    earlierThreadIds: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    archivedAt: null,
  } as Captain;

  it("counts a Solo holding its completion on awaited background work as working", () => {
    const heldSolo: EnvironmentThreadShell = {
      environmentId,
      id: ThreadId.make("solo-held"),
      title: "Held Solo",
      branch: null,
      createdAt: "2026-12-07T10:00:00.000Z",
      updatedAt: "2026-12-07T10:05:00.000Z",
      archivedAt: null,
      deletedAt: null,
      settledAt: null,
      hasPendingUserInput: false,
      hasPendingApprovals: false,
      pendingSubagentRequest: null,
      connectionPhase: "connected",
      runtime: { status: "idle", activeRunId: null } as EnvironmentThreadShell["runtime"],
      latestRun: { status: "completed" } as EnvironmentThreadShell["latestRun"],
      pendingBackgroundTasks: [{ kind: "command", awaited: true, taskId: "release-wait" }],
      lineage: {
        rootThreadId: duetCaptain.primaryThreadId,
        parentThreadId: duetCaptain.primaryThreadId,
        relationshipToParent: "subagent",
      },
    } as unknown as EnvironmentThreadShell;
    const selection = selectDuetSolos({
      captain: duetCaptain,
      shells: [heldSolo],
      assignments: null,
      lineage: { environmentId, threadId: duetCaptain.primaryThreadId, subagents: [] },
    });
    expect(selection.rows.map(({ key, status }) => [key, status])).toEqual([
      ["solo-held", "working"],
    ]);
    expect(selection.working).toBe(1);
    expect(selection.active).toBe(1);
  });

  it("dates a completed remote Scratch by its thread, not its last status check", () => {
    const remote = EnvironmentId.make("macbook");
    const scratchThreadId = ThreadId.make("mcp:scratch:65e7f3a4");
    const assignment = {
      id: "scratch:request",
      captainId: duetCaptain.id,
      ownerEnvironmentId: environmentId,
      sourceThreadId: duetCaptain.primaryThreadId,
      receiptKey: `scratch:${scratchThreadId}`,
      destinationProjection: false,
      environmentId: remote,
      threadId: scratchThreadId,
      runId: null,
      title: "Cut the Studio over",
      delivery: "destination_accepted",
      execution: "completed",
      settlement: "none",
      statusAvailable: true,
      pendingRequest: null,
      // The source server reports when the remote machine last answered a status check.
      updatedAt: "2026-12-10T04:01:05.122Z",
    } satisfies CaptainAssignmentSummary;
    const assignments = indexCaptainAssignments([
      { environmentId, page: { assignments: [assignment], nextCursor: null }, connected: true },
    ]);
    const lineage = { environmentId, threadId: duetCaptain.primaryThreadId, subagents: [] };
    const scratch = {
      environmentId: remote,
      id: scratchThreadId,
      title: "Cut the Studio over to Fables server mode",
      branch: null,
      createdAt: "2026-12-02T05:07:38.000Z",
      updatedAt: "2026-12-09T20:00:00.000Z",
      archivedAt: null,
      deletedAt: null,
      settledAt: "2026-12-02T07:00:00.000Z",
      hasPendingUserInput: false,
      hasPendingApprovals: false,
      pendingSubagentRequest: null,
      connectionPhase: "connected",
      runtime: { status: "idle", activeRunId: null },
      latestRun: {
        status: "completed",
        requestedAt: "2026-12-02T05:07:38.000Z",
        startedAt: "2026-12-02T05:07:39.000Z",
        completedAt: "2026-12-02T06:30:00.000Z",
      },
      pendingBackgroundTasks: [],
      lineage: { rootThreadId: scratchThreadId, parentThreadId: null, relationshipToParent: null },
    } as unknown as EnvironmentThreadShell;

    const known = selectDuetSolos({
      captain: duetCaptain,
      shells: [scratch],
      assignments,
      lineage,
    });
    expect(known.rows).toHaveLength(1);
    expect(known.rows[0]?.status).toBe("ready");
    // A finished run with no recorded result is not a result waiting for review.
    expect(known.rows[0]?.resultReady).toBeUndefined();
    expect(known.rows[0]?.thread?.id).toBe(scratchThreadId);
    expect(known.rows[0]?.updatedAtMs).toBe(Date.parse("2026-12-02T06:30:00.000Z"));
    expect(known.active).toBe(0);

    const unseen = selectDuetSolos({ captain: duetCaptain, shells: [], assignments, lineage });
    expect(unseen.rows[0]?.thread).toBeNull();
    expect(unseen.rows[0]?.updatedAtMs).toBe(0);
  });

  describe("remote Solos the viewer has no shell for", () => {
    const forge = EnvironmentId.make("forge");
    const remoteSolo = (id: string, status: OrchestrationV2Subagent["status"]) =>
      ({
        id,
        threadId: duetCaptain.primaryThreadId,
        origin: "app_owned",
        childThreadId: null,
        remoteChild: {
          environmentId: forge,
          threadId: ThreadId.make(`forge-${id}`),
          label: "Forge",
        },
        status,
        title: id,
        startedAt: status === "pending" ? null : DateTime.makeUnsafe("2026-12-10T10:00:00.000Z"),
        completedAt:
          status === "completed" || status === "failed"
            ? DateTime.makeUnsafe("2026-12-10T10:30:00.000Z")
            : null,
        updatedAt: DateTime.makeUnsafe("2026-12-10T10:30:00.000Z"),
      }) as unknown as OrchestrationV2Subagent;
    const lineageOf = (subagents: ReadonlyArray<OrchestrationV2Subagent>) => ({
      environmentId,
      threadId: duetCaptain.primaryThreadId,
      subagents,
    });

    it("keeps the host's status, with pending work queued and outcomes kept", () => {
      const selection = selectDuetSolos({
        captain: duetCaptain,
        // This client has no connection to Forge, so no shell for any of them.
        shells: [],
        assignments: null,
        lineage: lineageOf([
          remoteSolo("queued", "pending"),
          remoteSolo("running", "running"),
          remoteSolo("waiting", "waiting"),
          remoteSolo("finished", "completed"),
          remoteSolo("broken", "failed"),
          remoteSolo("halted", "cancelled"),
        ]),
      });
      const statusOf = new Map(selection.rows.map((row) => [row.title, row.status]));
      expect(Object.fromEntries(statusOf)).toEqual({
        queued: "scheduled",
        running: "working",
        waiting: "needs-input",
        finished: "ready",
        broken: "failed",
        halted: "stopped",
      });
      expect(selection.visible.map(({ title }) => title)).toEqual(["waiting", "running", "queued"]);
      expect(selection.working).toBe(1);
      expect(selection.active).toBe(3);
    });

    it("marks a result ready only when its assignment recorded one nobody reviewed", () => {
      const assignment = (
        id: string,
        settlement: CaptainAssignmentSummary["settlement"],
      ): CaptainAssignmentSummary => ({
        id: `task:${id}`,
        captainId: duetCaptain.id,
        ownerEnvironmentId: environmentId,
        sourceThreadId: duetCaptain.primaryThreadId,
        receiptKey: null,
        destinationProjection: false,
        environmentId: forge,
        threadId: ThreadId.make(`forge-${id}`),
        runId: null,
        title: id,
        delivery: "destination_accepted",
        execution: "completed",
        settlement,
        statusAvailable: true,
        pendingRequest: null,
        updatedAt: "2026-12-10T10:30:00.000Z",
      });
      const assignments = indexCaptainAssignments([
        {
          environmentId,
          page: {
            assignments: [
              assignment("unreviewed", "result_produced"),
              assignment("reviewed", "reviewed"),
              assignment("plain", "none"),
            ],
            nextCursor: null,
          },
          connected: true,
        },
      ]);
      const selection = selectDuetSolos({
        captain: duetCaptain,
        shells: [],
        assignments,
        lineage: lineageOf([
          remoteSolo("unreviewed", "completed"),
          remoteSolo("reviewed", "completed"),
          remoteSolo("plain", "completed"),
        ]),
      });
      expect(
        Object.fromEntries(
          selection.rows.map((row) => [row.title, [row.status, row.resultReady ?? false]]),
        ),
      ).toEqual({
        unreviewed: ["ready", true],
        reviewed: ["ready", false],
        plain: ["ready", false],
      });
    });
  });

  it("lists an earlier conversation's Solo that still needs the user", () => {
    const earlierThreadId = ThreadId.make("captain:duet-1:0");
    const captain = { ...duetCaptain, earlierThreadIds: [earlierThreadId] };
    const solo = (id: string, parentThreadId: ThreadId, hasPendingUserInput: boolean) =>
      ({
        environmentId,
        id: ThreadId.make(id),
        title: id,
        branch: null,
        createdAt: "2026-12-07T10:00:00.000Z",
        updatedAt: "2026-12-07T10:05:00.000Z",
        archivedAt: null,
        deletedAt: null,
        settledAt: null,
        hasPendingUserInput,
        hasPendingApprovals: false,
        pendingSubagentRequest: null,
        connectionPhase: "connected",
        runtime: { status: "idle", activeRunId: null },
        latestRun: { status: "running" },
        pendingBackgroundTasks: [],
        lineage: {
          rootThreadId: parentThreadId,
          parentThreadId,
          relationshipToParent: "subagent",
        },
      }) as unknown as EnvironmentThreadShell;
    const shells = [
      solo("current-waiting", captain.primaryThreadId, true),
      solo("earlier-waiting", earlierThreadId, true),
      solo("earlier-working", earlierThreadId, false),
    ];
    const current = selectDuetSolos({
      captain,
      shells,
      assignments: null,
      lineage: { environmentId, threadId: captain.primaryThreadId, subagents: [] },
    });
    expect(current.rows.map(({ key }) => key)).toEqual(["current-waiting"]);
    expect(
      selectEarlierWaitingSolos({ captain, environmentId, shells, exclude: current.rows }).map(
        ({ key }) => key,
      ),
    ).toEqual(["earlier-waiting"]);
  });
});

describe("Duet expansion preferences", () => {
  it("keeps the newest distinct keys within a fixed limit", () => {
    const keys = Array.from({ length: 300 }, (_, i) => `env:duet-${i}`);
    const normalized = normalizeExpandedDuetKeys([false, ...keys, keys.at(-1), ""]);
    expect(normalizeExpandedDuetKeys("true")).toEqual([]);
    expect(normalized).toEqual(keys.slice(-100));
    expect(toggleExpandedDuetKey(normalized, "env:new")).toEqual([...keys.slice(-99), "env:new"]);
    expect(toggleExpandedDuetKey(normalized, keys[299]!)).toEqual(keys.slice(-100, -1));
    expect(duetFinishedExpansionKey("a:b", "c")).not.toBe(duetFinishedExpansionKey("a", "b:c"));
  });
});

describe("withCaptainTaskAssignments direct peer handoffs", () => {
  const home = EnvironmentId.make("peer-home");
  const remote = EnvironmentId.make("peer-remote");
  const duet = CaptainId.make("peer-duet");
  const sourceThread = ThreadId.make("captain:peer-duet:1");
  const recipientThread = ThreadId.make("captain:release:1");
  const queuedAt = "2026-12-08T08:00:00.000Z";
  const deliveredAt = "2026-12-08T09:00:00.000Z";

  const peerCard = (input: {
    readonly id: string;
    readonly title: string;
    readonly delivery: CaptainAssignmentSummary["delivery"];
    readonly execution: CaptainAssignmentSummary["execution"];
    readonly runId: CaptainAssignmentSummary["runId"];
    readonly updatedAt: string;
    readonly destinationProjection?: boolean;
  }): CaptainAssignmentSummary => ({
    id: input.id,
    captainId: duet,
    ownerEnvironmentId: home,
    sourceThreadId: sourceThread,
    receiptKey: `peer:${input.id.replace(/^(?:peer|incoming-peer):/, "")}`,
    destinationProjection: input.destinationProjection ?? false,
    environmentId: remote,
    threadId: recipientThread,
    runId: input.runId,
    title: input.title,
    delivery: input.delivery,
    execution: input.execution,
    settlement: "none",
    statusAvailable: true,
    pendingRequest: null,
    updatedAt: input.updatedAt,
  });

  const queuedHandoff = peerCard({
    id: "peer:queued-handoff",
    title: "To Release · Review the rollout",
    delivery: "source_queued",
    execution: "queued",
    runId: null,
    updatedAt: queuedAt,
  });
  const deliveredHandoff = peerCard({
    id: "peer:delivered-handoff",
    title: "To Release · Ship the fixes",
    delivery: "destination_accepted",
    execution: "completed",
    runId: null,
    updatedAt: deliveredAt,
  });

  const recipientShell = (extra: Record<string, unknown> = {}) =>
    ({
      environmentId: remote,
      id: recipientThread,
      title: "Release latest unrelated work",
      branch: "release/unrelated",
      createdAt: "2026-12-01T08:00:00.000Z",
      updatedAt: "2026-12-11T08:00:00.000Z",
      archivedAt: null,
      deletedAt: null,
      settledAt: "2026-12-11T07:00:00.000Z",
      hasPendingUserInput: false,
      hasPendingApprovals: false,
      pendingSubagentRequest: null,
      connectionPhase: "connected",
      delegatedFrom: null,
      runtime: { status: "idle", activeRunId: null },
      latestRun: {
        status: "completed",
        requestedAt: "2026-12-11T06:00:00.000Z",
        startedAt: "2026-12-11T06:00:00.000Z",
        completedAt: "2026-12-11T07:00:00.000Z",
      },
      pendingBackgroundTasks: [],
      lineage: {
        rootThreadId: recipientThread,
        parentThreadId: null,
        relationshipToParent: null,
      },
      ...extra,
    }) as unknown as EnvironmentThreadShell;

  const cardsOf = (
    pages: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly assignments: ReadonlyArray<CaptainAssignmentSummary>;
    }>,
  ) =>
    captainAssignmentsOf(
      indexCaptainAssignments(
        pages.map(({ environmentId, assignments }) => ({
          environmentId,
          page: { assignments: [...assignments], nextCursor: null },
          connected: true,
        })),
      ),
      home,
      duet,
    ) ?? [];

  const byReceipt = (rows: ReadonlyArray<CaptainTaskRow>) =>
    new Map(
      rows.flatMap((row) =>
        row.assignment?.receiptKey === undefined || row.assignment.receiptKey === null
          ? []
          : [[row.assignment.receiptKey, row] as const],
      ),
    );

  it("keeps a distinct row per peer receipt to the same thread, without a recipient shell", () => {
    const rows = withCaptainTaskAssignments(
      [],
      cardsOf([{ environmentId: home, assignments: [queuedHandoff, deliveredHandoff] }]),
      undefined,
      new Map(),
      false,
    );
    expect(rows).toHaveLength(2);
    const byId = byReceipt(rows);
    expect(byId.get("peer:queued-handoff")).toMatchObject({
      title: "To Release · Review the rollout",
      thread: null,
      detail: null,
      target: { environmentId: remote, threadId: recipientThread },
      status: "scheduled",
      updatedAtMs: Date.parse(queuedAt),
    });
    // Delivered is the sender's receipt state, not a finished recipient run.
    expect(byId.get("peer:delivered-handoff")).toMatchObject({
      title: "To Release · Ship the fixes",
      thread: null,
      detail: null,
      target: { environmentId: remote, threadId: recipientThread },
      status: "ready",
      updatedAtMs: Date.parse(deliveredAt),
    });
  });

  it("does not substitute the recipient shell's title, state or time for a handoff", () => {
    const shell = recipientShell();
    const rows = withCaptainTaskAssignments(
      [],
      cardsOf([{ environmentId: home, assignments: [queuedHandoff, deliveredHandoff] }]),
      undefined,
      new Map([[`${remote}\0${recipientThread}`, shell]]),
      false,
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.thread).toBeNull();
      expect(row.title).not.toBe(shell.title);
      expect(row.updatedAtMs).not.toBe(Date.parse("2026-12-11T07:00:00.000Z"));
      expect(row.updatedAtMs).not.toBe(Date.parse(shell.updatedAt));
    }
    expect(byReceipt(rows).get("peer:queued-handoff")?.status).toBe("scheduled");
    expect(byReceipt(rows).get("peer:delivered-handoff")?.status).toBe("ready");
  });

  it("keeps one row for a paired sender and recipient receipt", () => {
    const destination = peerCard({
      id: "incoming-peer:delivered-handoff",
      title: "Release",
      delivery: "destination_accepted",
      execution: "running",
      runId: RunId.make("release-run"),
      updatedAt: "2026-12-08T10:00:00.000Z",
      destinationProjection: true,
    });
    const rows = withCaptainTaskAssignments(
      [],
      cardsOf([
        { environmentId: home, assignments: [queuedHandoff, deliveredHandoff] },
        { environmentId: remote, assignments: [destination] },
      ]),
      undefined,
      new Map(),
      false,
    );
    expect(rows).toHaveLength(2);
    const delivered = rows.find((row) => row.assignment?.receiptKey === "peer:delivered-handoff");
    // The index merge takes execution from the destination receipt and keeps the sender
    // card's updatedAt while neither side has a settlement.
    expect(delivered).toMatchObject({
      title: "To Release · Ship the fixes",
      status: "working",
      updatedAtMs: Date.parse(deliveredAt),
    });
  });

  it("still hides peer rows for a deleted recipient and archived ones outside history", () => {
    const cards = cardsOf([
      { environmentId: home, assignments: [queuedHandoff, deliveredHandoff] },
    ]);
    const key = `${remote}\0${recipientThread}`;
    expect(
      withCaptainTaskAssignments(
        [],
        cards,
        undefined,
        new Map([[key, recipientShell({ deletedAt: "2026-12-11T08:00:00.000Z" })]]),
        true,
      ),
    ).toEqual([]);
    const archived = new Map([[key, recipientShell({ archivedAt: "2026-12-11T08:00:00.000Z" })]]);
    expect(withCaptainTaskAssignments([], cards, undefined, archived, false)).toEqual([]);
    expect(withCaptainTaskAssignments([], cards, undefined, archived, true)).toHaveLength(2);
  });

  it("still collapses non-peer assignments by destination thread", () => {
    const route = (suffix: string, updatedAt: string): CaptainAssignmentSummary => ({
      ...queuedHandoff,
      id: `route:${suffix}`,
      receiptKey: `route:${suffix}`,
      title: `Route ${suffix}`,
      delivery: "destination_accepted",
      execution: "completed",
      updatedAt,
    });
    const rows = withCaptainTaskAssignments(
      [],
      cardsOf([
        {
          environmentId: home,
          assignments: [route("older", queuedAt), route("newer", deliveredAt)],
        },
      ]),
      undefined,
      new Map(),
      false,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.assignment?.receiptKey).toBe("route:newer");
  });
});
