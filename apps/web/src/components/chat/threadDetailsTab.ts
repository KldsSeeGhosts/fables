import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";

/** The details pane shows a thread's details, or a Duet's Solo history in their place. */
export type ThreadDetailsView = "details" | "history";

const detailsView = Atom.family((key: string) =>
  Atom.make<ThreadDetailsView>("details").pipe(
    Atom.keepAlive,
    Atom.withLabel(`thread-details-view:${key}`),
  ),
);

export const threadDetailsViewAtom = (threadRef: ScopedThreadRef) =>
  detailsView(scopedThreadKey(threadRef));

/** Opens the side pane on a thread's details, or on `view` in their place. */
export function openThreadDetails(
  threadRef: ScopedThreadRef,
  view: ThreadDetailsView = "details",
): void {
  appAtomRegistry.set(threadDetailsViewAtom(threadRef), view);
  useRightPanelStore.getState().open(threadRef, "captain-brief");
}

/** Opens the side pane on the history of every Solo a Duet delegated. */
export function openSoloHistory(threadRef: ScopedThreadRef): void {
  openThreadDetails(threadRef, "history");
}
