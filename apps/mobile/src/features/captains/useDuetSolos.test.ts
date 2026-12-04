import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { hasInFlightDuetSoloMissingLiveShell } from "./duetSoloArchivedShells";

const environmentId = EnvironmentId.make("env");
const childThreadId = ThreadId.make("child");

describe("hasInFlightDuetSoloMissingLiveShell", () => {
  const shell = { environmentId, id: childThreadId };

  it("does not load archived shells without an in-flight missing child", () => {
    expect(hasInFlightDuetSoloMissingLiveShell({ environmentId, subagents: [], shells: [] })).toBe(
      false,
    );
    expect(
      hasInFlightDuetSoloMissingLiveShell({
        environmentId,
        subagents: [{ childThreadId, status: "completed" }],
        shells: [],
      }),
    ).toBe(false);
    expect(
      hasInFlightDuetSoloMissingLiveShell({
        environmentId,
        subagents: [{ childThreadId: null, status: "running" }],
        shells: [],
      }),
    ).toBe(false);
  });

  it("loads archived shells only while an in-flight child is absent from live shells", () => {
    for (const status of ["pending", "running", "waiting"] as const) {
      expect(
        hasInFlightDuetSoloMissingLiveShell({
          environmentId,
          subagents: [{ childThreadId, status }],
          shells: [],
        }),
      ).toBe(true);
      expect(
        hasInFlightDuetSoloMissingLiveShell({
          environmentId,
          subagents: [{ childThreadId, status }],
          shells: [shell],
        }),
      ).toBe(false);
    }
  });

  it("does not treat a child shell on another environment as live", () => {
    expect(
      hasInFlightDuetSoloMissingLiveShell({
        environmentId,
        subagents: [{ childThreadId, status: "running" }],
        shells: [{ environmentId: EnvironmentId.make("other"), id: childThreadId }],
      }),
    ).toBe(true);
  });
});
