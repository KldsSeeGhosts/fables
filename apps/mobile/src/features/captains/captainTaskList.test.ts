import { indexCaptainAssignments } from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  CaptainId,
  EnvironmentId,
  ThreadId,
  type Captain,
  type CaptainAssignmentSummary,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  captainTaskGroups,
  foldCaptainFinishedTasks,
  selectDuetSolos,
} from "@t3tools/client-runtime/state/captain-tasks";
import {
  assignmentThreadTarget,
  captainTaskLatestFinishMs,
  captainTaskSections,
  captainTasksEmptyState,
} from "./captainTaskList";

const environmentId = EnvironmentId.make("home");
const nowMs = Date.parse("2026-11-25T12:00:00.000Z");

const captain = (id: string, archivedAt: string | null = null): Captain => ({
  id: CaptainId.make(id),
  name: id,
  role: "",
  instructions: "",
  avatar: { preset: "circle", color: "blue" },
  scopedProjectIds: [],
  reportPolicy: "react",
  coordinatorOnly: false,
  kind: "duet",
  primaryThreadId: ThreadId.make(`captain:${id}:1`),
  earlierThreadIds: [ThreadId.make(`captain:${id}:0`)],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  archivedAt,
});

const task = (
  id: string,
  parent: ThreadId,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell =>
  ({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    branch: null,
    archivedAt: null,
    deletedAt: null,
    settledAt: null,
    createdAt: "2026-11-25T11:00:00.000Z",
    updatedAt: "2026-11-25T11:00:00.000Z",
    hasPendingUserInput: false,
    hasPendingApprovals: false,
    pendingSubagentRequest: null,
    runtime: null,
    latestRun: null,
    lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent: "subagent" },
    ...overrides,
  }) as EnvironmentThreadShell;

describe("captainTaskGroups", () => {
  const maria = captain("maria");
  const ada = captain("ada");
  const shells = [
    task("old-done", maria.primaryThreadId, {
      settledAt: "2026-11-20T09:00:00.000Z",
      updatedAt: "2026-11-20T09:00:00.000Z",
    }),
    task("question", maria.earlierThreadIds[0]!, {
      hasPendingUserInput: true,
      updatedAt: "2026-11-01T09:00:00.000Z",
    }),
    task("fresh-done", maria.primaryThreadId, { settledAt: "2026-11-25T10:00:00.000Z" }),
    task("not-a-captain", ThreadId.make("thread-elsewhere")),
  ];

  it("keeps open work and the last day's outcomes for today, newest first", () => {
    const groups = captainTaskGroups({
      environments: [{ environmentId, captains: [maria, ada] }],
      shells,
      range: "today",
      nowMs,
    });
    expect(groups.map(({ captain }) => captain.id)).toEqual(["maria"]);
    expect(groups[0]!.rows.map(({ key }) => key)).toEqual(["fresh-done", "question"]);
    expect(groups[0]!.rows[1]!.status).toBe("needs-input");
  });

  it("lists every delegated task for all", () => {
    const groups = captainTaskGroups({
      environments: [{ environmentId, captains: [maria] }],
      shells,
      range: "all",
      nowMs,
    });
    expect(groups[0]!.rows.map(({ key }) => key)).toEqual(["fresh-done", "old-done", "question"]);
  });

  it("keeps old failures for the Duet sheet and reports actual finish time", () => {
    const completedAt = "2026-11-20T09:00:00.000Z";
    const failed = task("old-failure", maria.primaryThreadId, {
      latestRun: { status: "failed", completedAt } as EnvironmentThreadShell["latestRun"],
      updatedAt: "2026-11-20T10:00:00.000Z",
    });
    const [group] = captainTaskGroups({
      environments: [{ environmentId, captains: [maria] }],
      shells: [...shells, failed],
      range: "today",
      nowMs,
      includeFailures: true,
    });
    expect(group!.rows.map(({ key }) => key)).toEqual(["fresh-done", "old-failure", "question"]);
    expect(captainTaskLatestFinishMs(group!.rows)).toBe(Date.parse(completedAt));
  });

  it("narrows to one Captain and skips archived Captains", () => {
    const archived = captain("gone", "2026-11-24T00:00:00.000Z");
    const groups = captainTaskGroups({
      environments: [{ environmentId, captains: [maria, archived] }],
      shells: [...shells, task("orphan", archived.primaryThreadId)],
      range: "all",
      nowMs,
      captainId: "gone",
    });
    expect(groups).toEqual([]);
  });
});

describe("captainTaskGroups with assignments", () => {
  const maria = captain("maria");
  const local = task("fix-checkout", maria.primaryThreadId, {
    settledAt: "2026-11-25T10:00:00.000Z",
  });
  const summary = {
    id: "task:fix-checkout",
    captainId: maria.id,
    ownerEnvironmentId: environmentId,
    sourceThreadId: maria.primaryThreadId,
    receiptKey: null,
    destinationProjection: false,
    environmentId,
    threadId: local.id,
    runId: null,
    title: "fix-checkout",
    delivery: "destination_accepted",
    execution: "completed",
    settlement: "result_produced",
    statusAvailable: true,
    pendingRequest: null,
    updatedAt: "2026-11-25T11:30:00.000Z",
  } satisfies CaptainAssignmentSummary;
  const remote = {
    ...summary,
    id: "route:deploy",
    receiptKey: "route:deploy",
    environmentId: EnvironmentId.make("remote"),
    threadId: local.id,
    title: "Deploy docs",
    execution: "running",
    settlement: "none",
    statusAvailable: false,
  } satisfies CaptainAssignmentSummary;
  const assignments = indexCaptainAssignments([
    { environmentId, page: { assignments: [summary, remote], nextCursor: null }, connected: true },
  ]);

  it("counts linked Solos missing from the parent projection alongside pending assignments", () => {
    const linked = task("linked", maria.primaryThreadId, {
      environmentId: remote.environmentId,
      connectionPhase: "connected",
      lineage: {
        rootThreadId: ThreadId.make("linked"),
        parentThreadId: null,
        relationshipToParent: null,
      },
      delegatedFrom: { environmentId, threadId: maria.primaryThreadId, title: maria.name },
      hasPendingUserInput: true,
    });
    const own = task("local", maria.primaryThreadId, { hasPendingUserInput: true });
    const pending = {
      ...summary,
      threadId: null,
      title: "Waiting to launch",
      delivery: "source_queued",
      execution: "queued",
      settlement: "none",
    } satisfies CaptainAssignmentSummary;
    const settledAt = "2026-11-25T10:00:00.000Z";
    const settled = task("settled", maria.primaryThreadId, { settledAt });
    const archived = task("archived", maria.primaryThreadId, {
      archivedAt: settledAt,
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const earlier = task("earlier", maria.earlierThreadIds[0]!, { hasPendingUserInput: true });
    const nested = task("nested", own.id, { hasPendingUserInput: true });
    const selection = selectDuetSolos({
      captain: maria,
      shells: [own, linked, settled, archived, earlier, nested],
      lineage: { environmentId, threadId: maria.primaryThreadId, subagents: [] },
      assignments: indexCaptainAssignments([
        {
          environmentId,
          page: {
            assignments: [
              pending,
              { ...remote, threadId: linked.id, title: linked.title, statusAvailable: true },
              {
                ...summary,
                id: "old-pending",
                sourceThreadId: maria.earlierThreadIds[0]!,
                threadId: null,
              },
            ],
            nextCursor: null,
          },
          connected: true,
        },
      ]),
    });

    expect(selection.rows.map(({ title, status }) => [title, status])).toEqual(
      expect.arrayContaining([
        [own.title, "needs-input"],
        [linked.title, "needs-input"],
        [pending.title, "scheduled"],
        [settled.title, "done"],
        [archived.title, "stopped"],
      ]),
    );
    expect(selection).toMatchObject({ active: 3, total: 5, working: 0, needsInput: 2 });
  });

  it("uses the Duet's finished delegation when its assignment still says queued", () => {
    const child = task("Build A", maria.primaryThreadId);
    const lineage = {
      environmentId,
      threadId: maria.primaryThreadId,
      subagents: [
        {
          threadId: maria.primaryThreadId,
          childThreadId: child.id,
          origin: "app_owned",
          status: "completed",
          completedAt: DateTime.makeUnsafe("2026-11-20T09:00:00.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-11-20T09:00:00.000Z"),
        } as OrchestrationV2Subagent,
      ],
    };
    const queued = {
      ...summary,
      threadId: child.id,
      delivery: "source_queued",
      execution: "queued",
      settlement: "none",
    } as const;
    const input = {
      captain: maria,
      shells: [
        child,
        task("Working", maria.primaryThreadId, {
          runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
        }),
        task("Question", maria.primaryThreadId, { hasPendingUserInput: true }),
      ],
      lineage,
      assignments: indexCaptainAssignments([
        { environmentId, page: { assignments: [queued], nextCursor: null }, connected: true },
      ]),
    };
    const { rows, visible } = selectDuetSolos(input);
    expect(rows.find(({ key }) => key === child.id)?.status).toBe("ready");
    expect(visible.map(({ title, status }) => [title, status])).toEqual([
      ["Question", "needs-input"],
      ["Working", "working"],
    ]);
    const [history] = captainTaskGroups({
      ...input,
      environments: [{ environmentId, captains: [maria] }],
      range: "all",
      nowMs,
    });
    expect(history?.rows.find(({ key }) => key === child.id)?.status).toBe("ready");
  });

  it("folds old local and remote failures into history while keeping live requests and work", () => {
    const old = "2026-11-20T09:00:00.000Z";
    const localFailure = {
      updatedAt: old,
      latestRun: { status: "failed", completedAt: old } as EnvironmentThreadShell["latestRun"],
    };
    const settledRemote = {
      ...remote,
      title: "Remote integration failed",
      execution: "completed",
      settlement: "integration_failed",
      statusAvailable: true,
      updatedAt: old,
    } satisfies CaptainAssignmentSummary;
    const unlinkedRemote = {
      ...remote,
      id: "route:unlinked",
      receiptKey: "route:unlinked",
      title: "Remote launch failed",
      threadId: null,
      delivery: "rejected",
      execution: "failed",
      updatedAt: old,
    } satisfies CaptainAssignmentSummary;
    const input = {
      captain: maria,
      shells: [
        task("Local execution failed", maria.primaryThreadId, {
          ...localFailure,
          settledAt: "2026-11-21T09:00:00.000Z",
        }),
        task("Approve retry", maria.primaryThreadId, {
          ...localFailure,
          hasPendingApprovals: true,
        }),
        task("Working", maria.primaryThreadId, {
          updatedAt: old,
          runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
        }),
      ],
      lineage: { environmentId, threadId: maria.primaryThreadId, subagents: [] },
      assignments: indexCaptainAssignments([
        {
          environmentId,
          page: { assignments: [settledRemote, unlinkedRemote], nextCursor: null },
          connected: true,
        },
      ]),
    };
    const solos = selectDuetSolos(input);
    expect(solos.visible.map(({ title, status }) => [title, status])).toEqual([
      ["Approve retry", "needs-input"],
      ["Working", "working"],
    ]);
    expect(solos).toMatchObject({ total: 5, active: 2, working: 1, needsInput: 1 });

    const finished = captainTaskSections(solos.rows).find(({ kind }) => kind === "finished")!.rows;
    expect(foldCaptainFinishedTasks(finished, false)).toEqual({
      visible: [],
      folded: 3,
    });
    expect(foldCaptainFinishedTasks(finished, true).visible).toEqual(finished);
    const [history] = captainTaskGroups({
      ...input,
      environments: [{ environmentId, captains: [maria] }],
      range: "all",
      nowMs,
    });
    expect(history?.rows).toHaveLength(solos.total);
    expect(
      history?.rows.filter(({ status }) => status === "failed").map(({ title }) => title),
    ).toEqual(["Local execution failed", "Remote integration failed", "Remote launch failed"]);
  });

  it("resolves a settled linked Solo even after its delegation leaves the Duet projection", () => {
    const worker = EnvironmentId.make("worker");
    const settled = task("settled-solo", maria.primaryThreadId, {
      environmentId: worker,
      connectionPhase: "connected",
      lineage: {
        rootThreadId: ThreadId.make("settled-solo"),
        parentThreadId: null,
        relationshipToParent: null,
      },
      delegatedFrom: {
        environmentId,
        threadId: maria.primaryThreadId,
        title: maria.name,
      },
      settledAt: "2026-11-25T10:00:00.000Z",
    });
    const stale = {
      ...remote,
      environmentId: worker,
      threadId: settled.id,
      title: settled.title,
      execution: "queued",
      statusAvailable: true,
    } satisfies CaptainAssignmentSummary;
    const profile = (connected: boolean) =>
      selectDuetSolos({
        captain: maria,
        shells: [connected ? settled : { ...settled, connectionPhase: "offline" }],
        lineage: { environmentId, threadId: maria.primaryThreadId, subagents: [] },
        assignments: indexCaptainAssignments([
          {
            environmentId,
            page: {
              assignments: [connected ? stale : { ...stale, statusAvailable: false }],
              nextCursor: null,
            },
            connected: true,
          },
        ]),
      });

    expect(profile(true).rows.map(({ title, status }) => [title, status])).toEqual([
      [settled.title, "done"],
    ]);
    const unsettled = selectDuetSolos({
      captain: maria,
      shells: [{ ...settled, settledAt: null }],
      lineage: { environmentId, threadId: maria.primaryThreadId, subagents: [] },
      assignments: indexCaptainAssignments([
        { environmentId, page: { assignments: [stale], nextCursor: null }, connected: true },
      ]),
    });
    expect(unsettled.rows.map(({ status }) => status)).not.toContain("unknown");
    expect(unsettled.visible).toEqual([]);
    const offline = profile(false);
    expect(offline.rows.map(({ status }) => status)).toEqual(["unknown"]);
    expect(offline.visible).toEqual([]);
  });

  it("overlays a recorded result and adds offline remote work as unknown, not done", () => {
    const groups = captainTaskGroups({
      environments: [{ environmentId, captains: [maria] }],
      shells: [local],
      range: "all",
      nowMs,
      assignments,
    });
    expect(groups[0]!.rows.map(({ title, status }) => [title, status])).toEqual([
      ["Deploy docs", "unknown"],
      ["fix-checkout", "ready"],
    ]);
    expect(groups[0]!.rows[0]!.target).toEqual({
      environmentId: remote.environmentId,
      threadId: remote.threadId,
    });
  });

  it("keeps a result with requested changes under Running, not Finished", () => {
    const groups = captainTaskGroups({
      environments: [{ environmentId, captains: [maria] }],
      shells: [local],
      range: "all",
      nowMs,
      assignments: indexCaptainAssignments([
        {
          environmentId,
          page: {
            assignments: [{ ...summary, changesRequested: true }],
            nextCursor: null,
          },
          connected: true,
        },
      ]),
    });
    expect(captainTaskSections(groups[0]!.rows).map(({ kind }) => kind)).toEqual(["running"]);
  });

  it("keeps the shell view when no server tracks assignments", () => {
    const groups = captainTaskGroups({
      environments: [{ environmentId, captains: [maria] }],
      shells: [local],
      range: "all",
      nowMs,
      assignments: null,
    });
    expect(groups[0]!.rows.map(({ status, assignment }) => [status, assignment])).toEqual([
      ["done", undefined],
    ]);
  });
});

describe("captainTaskSections", () => {
  const row = (
    id: string,
    status: "needs-input" | "working" | "ready" | "failed" | "done" | "unknown",
    at: number,
  ) => ({
    key: id,
    title: id,
    thread: task(id, ThreadId.make("captain:maria:1")),
    target: null,
    status,
    detail: null,
    updatedAtMs: at,
  });

  it("lists Running before Finished, with what needs input first", () => {
    const sections = captainTaskSections([
      row("built", "ready", 50),
      row("building", "working", 40),
      row("push", "needs-input", 10),
      row("smoke", "failed", 60),
      row("preview", "working", 30),
    ]);
    expect(sections.map(({ kind, rows }) => [kind, rows.map(({ key }) => key)])).toEqual([
      ["running", ["push", "building", "preview"]],
      ["finished", ["smoke", "built"]],
    ]);
  });

  it("keeps offline work under Running, never Finished", () => {
    const sections = captainTaskSections([
      row("deploy", "unknown", 50),
      row("built", "done", 40),
      row("building", "working", 30),
    ]);
    expect(sections.map(({ kind, rows }) => [kind, rows.map(({ key }) => key)])).toEqual([
      ["running", ["building", "deploy"]],
      ["finished", ["built"]],
    ]);
  });

  it("leaves out an empty section", () => {
    expect(captainTaskSections([row("built", "done", 1)]).map(({ kind }) => kind)).toEqual([
      "finished",
    ]);
  });
});

describe("captainTasksEmptyState", () => {
  const ready = [{ status: "ready" }];
  const state = (overrides: Partial<Parameters<typeof captainTasksEmptyState>[0]> = {}) =>
    captainTasksEmptyState({
      loading: false,
      environments: ready,
      range: "today",
      scratchRows: 0,
      ...overrides,
    });

  it("says nothing was delegated only when no Scratch rows fill the sheet", () => {
    expect(state()).toBe("today");
    expect(state({ range: "all" })).toBe("all");
    expect(state({ scratchRows: 1 })).toBeNull();
    expect(state({ range: "all", scratchRows: 2 })).toBeNull();
  });

  it("keeps loading and failure distinct from empty", () => {
    expect(state({ loading: true, scratchRows: 1 })).toBe("loading");
    expect(state({ environments: [{ status: "failed" }] })).toBeNull();
    expect(state({ environments: [] })).toBe("today");
  });
});

describe("assignmentThreadTarget", () => {
  const host = EnvironmentId.make("host");
  const worker = EnvironmentId.make("worker");
  const thread = { environmentId: worker, threadId: ThreadId.make("solo") };

  it("reads a peer-linked worker's Solo through the Duet host when the phone pairs only there", () => {
    expect(
      assignmentThreadTarget(
        host,
        thread,
        "Worker",
        () => undefined,
        (id) => id === worker,
      ),
    ).toEqual({ ...thread, linked: { viaEnvironmentId: host, label: "Worker" } });
  });

  it("opens the thread directly on the host or a connected worker", () => {
    const local = { environmentId: host, threadId: ThreadId.make("local") };
    expect(
      assignmentThreadTarget(
        host,
        local,
        "Host",
        () => undefined,
        () => false,
      ),
    ).toEqual(local);
    expect(
      assignmentThreadTarget(
        host,
        thread,
        "Worker",
        () => ({ connected: true }),
        () => true,
      ),
    ).toEqual(thread);
    expect(
      assignmentThreadTarget(
        host,
        null,
        "",
        () => undefined,
        () => false,
      ),
    ).toBeNull();
  });
});
