import { describe, expect, it } from "vite-plus/test";
import { formatSoloDuration, formatSoloTime, modelSelectionSpeed } from "./soloRowMeta.ts";

const MIN = 60_000;

describe("modelSelectionSpeed", () => {
  it("reads Claude fast mode and Codex priority or ultrafast tiers", () => {
    expect(modelSelectionSpeed({ options: [{ id: "fastMode", value: true }] })).toBe("fast");
    expect(modelSelectionSpeed({ options: [{ id: "serviceTier", value: "priority" }] })).toBe(
      "fast",
    );
    expect(modelSelectionSpeed({ options: [{ id: "serviceTier", value: "ultrafast" }] })).toBe(
      "ultrafast",
    );
  });

  it("treats off, default and missing options as normal speed", () => {
    expect(modelSelectionSpeed({ options: [{ id: "fastMode", value: false }] })).toBeNull();
    expect(modelSelectionSpeed({ options: [{ id: "serviceTier", value: "default" }] })).toBeNull();
    expect(modelSelectionSpeed({ options: [{ id: "reasoningEffort", value: "high" }] })).toBeNull();
    expect(modelSelectionSpeed(undefined)).toBeNull();
  });
});

describe("formatSoloDuration", () => {
  it("rounds down to whole minutes, then hours and days", () => {
    expect(formatSoloDuration(59_000)).toBe("<1m");
    expect(formatSoloDuration(12 * MIN + 59_000)).toBe("12m");
    expect(formatSoloDuration(60 * MIN)).toBe("1h");
    expect(formatSoloDuration(65 * MIN)).toBe("1h 5m");
    expect(formatSoloDuration(49 * 60 * MIN)).toBe("2d");
    expect(formatSoloDuration(-5_000)).toBe("<1m");
  });
});

describe("formatSoloTime", () => {
  const now = 1_000 * MIN;

  it("counts a working Solo up from its start", () => {
    expect(
      formatSoloTime({ status: "working", startedAtMs: now - 12 * MIN, finishedAtMs: null }, now),
    ).toBe("12m");
  });

  it("dates a finished Solo by when it finished", () => {
    for (const status of ["ready", "done", "failed", "stopped"] as const) {
      expect(
        formatSoloTime({ status, startedAtMs: now - 90 * MIN, finishedAtMs: now - 3 * MIN }, now),
      ).toBe("3m ago");
    }
  });

  it("shows nothing without a time or while waiting on the user", () => {
    expect(formatSoloTime({ status: "working", startedAtMs: 0, finishedAtMs: null }, now)).toBe(
      null,
    );
    expect(formatSoloTime({ status: "done", startedAtMs: null, finishedAtMs: null }, now)).toBe(
      null,
    );
    expect(
      formatSoloTime({ status: "needs-input", startedAtMs: now - MIN, finishedAtMs: null }, now),
    ).toBe(null);
  });
});
