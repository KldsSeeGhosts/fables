import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type {
  CaptainAssignmentIndex,
  CaptainInboxItem,
} from "@t3tools/client-runtime/state/captains";
import {
  createSoloRequestCardsAtom,
  selectInboxSoloTargets,
  soloInboxItems,
} from "@t3tools/client-runtime/state/solo-requests";
import type { ScopedThreadRef, SoloDecisionTarget, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { orchestrationEnvironment } from "./orchestration";
import { environmentPresentations } from "./presentation";

export const soloFocus = Atom.family((key: string) =>
  Atom.make<{ target: SoloDecisionTarget } | null>(null).pipe(
    Atom.setIdleTTL(60_000),
    Atom.withLabel(`solo-focus:${key}`),
  ),
);

export function useFocusSolo(parent: ScopedThreadRef) {
  return useAtomSet(soloFocus(JSON.stringify([parent.environmentId, parent.threadId])));
}

export function soloSource(item: CaptainInboxItem & { sourceThreadId?: ThreadId | null }) {
  return item.sourceThreadId;
}

const inbox = Atom.family((index: CaptainAssignmentIndex | null) => {
  const sources = Array.from(index?.byEnvironment.keys() ?? [], (viaEnvironmentId) =>
    createSoloRequestCardsAtom({
      targets: Atom.make([
        ...selectInboxSoloTargets(index, viaEnvironmentId),
        ...Array.from(index?.byEnvironment.get(viaEnvironmentId)?.values() ?? []).flatMap((rows) =>
          rows.flatMap(
            ({
              environmentId,
              threadId,
              sourceThreadId,
              pendingRequest,
              captainId,
              title,
              updatedAt,
            }) =>
              environmentId === viaEnvironmentId &&
              threadId &&
              sourceThreadId &&
              pendingRequest &&
              pendingRequest.kind !== "auth_refresh" &&
              pendingRequest.kind !== "dynamic_tool_call"
                ? [
                    {
                      viaEnvironmentId,
                      captainId,
                      title,
                      thread: { environmentId, threadId },
                      model: null,
                      request: {
                        id: pendingRequest.id,
                        kind: pendingRequest.kind,
                        createdAt: pendingRequest.createdAt ?? updatedAt,
                      },
                    },
                  ]
                : [],
          ),
        ),
      ]),
      viaEnvironmentId,
      connectionPhase: environmentPresentations.connectionPhaseAtom,
      pendingRequests: orchestrationEnvironment.v2.pendingRequests,
      linkedPendingRequests: orchestrationEnvironment.v2.linkedPendingRequests,
    }).pipe(Atom.setIdleTTL(0)),
  );
  return Atom.make((get) => sources.flatMap((source) => soloInboxItems(get(source)))).pipe(
    Atom.setIdleTTL(0),
  );
});

export function useSoloInbox(index: CaptainAssignmentIndex | null, items: CaptainInboxItem[]) {
  const live = useAtomValue(inbox(index));
  const key = (item: CaptainInboxItem) =>
    JSON.stringify([item.threadRef.environmentId, item.threadRef.threadId, item.requestId]);
  const merged = new Map(items.map((item) => [key(item), item]));
  for (const item of live) merged.set(key(item), item);
  return [...merged.values()]
    .map((item) => {
      if (!item.isChild || soloSource(item)) return item;
      const rows = index?.byEnvironment.get(item.environmentId)?.get(item.captainId);
      const matches = rows?.filter(
        (row) =>
          row.environmentId === item.threadRef.environmentId &&
          row.threadId === item.threadRef.threadId &&
          row.sourceThreadId,
      );
      const source =
        matches?.find((row) => row.pendingRequest?.id === item.requestId) ??
        matches?.find(
          (row) => item.decisionTarget?.runId && row.runId === item.decisionTarget.runId,
        ) ??
        (matches?.length === 1 ? matches[0] : undefined);
      return source ? { ...item, sourceThreadId: source.sourceThreadId } : item;
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
