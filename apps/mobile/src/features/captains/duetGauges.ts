import {
  type HostPressure,
  type HostPressureLevel,
  type HostResourcesSnapshot,
  worstHostPressureLevel,
} from "@t3tools/contracts";

/** One gauge of the machine's load: where it fills, whether work stalls there, and the raw figures. */
export type MachineLoadGauge =
  | {
      readonly key: "cpu";
      /** Percent used, 0–100, or null while the provider reports no utilization. */
      readonly fill: number | null;
      /** The worse of CPU and storage stalls; "none" when calm or unreported. */
      readonly tone: HostPressureLevel;
      readonly cpuUtilization: number | null;
      readonly cpuCount: number;
    }
  | {
      readonly key: "memory";
      readonly fill: number | null;
      readonly tone: HostPressureLevel;
      readonly usedMemoryBytes: number;
      readonly totalMemoryBytes: number;
      readonly availableMemoryBytes: number;
    }
  | {
      readonly key: "disk";
      readonly fill: number;
      readonly tone: HostPressureLevel;
      readonly diskFreeBytes: number;
      readonly diskTotalBytes: number;
    };

const percent = (fraction: number) => Math.round(Math.max(0, Math.min(1, fraction)) * 100);

const toneOf = (level: HostPressureLevel | undefined): HostPressureLevel => level ?? "none";

/**
 * CPU, memory and disk on the machine the Duet runs on, colored by whether work there stalls.
 * The same mapping the desktop details card uses: the CPU row carries the worse of CPU and
 * storage stalls, and a disk gauge only exists while the server reports its volumes.
 */
export function machineLoadGauges(
  snapshot: HostResourcesSnapshot | null,
  pressure: HostPressure | undefined,
): ReadonlyArray<MachineLoadGauge> {
  if (snapshot === null) return [];
  const usedMemory = snapshot.totalMemoryBytes - snapshot.availableMemoryBytes;
  const diskFree = snapshot.diskFreeBytes ?? null;
  const diskTotal = snapshot.diskTotalBytes ?? null;
  // CPU and storage stalls both slow work down, so the CPU row carries the worse of the two.
  const cpuTone =
    pressure === undefined
      ? "none"
      : toneOf(worstHostPressureLevel({ ...pressure, memory: "none", disk: "none" }));
  const gauges: MachineLoadGauge[] = [
    {
      key: "cpu",
      fill: snapshot.cpuUtilization === null ? null : percent(snapshot.cpuUtilization),
      tone: cpuTone,
      cpuUtilization: snapshot.cpuUtilization,
      cpuCount: snapshot.cpuCount,
    },
    {
      key: "memory",
      fill: snapshot.totalMemoryBytes > 0 ? percent(usedMemory / snapshot.totalMemoryBytes) : null,
      tone: toneOf(pressure?.memory),
      usedMemoryBytes: usedMemory,
      totalMemoryBytes: snapshot.totalMemoryBytes,
      availableMemoryBytes: snapshot.availableMemoryBytes,
    },
  ];
  if (diskFree !== null && diskTotal !== null && diskTotal > 0) {
    gauges.push({
      key: "disk",
      fill: percent((diskTotal - diskFree) / diskTotal),
      tone: toneOf(pressure?.disk),
      diskFreeBytes: diskFree,
      diskTotalBytes: diskTotal,
    });
  }
  return gauges;
}
