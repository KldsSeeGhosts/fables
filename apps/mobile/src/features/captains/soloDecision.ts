import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import {
  matchSoloDecision,
  type SoloRequestCard,
} from "@t3tools/client-runtime/state/solo-requests";
import type { SoloDecisionResult, SoloDecisionTarget } from "@t3tools/contracts";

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
