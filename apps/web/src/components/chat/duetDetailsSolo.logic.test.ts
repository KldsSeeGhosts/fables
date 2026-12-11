import { describe, expect, it } from "vite-plus/test";

import { duetSoloTokens } from "./duetDetailsSolo.logic";

describe("duetSoloTokens", () => {
  it("uses the goal's count, then a workflow's total, and is null without either", () => {
    expect(duetSoloTokens({ thread: { goal: { tokensUsed: 182_000 } } })).toBe(182_000);
    expect(duetSoloTokens({ subagent: { workflow: { totalTokens: 9_000 } } })).toBe(9_000);
    expect(duetSoloTokens({ thread: { goal: null }, subagent: null })).toBeNull();
  });
});
