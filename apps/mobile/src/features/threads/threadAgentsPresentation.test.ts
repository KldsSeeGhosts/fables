import { describe, expect, it } from "vite-plus/test";
import {
  deriveWorkflowGroups,
  projectedSubagentsToRuntime,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  CaptainId,
  EnvironmentId,
  ThreadId,
  type OrchestrationV2Subagent,
  type OrchestrationV2SubagentWorkflow,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  duetDetailsForAgents,
  resolveSubagentRowPresentation,
  resolveThreadAgentsPillSegment,
  threadAgentRoster,
  threadAgentsInspectorVisible,
  workflowRail,
} from "./threadAgentsPresentation";

describe("resolveThreadAgentsPillSegment", () => {
  const tint = "rgb(134, 98, 31)";
  // A Duet's Solos are its app-owned delegations; everything else in its turn is another agent.
  const solo = { id: "solo", status: "running", origin: "app_owned", childThreadId: "solo-thread" };
  const other = (id: string, status: string) => ({ id, status, origin: "provider_native" });
  const turn = (subagents: ReadonlyArray<Record<string, unknown>>) =>
    ({ runId: null, turnActive: true, latestTurn: true, subagents }) as never;

  it("counts a Duet's Solos beside the other agents of its turn", () => {
    const segment = resolveThreadAgentsPillSegment({
      turn: turn([solo, other("tool", "running"), other("done", "completed")]),
      duet: { active: 1, needsInput: 0 },
      needsInputTint: tint,
    });

    expect(segment?.label).toBe("2/3");
    expect(segment?.tint).toBeUndefined();
  });

  it("tints the icon and says so when a Solo waits on the user", () => {
    const segment = resolveThreadAgentsPillSegment({
      turn: turn([solo]),
      duet: { active: 2, needsInput: 1 },
      needsInputTint: tint,
    });

    expect(segment?.label).toBe("2/2");
    expect(segment?.tint).toBe(tint);
    expect(segment?.accessibilityLabel).toContain("1 Solo needs you");
  });

  it("hides a Duet that has neither Solos nor agents to show", () => {
    expect(resolveThreadAgentsPillSegment({ turn: null, duet: null })).toBeNull();
    expect(
      resolveThreadAgentsPillSegment({ turn: null, duet: { active: 0, needsInput: 0 } }),
    ).toBeNull();
  });

  it("shows only the other agents when a Duet has no Solos", () => {
    const segment = resolveThreadAgentsPillSegment({
      turn: turn([other("tool", "running"), other("done", "completed")]),
      duet: { active: 0, needsInput: 0 },
      needsInputTint: tint,
    });

    expect(segment?.label).toBe("1/2");
    expect(segment?.tint).toBeUndefined();
  });
});

it("keeps a native adaptive Agents pane mounted while UIKit finishes closing it", () => {
  expect(
    threadAgentsInspectorVisible({
      active: true,
      adaptsInNativeSplit: true,
      auxiliaryPaneVisible: false,
      sheetPresentation: false,
    }),
  ).toBe(true);
  expect(
    threadAgentsInspectorVisible({
      active: true,
      adaptsInNativeSplit: false,
      auxiliaryPaneVisible: false,
      sheetPresentation: false,
    }),
  ).toBe(false);
  expect(
    threadAgentsInspectorVisible({
      active: true,
      adaptsInNativeSplit: false,
      auxiliaryPaneVisible: true,
      sheetPresentation: false,
    }),
  ).toBe(true);
  expect(
    threadAgentsInspectorVisible({
      active: true,
      adaptsInNativeSplit: false,
      auxiliaryPaneVisible: false,
      sheetPresentation: true,
    }),
  ).toBe(true);
  expect(
    threadAgentsInspectorVisible({
      active: false,
      adaptsInNativeSplit: true,
      auxiliaryPaneVisible: true,
      sheetPresentation: true,
    }),
  ).toBe(false);
});

it("opens the same Duet details from the header and Agents routes, including a standalone fallback", () => {
  const target = {
    environmentId: EnvironmentId.make("host"),
    threadId: ThreadId.make("captain:duet:earlier"),
  };
  const captain = { id: CaptainId.make("duet") };
  const profile = { ...target, captainId: captain.id };
  const expected = {
    environmentId: profile.environmentId,
    captainId: profile.captainId,
    conversationThreadId: profile.threadId,
  };
  expect(duetDetailsForAgents(target, captain, "profile")).toEqual({
    ...expected,
    solosFirst: false,
  });
  expect(duetDetailsForAgents(target, captain, "solos")).toEqual({
    ...expected,
    solosFirst: true,
  });
  expect(duetDetailsForAgents(target, captain)).toEqual({
    ...expected,
    solosFirst: true,
  });
  expect(duetDetailsForAgents(target, null)).toBeNull();
});

it("keeps provider agents and workflows in the Duet details without showing Solo rows again", () => {
  const shell = (id: string, creationSource: "provider" | "mobile") =>
    ({
      id: ThreadId.make(id),
      creationSource,
      lineage: { relationshipToParent: "subagent" },
    }) as OrchestrationV2ThreadShell;
  const staleSolo = shell("earlier-solo", "mobile");
  const liveSolo = shell("live-solo", "mobile");
  const native = shell("native-agent", "provider");
  const workflowChild = shell("workflow-child", "mobile");
  const solo = {
    origin: "app_owned",
    childThreadId: liveSolo.id,
    status: "running",
  } as OrchestrationV2Subagent;
  const agent = { origin: "provider_native", childThreadId: null } as OrchestrationV2Subagent;
  const workflow: OrchestrationV2Subagent = {
    ...solo,
    childThreadId: workflowChild.id,
    workflow: { phases: [], agents: [] },
  };
  const projection = { runs: [], subagents: [solo, agent, workflow] };
  const shells = [staleSolo, liveSolo, native, workflowChild];

  expect(threadAgentRoster(projection, shells, true)).toEqual({
    projection: { runs: [], subagents: [agent, workflow] },
    shells: [native, workflowChild],
  });
  expect(threadAgentRoster(projection, shells, false)).toEqual({ projection, shells });
});

const base = {
  title: null,
  prompt: "Audit the timestamps",
  status: "running" as const,
  result: null,
  childThreadId: "thread-child" as never,
};

describe("resolveSubagentRowPresentation", () => {
  it("leads with the result once the agent has settled", () => {
    const row = resolveSubagentRowPresentation({
      ...base,
      status: "completed",
      progress: "Reading files",
      result: "Found two\n  problems",
    });

    expect(row.detail).toBe("Found two problems");
    expect(row.tone).toBe("completed");
    expect(row.statusLabel).toBe("Completed");
  });
});

type WorkflowAgent = OrchestrationV2SubagentWorkflow["agents"][number];

const workflowRailOf = (
  agents: ReadonlyArray<WorkflowAgent>,
  status: "running" | "completed" = "running",
) =>
  workflowRail(
    deriveWorkflowGroups(
      projectedSubagentsToRuntime([
        {
          id: "workflow",
          title: "Mobile Stop review",
          prompt: "",
          model: null,
          status,
          result: null,
          startedAt: DateTime.makeUnsafe("2026-08-01T10:00:00.000Z"),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe("2026-08-01T10:00:05.000Z"),
          workflow: {
            phases: [
              { index: 0, title: "Inspect" },
              { index: 1, title: "Verify" },
              { index: 2, title: "Report" },
            ],
            agents,
          },
        },
      ]),
    )[0]!,
  );

const agent = (
  index: number,
  phaseIndex: number | undefined,
  state: WorkflowAgent["state"],
  overrides: Partial<WorkflowAgent> = {},
): WorkflowAgent => ({
  index,
  label: `agent ${index}`,
  state,
  ...(phaseIndex === undefined ? {} : { phaseIndex }),
  ...overrides,
});

describe("workflowRail", () => {
  it("keeps declared phases without agents and gives unphased agents a stop", () => {
    const rail = workflowRailOf([
      agent(1, 0, "completed"),
      agent(2, 1, "running"),
      agent(3, undefined, "queued"),
    ]);

    expect(rail.map((item) => [item.title, item.tone, item.members.length])).toEqual([
      ["Inspect", "completed", 1],
      ["Verify", "working", 1],
      ["Report", "queued", 0],
      ["Other", "queued", 1],
    ]);
  });
});
