import { EnvironmentId, type HostResourcesSnapshot } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { render } from "../../../test/render";
import { ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";

const environmentId = EnvironmentId.make("studio");
const state = vi.hoisted(() => ({
  phase: "connected",
  sample: null as unknown,
  presentationsAtom: Symbol("presentationsAtom"),
  hostPressureAtom: Symbol("hostPressureAtom"),
  resourcesAtom: Symbol("resourcesAtom"),
}));
vi.mock("../../state/presentation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/presentation")>();
  return {
    ...actual,
    environmentHostPressureAtom: state.hostPressureAtom,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationsAtom: state.presentationsAtom,
    },
  };
});
vi.mock("../../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      liveHostResources: () => state.resourcesAtom,
    },
  };
});
vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: (atom: unknown, select?: (value: unknown) => unknown) => {
      if (atom === state.resourcesAtom) {
        return state.sample === null
          ? { _tag: "Initial", waiting: true }
          : { _tag: "Success", value: state.sample, waiting: false };
      }
      if (atom === state.presentationsAtom) {
        const presentations = new Map([[environmentId, { connection: { phase: state.phase } }]]);
        return select ? select(presentations) : presentations;
      }
      if (atom === state.hostPressureAtom) return undefined;
      return (actual.useAtomValue as (...args: ReadonlyArray<unknown>) => unknown)(atom, select);
    },
  };
});

const GiB = 1024 ** 3;
const sample = (cpuUtilization: number) =>
  ({
    sampledAt: 1,
    cpuUtilization,
    cpuCount: 8,
    totalMemoryBytes: 16 * GiB,
    availableMemoryBytes: 8 * GiB,
    diskTotalBytes: 500 * GiB,
    diskFreeBytes: 128 * GiB,
  }) as HostResourcesSnapshot;

describe("ThreadDetailsMachineLoad", () => {
  it.each([280, 210])("aligns its meter tracks and fits the readings at %ipx", async (width) => {
    state.phase = "connected";
    state.sample = sample(0.42);
    const container = document.createElement("div");
    container.style.width = `${width}px`;
    await using screen = await render(<ThreadDetailsMachineLoad environmentId={environmentId} />, {
      container,
    });
    const card = screen.getByRole("region", { name: "Machine load" });
    await expect.element(card.getByLabelText("CPU: 42%")).toBeVisible();
    await expect.element(card.getByLabelText("Memory: 8.00 GB / 16.0 GB")).toBeVisible();
    await expect.element(card.getByLabelText("Disk: 128 GB free")).toBeVisible();
    const tracks = [...card.element().querySelectorAll("[data-usage-meter-track]")].map((track) =>
      track.getBoundingClientRect(),
    );
    expect(tracks).toHaveLength(3);
    const [first, ...others] = tracks;
    expect(first!.width).toBeGreaterThan(16);
    for (const track of others) {
      expect(track.left).toBe(first!.left);
      expect(track.right).toBe(first!.right);
    }
    expect(card.element().scrollWidth).toBeLessThanOrEqual(width);
  });

  it("draws as one card with its heading inside and no tray when flat", async () => {
    state.phase = "connected";
    state.sample = sample(0.42);
    await using screen = await render(
      <ThreadDetailsMachineLoad environmentId={environmentId} flat />,
    );
    const card = screen.getByRole("region", { name: "Machine load" }).element();
    expect(card.getAttribute("data-thread-details-card")).toBe("flat");
    expect(card.className).toContain("surface-composer");
    expect(card.className).not.toContain("surface-tray");
    expect(card.querySelector(".surface-composer")).toBeNull();
    expect(card.querySelectorAll("[data-usage-meter-track]")).toHaveLength(3);
  });

  it("hides the sample held across a reconnect until a fresh one arrives", async () => {
    state.phase = "connected";
    state.sample = sample(0.42);
    await using screen = await render(<ThreadDetailsMachineLoad environmentId={environmentId} />);
    expect(screen.container.textContent).toContain("42%");

    state.phase = "backoff";
    await screen.rerender(<ThreadDetailsMachineLoad environmentId={environmentId} />);
    expect(screen.container.textContent).toBe("");

    // Reconnected, but the refresh has not answered yet: the query still holds the old sample.
    state.phase = "connected";
    await screen.rerender(<ThreadDetailsMachineLoad environmentId={environmentId} />);
    expect(screen.container.textContent).toBe("");

    state.sample = sample(0.17);
    await screen.rerender(<ThreadDetailsMachineLoad environmentId={environmentId} />);
    expect(screen.container.textContent).toContain("17%");
  });
});
