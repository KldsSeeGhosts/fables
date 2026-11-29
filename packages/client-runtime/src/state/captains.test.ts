import {
  CaptainId,
  EnvironmentId,
  NodeId,
  ScheduledTaskId,
  ThreadId,
  type Captain,
  type CaptainSnapshot,
  type OrchestrationV2Subagent,
  type ScheduledTask,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import {
  fleetChorusCaptain,
  selectFleetChorus,
  withoutStoredChoruses,
  captainAttentionTotal,
  captainConversationKeys,
  captainDelegatedLocalTasks,
  captainDocument,
  captainInboxItems,
  captainRecentlyFinishedTasks,
  captainScheduledTasks,
  captainThreadActivity,
  duetPresence,
} from "./captains.ts";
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
  primaryThreadId: ThreadId.make("captain:maria:1"),
  earlierThreadIds: [ThreadId.make("captain:maria:0")],
  archivedAt: null,
} satisfies Pick<Captain, "id" | "primaryThreadId" | "earlierThreadIds" | "archivedAt">;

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
    { ...child, id: ThreadId.make("audit"), title: "Audit", hasPendingApprovals: true },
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
      title: "Audit",
      isChild: true,
      updatedAt: laterAt,
    },
    {
      kind: "input",
      environmentId,
      captainId: maria.id,
      threadRef: { environmentId, threadId: child.id },
      title: "Plan",
      isChild: true,
      updatedAt: laterAt,
    },
    {
      kind: "approval",
      environmentId,
      captainId: maria.id,
      threadRef: { environmentId, threadId: primary.id },
      title: "Maria",
      isChild: false,
      updatedAt: earlierAt,
    },
    {
      kind: "subagent-request",
      environmentId: remoteId,
      captainId: maria.id,
      threadRef: { environmentId: remoteId, threadId: primary.id },
      title: "Maria",
      isChild: false,
      updatedAt: earlierAt,
    },
  ]);
  expect(captainAttentionTotal(environments, shells)).toBe(2);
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
    lineage: {
      rootThreadId: earlier,
      parentThreadId: earlier,
      relationshipToParent: "subagent" as const,
    },
  };
  const environments = [{ environmentId, captains: [maria] }];
  const shells = [primary, oldChild];

  expect(captainInboxItems(environments, shells)).toEqual([
    {
      kind: "approval",
      environmentId,
      captainId: maria.id,
      threadRef: { environmentId, threadId: oldChild.id },
      title: "Release check",
      isChild: true,
      updatedAt: laterAt,
    },
  ]);
  expect(captainAttentionTotal(environments, shells)).toBe(1);
  const activity = captainThreadActivity(environmentId, maria, shells);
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
});

it("keeps tasks targeting both current and earlier Captain conversations", () => {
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
  };
  expect(captainDocument(snapshot, maria.id, "DIGEST.md")).toBe(digest);
  expect(captainDocument(snapshot, maria.id, "CREW.md")).toBeUndefined();
  expect(captainDocument(null, maria.id, "DIGEST.md")).toBeUndefined();
});

it("moves a Duet from working to unseen done to idle once the user views it", () => {
  const environments = [{ environmentId, captains: [maria] }];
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
  const presence = (shell: EnvironmentThreadShell) =>
    duetPresence(captainThreadActivity(environmentId, maria, [shell]));

  expect(presence(primary)).toBe("working");
  const finished = {
    ...primary,
    latestRun: { ...run, status: "completed" as const, completedAt: doneAt },
    runtime: null,
  };
  expect(presence(finished)).toBe("done");
  expect(presence({ ...finished, lastVisitedAt: doneAt })).toBe("idle");
  expect(captainAttentionTotal(environments, [finished])).toBe(0);
});

it("lets a waiting request outrank work and an unseen completion", () => {
  const finished = {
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
  expect(duetPresence({ primary: finished, attention: 1, working: true })).toBe("waiting");
  expect(duetPresence({ primary: finished, attention: 0, working: true })).toBe("working");
});

it("never reports failed, stopped, unvisited or missing conversations as done", () => {
  const ended = (status: "failed" | "cancelled" | "interrupted" | "rolled_back") => ({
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
  for (const status of ["failed", "cancelled", "interrupted", "rolled_back"] as const) {
    expect(duetPresence({ primary: ended(status), attention: 0, working: false })).toBe("idle");
  }
  const completed = ended("failed");
  const unvisited = { latestRun: { ...completed.latestRun, status: "completed" as const } };
  // Servers without visit tracking, and threads never opened, carry no watermark to compare.
  expect(duetPresence({ primary: unvisited, attention: 0, working: false })).toBe("idle");
  expect(
    duetPresence({ primary: { ...unvisited, lastVisitedAt: null }, attention: 0, working: false }),
  ).toBe("idle");
  expect(
    duetPresence({
      primary: { ...unvisited, lastVisitedAt: "not a date" },
      attention: 0,
      working: false,
    }),
  ).toBe("idle");
  expect(duetPresence({ primary: { latestRun: null }, attention: 0, working: false })).toBe("idle");
  // An offline or still-loading environment has no conversation shell yet.
  expect(duetPresence({ primary: undefined, attention: 0, working: false })).toBe("unknown");
});
