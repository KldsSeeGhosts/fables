import { mFallback } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { presentDuetActivity, duetReasoningHeading, type DuetActivity } from "./duetActivity.ts";

describe("presentDuetActivity", () => {
  const current = {
    runtimePhase: "running",
    activeTurnItem: {
      type: "dynamic_tool",
      toolName: "Read",
      input: { filePath: "src/duetActivity.ts" },
    },
    activeChildren: 2,
    backgroundTasks: [],
    reasoningHeading: "Tracing the History navigation",
  } satisfies DuetActivity;

  const step = (activity: Partial<DuetActivity>) => {
    const { message, icon } = presentDuetActivity({ ...current, ...activity });
    return [mFallback(message), icon];
  };

  it("chooses a pending approval, question, Solo wait, tool, heading, and fallback in order", () => {
    const wait = { waitingOnSolo: { title: "Review History" } };
    const question = { ...wait, pendingQuestion: true };
    expect(step({ ...question, pendingApproval: { kind: "command" } })).toEqual([
      "Needs your approval to run a command",
      "lock",
    ]);
    expect(step(question)).toEqual(["Has a question for you", "message"]);
    expect(step(wait)).toEqual(['Waiting on "Review History"', "agent"]);
    expect(step({})).toEqual(["Reading duetActivity.ts", "eye"]);
    expect(step({ activeTurnItem: null })).toEqual(["Tracing the History navigation", "brain"]);
    expect(step({ activeTurnItem: null, reasoningHeading: null })).toEqual([
      "Working on 2 tasks",
      "agent",
    ]);
  });

  it.each([
    [
      { type: "file_change", fileName: "src\\features\\History.tsx" },
      "Editing History.tsx",
      "edit",
    ],
    [{ type: "file_search", pattern: "History" }, 'Searching for "History"', "search"],
    [
      {
        type: "command_execution",
        input: "/bin/zsh -lc 'vp test run " + "path/".repeat(15) + "test.ts'",
      },
      "Running vp test run path/path/path/path/path/path…",
      "command",
    ],
    [
      {
        type: "dynamic_tool",
        toolName: "mcp__t3_code__delegate_task",
        input: { title: "Review History" },
      },
      'Delegating "Review History"',
      "agent",
    ],
    [{ type: "dynamic_tool", toolName: "custom_tool" }, "Using custom_tool", null],
  ] as const)("summarizes action %j", (activeTurnItem, label, icon) => {
    expect(step({ activeTurnItem })).toEqual([label, icon]);
  });
});

describe("duetReasoningHeading", () => {
  it("takes the latest complete markdown heading and strips its markup", () => {
    expect(
      duetReasoningHeading("**Reading the routes**\nDetails\n## Tracing `History`\nDetails", true),
    ).toBe("Tracing History");
    expect(duetReasoningHeading("## Tracing the", true)).toBeNull();
    expect(duetReasoningHeading("**Tracing the", true)).toBeNull();
  });

  it("leaves free-form thought text out of the activity pill", () => {
    expect(
      duetReasoningHeading("Let me inspect **/*.ts and then check the routes.", false),
    ).toBeNull();
  });
});
