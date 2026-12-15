import { Atom } from "effect/reactivity";
import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import {
  matchSoloDecision,
  type SoloRequestCard,
} from "@t3tools/client-runtime/state/solo-requests";
import type {
  OrchestrationV2RpcSchemas,
  ProviderApprovalDecision,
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
  status?: "sending" | "incompatible" | SoloDecisionResult["status"];
  choice?: string;
  peerLabel?: string;
};

const decisions = Atom.family((key: string) =>
  Atom.make<DecisionState>({}).pipe(Atom.setIdleTTL("30 minutes"), Atom.withLabel(key)),
);

export function decisionState(
  via: string,
  thread: Pick<SoloDecisionTarget, "environmentId" | "threadId">,
  requestId: string,
) {
  return decisions(JSON.stringify([via, thread.environmentId, thread.threadId, requestId]));
}

export function soloFailure(error: unknown, linked: boolean) {
  if (typeof error === "object" && error !== null) {
    if (linked && "reason" in error && error.reason === "incompatible") return "incompatible";
    const stale =
      "The request or its available choices changed. Review the current request before answering.";
    if (
      !linked &&
      [
        "message" in error && error.message,
        "detail" in error && error.detail,
        "cause" in error && error.cause,
      ].some((text) => typeof text === "string" && text.includes(stale))
    )
      return "changed";
  }
  return "unavailable";
}

export function soloApprovalAllowed(
  decision: ProviderApprovalDecision,
  linked: boolean,
): decision is Exclude<ProviderApprovalDecision, "acceptAlways"> {
  return decision !== "acceptAlways" && (!linked || decision !== "acceptForSession");
}

export function soloDecision(
  card: SoloRequestCard,
  state: DecisionState,
  initial: SoloDecisionTarget | undefined,
  permitted: boolean,
) {
  const opened = state.opened ?? initial;
  const match = opened ? matchSoloDecision([card], opened) : null;
  const changed = match?.status === "changed" || state.status === "changed";
  const available =
    match?.status === "current" &&
    (card.state === "approval"
      ? card.approval.responseCapability === "live"
      : card.state === "question" && card.question.responseCapability !== "not_resumable");
  const review =
    (changed || state.status === "unavailable" || state.status === "incompatible") &&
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
