import { type ScopedThreadRef } from "@t3tools/contracts";

import { useRightPanelStore } from "../../rightPanelStore";

/** Opens a thread's details card. The card turns this into its inline panel where it docks. */
export function openThreadDetails(threadRef: ScopedThreadRef): void {
  useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", true);
}

/** Opens the side pane on the history of every Solo a Duet delegated. */
export function openSoloHistory(threadRef: ScopedThreadRef): void {
  useRightPanelStore.getState().open(threadRef, "captain-brief");
}
