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
  readonly parent: ScopedThreadRef;
  readonly captainId: CaptainId;
  readonly children: ReadonlyArray<EnvironmentThreadShell>;
  readonly assignments: CaptainAssignmentIndex | null;
}): ReadonlyArray<SoloRequestTarget> {
  const { parent, captainId, children, assignments } = input;
  const targets = new Map<string, SoloRequestTarget>();
  for (const child of children) {
    const request = child.source.pendingRuntimeRequest;
    // Side chats stay included: in a Duet this strip replaces the child approvals strip.
    if (request == null || request.userOnly === true || !isAnswerableKind(request.kind)) continue;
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
      assignment.delivery !== "destination_accepted" ||
      assignment.id.includes("scratch:") ||
      assignment.id.includes("route:") ||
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
      const model = snapshot.value.model || target.model;
      for (const approval of approvals) {
        cards.push({
          ...target,
          model,
          linked,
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
          linked,
          state: "question",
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
const lengthKeyed = (value: string) => `${value.length}:${value}`;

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
  const viaEnvironmentId = input.viaEnvironmentId ?? input.parent.environmentId;
  const cacheKey = [
    threadKey(input.parent),
    input.captainId,
    viaEnvironmentId,
    String(soloRequestCardsObjectId(input.children)),
    String(soloRequestCardsObjectId(input.assignments)),
    String(soloRequestCardsObjectId(input.connectionPhase)),
    String(soloRequestCardsObjectId(input.pendingRequests)),
    String(soloRequestCardsObjectId(input.linkedPendingRequests)),
  ]
    .map(lengthKeyed)
    .join("");
  const cached = soloRequestCardsAtomCache.get(cacheKey);
  if (cached !== undefined) {
    soloRequestCardsAtomCache.delete(cacheKey);
    soloRequestCardsAtomCache.set(cacheKey, cached);
    return cached;
  }

  const targets = Atom.make((get) =>
    selectSoloRequestTargets({
      parent: input.parent,
      captainId: input.captainId,
      children: get(input.children),
      assignments: get(input.assignments),
    }),
  );
  const atom = createSoloRequestCardsAtom({
    targets,
    viaEnvironmentId,
    connectionPhase: input.connectionPhase,
    pendingRequests: input.pendingRequests,
    linkedPendingRequests: input.linkedPendingRequests,
  }).pipe(
    Atom.setIdleTTL(15_000),
    Atom.withLabel(
      `environment-data:solo-request-cards:${input.parent.environmentId}:${input.parent.threadId}:${input.captainId}`,
    ),
  );
  soloRequestCardsAtomCache.set(cacheKey, atom);
  if (soloRequestCardsAtomCache.size > SOLO_REQUEST_CARDS_ATOM_CACHE_SIZE) {
    const oldest = soloRequestCardsAtomCache.keys().next().value;
    if (oldest !== undefined) soloRequestCardsAtomCache.delete(oldest);
  }
  return atom;
}
