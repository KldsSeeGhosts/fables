import { describe, expect, it } from "vite-plus/test";
import {
  formatSoloDuration,
  formatSoloTime,
  formatSoloWorkingTime,
  modelSelectionSpeed,
  soloStatusNamedBySection,
} from "./soloRowMeta.ts";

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

it("shows a Solo Details duration only after two complete minutes", () => {
  const start = 12_345;
  expect(formatSoloWorkingTime(0, 3 * MIN)).toBeNull();
  expect(formatSoloWorkingTime(start, start + 119_999)).toBeNull();
  expect(formatSoloWorkingTime(start, start + 120_000)).toBe("2m");
  expect(formatSoloWorkingTime(start, start + 179_999)).toBe("2m");
  expect(formatSoloWorkingTime(start, start + 180_000)).toBe("3m");
});

describe("formatSoloTime", () => {
  const now = 1_000 * MIN;

  it("counts a working Solo up from its start", () => {
    expect(
      formatSoloTime({ status: "working", activityAtMs: now - 12 * MIN, finishedAtMs: null }, now),
    ).toBe("12m");
  });

  it("dates a finished Solo by when it finished", () => {
    for (const status of ["ready", "done", "failed", "stopped"] as const) {
      expect(
        formatSoloTime({ status, activityAtMs: now - 90 * MIN, finishedAtMs: now - 3 * MIN }, now),
      ).toBe("3m ago");
    }
  });

  it("dates a Solo waiting on the user by its last change", () => {
    expect(
      formatSoloTime(
        { status: "needs-input", activityAtMs: now - 5 * MIN, finishedAtMs: null },
        now,
      ),
    ).toBe("5m ago");
  });

  it("shows nothing without a time", () => {
    expect(formatSoloTime({ status: "working", activityAtMs: 0, finishedAtMs: null }, now)).toBe(
      null,
    );
    expect(formatSoloTime({ status: "done", activityAtMs: null, finishedAtMs: null }, now)).toBe(
      null,
    );
    expect(
      formatSoloTime({ status: "needs-input", activityAtMs: null, finishedAtMs: null }, now),
    ).toBe(null);
  });
});

describe("soloStatusNamedBySection", () => {
  it("drops only the status word the section heading already says", () => {
    expect(soloStatusNamedBySection("working", "working")).toBe(true);
    expect(soloStatusNamedBySection("needs-input", "needs-you")).toBe(true);
    expect(soloStatusNamedBySection("done", "finished")).toBe(true);
    expect(soloStatusNamedBySection("ready", "finished")).toBe(true);
    expect(soloStatusNamedBySection("failed", "finished")).toBe(false);
    expect(soloStatusNamedBySection("stopped", "finished")).toBe(false);
    expect(soloStatusNamedBySection("needs-input", "working")).toBe(false);
    expect(soloStatusNamedBySection("working", null)).toBe(false);
  });
});
