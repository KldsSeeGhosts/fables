import type {
  OrchestrationV2RemoteTaskChild,
  OrchestrationV2Subagent,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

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
