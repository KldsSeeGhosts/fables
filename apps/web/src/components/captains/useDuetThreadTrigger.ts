import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { findLayoutSurfaceTabs, LAYOUT_READABLE_COLUMN_PX } from "../../layout/layoutModel";
import {
  readableLayoutColumnShare,
  runInNewLayoutTab,
  useLayoutStore,
} from "../../layout/layoutStore";
import { requestLayoutSurfacePlacement } from "../../layout/surfaceSync";
import { useRightPanelStore } from "../../rightPanelStore";
import type { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { buildThreadRouteParams } from "../../threadRoutes";

export function useDuetThreadTrigger(
  panelRef: ScopedThreadRef,
  threadId: ThreadId | null,
  linked?: ReturnType<typeof useLinkedThreadOpener>,
) {
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const panelTarget = linked === undefined ? threadId : (linked?.panelTarget ?? null);
  if (linked == null && (threadId === null || threadId === panelRef.threadId)) return {};

  // One readable column each for the conversation, profile, and Solo.
  const canOpenPanel = () =>
    panelTarget !== null &&
    window.innerWidth >= 3 * LAYOUT_READABLE_COLUMN_PX &&
    readableLayoutColumnShare() <= 1 / 3;

  return trigger(
    (intent) => {
      if (panelTarget !== null && canOpenPanel() && (intent === "primary" || intent === "panel")) {
        const profile = findLayoutSurfaceTabs(useLayoutStore.getState().layout, panelRef).find(
          ({ tab }) => tab.content.kind === "surface" && tab.content.surfaceId === "captain-brief",
        );
        if (profile)
          requestLayoutSurfacePlacement(panelRef, {
            kind: "split",
            paneId: profile.pane.id,
            side: "right",
          });
        useRightPanelStore.getState().openLineageThread(panelRef, panelTarget);
        return;
      }
      if (linked) {
        linked.open("main");
      } else if (threadId !== null) {
        void runInNewLayoutTab(
          () =>
            navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(scopeThreadRef(panelRef.environmentId, threadId)),
            }),
          { ghostOf: panelRef },
        );
      }
    },
    { panel: canOpenPanel },
  );
}
