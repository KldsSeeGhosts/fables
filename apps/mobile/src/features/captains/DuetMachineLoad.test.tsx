import {
  CALM_HOST_PRESSURE,
  EnvironmentId,
  type HostPressure,
  type HostResourcesSnapshot,
} from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  resources: null as HostResourcesSnapshot | null,
  configs: new Map<EnvironmentId, { hostPressure?: HostPressure }>(),
  alert: vi.fn(),
}));

vi.mock("../../state/entities", () => ({
  useServerConfigs: () => state.configs,
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) =>
    atom === null ? { data: null } : { data: state.resources },
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { liveHostResources: () => ({ label: "live-host-resources" }) },
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: (...args: ReadonlyArray<unknown>) => state.alert(...args),
}));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}) }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onPress?: () => void;
  }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));

import { DuetMachineLoad } from "./DuetMachineLoad";

const GB = 1024 * 1024 * 1024;
const environmentId = EnvironmentId.make("duet-env");

function snapshot(overrides: Partial<HostResourcesSnapshot> = {}): HostResourcesSnapshot {
  return {
    sampledAt: 0,
    cpuUtilization: 0.42,
    cpuCount: 8,
    availableMemoryBytes: 4 * GB,
    totalMemoryBytes: 16 * GB,
    diskFreeBytes: 250 * GB,
    diskTotalBytes: 1000 * GB,
    ...overrides,
  };
}

async function renderLoad(options: { readonly hostAvailable?: boolean } = {}) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(() =>
    root.render(
      <DuetMachineLoad
        environmentId={environmentId}
        hostAvailable={options.hostAvailable ?? true}
      />,
    ),
  );
  return { container, root };
}

beforeEach(() => {
  state.resources = null;
  state.configs = new Map([[environmentId, { hostPressure: CALM_HOST_PRESSURE }]]);
  state.alert.mockReset();
});

it("shows CPU, memory and disk gauges with their percents", async () => {
  state.resources = snapshot();
  const { container, root } = await renderLoad();
  try {
    expect(container.textContent).toContain("Machine load");
    expect(container.textContent).toContain("CPU");
    expect(container.textContent).toContain("42%");
    expect(container.textContent).toContain("Memory");
    expect(container.textContent).toContain("75%");
    expect(container.textContent).toContain("Disk");
    const gauges = [...container.querySelectorAll("button")];
    expect(gauges.map((gauge) => gauge.ariaLabel)).toEqual([
      "CPU: 42%",
      "Memory: 12.0 GB / 16.0 GB",
      "Disk: 250.0 GB free",
    ]);
  } finally {
    await act(() => root.unmount());
  }
});

it("says the exact figures and the stall on tap", async () => {
  state.resources = snapshot();
  const { container, root } = await renderLoad();
  try {
    const [cpu, memory, disk] = [...container.querySelectorAll("button")];
    await act(async () => cpu!.click());
    expect(state.alert).toHaveBeenNthCalledWith(1, "CPU", "42%\n8 CPUs");
    await act(async () => memory!.click());
    expect(state.alert).toHaveBeenNthCalledWith(2, "Memory", "12.0 GB / 16.0 GB\n4.0 GB available");
    await act(async () => disk!.click());
    expect(state.alert).toHaveBeenNthCalledWith(
      3,
      "Disk",
      "250.0 GB free\nWhere T3 Code keeps its data and worktrees",
    );
  } finally {
    await act(() => root.unmount());
  }
});

it("carries a storage stall into the CPU gauge", async () => {
  state.resources = snapshot();
  state.configs = new Map([
    [environmentId, { hostPressure: { ...CALM_HOST_PRESSURE, cpu: "elevated", io: "severe" } }],
  ]);
  const { container, root } = await renderLoad();
  try {
    await act(async () => {
      container.querySelector("button")!.click();
    });
    expect(state.alert).toHaveBeenCalledWith(
      "CPU",
      "42%\nWork waits for a free CPU or for the disk, so agents run slowly.",
    );
  } finally {
    await act(() => root.unmount());
  }
});

it("drops the disk gauge when the server does not report volumes", async () => {
  state.resources = snapshot({ diskFreeBytes: undefined, diskTotalBytes: undefined });
  const { container, root } = await renderLoad();
  try {
    expect([...container.querySelectorAll("button")].map((gauge) => gauge.ariaLabel)).toEqual([
      "CPU: 42%",
      "Memory: 12.0 GB / 16.0 GB",
    ]);
    expect(container.textContent).not.toContain("Disk");
  } finally {
    await act(() => root.unmount());
  }
});

it("says Unavailable while the provider reports no utilization", async () => {
  state.resources = snapshot({ cpuUtilization: null });
  const { container, root } = await renderLoad();
  try {
    expect(container.querySelector("button")!.textContent).toContain("–");
    await act(async () => {
      container.querySelector("button")!.click();
    });
    expect(state.alert).toHaveBeenCalledWith("CPU", "Unavailable\n8 CPUs");
  } finally {
    await act(() => root.unmount());
  }
});

it("shows nothing while the host is unavailable", async () => {
  state.resources = snapshot();
  const { container, root } = await renderLoad({ hostAvailable: false });
  try {
    expect(container.textContent).toBe("");
  } finally {
    await act(() => root.unmount());
  }
});
