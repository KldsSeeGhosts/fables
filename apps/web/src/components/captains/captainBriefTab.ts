import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { toggleThreadSurfaceTab } from "../../layout/openRules";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { selectActiveRightPanel, useRightPanelStore } from "../../rightPanelStore";

export type CaptainDrawerTab = "today" | "all" | "scheduled";

const drawerTab = Atom.family((key: string) =>
  Atom.make<CaptainDrawerTab>("today").pipe(
    Atom.keepAlive,
    Atom.withLabel(`captain-drawer-tab:${key}`),
  ),
);

export const captainDrawerTabAtom = (threadRef: ScopedThreadRef) =>
  drawerTab(scopedThreadKey(threadRef));

/** The Duet sidebar opens on Now; Tasks is a detail view inside it. */
export type DuetProfileTab = "now" | "library";
type DuetSidebarView = DuetProfileTab | "tasks";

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

/** The Duet sidebar's Now tab hosts the thread details card, so a Duet's details toggle shows it. */
export function toggleDuetNow(threadRef: ScopedThreadRef): void {
  const view = duetSidebarViewAtom(threadRef);
  const showing =
    selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, threadRef) ===
    "captain-brief";
  const onNow = appAtomRegistry.get(view) === "now";
  appAtomRegistry.set(view, "now");
  if (showing && !onNow) return;
  toggleThreadSurfaceTab(threadRef, "captain-brief", () =>
    useRightPanelStore.getState().toggle(threadRef, "captain-brief"),
  );
}

/** Shows the Duet sidebar on Now without closing it. */
export function openDuetNow(threadRef: ScopedThreadRef): void {
  appAtomRegistry.set(duetSidebarViewAtom(threadRef), "now");
  useRightPanelStore.getState().open(threadRef, "captain-brief");
}

/** Opens the Captain's task drawer, optionally on one of its tabs. */
export function openCaptainTasks(threadRef: ScopedThreadRef, tab?: CaptainDrawerTab): void {
  if (tab !== undefined) appAtomRegistry.set(captainDrawerTabAtom(threadRef), tab);
  appAtomRegistry.set(duetSidebarViewAtom(threadRef), "tasks");
  useRightPanelStore.getState().open(threadRef, "captain-brief");
}
