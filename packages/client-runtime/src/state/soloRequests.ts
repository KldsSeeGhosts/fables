import type {
  CaptainId,
  EnvironmentId,
  OrchestrationV2RpcSchemas,
  OrchestrationV2RuntimeRequest,
  ProviderRequestKind,
  RuntimeRequestId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";

import type { CaptainAssignmentIndex } from "./captains.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  derivePendingThreadRequests,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "./threadRequests.ts";

type SoloRequestKind = ProviderRequestKind | "user_input";
type RequestSummary = {
  readonly id: RuntimeRequestId;
  readonly kind: SoloRequestKind;
  readonly createdAt: string;
};

interface SoloRequestTarget {
  readonly thread: ScopedThreadRef;
  readonly title: string;
  readonly model: string | null;
  readonly request: RequestSummary;
}

type SoloRequestCardContent =
  | { readonly state: "approval"; readonly approval: ThreadPendingApproval }
  | { readonly state: "question"; readonly question: ThreadPendingUserInput }
  | { readonly state: "linked" | "loading" | "unavailable" };

export type SoloRequestCard = SoloRequestTarget & SoloRequestCardContent;

const isAnswerableKind = (kind: OrchestrationV2RuntimeRequest["kind"]): kind is SoloRequestKind =>
  kind !== "auth_refresh" && kind !== "dynamic_tool_call";

export const SOLO_REQUEST_KIND_LABEL = {
  command: msg("Command approval"),
  "file-read": msg("File read approval"),
  "file-change": msg("File change approval"),
  "mcp-elicitation": msg("App access approval"),
  permission: msg("Permission approval"),
  user_input: msg("Question"),
} satisfies Record<SoloRequestKind, string>;

export function selectSoloRequestTargets(input: {
  readonly parent: ScopedThreadRef;
  readonly captainId: CaptainId;
  readonly children: ReadonlyArray<EnvironmentThreadShell>;
  readonly assignments: CaptainAssignmentIndex | null;
}): ReadonlyArray<SoloRequestTarget> {
  const { parent, captainId, children, assignments } = input;
  const targets = new Map<string, SoloRequestTarget>();
  for (const child of children) {
    const request = child.source.pendingRuntimeRequest;
    if (
      child.lineage.sideChat === true ||
      request == null ||
      request.userOnly === true ||
      !isAnswerableKind(request.kind)
    )
      continue;
    const thread = { environmentId: child.environmentId, threadId: child.id };
    targets.set(threadKey(thread), {
      thread,
      title: child.title,
      model: child.modelSelection.model,
      request: {
        id: request.id,
        kind: request.kind,
        createdAt: child.pendingRequestCreatedAt ?? child.updatedAt,
      },
    });
  }
  for (const assignment of assignments?.byEnvironment.get(parent.environmentId)?.get(captainId) ??
    []) {
    const { pendingRequest: request, threadId } = assignment;
    if (
      assignment.sourceThreadId !== parent.threadId ||
      assignment.environmentId === parent.environmentId ||
      threadId === null ||
      request === null ||
      !isAnswerableKind(request.kind)
    )
      continue;
    const ref = { environmentId: assignment.environmentId, threadId };
    const key = threadKey(ref);
    if (targets.has(key)) continue;
    targets.set(key, {
      thread: ref,
      title: assignment.title,
      model: null,
      request: {
        id: request.id,
        kind: request.kind,
        createdAt: request.createdAt ?? assignment.updatedAt,
      },
    });
  }
  return [...targets.values()];
}

type RequestSnapshot = typeof OrchestrationV2RpcSchemas.subscribePendingRequests.output.Type;

export function createSoloRequestCardsAtom<E>(input: {
  readonly targets: Atom.Atom<ReadonlyArray<SoloRequestTarget>>;
  readonly viaEnvironmentId: EnvironmentId;
  readonly connectionPhase: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  readonly pendingRequests: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Pick<ScopedThreadRef, "threadId">;
  }) => Atom.Atom<AsyncResult.AsyncResult<RequestSnapshot, E>>;
}) {
  return Atom.make((get) => {
    const cards: SoloRequestCard[] = [];
    for (const target of get(input.targets)) {
      const { environmentId, threadId } = target.thread;
      if (get(input.connectionPhase(environmentId)) !== "connected") {
        cards.push({
          ...target,
          state: environmentId === input.viaEnvironmentId ? "unavailable" : "linked",
        });
        continue;
      }
      const snapshot = get(input.pendingRequests({ environmentId, input: { threadId } }));
      if (snapshot._tag !== "Success") {
        cards.push({ ...target, state: snapshot._tag === "Initial" ? "loading" : "unavailable" });
        continue;
      }
      const { approvals, userInputs } = derivePendingThreadRequests(snapshot.value);
      const model = snapshot.value.model || target.model;
      for (const approval of approvals) {
        cards.push({
          ...target,
          model,
          state: "approval",
          approval,
          request: {
            id: approval.requestId,
            kind: approval.requestKind,
            createdAt: approval.createdAt,
          },
        });
      }
      for (const question of userInputs) {
        cards.push({
          ...target,
          model,
          state: "question",
          question,
          request: { id: question.requestId, kind: "user_input", createdAt: question.createdAt },
        });
      }
    }
    return cards.sort(
      (a, b) =>
        Date.parse(a.request.createdAt) - Date.parse(b.request.createdAt) ||
        threadKey(a.thread).localeCompare(threadKey(b.thread)) ||
        a.request.id.localeCompare(b.request.id),
    );
  });
}
