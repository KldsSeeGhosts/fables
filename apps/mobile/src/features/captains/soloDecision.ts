import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import {
  matchSoloDecision,
  type SoloRequestCard,
} from "@t3tools/client-runtime/state/solo-requests";
import type {
  OrchestrationV2RpcSchemas,
  SoloDecisionResult,
  SoloDecisionTarget,
} from "@t3tools/contracts";

export type SoloReceipt = NonNullable<
  typeof OrchestrationV2RpcSchemas.subscribePendingRequests.output.Type.recentAnswers
>[number];

export function receiptLines(
  receipt: Pick<SoloReceipt, "questions" | "prompt" | "decisionLabel"> & {
    request: Pick<SoloReceipt["request"], "answers" | "decision">;
  },
) {
  const { request, questions, prompt, decisionLabel } = receipt;
  if (request.decision)
    return [{ id: request.decision, prompt, choice: decisionLabel, decision: request.decision }];
  return (
    questions ??
    Object.keys(request.answers ?? {}).map((id) => ({ id, question: undefined, options: [] }))
  ).map(({ id, question, options }) => {
    const answer = request.answers?.[id];
    const values: unknown[] = Array.isArray(answer) ? answer : [answer];
    const choice = values
      .flatMap((value) =>
        typeof value === "string"
          ? [options.find((opt) => (opt.value ?? opt.label) === value)?.label ?? value]
          : [],
      )
      .join(", ");
    return { id, prompt: question, choice, decision: undefined };
  });
}

export function matchesSoloRun(
  run: SoloDecisionTarget["runId"],
  source: SoloDecisionTarget["runId"],
  uniqueThread: boolean,
) {
  return source === null ? uniqueThread : source === run;
}

export type Drafts = Record<string, PendingUserInputDraftAnswer>;
export type DecisionState = {
  opened?: SoloDecisionTarget;
  drafts?: Drafts;
  status?: "sending" | SoloDecisionResult["status"];
  choice?: string;
};

export function soloDecision(
  card: SoloRequestCard,
  state: DecisionState,
  initial: SoloDecisionTarget | undefined,
  permitted: boolean,
) {
  const opened = state.opened ?? initial;
  const match = opened ? matchSoloDecision([card], opened) : null;
  const changed =
    match?.status === "changed" || state.status === "changed" || state.status === "unavailable";
  const available =
    match?.status === "current" &&
    (card.state === "approval"
      ? card.approval.responseCapability === "live"
      : card.state === "question" && card.question.responseCapability !== "not_resumable");
  const review =
    changed &&
    permitted &&
    card.decisionTarget &&
    state.status !== "sending" &&
    (state.status !== "changed" || match?.status === "changed")
      ? { opened: card.decisionTarget, ...(state.drafts ? { drafts: state.drafts } : {}) }
      : null;
  return {
    opened,
    changed,
    available,
    review,
    sendTarget: permitted && available && !changed && !state.status ? opened : null,
  };
}
