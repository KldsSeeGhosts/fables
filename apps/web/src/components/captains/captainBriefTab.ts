import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useRightPanelStore } from "../../rightPanelStore";

export type CaptainDrawerTab = "today" | "all" | "scheduled";

const drawerTab = Atom.family((key: string) =>
  Atom.make<CaptainDrawerTab>("today").pipe(
    Atom.keepAlive,
    Atom.withLabel(`captain-drawer-tab:${key}`),
  ),
);

export const captainDrawerTabAtom = (threadRef: ScopedThreadRef) =>
  drawerTab(scopedThreadKey(threadRef));

/** The Duet sidebar opens on its tasks ("now"); the drawer ("tasks") lists every task, and
 * "handoffs" its peer mail. */
export type DuetProfileTab = "now" | "workspace" | "library";
export type DuetSidebarView = DuetProfileTab | "tasks" | "handoffs";

const sidebarView = Atom.family((key: string) =>
  Atom.make<DuetSidebarView>("now").pipe(
    Atom.keepAlive,
    Atom.withLabel(`duet-sidebar-view:${key}`),
  ),
);

export const duetSidebarViewAtom = (threadRef: ScopedThreadRef) =>
  sidebarView(scopedThreadKey(threadRef));

/** Opens the Duet sidebar on its profile. */
export function openDuetProfile(threadRef: ScopedThreadRef): void {
  const view = duetSidebarViewAtom(threadRef);
  if (appAtomRegistry.get(view) === "tasks") appAtomRegistry.set(view, "now");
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

/** Opens the Captain's task drawer, optionally on one of its tabs. */
export function openCaptainTasks(threadRef: ScopedThreadRef, tab?: CaptainDrawerTab): void {
  if (tab !== undefined) appAtomRegistry.set(captainDrawerTabAtom(threadRef), tab);
  appAtomRegistry.set(duetSidebarViewAtom(threadRef), "tasks");
  useRightPanelStore.getState().open(threadRef, "captain-brief");
}
