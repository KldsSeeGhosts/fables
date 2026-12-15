import type { OrchestrationV2ConversationMessage, OrchestrationV2Run } from "@t3tools/contracts";

export function captainOriginRun(run: OrchestrationV2Run, runs: readonly OrchestrationV2Run[]) {
  let current = run;
  while (true) {
    const parents = [
      current.manualContinuationOfRunId,
      current.restartContinuationOfRunId,
      current.usageLimitContinuationOfRunId,
    ].filter((id) => id !== undefined);
    if (parents.length === 0) return current;
    if (parents.length !== 1) return undefined;
    const parent = runs.find((candidate) => candidate.id === parents[0]);
    if (!parent || parent.threadId !== run.threadId || parent.ordinal >= current.ordinal) {
      return undefined;
    }
    current = parent;
  }
}

type AuthorityMessage = Pick<
  OrchestrationV2ConversationMessage,
  | "id"
  | "threadId"
  | "runId"
  | "role"
  | "retryOfRunId"
  | "delegatedCompletion"
  | "scheduledTaskId"
  | "senderThreadId"
  | "linkedSender"
>;

export function captainAuthorityMessage<T extends AuthorityMessage>(
  run: OrchestrationV2Run | undefined,
  origin: OrchestrationV2Run | undefined,
  source: T | undefined,
  current: AuthorityMessage | undefined,
) {
  if (
    !run ||
    !origin ||
    !current ||
    current.role !== "user" ||
    current.threadId !== run.threadId ||
    current.runId !== run.id ||
    current.id !== run.userMessageId ||
    !source ||
    source.id !== origin.userMessageId ||
    source.threadId !== origin.threadId ||
    source.runId !== origin.id ||
    source.role !== "user" ||
    source.retryOfRunId ||
    source.delegatedCompletion
  ) {
    return undefined;
  }
  if (
    current.id !== source.id &&
    (current.scheduledTaskId ||
      current.senderThreadId ||
      current.linkedSender ||
      current.retryOfRunId ||
      current.delegatedCompletion)
  ) {
    return undefined;
  }
  return source;
}
