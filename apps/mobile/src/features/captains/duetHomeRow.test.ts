import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { duetRowScope, duetRowTrail, projectBadge } from "./duetHomeRow";

const thread = (overrides: Record<string, unknown> = {}) => ({
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  updatedAt: "2026-11-25T11:58:00.000Z",
  latestRun: null,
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
  it.each([
    {
      name: "shows the time of the conversation's last activity when idle",
      activity: { primary: thread(), children: [], working: false },
      trail: { kind: "idle", at: "2026-11-25T11:58:00.000Z" },
    },
    {
      name: "keeps the Duet's own time but claims no state without a conversation shell",
      activity: { primary: undefined, children: [], working: false },
      trail: { kind: "unknown", at: "2026-11-20T00:00:00.000Z" },
    },
    {
      name: "shows Working while the reply streams",
      activity: {
        primary: thread({ latestRun: run("running", null) }),
        children: [],
        working: true,
      },
      trail: { kind: "working" },
    },
    {
      name: "shows Done for a reply that finished after the last visit",
      activity: { primary: thread({ latestRun: replied }), children: [], working: false },
      trail: { kind: "done" },
    },
    {
      name: "returns to idle once the user has viewed the reply",
      activity: {
        primary: thread({ latestRun: replied, lastVisitedAt: "2026-11-25T12:00:00.000Z" }),
        children: [],
        working: false,
      },
      trail: { kind: "idle", at: "2026-11-25T11:58:00.000Z" },
    },
    {
      name: "never calls a failed or cancelled run Done",
      activity: {
        primary: thread({ latestRun: run("failed", "2026-11-25T11:58:00.000Z") }),
        children: [thread({ latestRun: run("cancelled", "2026-11-25T11:58:00.000Z") })],
        working: false,
      },
      trail: { kind: "idle", at: "2026-11-25T11:58:00.000Z" },
    },
    {
      name: "keeps an approval ahead of an unseen reply",
      activity: {
        primary: thread({ latestRun: replied, hasPendingApprovals: true }),
        children: [],
        working: false,
      },
      trail: { kind: "waiting", on: "approval" },
    },
    {
      name: "replaces the time with Working",
      activity: { primary: thread(), children: [], working: true },
      trail: { kind: "working" },
    },
    {
      name: "says what a crew task waits on, ahead of Working",
      activity: {
        primary: thread(),
        children: [thread({ hasPendingUserInput: true })],
        working: true,
      },
      trail: { kind: "waiting", on: "input" },
    },
    {
      name: "leads with an approval when several requests wait",
      activity: {
        primary: thread({ hasPendingUserInput: true }),
        children: [thread({ hasPendingApprovals: true })],
        working: true,
      },
      trail: { kind: "waiting", on: "approval" },
    },
  ])("$name", ({ activity, trail }) => {
    expect(duetRowTrail({ captain, activity })).toEqual(trail);
  });

  it("keeps an archived Duet's unseen reply quiet", () => {
    expect(
      duetRowTrail({
        captain: { ...captain, archivedAt: "2026-11-25T12:00:00.000Z" },
        activity: { primary: thread({ latestRun: replied }), children: [], working: false },
      }),
    ).toEqual({ kind: "idle", at: "2026-11-25T11:58:00.000Z" });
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
