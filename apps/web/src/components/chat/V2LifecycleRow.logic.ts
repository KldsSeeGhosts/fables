import type {
  OrchestrationV2RemoteTaskChild,
  OrchestrationV2Subagent,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  captainLocalTaskStatus,
  captainSubagentTaskStatus,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";

import type { RightPanelSurface } from "../../rightPanelStore";

const ACTIVE_SUBAGENT_STATUSES = new Set<OrchestrationV2Subagent["status"]>([
  "pending",
  "running",
  "waiting",
]);

/** Claude can reuse resumed agent ids. Active agents supersede outcomes; settled agents must start after notification. */
export function subagentResumedSince(
  agent: Pick<OrchestrationV2Subagent, "status" | "startedAt">,
  notifiedAt: string,
): boolean {
  if (ACTIVE_SUBAGENT_STATUSES.has(agent.status)) return true;
  if (agent.startedAt === null) return false;
  const notifiedAtMillis = Date.parse(notifiedAt);
  return (
    !Number.isNaN(notifiedAtMillis) && DateTime.toEpochMillis(agent.startedAt) > notifiedAtMillis
  );
}

/** A Solo is selected while its tab is the one open beside the Duet; a linked Solo opens as a linked-thread tab. */
export function soloPanelSelected(
  surface: RightPanelSurface | null,
  threadId: ThreadId | null,
  remote: Pick<OrchestrationV2RemoteTaskChild, "environmentId" | "threadId"> | undefined,
): boolean {
  if (threadId !== null) return surface?.kind === "thread" && surface.threadId === threadId;
  return (
    remote !== undefined &&
    surface?.kind === "linked-thread" &&
    surface.environmentId === remote.environmentId &&
    surface.threadId === remote.threadId
  );
}

/**
 * A Duet timeline Solo's status as the Duet's host records it. Whether this client also reaches
 * a remote Solo's machine does not change the work there, so it never reads as offline.
 */
export function duetTimelineSoloStatus(input: {
  readonly task: Pick<OrchestrationV2Subagent, "status"> &
    Partial<Pick<OrchestrationV2Subagent, "startedAt" | "completedAt" | "updatedAt">>;
  readonly remote: boolean;
  readonly historical: boolean;
  readonly threadId: ThreadId | null;
  readonly shell: Parameters<typeof captainLocalTaskStatus>[0];
}): CaptainTaskStatus {
  if (input.remote || input.historical) return captainSubagentTaskStatus(input.task);
  if (input.threadId !== null && !input.shell) return "unknown";
  return captainLocalTaskStatus(input.shell, input.task);
}
