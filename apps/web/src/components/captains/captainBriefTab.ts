import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useRightPanelStore } from "../../rightPanelStore";

/** The Duet sidebar opens on its activity ("now"); "history" lists every Solo it has delegated. */
export type DuetProfileTab = "now" | "workspace" | "library";
export type DuetSidebarView = DuetProfileTab | "history";

const sidebarView = Atom.family((key: string) =>
  Atom.make<DuetSidebarView>("now").pipe(
    Atom.keepAlive,
    Atom.withLabel(`duet-sidebar-view:${key}`),
  ),
);

export const duetSidebarViewAtom = (threadRef: ScopedThreadRef) =>
  sidebarView(scopedThreadKey(threadRef));

/** Opens the Duet sidebar on its profile, on `tab` when given. */
export function openDuetProfile(threadRef: ScopedThreadRef, tab?: DuetProfileTab): void {
  const view = duetSidebarViewAtom(threadRef);
  if (tab !== undefined) appAtomRegistry.set(view, tab);
  else if (appAtomRegistry.get(view) === "history") appAtomRegistry.set(view, "now");
  useRightPanelStore.getState().open(threadRef, "captain-brief");
}

/** A Duet's details moved from the canvas to its sidebar; a flag left from before would
 * draw a second card on the canvas whenever the sidebar closes. */
export function closeCanvasDetails(threadRef: ScopedThreadRef): void {
  const store = useRightPanelStore.getState();
  store.setThreadPanelOpen(threadRef, "inline", false);
  store.setThreadPanelOpen(threadRef, "popover", false);
}

/** Shows the Duet sidebar's Workspace tab, which hosts the thread details card. */
export function openDuetWorkspace(threadRef: ScopedThreadRef): void {
  closeCanvasDetails(threadRef);
  appAtomRegistry.set(duetSidebarViewAtom(threadRef), "workspace");
  useRightPanelStore.getState().open(threadRef, "captain-brief");
}

/** Opens the Duet sidebar on the history of every Solo it delegated. */
export function openSoloHistory(threadRef: ScopedThreadRef): void {
  appAtomRegistry.set(duetSidebarViewAtom(threadRef), "history");
  useRightPanelStore.getState().open(threadRef, "captain-brief");
}
