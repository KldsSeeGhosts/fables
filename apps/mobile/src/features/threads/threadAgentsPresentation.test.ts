import { describe, expect, it } from "vite-plus/test";
import {
  summarizeDuetSolos,
  type CaptainTaskRow,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";
import {
  deriveWorkflowGroups,
  projectedSubagentsToRuntime,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { type OrchestrationV2SubagentWorkflow } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  resolveSubagentRowPresentation,
  resolveThreadAgentsPillSegment,
  threadAgentsSheetList,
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

describe("threadAgentsSheetList", () => {
  const solo = (key: string, status: CaptainTaskStatus, projected: boolean) =>
    ({
      key,
      title: key,
      thread: null,
      target: null,
      status,
      detail: null,
      updatedAtMs: 0,
      subagent: projected ? ({ id: key, status: "running" } as never) : null,
    }) satisfies CaptainTaskRow;

  it("lists only the Solos the pill counts, leaving finished ones to Lineage", () => {
    const rows = [
      solo("working", "working", true),
      solo("question", "needs-input", false),
      solo("queued", "scheduled", false),
      solo("done", "done", true),
      solo("ready", "ready", false),
      solo("failed", "failed", true),
      solo("stopped", "stopped", false),
    ];
    const list = threadAgentsSheetList({ solos: { rows }, turn: null });
    const { active } = summarizeDuetSolos(rows.map(({ status }) => status));

    expect(list.subagents.map(({ id }) => id)).toEqual(["working"]);
    expect(list.shellRows.map(({ key }) => key)).toEqual(["question", "queued"]);
    expect(list.finishedSolos).toBe(4);
    expect(active).toBe(list.subagents.length + list.shellRows.length);
  });

  it("keeps non-Duet threads' turn agents as they are", () => {
    const subagents = [{ id: "a", status: "completed" }] as never;
    expect(threadAgentsSheetList({ solos: null, turn: { subagents } }).subagents).toBe(subagents);
  });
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
