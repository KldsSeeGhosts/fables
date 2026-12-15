import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { CaptainAssignmentCard } from "@t3tools/client-runtime/state/captains";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ScopedThreadRef,
} from "@t3tools/contracts";

export function linkedSoloEvidence(
  row: Pick<CaptainAssignmentCard, "environmentId" | "threadId" | "runId" | "linkedResult">,
  target: ScopedThreadRef,
  projection: OrchestrationV2ThreadProjection,
) {
  const { thread, runs, visibleTurnItems } = projection;
  const { runId, linkedResult } = row;
  if (
    !runId ||
    target.environmentId !== row.environmentId ||
    target.threadId !== row.threadId ||
    thread.id !== row.threadId ||
    !runs.some((run) => run.id === runId && run.threadId === thread.id)
  )
    return null;
  const branch = linkedResult
    ? linkedResult.runId === runId &&
      linkedResult.environmentId === row.environmentId &&
      linkedResult.projectId === thread.projectId
      ? linkedResult.branch
      : null
    : runs.length === 1 && runs[0]?.ordinal === 1
      ? thread.branch
      : null;
  const pullRequests = (thread.pullRequests ?? []).filter((pr) => {
    if (
      !branch ||
      pr.source === "stack-dismissed" ||
      pr.snapshot?.headBranch !== branch ||
      !pr.url.startsWith("https://")
    )
      return false;
    const parsed = sourceControlClients.parseChangeRequestUrl(pr.url)?.link;
    return (
      parsed &&
      (parsed.authority ?? parsed.host) === pr.host &&
      parsed.repository === pr.repository &&
      parsed.number === pr.number
    );
  });
  const patches = visibleTurnItems.flatMap(({ sourceThreadId, sourceItemId, item }) =>
    sourceThreadId === thread.id &&
    item.type === "file_change" &&
    item.runId === runId &&
    item.id === sourceItemId
      ? [item]
      : [],
  );
  return { pullRequests, patches, worktreePath: thread.worktreePath, branch };
}

export type SoloPatch = Extract<OrchestrationV2TurnItem, { type: "file_change" }>;
export function exactSoloDiff(source: SoloPatch, detail: OrchestrationV2TurnItem | null) {
  return detail?.type === "file_change" &&
    detail.id === source.id &&
    detail.threadId === source.threadId &&
    detail.runId === source.runId &&
    detail.nodeId === source.nodeId &&
    detail.fileName === source.fileName
    ? detail.diffStr
    : undefined;
}
