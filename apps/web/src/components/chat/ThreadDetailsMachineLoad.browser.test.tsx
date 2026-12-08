import "~/index.css";

import {
  CALM_HOST_PRESSURE,
  EnvironmentId,
  type HostPressure,
  type HostResourcesSnapshot,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";

// `vi.hoisted` runs before this file's imports, so it touches no imported value.
const state = vi.hoisted(() => ({
  sample: null as HostResourcesSnapshot | null,
  pressure: null as HostPressure | null,
  connected: true,
  sampleAtom: Symbol("sampleAtom"),
  pressureAtom: Symbol("pressureAtom"),
  presentationsAtom: Symbol("presentationsAtom"),
}));

vi.mock("../../state/presentation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/presentation")>()),
  environmentPresentations: { presentationsAtom: state.presentationsAtom },
  environmentHostPressureAtom: state.pressureAtom,
}));
vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  const useAtomValue = actual.useAtomValue as (
    atom: unknown,
    ...rest: ReadonlyArray<unknown>
  ) => unknown;
  return {
    ...actual,
    useAtomValue: (atom: unknown, ...rest: ReadonlyArray<unknown>) => {
      const held =
        atom === state.sampleAtom
          ? state.sample === null
            ? { _tag: "Idle" }
            : { _tag: "Success", value: state.sample }
          : atom === state.pressureAtom
            ? new Map([[EnvironmentId.make("environment"), state.pressure ?? CALM_HOST_PRESSURE]])
            : atom === state.presentationsAtom
              ? new Map([
                  [
                    EnvironmentId.make("environment"),
                    { connection: { phase: state.connected ? "connected" : "offline" } },
                  ],
                ])
              : undefined;
      if (held === undefined) return useAtomValue(atom, ...rest);
      const [selector] = rest;
      return typeof selector === "function"
        ? (selector as (value: unknown) => unknown)(held)
        : held;
    },
  };
});

const environmentId = EnvironmentId.make("environment");

/** Half a CPU, half of 32 GB used, and a quarter of the disk left. */
const SAMPLE: HostResourcesSnapshot = {
  sampledAt: 0,
  cpuUtilization: 0.42,
  cpuCount: 10,
  availableMemoryBytes: 16 * 1024 ** 3,
  totalMemoryBytes: 32 * 1024 ** 3,
  diskFreeBytes: 128 * 1024 ** 3,
  diskTotalBytes: 512 * 1024 ** 3,
};

const gauges = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-machine-gauge]"),
];

function reportingMachine(sample: HostResourcesSnapshot | null = SAMPLE) {
  state.sample = sample;
  state.pressure = { ...CALM_HOST_PRESSURE };
  state.connected = true;
  vi.spyOn(serverEnvironment, "liveHostResources").mockReturnValue(state.sampleAtom as never);
}

describe("ThreadDetailsMachineLoad", () => {
  it("draws a Duet's machine load as one row of three named gauges", async () => {
    reportingMachine();
    await using screen = await render(
      <ThreadDetailsMachineLoad environmentId={environmentId} hosted />,
    );
    await expect.element(screen.getByRole("region", { name: "Machine load" })).toBeVisible();
    expect(gauges(screen.container).map((gauge) => gauge.getAttribute("aria-label"))).toEqual([
      "CPU: 42%",
      "Memory: 16.0 GB / 32.0 GB",
      "Disk: 128 GB free",
    ]);
    // The row shows only the rounded fill, so the exact figures need the gauge itself.
    expect(screen.container.textContent).toContain("42%");
    expect(screen.container.textContent).not.toContain("16.0 GB / 32.0 GB");
  });

  it("reports each gauge's fill as a meter value on the 0–100 scale", async () => {
    reportingMachine();
    await using screen = await render(
      <ThreadDetailsMachineLoad environmentId={environmentId} hosted />,
    );
    // A focused gauge is a meter, so assistive technology gets the fill and not just a label.
    expect(gauges(screen.container).map((gauge) => gauge.getAttribute("role"))).toEqual([
      "meter",
      "meter",
      "meter",
    ]);
    expect(
      gauges(screen.container).map((gauge) => [
        gauge.getAttribute("aria-valuenow"),
        gauge.getAttribute("aria-valuemin"),
        gauge.getAttribute("aria-valuemax"),
      ]),
    ).toEqual([
      ["42", "0", "100"],
      ["50", "0", "100"],
      ["75", "0", "100"],
    ]);
  });

  it("leaves an unreported gauge a name but no meter value", async () => {
    reportingMachine({ ...SAMPLE, cpuUtilization: null, totalMemoryBytes: 0 });
    await using screen = await render(
      <ThreadDetailsMachineLoad environmentId={environmentId} hosted />,
    );
    const [cpu, memory] = gauges(screen.container);
    expect(cpu!.getAttribute("aria-label")).toBe("CPU: Unavailable");
    expect(cpu!.getAttribute("role")).toBeNull();
    expect(cpu!.hasAttribute("aria-valuenow")).toBe(false);
    expect(memory!.getAttribute("role")).toBeNull();
    expect(memory!.hasAttribute("aria-valuenow")).toBe(false);
  });

  it("keeps the exact figures in the rows a chat's own card draws", async () => {
    reportingMachine();
    await using screen = await render(<ThreadDetailsMachineLoad environmentId={environmentId} />);
    await expect.element(screen.getByRole("region", { name: "Machine load" })).toBeVisible();
    expect(gauges(screen.container)).toHaveLength(0);
    expect(screen.container.textContent).toContain("16.0 GB / 32.0 GB");
    expect(screen.container.textContent).toContain("128 GB free");
  });

  it("shows a gauge's exact figures when it takes focus", async () => {
    reportingMachine();
    await using screen = await render(
      <ThreadDetailsMachineLoad environmentId={environmentId} hosted />,
    );
    const memory = gauges(screen.container).find(
      (gauge) => gauge.dataset.machineGauge === "memory",
    )!;
    memory.focus();
    await expect.element(page.getByText("16.0 GB / 32.0 GB")).toBeVisible();
    await expect.element(page.getByText("16.0 GB available")).toBeVisible();
  });

  it("draws nothing until the machine reports a sample", async () => {
    reportingMachine(null);
    await using screen = await render(
      <ThreadDetailsMachineLoad environmentId={environmentId} hosted />,
    );
    expect(screen.container.querySelector("[data-machine-gauge]")).toBeNull();
  });
});
