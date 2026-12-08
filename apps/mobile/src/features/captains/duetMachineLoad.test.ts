import {
  CALM_HOST_PRESSURE,
  type HostPressure,
  type HostResourcesSnapshot,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { machineLoadGauges, type MachineLoadGauge } from "./duetMachineLoad";

const GB = 1024 * 1024 * 1024;

function snapshot(overrides: Partial<HostResourcesSnapshot> = {}): HostResourcesSnapshot {
  return {
    sampledAt: 0,
    cpuUtilization: 0.25,
    cpuCount: 8,
    availableMemoryBytes: 4 * GB,
    totalMemoryBytes: 16 * GB,
    ...overrides,
  };
}

function pressure(overrides: Partial<HostPressure> = {}): HostPressure {
  return { ...CALM_HOST_PRESSURE, ...overrides };
}

function gauge<K extends MachineLoadGauge["key"]>(
  gauges: ReadonlyArray<MachineLoadGauge>,
  key: K,
): Extract<MachineLoadGauge, { readonly key: K }> | undefined {
  return gauges.find(
    (gauge): gauge is Extract<MachineLoadGauge, { readonly key: K }> => gauge.key === key,
  );
}

describe("machineLoadGauges", () => {
  it("shows nothing before the server reports", () => {
    expect(machineLoadGauges(null, CALM_HOST_PRESSURE)).toEqual([]);
  });

  it("fills CPU and memory from the server's figures", () => {
    const gauges = machineLoadGauges(snapshot(), CALM_HOST_PRESSURE);
    expect(gauge(gauges, "cpu")).toMatchObject({ fill: 25, tone: "none" });
    expect(gauge(gauges, "memory")).toMatchObject({
      fill: 75,
      tone: "none",
      usedMemoryBytes: 12 * GB,
      totalMemoryBytes: 16 * GB,
      availableMemoryBytes: 4 * GB,
    });
  });

  it("leaves CPU empty while the provider reports no utilization", () => {
    expect(
      gauge(machineLoadGauges(snapshot({ cpuUtilization: null }), CALM_HOST_PRESSURE), "cpu"),
    ).toMatchObject({
      fill: null,
    });
  });

  it("holds the disk gauge while the server reports its volumes", () => {
    const gauges = machineLoadGauges(
      snapshot({ diskFreeBytes: 250 * GB, diskTotalBytes: 1000 * GB }),
      pressure({ disk: "elevated" }),
    );
    expect(gauge(gauges, "disk")).toMatchObject({ fill: 75, tone: "elevated" });
  });

  it("drops the disk gauge when the server does not report volumes", () => {
    expect(gauge(machineLoadGauges(snapshot(), CALM_HOST_PRESSURE), "disk")).toBeUndefined();
  });

  it("lets the CPU row carry the worse of CPU and storage stalls", () => {
    const gauges = machineLoadGauges(snapshot(), pressure({ cpu: "elevated", io: "severe" }));
    expect(gauge(gauges, "cpu")?.tone).toBe("severe");
  });

  it("stays calm with no pressure report", () => {
    const gauges = machineLoadGauges(snapshot(), undefined);
    expect(gauges.every((entry) => entry.tone === "none")).toBe(true);
  });

  it("leaves memory empty while the total is unknown", () => {
    expect(
      gauge(
        machineLoadGauges(
          snapshot({ totalMemoryBytes: 0, availableMemoryBytes: 0 }),
          CALM_HOST_PRESSURE,
        ),
        "memory",
      ),
    ).toMatchObject({ fill: null });
  });
});
