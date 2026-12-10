import { describe, expect, it, vi } from "vite-plus/test";

import { SURFACE_LAUNCHER_ENTRIES, surfaceMenuActions } from "./SurfaceLauncher";

vi.mock("@pierre/diffs/worker/worker.js?worker", () => ({ default: vi.fn() }));

describe("surface launcher entries", () => {
  it.each([
    { isDuet: false, label: "Subagents" },
    { isDuet: true, label: "Solos" },
  ])("offers $label with the A shortcut", ({ isDuet, label }) => {
    const entry = SURFACE_LAUNCHER_ENTRIES.find((candidate) => candidate.kind === "subagents");
    expect(entry?.shortcut).toBe("A");
    const actions = surfaceMenuActions({
      isDuet,
      surfaces: {
        subagents: { available: true, onClick: () => undefined },
      },
    });
    expect(actions).toContainEqual(
      expect.objectContaining({ kind: "subagents", label, shortcut: "A", available: true }),
    );
  });

  it("omits subagents from the menu where the surface is not offered", () => {
    const actions = surfaceMenuActions({ surfaces: {} });
    expect(actions.some((action) => action.kind === "subagents")).toBe(false);
  });
});
