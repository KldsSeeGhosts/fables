import { CpuIcon, HardDriveIcon, MemoryStickIcon } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  type HostPressureLevel,
  worstHostPressureLevel,
} from "@t3tools/contracts";
import { useGT, plural, part } from "gt-react";
import { useState, type ReactNode } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { UsageMeter, UsageRow, type UsageTone } from "./ThreadDetailsUsage";

const toneOf = (level: HostPressureLevel | undefined): UsageTone =>
  level === "severe" ? "error" : level === "elevated" ? "warning" : null;

const percent = (fraction: number) => Math.round(Math.max(0, Math.min(1, fraction)) * 100);

export function useMachineLoad(environmentId: EnvironmentId) {
  const result = useAtomValue(serverEnvironment.liveHostResources({ environmentId, input: {} }));
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(environmentId),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  // A reconnecting query keeps its last sample, also briefly after it reconnects. Live gauges
  // stay hidden until a sample newer than the one held when the connection dropped arrives.
  const sample = result._tag === "Success" ? result.value : null;
  const [staleSample, setStaleSample] = useState<typeof sample>(null);
  if (!connected && sample !== null && sample !== staleSample) setStaleSample(sample);
  return { snapshot: connected && sample !== staleSample ? sample : null, pressure, connected };
}

type MachineGauge = {
  readonly key: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly fill: number | null;
  readonly tone: UsageTone;
  readonly value: string;
  readonly tooltip: ReactNode;
};

/** CPU, memory and disk on the machine the thread runs on, colored by whether work there stalls. */
export function ThreadDetailsMachineLoad({
  environmentId,
  flat = false,
  hosted = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly flat?: boolean;
  readonly hosted?: boolean;
}) {
  const gt = useGT();
  const { snapshot, pressure } = useMachineLoad(environmentId);
  if (snapshot === null) return null;
  const usedMemory = snapshot.totalMemoryBytes - snapshot.availableMemoryBytes;
  const diskFree = snapshot.diskFreeBytes ?? null;
  const diskTotal = snapshot.diskTotalBytes ?? null;
  // CPU and storage stalls both slow work down, so the CPU row carries the worse of the two.
  const cpuTone =
    pressure === undefined
      ? null
      : toneOf(worstHostPressureLevel({ ...pressure, memory: "none", disk: "none" }));
  const gauges: MachineGauge[] = [
    {
      key: "cpu",
      label: gt({ context: "machine load row label" })`CPU`,
      icon: <CpuIcon aria-hidden />,
      fill: snapshot.cpuUtilization === null ? null : percent(snapshot.cpuUtilization),
      tone: cpuTone,
      value:
        snapshot.cpuUtilization === null ? gt`Unavailable` : `${percent(snapshot.cpuUtilization)}%`,
      tooltip:
        cpuTone === null
          ? gt`${plural(
              { count: snapshot.cpuCount },
              {
                one: part`${{ count: snapshot.cpuCount }} CPU`,
                other: part`${{ count: snapshot.cpuCount }} CPUs`,
              },
            )}`
          : gt`Work waits for a free CPU or for the disk, so agents run slowly.`,
    },
    {
      key: "memory",
      label: gt({ context: "machine load row label" })`Memory`,
      icon: <MemoryStickIcon aria-hidden />,
      fill: snapshot.totalMemoryBytes > 0 ? percent(usedMemory / snapshot.totalMemoryBytes) : null,
      tone: toneOf(pressure?.memory),
      value: `${formatBytes(usedMemory)} / ${formatBytes(snapshot.totalMemoryBytes)}`,
      tooltip:
        pressure?.memory === undefined || pressure.memory === "none"
          ? gt`${{ available: formatBytes(snapshot.availableMemoryBytes) }} available`
          : gt`Agents keep waiting while the system frees up memory.`,
    },
    ...(diskFree !== null && diskTotal !== null && diskTotal > 0
      ? [
          {
            key: "disk",
            label: gt({ context: "machine load row label" })`Disk`,
            icon: <HardDriveIcon aria-hidden />,
            fill: percent((diskTotal - diskFree) / diskTotal),
            tone: toneOf(pressure?.disk),
            value: gt`${{ free: formatBytes(diskFree) }} free`,
            tooltip: gt`Where T3 Code keeps its data and worktrees`,
          },
        ]
      : []),
  ];
  return (
    <ThreadDetailsSection title={gt`Machine load`} variant="static" flat={flat} hosted={hosted}>
      {hosted ? (
        // A Duet's sidebar is narrow: one row of gauges, with the exact figures on hover.
        <div className="grid grid-cols-3 gap-1 px-1.5">
          {gauges.map((gauge) => (
            <MachineLoadGauge key={gauge.key} gauge={gauge} />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-[1rem_minmax(0,1fr)_max-content] gap-x-1.5 px-2">
          {gauges.map((gauge) => (
            <UsageRow
              key={gauge.key}
              meterBelow
              label={gauge.label}
              icon={gauge.icon}
              fill={gauge.fill}
              tone={gauge.tone}
              value={gauge.value}
              tooltip={<span className="text-foreground">{gauge.tooltip}</span>}
            />
          ))}
        </div>
      )}
    </ThreadDetailsSection>
  );
}

function MachineLoadGauge({ gauge }: { readonly gauge: MachineGauge }) {
  const gt = useGT();
  // A meter has to report a value, so a gauge the machine never reported keeps its name alone.
  const meterProps =
    gauge.fill === null
      ? {}
      : {
          role: "meter" as const,
          "aria-valuenow": gauge.fill,
          "aria-valuemin": 0,
          "aria-valuemax": 100,
        };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            tabIndex={0}
            data-machine-gauge={gauge.key}
            aria-label={gt`${{ label: gauge.label }}: ${{ value: gauge.value }}`}
            {...meterProps}
            className="flex min-w-0 cursor-default flex-col gap-1 rounded-lg px-1.5 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        <span className="flex min-w-0 items-center justify-between gap-1 text-caption">
          <span className="truncate text-muted-foreground">{gauge.label}</span>
          <span className="shrink-0 tabular-nums text-foreground">
            {gauge.fill === null ? "–" : `${gauge.fill}%`}
          </span>
        </span>
        <UsageMeter fill={gauge.fill} tone={gauge.tone} />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <span className="block text-foreground">{gauge.value}</span>
        <span className="block text-muted-foreground">{gauge.tooltip}</span>
      </TooltipPopup>
    </Tooltip>
  );
}
