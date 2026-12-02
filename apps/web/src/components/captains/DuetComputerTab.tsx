/* oxlint-disable t3code/no-dot-separated-text -- The approved Machine subtitle shows connection, OS and core count together. */
import {
  worstHostPressureLevel,
  type HostPressureLevel,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  CodeXmlIcon,
  CpuIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GitCompareArrowsIcon,
  HardDriveIcon,
  LaptopIcon,
  MemoryStickIcon,
  MonitorIcon,
  SlidersHorizontalIcon,
} from "lucide-react";

import { useDiffPanelStore } from "../../diffPanelStore";
import { editorLabelForPlatform } from "../../editorLabels";
import { usePreferredEditor } from "../../editorPreferences";
import { useThreadChatBridge } from "../../layout/threadSurfaceBridge";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { basenameOfPath } from "../../pierre-icons";
import { useRightPanelStore } from "../../rightPanelStore";
import { useProject, useQuietThreadShell } from "../../state/entities";
import { useEnvironment, useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { useMachineLoad } from "../chat/ThreadDetailsMachineLoad";
import { MiddleTruncate } from "../ui/middle-truncate";
import {
  DuetProfileCard,
  DuetProfileNote,
  DuetProfileRow,
  DuetProfileSection,
  DuetProfileStatusLine,
  DuetProfileTile,
} from "./DuetProfileCards";

const EMPTY_EDITORS = [] as const;

export function DuetComputerTab({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { environmentId } = threadRef;
  const environment = useEnvironment(environmentId);
  const { environments } = useEnvironments();
  const bridge = useThreadChatBridge(threadRef);
  const load = useMachineLoad(environmentId);
  const phase = environment?.connection.phase;
  const machine = environment?.label ?? environmentId;
  const platform = environment?.serverConfig?.environment.platform;
  const connecting = phase === "connecting" || phase === "reconnecting";
  const label = load.connected ? gt("Online") : connecting ? gt("Connecting") : gt("Offline");
  const cpus = load.snapshot?.cpuCount;
  const os =
    platform?.os === "darwin"
      ? "macOS"
      : platform?.os === "windows"
        ? "Windows"
        : platform?.os === "linux"
          ? "Linux"
          : platform?.os;
  const machineInfo =
    cpus === undefined
      ? os
      : os
        ? gt("{os} · {count, plural, one {{count} CPU} other {{count} CPUs}}", { os, count: cpus })
        : gt("{count, plural, one {{count} CPU} other {{count} CPUs}}", { count: cpus });
  const MachineIcon = platform?.machine === "laptop" ? LaptopIcon : MonitorIcon;
  return (
    <>
      <DuetProfileSection title={gt("Machine")}>
        <DuetProfileCard>
          <DuetProfileRow
            className="min-h-[60px]"
            icon={
              <DuetProfileTile size="machine">
                <MachineIcon className="size-[18px]" />
              </DuetProfileTile>
            }
            title={machine}
            subtitle={
              <DuetProfileStatusLine
                status={load.connected ? "done" : connecting ? "working" : "offline"}
              >
                <span className="text-muted-foreground">
                  {machineInfo
                    ? gt("{status} · {machineInfo}", { status: label, machineInfo })
                    : label}
                </span>
              </DuetProfileStatusLine>
            }
            disabled={!load.connected}
            onClick={environments.length > 1 ? bridge?.openMachinePicker : undefined}
          />
        </DuetProfileCard>
      </DuetProfileSection>
      <MachineLoad machine={machine} load={load} />
      <Workspace threadRef={threadRef} connected={load.connected} />
    </>
  );
}

function memoryUsage(usedBytes: number, totalBytes: number) {
  const used = formatBytes(usedBytes);
  const total = formatBytes(totalBytes);
  const unit = total.slice(total.lastIndexOf(" "));
  return `${used.endsWith(unit) ? used.slice(0, -unit.length) : used} / ${total}`;
}

function MachineLoad({
  machine,
  load,
}: {
  machine: string;
  load: ReturnType<typeof useMachineLoad>;
}) {
  const gt = useGT();
  const { snapshot, pressure, connected } = load;
  const memoryUsed = snapshot ? snapshot.totalMemoryBytes - snapshot.availableMemoryBytes : 0;
  const cpu = snapshot?.cpuUtilization ?? null;
  const diskFree = snapshot?.diskFreeBytes ?? null;
  const diskTotal = snapshot?.diskTotalBytes ?? null;
  const rows = [
    {
      label: gt("CPU", { $context: "machine load row label" }),
      icon: CpuIcon,
      pressure: pressure && worstHostPressureLevel({ ...pressure, memory: "none", disk: "none" }),
      fill: cpu,
      value: cpu === null ? gt("Unavailable") : `${Math.round(cpu * 100)}%`,
    },
    {
      label: gt("Memory", { $context: "machine load row label" }),
      icon: MemoryStickIcon,
      pressure: pressure?.memory,
      fill:
        snapshot && snapshot.totalMemoryBytes > 0 ? memoryUsed / snapshot.totalMemoryBytes : null,
      value: snapshot ? memoryUsage(memoryUsed, snapshot.totalMemoryBytes) : gt("Unavailable"),
    },
    {
      label: gt("Disk", { $context: "machine load row label" }),
      icon: HardDriveIcon,
      pressure: pressure?.disk,
      fill:
        diskFree !== null && diskTotal !== null && diskTotal > 0
          ? (diskTotal - diskFree) / diskTotal
          : null,
      value:
        diskFree === null ? gt("Unavailable") : gt("{free} free", { free: formatBytes(diskFree) }),
    },
  ] satisfies ReadonlyArray<{
    label: string;
    icon: typeof CpuIcon;
    pressure: HostPressureLevel | undefined;
    fill: number | null;
    value: string;
  }>;
  const worst =
    rows.find((row) => row.pressure === "severe") ??
    rows.find((row) => row.pressure === "elevated");
  return (
    <DuetProfileSection
      title={gt("Load")}
      detail={
        connected && snapshot && worst
          ? gt("{resource} is under pressure", { resource: worst.label })
          : null
      }
    >
      <DuetProfileCard>
        {!connected ? (
          <DuetProfileNote>
            {gt("Live load is unavailable while {machine} is offline.", { machine })}
          </DuetProfileNote>
        ) : snapshot === null ? (
          <DuetProfileNote role="status">{gt("Waiting for a live load sample…")}</DuetProfileNote>
        ) : (
          <div className="py-1.5">
            {rows.map(({ label, icon: Icon, fill, value, pressure }) => (
              <div
                key={label}
                className="grid h-[34px] grid-cols-[18px_minmax(0,58px)_minmax(12px,1fr)_minmax(0,92px)] items-center gap-2 px-3 text-meta"
              >
                <Icon aria-hidden className="size-3.5 text-muted-foreground" />
                <span className="truncate">{label}</span>
                <span aria-hidden className="h-1 overflow-hidden rounded-full bg-(--duet-track)">
                  {fill === null ? null : (
                    <span
                      className={cn(
                        "block h-full rounded-full",
                        pressure === "severe"
                          ? "bg-error-foreground"
                          : pressure === "elevated"
                            ? "bg-(--duet-needs-input,var(--warning-foreground))"
                            : "bg-foreground/55",
                      )}
                      style={{ width: `${Math.max(0, Math.min(1, fill)) * 100}%` }}
                    />
                  )}
                </span>
                <span className="truncate text-end text-muted-foreground tabular-nums">
                  {value}
                </span>
              </div>
            ))}
          </div>
        )}
      </DuetProfileCard>
    </DuetProfileSection>
  );
}

function Workspace({ threadRef, connected }: { threadRef: ScopedThreadRef; connected: boolean }) {
  const gt = useGT();
  const { environmentId } = threadRef;
  const thread = useQuietThreadShell(threadRef);
  const project = useProject(thread ? { environmentId, projectId: thread.projectId } : null);
  const bridge = useThreadChatBridge(threadRef);
  const environment = useEnvironment(environmentId);
  const [editor] = usePreferredEditor(environment?.serverConfig?.availableEditors ?? EMPTY_EDITORS);
  const path = thread?.worktreePath ?? project?.workspaceRoot;
  const { data: git } = useEnvironmentQuery(
    connected && path ? vcsEnvironment.status({ environmentId, input: { cwd: path } }) : null,
  );
  if (thread === null || path === undefined) return null;
  const openDetails = () =>
    useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", true);
  const openBranch = bridge?.openWorkspaceBranch;
  const icon = "size-4";
  return (
    <DuetProfileSection title={gt("Workspace")}>
      <DuetProfileCard>
        <DuetProfileRow
          icon={<GitBranchIcon aria-hidden className={icon} />}
          title={gt("Branch")}
          subtitle={thread.branch ?? gt("Unavailable")}
          onClick={openBranch}
          disabled={!connected}
        />
        <DuetProfileRow
          icon={<FolderTreeIcon aria-hidden className={icon} />}
          title={thread.worktreePath ? basenameOfPath(thread.worktreePath) : gt("Current checkout")}
          subtitle={
            <span className="font-mono text-caption">
              <MiddleTruncate value={path} />
            </span>
          }
          onClick={openBranch}
          disabled={!connected}
        />
        {git?.isRepo ? (
          <DuetProfileRow
            icon={<GitCompareArrowsIcon aria-hidden className={icon} />}
            title={gt("Changes")}
            detail={
              <span className="flex gap-2 tabular-nums">
                <span className="text-(--duet-ready-text,var(--success-foreground))">
                  +{git.workingTree.insertions}
                </span>
                <span className="text-error-foreground">−{git.workingTree.deletions}</span>
              </span>
            }
            disabled={!connected}
            onClick={() => {
              useDiffPanelStore.getState().selectGitScope(threadRef, "unstaged");
              useRightPanelStore.getState().open(threadRef, "diff");
            }}
          />
        ) : null}
        {bridge && editor ? (
          <DuetProfileRow
            icon={<CodeXmlIcon aria-hidden className={icon} />}
            title={gt("Open in")}
            detail={editorLabelForPlatform(editor, navigator.platform)}
            disabled={!connected}
            onClick={openDetails}
          />
        ) : null}
        {bridge ? (
          <DuetProfileRow
            className="min-h-10"
            icon={<SlidersHorizontalIcon aria-hidden className={icon} />}
            title={
              <span className="text-meta text-muted-foreground">
                {gt("All workspace controls")}
              </span>
            }
            disabled={!connected}
            onClick={openDetails}
          />
        ) : null}
      </DuetProfileCard>
    </DuetProfileSection>
  );
}
