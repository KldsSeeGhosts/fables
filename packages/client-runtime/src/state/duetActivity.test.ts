import { mFallback } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { duetActivityMessage, duetReasoningHeading, type DuetActivity } from "./duetActivity.ts";

describe("duetActivityMessage", () => {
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

  const label = (activity: Partial<DuetActivity>) =>
    mFallback(duetActivityMessage({ ...current, ...activity }));

  it("chooses a pending approval, question, Solo wait, tool, heading, and fallback in order", () => {
    const wait = { waitingOnSolo: { title: "Review History" } };
    const question = { ...wait, pendingQuestion: true };
    expect(label({ ...question, pendingApproval: { kind: "command" } })).toBe(
      "Needs your approval to run a command",
    );
    expect(label(question)).toBe("Has a question for you");
    expect(label(wait)).toBe('Waiting on "Review History"');
    expect(label({})).toBe("Reading duetActivity.ts");
    expect(label({ activeTurnItem: null })).toBe("Tracing the History navigation");
    expect(label({ activeTurnItem: null, reasoningHeading: null })).toBe("Working on 2 tasks");
  });

  it.each([
    [{ type: "file_change", fileName: "src\\features\\History.tsx" }, "Editing History.tsx"],
    [{ type: "file_search", pattern: "History" }, 'Searching for "History"'],
    [
      {
        type: "command_execution",
        input: "/bin/zsh -lc 'vp test run " + "path/".repeat(15) + "test.ts'",
      },
      "Running vp test run path/path/path/path/path/path…",
    ],
    [
      {
        type: "dynamic_tool",
        toolName: "mcp__t3_code__delegate_task",
        input: { title: "Review History" },
      },
      'Delegating "Review History"',
    ],
  ] as const)("summarizes action %j", (activeTurnItem, expected) => {
    expect(label({ activeTurnItem })).toBe(expected);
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
