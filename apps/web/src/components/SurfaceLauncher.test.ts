import { describe, expect, it, vi } from "vite-plus/test";

import { SURFACE_LAUNCHER_ENTRIES, surfaceMenuActions } from "./SurfaceLauncher";

vi.mock("@pierre/diffs/worker/worker.js?worker", () => ({ default: vi.fn() }));

describe("surface launcher entries", () => {
  it("offers subagents with the A shortcut", () => {
    const entry = SURFACE_LAUNCHER_ENTRIES.find((candidate) => candidate.kind === "subagents");
    expect(entry?.shortcut).toBe("A");
    const actions = surfaceMenuActions({
      surfaces: {
        subagents: { available: true, onClick: () => undefined },
      },
    });
    expect(actions).toContainEqual(
      expect.objectContaining({ kind: "subagents", shortcut: "A", available: true }),
    );
  });

  it("omits subagents from the menu where the surface is not offered", () => {
    const actions = surfaceMenuActions({ surfaces: {} });
    expect(actions.some((action) => action.kind === "subagents")).toBe(false);
  });
});
