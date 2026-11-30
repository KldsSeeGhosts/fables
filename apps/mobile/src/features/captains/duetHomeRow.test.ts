import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  duetCreatureState,
  duetRowProjects,
  duetRowScope,
  duetRowTrail,
  projectBadge,
} from "./duetHomeRow";

const thread = (overrides: Record<string, unknown> = {}) => ({
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  updatedAt: "2026-11-25T11:58:00.000Z",
  latestRun: null,
  runtime: null,
  lastVisitedAt: "2026-11-25T11:00:00.000Z",
  ...overrides,
});
const run = (
  status: "running" | "completed" | "failed" | "cancelled",
  completedAt: string | null,
) => ({
  runId: "run:duet" as never,
  status,
  requestedAt: null,
  startedAt: null,
  completedAt,
  assistantMessageId: null,
});
const replied = run("completed", "2026-11-25T11:58:00.000Z");
const captain = { updatedAt: "2026-11-20T00:00:00.000Z", archivedAt: null };

describe("duetRowTrail", () => {
  const quiet = { attention: 0, working: false };
  it.each([
    {
      name: "shows the time of the conversation's last activity when quiet",
      activity: { primary: thread(), children: [], ...quiet },
      trail: { kind: "quiet", at: "2026-11-25T11:58:00.000Z" },
    },
    {
      name: "falls back to the Duet's own time without a conversation shell",
      activity: { primary: undefined, children: [], ...quiet },
      trail: { kind: "quiet", at: "2026-11-20T00:00:00.000Z" },
    },
    {
      name: "shows Working while the reply streams",
      activity: {
        primary: thread({ latestRun: run("running", null) }),
        children: [],
        attention: 0,
        working: true,
      },
      trail: { kind: "working" },
    },
    {
      name: "shows Done for a reply that finished after the last visit",
      activity: { primary: thread({ latestRun: replied }), children: [], ...quiet },
      trail: { kind: "done" },
    },
    {
      name: "returns to the time once the user has opened the reply",
      activity: {
        primary: thread({ latestRun: replied, lastVisitedAt: "2026-11-25T12:00:00.000Z" }),
        children: [],
        ...quiet,
      },
      trail: { kind: "quiet", at: "2026-11-25T11:58:00.000Z" },
    },
    {
      name: "shows Failed for a run that failed after the last visit",
      activity: {
        primary: thread({ latestRun: run("failed", "2026-11-25T11:58:00.000Z") }),
        children: [],
        ...quiet,
      },
      trail: { kind: "failed" },
    },
    {
      name: "keeps Working ahead of an unseen reply",
      activity: {
        primary: thread({ latestRun: replied }),
        children: [],
        attention: 0,
        working: true,
      },
      trail: { kind: "working" },
    },
    {
      name: "keeps an approval ahead of an unseen reply",
      activity: {
        primary: thread({ latestRun: replied, hasPendingApprovals: true }),
        children: [],
        attention: 1,
        working: false,
      },
      trail: { kind: "approval" },
    },
    {
      name: "says a Solo's question waits, ahead of Working",
      activity: {
        primary: thread(),
        children: [thread({ hasPendingUserInput: true })],
        attention: 1,
        working: true,
      },
      trail: { kind: "input" },
    },
    {
      name: "leads with an approval when several requests wait",
      activity: {
        primary: thread({ hasPendingUserInput: true }),
        children: [thread({ pendingSubagentRequest: "approval" })],
        attention: 2,
        working: true,
      },
      trail: { kind: "approval" },
    },
    {
      name: "reads a delegated approval request as Approval",
      activity: {
        primary: thread({ pendingSubagentRequest: "approval" }),
        children: [],
        attention: 1,
        working: false,
      },
      trail: { kind: "approval" },
    },
  ])("$name", ({ activity, trail }) => {
    expect(duetRowTrail({ captain, activity })).toEqual(trail);
  });

  it("keeps an archived Duet's unseen reply quiet", () => {
    expect(
      duetRowTrail({
        captain: { ...captain, archivedAt: "2026-11-25T12:00:00.000Z" },
        activity: { primary: thread({ latestRun: replied }), children: [], ...quiet },
      }),
    ).toEqual({ kind: "quiet", at: "2026-11-25T11:58:00.000Z" });
  });
});

describe("duetRowScope", () => {
  const environmentId = EnvironmentId.make("home");
  const projects = [
    { environmentId, id: ProjectId.make("p1"), title: "ksgcode" },
    { environmentId, id: ProjectId.make("p2"), title: "Comfy Studio" },
  ];
  it("names one scoped project with its badge, counts several, and reads empty as all", () => {
    expect(
      duetRowScope(environmentId, { scopedProjectIds: [ProjectId.make("p2")] }, projects),
    ).toEqual({
      kind: "project",
      title: "Comfy Studio",
      badge: "CS",
    });
    expect(
      duetRowScope(
        environmentId,
        { scopedProjectIds: [ProjectId.make("p1"), ProjectId.make("p2")] },
        projects,
      ),
    ).toEqual({ kind: "projects", count: 2 });
    expect(duetRowScope(environmentId, { scopedProjectIds: [] }, projects)).toEqual({
      kind: "all",
    });
    expect(projectBadge("ksgcode")).toBe("KS");
  });
});

describe("duetRowProjects", () => {
  const environmentId = EnvironmentId.make("home");
  const projects = [
    { environmentId, id: ProjectId.make("p1"), title: "ksgcode" },
    { environmentId, id: ProjectId.make("p2"), title: "Comfy Studio" },
    { environmentId: EnvironmentId.make("other"), id: ProjectId.make("p3"), title: "Elsewhere" },
  ];
  it("lists scoped projects in scope order, counts unknown ones, and reads empty as all", () => {
    expect(
      duetRowProjects(
        environmentId,
        { scopedProjectIds: [ProjectId.make("p2"), ProjectId.make("p1"), ProjectId.make("p3")] },
        projects,
      ),
    ).toEqual({ kind: "projects", projects: [projects[1], projects[0]], total: 3 });
    expect(duetRowProjects(environmentId, { scopedProjectIds: [] }, projects)).toEqual({
      kind: "all",
    });
  });
});

describe("duetCreatureState", () => {
  const failed = { status: "failed" };
  it("lets offline win, then a request, then work, then a failed latest turn", () => {
    expect(duetCreatureState({ offline: true, kind: "input", latestRun: failed })).toBe("offline");
    expect(duetCreatureState({ offline: false, kind: "approval", latestRun: failed })).toBe(
      "waiting",
    );
    expect(duetCreatureState({ offline: false, kind: "working", latestRun: failed })).toBe(
      "working",
    );
    // A seen failure leaves the row quiet but keeps the creature's failed pose.
    expect(duetCreatureState({ offline: false, kind: "quiet", latestRun: failed })).toBe("failed");
    expect(
      duetCreatureState({ offline: false, kind: "done", latestRun: { status: "completed" } }),
    ).toBe("idle");
  });
});
