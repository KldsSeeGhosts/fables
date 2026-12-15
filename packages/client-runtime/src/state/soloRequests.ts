import type {
  CaptainId,
  EnvironmentId,
  OrchestrationV2RpcSchemas,
  OrchestrationV2RuntimeRequest,
  ProviderRequestKind,
  RuntimeRequestId,
  ScopedThreadRef,
  SoloDecisionTarget,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";

import type { CaptainAssignmentIndex, CaptainInboxItem } from "./captains.ts";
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
  readonly sourceThreadId?: ScopedThreadRef["threadId"];
  readonly captainId?: CaptainId;
  readonly viaEnvironmentId?: EnvironmentId;
  readonly thread: ScopedThreadRef;
  readonly title: string;
  readonly model: string | null;
  readonly request: RequestSummary | null;
}

type SoloRequestCardContent =
  | { readonly state: "approval"; readonly approval: ThreadPendingApproval }
  | { readonly state: "question"; readonly question: ThreadPendingUserInput }
  | { readonly state: "loading" | "unavailable" };

export type SoloRequestCard = Omit<SoloRequestTarget, "request"> &
  SoloRequestCardContent & {
    readonly request: RequestSummary;
    readonly linked: boolean;
    readonly decisionTarget?: SoloDecisionTarget;
  };

export type SoloRequestStreamUnavailable = SoloRequestTarget & {
  readonly state: "stream-unavailable";
  readonly request: null;
};

export type SoloRequestCardsAtom = Atom.Atom<Array<SoloRequestCard | SoloRequestStreamUnavailable>>;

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
  readonly parent: Pick<ScopedThreadRef, "environmentId"> &
    Partial<Pick<ScopedThreadRef, "threadId">>;
  readonly captainId: CaptainId;
  readonly children: ReadonlyArray<EnvironmentThreadShell>;
  readonly assignments: CaptainAssignmentIndex | null;
}): ReadonlyArray<SoloRequestTarget> {
  const { parent, captainId, children, assignments } = input;
  const targets = new Map<string, SoloRequestTarget>();
  for (const child of children) {
    if (
      child.environmentId !== parent.environmentId ||
      child.lineage.parentThreadId !== parent.threadId
    )
      continue;
    const request = child.source.pendingRuntimeRequest;
    // Side chats stay included: in a Duet this strip replaces the child approvals strip.
    if (request == null || request.userOnly === true || !isAnswerableKind(request.kind)) continue;
    const thread = { environmentId: child.environmentId, threadId: child.id };
    targets.set(threadKey(thread), {
      captainId,
      viaEnvironmentId: parent.environmentId,
      ...(parent.threadId ? { sourceThreadId: parent.threadId } : {}),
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
      assignment.sourceThreadId == null ||
      (parent.threadId !== undefined && assignment.sourceThreadId !== parent.threadId) ||
      (assignment.environmentId === parent.environmentId && request === null) ||
      threadId === null ||
      assignment.delivery !== "destination_accepted" ||
      assignment.id.includes("scratch:") ||
      assignment.id.includes("route:") ||
      assignment.id.startsWith("peer:") ||
      (request === null &&
        (assignment.settlement !== "none" ||
          assignment.execution === "completed" ||
          assignment.execution === "failed" ||
          assignment.execution === "cancelled"))
    )
      continue;
    const ref = { environmentId: assignment.environmentId, threadId };
    const key = threadKey(ref);
    if (targets.has(key)) continue;
    targets.set(key, {
      captainId,
      viaEnvironmentId: parent.environmentId,
      sourceThreadId: assignment.sourceThreadId,
      thread: ref,
      title: assignment.title,
      model: null,
      request:
        request !== null && isAnswerableKind(request.kind)
          ? {
              id: request.id,
              kind: request.kind,
              createdAt: request.createdAt ?? assignment.updatedAt,
            }
          : null,
    });
  }
  return [...targets.values()];
}

type RequestSnapshot = typeof OrchestrationV2RpcSchemas.subscribePendingRequests.output.Type;

export function selectInboxSoloTargets(
  index: CaptainAssignmentIndex | null,
  environmentId: EnvironmentId,
) {
  const targets = new Map<string, SoloRequestTarget>();
  for (const captainId of index?.byEnvironment.get(environmentId)?.keys() ?? []) {
    for (const target of selectSoloRequestTargets({
      parent: { environmentId },
      captainId,
      children: [],
      assignments: index,
    }))
      targets.set(threadKey(target.thread), target);
  }
  return [...targets.values()];
}

export function soloInboxItems(
  cards: ReadonlyArray<SoloRequestCard | SoloRequestStreamUnavailable>,
  index: CaptainAssignmentIndex | null,
): CaptainInboxItem[] {
  return cards.flatMap((card) => {
    if (!card.captainId || !card.viaEnvironmentId || card.request === null) return [];
    const rows = index?.byEnvironment.get(card.viaEnvironmentId)?.get(card.captainId);
    const candidates =
      rows?.filter(
        (row) =>
          row.environmentId === card.thread.environmentId &&
          row.threadId === card.thread.threadId &&
          row.sourceThreadId !== null,
      ) ?? [];
    const runId = card.decisionTarget?.runId;
    const matches = runId ? candidates.filter((row) => row.runId === runId) : candidates;
    const exact =
      matches.length > 1
        ? matches.filter((row) => row.pendingRequest?.id === card.request.id)
        : matches;
    if (candidates.length > 1 && exact.length !== 1) return [];
    const source = exact[0];
    const sourceThreadId = source?.sourceThreadId ?? card.sourceThreadId;
    return [
      {
        kind: card.request.kind === "user_input" ? "input" : "approval",
        environmentId: card.viaEnvironmentId,
        captainId: card.captainId,
        ...(sourceThreadId ? { sourceThreadId } : {}),
        threadRef: card.thread,
        requestId: card.request.id,
        title: source?.title ?? card.title,
        isChild: true,
        createdAt: card.request.createdAt,
        updatedAt: card.request.createdAt,
        ...(card.decisionTarget ? { decisionTarget: card.decisionTarget } : {}),
      },
    ];
  });
}

export function matchSoloDecision(
  cards: ReadonlyArray<SoloRequestCard | SoloRequestStreamUnavailable>,
  opened: SoloDecisionTarget,
) {
  const card = cards.find(
    (entry) =>
      entry.thread.environmentId === opened.environmentId &&
      entry.thread.threadId === opened.threadId &&
      entry.request?.id === opened.requestId,
  );
  if (!card?.request || !card.decisionTarget) return { status: "unavailable" } as const;
  return card.decisionTarget.runId === opened.runId &&
    card.decisionTarget.revision === opened.revision
    ? ({ status: "current", card } as const)
    : ({ status: "changed", card } as const);
}

export function createSoloRequestCardsAtom<E, F>(input: {
  readonly targets: Atom.Atom<ReadonlyArray<SoloRequestTarget>>;
  readonly viaEnvironmentId: EnvironmentId;
  readonly connectionPhase: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  readonly pendingRequests: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Pick<ScopedThreadRef, "threadId">;
  }) => Atom.Atom<AsyncResult.AsyncResult<RequestSnapshot, E>>;
  readonly linkedPendingRequests: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: ScopedThreadRef;
  }) => Atom.Atom<AsyncResult.AsyncResult<RequestSnapshot, F>>;
}) {
  return Atom.make((get) => {
    const cards: Array<SoloRequestCard | SoloRequestStreamUnavailable> = [];
    for (const target of get(input.targets)) {
      const { environmentId, threadId } = target.thread;
      const connected = get(input.connectionPhase(environmentId)) === "connected";
      const remote = environmentId !== input.viaEnvironmentId;
      const linked = remote && !connected;
      const snapshot = linked
        ? get(
            input.linkedPendingRequests({
              environmentId: input.viaEnvironmentId,
              input: { environmentId, threadId },
            }),
          )
        : connected && (remote || target.request !== null)
          ? get(input.pendingRequests({ environmentId, input: { threadId } }))
          : null;
      if (snapshot?._tag !== "Success") {
        if (target.request !== null) {
          cards.push({
            ...target,
            request: target.request,
            linked,
            state: snapshot?._tag === "Initial" ? "loading" : "unavailable",
          });
        } else if (snapshot?._tag === "Failure") {
          cards.push({ ...target, request: null, state: "stream-unavailable" });
        }
        continue;
      }
      const { approvals, userInputs } = derivePendingThreadRequests(snapshot.value);
      const decision = (requestId: RuntimeRequestId) => {
        const decisionTarget = snapshot.value.decisions?.find(
          (entry) =>
            entry.environmentId === environmentId &&
            entry.threadId === threadId &&
            entry.requestId === requestId,
        );
        return decisionTarget &&
          !snapshot.waiting &&
          (!linked || get(input.connectionPhase(input.viaEnvironmentId)) === "connected")
          ? { decisionTarget }
          : {};
      };
      const model = snapshot.value.model || target.model;
      for (const approval of approvals) {
        cards.push({
          ...target,
          model,
          linked,
          state: "approval",
          ...decision(approval.requestId),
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
          linked,
          state: "question",
          ...decision(question.requestId),
          question,
          request: { id: question.requestId, kind: "user_input", createdAt: question.createdAt },
        });
      }
    }
    return cards.sort((a, b) => {
      if (a.request === null) return b.request === null ? 0 : 1;
      if (b.request === null) return -1;
      return (
        Date.parse(a.request.createdAt) - Date.parse(b.request.createdAt) ||
        threadKey(a.thread).localeCompare(threadKey(b.thread)) ||
        a.request.id.localeCompare(b.request.id)
      );
    });
  });
}

const SOLO_REQUEST_CARDS_ATOM_CACHE_SIZE = 32;
const soloRequestCardsAtomCache = new Map<string, SoloRequestCardsAtom>();
const soloRequestCardsObjectIds = new WeakMap<object, number>();
let nextSoloRequestCardsObjectId = 0;

const soloRequestCardsObjectId = (value: object) => {
  let id = soloRequestCardsObjectIds.get(value);
  if (id === undefined) {
    id = ++nextSoloRequestCardsObjectId;
    soloRequestCardsObjectIds.set(value, id);
  }
  return id;
};
export function getSoloRequestCardsAtom<E, F>(input: {
  readonly parent: ScopedThreadRef;
  readonly captainId: CaptainId;
  readonly children: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly assignments: Atom.Atom<CaptainAssignmentIndex | null>;
  readonly viaEnvironmentId?: EnvironmentId;
  readonly connectionPhase: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  readonly pendingRequests: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Pick<ScopedThreadRef, "threadId">;
  }) => Atom.Atom<AsyncResult.AsyncResult<RequestSnapshot, E>>;
  readonly linkedPendingRequests: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: ScopedThreadRef;
  }) => Atom.Atom<AsyncResult.AsyncResult<RequestSnapshot, F>>;
}): SoloRequestCardsAtom {
  const { environmentId, threadId } = input.parent;
  const {
    captainId,
    children,
    assignments,
    connectionPhase,
    pendingRequests,
    linkedPendingRequests,
  } = input;
  const viaEnvironmentId = input.viaEnvironmentId ?? environmentId;
  const cacheKey = JSON.stringify([
    environmentId,
    threadId,
    captainId,
    viaEnvironmentId,
    soloRequestCardsObjectId(children),
    soloRequestCardsObjectId(assignments),
    soloRequestCardsObjectId(connectionPhase),
    soloRequestCardsObjectId(pendingRequests),
    soloRequestCardsObjectId(linkedPendingRequests),
  ]);
  const cached = soloRequestCardsAtomCache.get(cacheKey);
  if (cached !== undefined) {
    soloRequestCardsAtomCache.delete(cacheKey);
    soloRequestCardsAtomCache.set(cacheKey, cached);
    return cached;
  }

  const targets = Atom.make((get) =>
    selectSoloRequestTargets({
      parent: { environmentId, threadId },
      captainId,
      children: get(children),
      assignments: get(assignments),
    }),
  ).pipe(Atom.setIdleTTL(0));
  const atom = createSoloRequestCardsAtom({
    targets,
    viaEnvironmentId,
    connectionPhase,
    pendingRequests,
    linkedPendingRequests,
  }).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`environment-data:solo-request-cards:${environmentId}:${threadId}:${captainId}`),
  );
  soloRequestCardsAtomCache.set(cacheKey, atom);
  if (soloRequestCardsAtomCache.size > SOLO_REQUEST_CARDS_ATOM_CACHE_SIZE) {
    const oldest = soloRequestCardsAtomCache.keys().next().value;
    if (oldest !== undefined) soloRequestCardsAtomCache.delete(oldest);
  }
  return atom;
}

export function soloFailure(error: unknown, linked: boolean) {
  if (typeof error !== "object" || error === null) return "unavailable";
  if ("soloRefusal" in error) {
    const status = error.soloRefusal;
    if (
      status === "changed" ||
      status === "resolved" ||
      status === "denied" ||
      status === "unavailable"
    )
      return status;
  }
  if ("_tag" in error && error._tag === "EnvironmentAuthorizationError") return "denied";
  if (linked && "reason" in error && error.reason === "rejected") return "denied";
  if (linked && "reason" in error && error.reason === "incompatible") return "incompatible";
  // Older direct servers provided only the dispatch detail.
  if (
    !linked &&
    [
      "message" in error && error.message,
      "detail" in error && error.detail,
      "cause" in error && error.cause,
    ].some(
      (text) =>
        text ===
        "The request or its available choices changed. Review the current request before answering.",
    )
  )
    return "changed";
  return "unavailable";
}
