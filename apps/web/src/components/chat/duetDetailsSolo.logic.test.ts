import { describe, expect, it } from "vite-plus/test";

import { m } from "~/i18n/messages";
import { duetDetailsSoloStatusText, duetSoloTokens } from "./duetDetailsSolo.logic";

const nowMs = new Date(2026, 11, 10, 14, 30).getTime();

describe("duetDetailsSoloStatusText", () => {
  it("counts a working Solo's time into its status", () => {
    expect(
      duetDetailsSoloStatusText(
        { status: "working", activityAtMs: nowMs - 4 * 60_000, finishedAtMs: null },
        nowMs,
        "12-hour",
        m,
      ),
    ).toBe("Working 4m");
  });

  it("leaves a Solo that needs the user without a time", () => {
    expect(
      duetDetailsSoloStatusText(
        { status: "needs-input", activityAtMs: nowMs - 60_000, finishedAtMs: null },
        nowMs,
        "12-hour",
        m,
      ),
    ).toBe("Needs you");
  });

  it("gives a finished Solo the clock time it finished", () => {
    const finishedAtMs = new Date(2026, 11, 10, 14, 5).getTime();
    expect(
      duetDetailsSoloStatusText(
        { status: "done", activityAtMs: finishedAtMs, finishedAtMs },
        nowMs,
        "12-hour",
        m,
      ),
    ).toBe("Done 2:05 PM");
    expect(
      duetDetailsSoloStatusText(
        { status: "failed", activityAtMs: finishedAtMs, finishedAtMs },
        nowMs,
        "24-hour",
        m,
      ),
    ).toBe("Failed 14:05");
  });
});

describe("duetSoloTokens", () => {
  it("uses the goal's count, then a workflow's total, and is null without either", () => {
    expect(duetSoloTokens({ thread: { goal: { tokensUsed: 182_000 } } })).toBe(182_000);
    expect(duetSoloTokens({ subagent: { workflow: { totalTokens: 9_000 } } })).toBe(9_000);
    expect(duetSoloTokens({ thread: { goal: null }, subagent: null })).toBeNull();
  });
});
