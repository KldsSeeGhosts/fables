import {
  formatSubagentDisplayTitle,
  resolveSubagentMetadata,
  subagentCardDetail,
  subagentDetailPreview,
} from "@t3tools/client-runtime/state/subagent-display";
import {
  isActiveSubagentStatus,
  promptTitle,
  type RuntimeSubagent,
  type SubagentWorkflowGroup,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { REASONING_EFFORT_OPTION_IDS } from "@t3tools/client-runtime/state/thread-execution";
import {
  isActiveDuetSoloStatus,
  type CaptainTaskRow,
} from "@t3tools/client-runtime/state/captain-tasks";
import {
  duetOtherTurnSubagents,
  isDuetOtherAgent,
  resolveSubagentPillSegment,
  type SubagentPillSegment,
  type ThreadTurnSubagents,
} from "@t3tools/client-runtime/state/thread-subagents";
import type { OrchestrationV2Subagent, ServerProvider } from "@t3tools/contracts";
import { copySorted } from "@t3tools/shared/Array";
import { resolveSelectableModel } from "@t3tools/shared/model";
import { msg, plural, part } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

export interface ThreadAgentsPillSegment extends SubagentPillSegment {
  readonly accessibilityHint: string;
  /** Tints the pill's icon while something it counts waits on the user. */
  readonly tint?: string | undefined;
}

/** A Duet's Solos, counted the way its header counted them. */
export interface DuetSolosCounts {
  readonly active: number;
  readonly needsInput: number;
}

export function resolveThreadAgentsPillSegment(
  input: {
    readonly turn: ThreadTurnSubagents | null;
    /** The Duet this thread is the conversation of, or null for every other thread. */
    readonly duet: DuetSolosCounts | null;
    /** The Duet token the pill's icon takes while a Solo waits on the user. */
    readonly needsInputTint?: string | undefined;
  },
  resolve: MessageResolver = m,
): ThreadAgentsPillSegment | null {
  const { turn, duet } = input;
  // A Duet's Solos join the roster the pill counts, so the pill agrees with the sheet it opens.
  const others = duet === null ? turn : duetOtherTurnSubagents(turn);
  const solos = duet?.active ?? 0;
  const live = (others?.liveCount ?? 0) + solos;
  const total = (others?.subagents.length ?? 0) + solos;
  // Every active Solo is live, so Solos alone always read as work in progress.
  const agents =
    solos > 0
      ? {
          label: `${live}/${total}`,
          accessibilityLabel: resolve(
            msg`${plural(
              { total },
              {
                one: part`${{ live }} of ${{ total }} agent working`,
                other: part`${{ live }} of ${{ total }} agents working`,
              },
            )}`,
          ),
        }
      : resolveSubagentPillSegment(others, resolve);
  if (agents === null) return null;
  const opened = resolve(msg`Open agents, ${{ agents: agents.accessibilityLabel }}`);
  const needsInput = duet?.needsInput ?? 0;
  return {
    label: agents.label,
    accessibilityLabel:
      needsInput > 0
        ? resolve(
            msg`${{ agents: opened }}, ${plural(
              { count: needsInput },
              {
                one: part`${{ count: needsInput }} Solo needs you`,
                other: part`${{ count: needsInput }} Solos need you`,
              },
            )}`,
          )
        : opened,
    accessibilityHint: resolve(msg("Opens this turn's subagents")),
    tint: needsInput > 0 ? (input.needsInputTint ?? undefined) : undefined,
  };
}

/**
 * What the Agents sheet lists. A Duet's Solos list only the rows the pill counts; finished ones
 * fold into the profile's Lineage.
 */
export function threadAgentsSheetList(input: {
  readonly solos: { readonly rows: ReadonlyArray<CaptainTaskRow> } | null;
  readonly turn: Pick<ThreadTurnSubagents, "subagents"> | null;
}) {
  const otherAgents = input.turn?.subagents ?? [];
  if (input.solos === null) {
    return { subagents: otherAgents, shellRows: [], finishedSolos: 0 };
  }
  const rows = input.solos.rows.filter(({ status }) => isActiveDuetSoloStatus(status));
  const projected = rows.flatMap(({ subagent }) => (subagent == null ? [] : [subagent]));
  const projectedIds = new Set(projected.map((agent) => agent.id));
  return {
    subagents: [
      ...projected,
      ...otherAgents.filter((agent) => isDuetOtherAgent(agent) && !projectedIds.has(agent.id)),
    ],
    shellRows: rows.filter(({ subagent }) => subagent == null),
    finishedSolos: input.solos.rows.length - rows.length,
  };
}

export type SubagentRowTone = "working" | "completed" | "failed" | "stopped";

export function orderAgentsSheetRows<T extends Pick<OrchestrationV2Subagent, "status">>(
  subagents: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return copySorted(
    subagents,
    (left, right) =>
      Number(isActiveSubagentStatus(right.status)) - Number(isActiveSubagentStatus(left.status)),
  );
}

export interface SubagentRowPresentation {
  readonly title: string;
  readonly detail: string | null;
  readonly statusLabel: string;
  readonly tone: SubagentRowTone;
  readonly live: boolean;
  readonly canOpenThread: boolean;
  /** The linked environment the task runs in, when it runs in one. */
  readonly runsOn: string | null;
}

function rowTitle(
  subagent: Pick<OrchestrationV2Subagent, "title" | "prompt">,
  resolve: MessageResolver,
): string {
  const title = subagent.title?.trim();
  if (title) return formatSubagentDisplayTitle(title);
  const prompt = subagent.prompt.trim();
  if (prompt.length === 0) return resolve(msg("Subagent"));
  return promptTitle(prompt);
}

function rowTone(status: OrchestrationV2Subagent["status"]): SubagentRowTone {
  if (isActiveSubagentStatus(status)) return "working";
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  return "stopped";
}

function rowStatusLabel(
  status: OrchestrationV2Subagent["status"],
  resolve: MessageResolver,
): string {
  switch (status) {
    case "pending":
    case "running":
      return resolve(msg({ context: "agent status" })`Working`);
    case "waiting":
      return resolve(msg({ context: "agent status" })`Waiting`);
    case "idle":
      return resolve(msg({ context: "agent status" })`Idle`);
    case "completed":
      return resolve(msg({ context: "agent status" })`Completed`);
    case "failed":
      return resolve(msg({ context: "agent status" })`Failed`);
    case "cancelled":
      return resolve(msg({ context: "agent status" })`Cancelled`);
    case "interrupted":
      return resolve(msg({ context: "agent status" })`Interrupted`);
  }
}

export function resolveSubagentRowPresentation(
  subagent: Pick<
    OrchestrationV2Subagent,
    "title" | "prompt" | "status" | "progress" | "result" | "childThreadId" | "remoteChild"
  >,
  canOpenRemote = false,
  resolve: MessageResolver = m,
): SubagentRowPresentation {
  const live = isActiveSubagentStatus(subagent.status);
  return {
    title: rowTitle(subagent, resolve),
    detail: subagentDetailPreview(subagent),
    statusLabel: rowStatusLabel(subagent.status, resolve),
    tone: rowTone(subagent.status),
    live,
    canOpenThread:
      subagent.childThreadId !== null || (subagent.remoteChild !== undefined && canOpenRemote),
    runsOn: subagent.remoteChild?.label ?? null,
  };
}

export type WorkflowRailTone = SubagentRowTone | "queued";

export interface WorkflowRailItem {
  readonly key: string;
  readonly title: string;
  readonly members: ReadonlyArray<RuntimeSubagent>;
  readonly completedCount: number;
  readonly tone: WorkflowRailTone;
}

function railTone(members: ReadonlyArray<RuntimeSubagent>): WorkflowRailTone {
  if (members.every((member) => member.status === "pending")) return "queued";
  if (members.some((member) => isActiveSubagentStatus(member.status) || member.status === "idle")) {
    return "working";
  }
  if (members.some((member) => member.status === "failed")) return "failed";
  return members.every((member) => member.status === "completed") ? "completed" : "stopped";
}

export function workflowRail(
  group: SubagentWorkflowGroup,
  resolve: MessageResolver = m,
): ReadonlyArray<WorkflowRailItem> {
  const items = group.phases.map((phase) => ({
    key: String(phase.index),
    title: phase.title,
    members: phase.members,
  }));
  if (group.unphasedMembers.length > 0) {
    items.push({
      key: "unphased",
      title:
        items.length === 0
          ? resolve(msg("Agents"))
          : resolve(msg({ context: "group of agents outside any workflow phase" })`Other`),
      members: group.unphasedMembers,
    });
  }
  return items.map((item) => ({
    ...item,
    completedCount: item.members.filter((member) => member.status === "completed").length,
    tone: railTone(item.members),
  }));
}

export function nextWorkflowSelection(
  rail: ReadonlyArray<WorkflowRailItem>,
  selected: string | null,
  tapped?: string,
): string | null {
  const open = rail.some((item) => item.key === selected) ? selected : null;
  if (tapped !== undefined) return tapped === open ? null : tapped;
  if (open !== null) return null;
  const filled = rail.filter((item) => item.members.length > 0);
  return (
    (
      filled.find((item) => item.tone === "working") ??
      filled.find((item) => item.tone === "failed") ??
      filled.at(-1)
    )?.key ?? null
  );
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function workflowMemberMetadata(
  member: Pick<RuntimeSubagent, "model" | "effort" | "speed">,
  provider: Pick<ServerProvider, "driver" | "models"> | undefined,
  resolve: MessageResolver = m,
) {
  const model = member.model?.trim()
    ? resolveSubagentMetadata({ model: member.model, provider }, resolve).modelLabel
    : null;
  const slug = provider
    ? resolveSelectableModel(provider.driver, member.model, provider.models)
    : null;
  const effortChoice = provider?.models
    .find((candidate) => candidate.slug === slug)
    ?.capabilities?.optionDescriptors?.flatMap((descriptor) =>
      descriptor.type === "select" &&
      (descriptor.role === "reasoning" || REASONING_EFFORT_OPTION_IDS.includes(descriptor.id))
        ? descriptor.options
        : [],
    )
    .find((option) => option.id === member.effort);
  return {
    model,
    effort: member.effort ? (effortChoice?.label ?? capitalize(member.effort)) : null,
    speed: member.speed ? capitalize(member.speed) : null,
    fast: member.speed === "fast",
  };
}

export function workflowMemberDetail(
  member: Pick<RuntimeSubagent, "status" | "progress" | "result" | "error">,
) {
  return {
    detail: subagentCardDetail(subagentDetailPreview(member)),
    error: member.status === "failed" ? subagentCardDetail(member.error) : null,
  };
}
