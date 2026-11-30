import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useRightPanelStore } from "../../rightPanelStore";

const tab = Atom.family((key: string) =>
  Atom.make<string>("brief").pipe(Atom.withLabel(`captain-brief-tab:${key}`)),
);

/** Legacy brief-panel tab mirror, kept while the drawer replaces the old panel surface. */
export const captainBriefTabAtom = (threadRef: ScopedThreadRef) => tab(scopedThreadKey(threadRef));

export type CaptainDrawerTab = "today" | "all" | "scheduled";

const drawerTab = Atom.family((key: string) =>
  Atom.make<CaptainDrawerTab>("today").pipe(
    Atom.keepAlive,
    Atom.withLabel(`captain-drawer-tab:${key}`),
  ),
);

export const captainDrawerTabAtom = (threadRef: ScopedThreadRef) =>
  drawerTab(scopedThreadKey(threadRef));

/** The Duet sidebar opens on the profile; Tasks is a detail view inside it. */
export type DuetSidebarView = "profile" | "tasks";

const sidebarView = Atom.family((key: string) =>
  Atom.make<DuetSidebarView>("profile").pipe(
    Atom.keepAlive,
    Atom.withLabel(`duet-sidebar-view:${key}`),
  ),
);

export const duetSidebarViewAtom = (threadRef: ScopedThreadRef) =>
  sidebarView(scopedThreadKey(threadRef));

const modelHost = Atom.family((key: string) =>
  Atom.make<HTMLDivElement | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`duet-sidebar-model-host:${key}`),
  ),
);

/** Where the Duet profile shows the conversation's composer controls while it is open. */
export const duetSidebarModelHostAtom = (threadRef: ScopedThreadRef) =>
  modelHost(scopedThreadKey(threadRef));

/** Opens the Duet sidebar on its profile. */
export function openDuetProfile(threadRef: ScopedThreadRef): void {
  appAtomRegistry.set(duetSidebarViewAtom(threadRef), "profile");
  useRightPanelStore.getState().open(threadRef, "captain-brief");
}

/** Opens the Captain's task drawer, optionally on one of its tabs. */
export function openCaptainTasks(threadRef: ScopedThreadRef, tab?: CaptainDrawerTab): void {
  if (tab !== undefined) appAtomRegistry.set(captainDrawerTabAtom(threadRef), tab);
  appAtomRegistry.set(duetSidebarViewAtom(threadRef), "tasks");
  useRightPanelStore.getState().open(threadRef, "captain-brief");
}

const noModelHost = Atom.make<HTMLDivElement | null>(null);

/** The open Duet profile's host for this conversation's composer controls, if it is showing. */
export function useDuetSidebarModelHost(threadRef: ScopedThreadRef | null) {
  return useAtomValue(threadRef === null ? noModelHost : duetSidebarModelHostAtom(threadRef));
}
