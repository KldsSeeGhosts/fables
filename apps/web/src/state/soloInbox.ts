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
import type { ScopedThreadRef, SoloDecisionTarget } from "@t3tools/contracts";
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

const inbox = Atom.family((index: CaptainAssignmentIndex | null) => {
  const sources = Array.from(index?.byEnvironment.keys() ?? [], (viaEnvironmentId) =>
    createSoloRequestCardsAtom({
      targets: Atom.make(selectInboxSoloTargets(index, viaEnvironmentId)),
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
  if (!live.length) return items;
  const key = (item: CaptainInboxItem) =>
    JSON.stringify([item.threadRef.environmentId, item.threadRef.threadId, item.requestId]);
  const merged = new Map(items.map((item) => [key(item), item]));
  for (const item of live) merged.set(key(item), item);
  return [...merged.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
