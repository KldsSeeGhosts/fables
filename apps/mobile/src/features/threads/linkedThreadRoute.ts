import {
  RuntimeRequestId,
  type EnvironmentId,
  type ThreadId,
  type SoloDecisionTarget,
} from "@t3tools/contracts";

export type LinkedDecision = {
  readonly requestId?: RuntimeRequestId;
  readonly decisionTarget?: SoloDecisionTarget;
};

export function linkedDecision(
  request?: string | null,
  decisionTarget?: SoloDecisionTarget,
): LinkedDecision {
  return {
    ...(request ? { requestId: RuntimeRequestId.make(request) } : {}),
    ...(decisionTarget ? { decisionTarget } : {}),
  };
}

export type LinkedThreadRouteParams = LinkedDecision & {
  readonly viaEnvironmentId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly label: string;
  readonly title?: string;
};

/** The route params that open a linked environment's thread read-only. */
export const linkedThreadRouteParams = (
  thread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  linked: { readonly viaEnvironmentId: EnvironmentId; readonly label: string },
  title: string | null,
  decision?: LinkedDecision,
): LinkedThreadRouteParams => ({
  ...linkedDecision(decision?.requestId, decision?.decisionTarget),
  viaEnvironmentId: linked.viaEnvironmentId,
  environmentId: thread.environmentId,
  threadId: thread.threadId,
  label: linked.label,
  ...(title === null ? {} : { title }),
});
