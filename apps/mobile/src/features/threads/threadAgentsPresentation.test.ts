import { resolveSubagentStopTarget } from "@t3tools/client-runtime/state/thread-subagents";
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
  nextWorkflowSelection,
  orderAgentsSheetRows,
  resolveSubagentRowPresentation,
  resolveThreadAgentsPillSegment,
  threadAgentsSheetList,
  workflowMemberDetail,
  workflowMemberMetadata,
  workflowRail,
} from "./threadAgentsPresentation";

it("leaves a Duet's Solos to the header's Solos button", () => {
  expect(resolveThreadAgentsPillSegment({ turn: null, isDuet: true })).toBeNull();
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
