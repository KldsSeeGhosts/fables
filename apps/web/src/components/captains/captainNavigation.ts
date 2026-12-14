import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";

import { selectFocusedWorkspace, selectWorkspaceForDisplay } from "../../layout/layoutModel";
import { useLayoutPane } from "../../layout/layoutPaneContext";
import { useLayoutStore } from "../../layout/layoutStore";
import { followLayoutCompanions } from "../../layout/openRules";
import { findThreadChat } from "../../layout/surfaceSync";
import { useRightPanelStore } from "../../rightPanelStore";
import { buildThreadRouteParams } from "../../threadRoutes";

/**
 * Opens a Captain's thread in a split beside the Captains page, or focuses its open chat. Outside
 * a layout pane it navigates to the thread instead. Opening a Solo needs the split for its
 * transcript, so its parent takes the overview's place.
 */
export function useOpenCaptainThread(placement: "beside" | "in-place" = "beside") {
  const navigate = useNavigate();
  const { paneId } = useLayoutPane();
  /** `request` is a pending request the thread shows first. */
  return (threadRef: ScopedThreadRef, request?: string | null) => {
    if (paneId !== null) {
      followLayoutCompanions(() => {
        const store = useLayoutStore.getState();
        const chat = findThreadChat(store.layout, threadRef);
        if (chat && (placement === "beside" || chat.pane.id !== paneId)) {
          store.focusTab(chat.tab.id);
          return;
        }
        const content = { kind: "chat", target: { kind: "server", threadRef } } as const;
        if (placement === "beside") {
          store.placeContent(content, { kind: "split", paneId, side: "right" });
          return;
        }
        // Duets hides the previous chat's Details column. Replacing Duets would expose it
        // without its chat, even when the selected Solo belongs to a different Duet.
        const workspace = selectFocusedWorkspace(store.layout);
        const visible = selectWorkspaceForDisplay(workspace);
        for (const column of workspace.columns) {
          if (visible.columns.includes(column)) continue;
          const hidden = column.panes[0]?.tabs[0]?.content;
          if (hidden?.kind === "surface" && hidden.surfaceId === "captain-brief") {
            useRightPanelStore.getState().closeSurface(hidden.threadRef, hidden.surfaceId);
          }
        }
        store.openTab(content);
      });
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      search: request ? { request } : {},
    });
  };
}
