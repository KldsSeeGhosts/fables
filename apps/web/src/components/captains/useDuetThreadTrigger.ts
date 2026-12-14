import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveSideThreadOpenTarget } from "@t3tools/client-runtime/side-thread";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { getClientSettings } from "../../hooks/useSettings";
import { findLayoutChatForThread, findLayoutSurfaceTabs } from "../../layout/layoutModel";
import {
  readableLayoutColumnShare,
  runInNewLayoutTab,
  useLayoutStore,
} from "../../layout/layoutStore";
import { useRightPanelStore } from "../../rightPanelStore";
import type { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { buildThreadRouteParams } from "../../threadRoutes";

export function useDuetThreadTrigger(
  panelRef: ScopedThreadRef,
  threadId: ThreadId | null,
  linked?: ReturnType<typeof useLinkedThreadOpener>,
  onOpened?: () => void,
) {
  return useDuetThreadTriggers(panelRef)(threadId, linked, { onOpened });
}

export function useDuetThreadTriggers(panelRef: ScopedThreadRef) {
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  return (
    threadId: ThreadId | null,
    linked?: ReturnType<typeof useLinkedThreadOpener>,
    options?: {
      onOpened?: (() => void) | undefined;
      openFromOverview?: (ref: ScopedThreadRef) => void;
    },
  ) => {
    const panelTarget = linked === undefined ? threadId : (linked?.panelTarget ?? null);
    if (linked == null && (threadId === null || threadId === panelRef.threadId)) return {};

    // Two readable columns are enough when the Solo takes the details pane's place. Keeping the
    // details beside it too takes a third, so narrower layouts return to Details or History instead.
    const canOpenPanel = () => panelTarget !== null && readableLayoutColumnShare() <= 1 / 2;
    const canKeepDetails = () => readableLayoutColumnShare() <= 1 / 3;

    return trigger(
      (intent) => {
        options?.onOpened?.();
        const target = resolveSideThreadOpenTarget({
          preference: getClientSettings().sideThreadOpenTarget,
          intent,
          panelAvailable: canOpenPanel(),
        });
        if (target === "panel" && panelTarget !== null) {
          options?.openFromOverview?.(panelRef);
          const layout = useLayoutStore.getState().layout;
          const chat = findLayoutChatForThread(layout, panelRef);
          const profile = findLayoutSurfaceTabs(layout, panelRef).find(
            ({ workspace, tab }) =>
              workspace.id === chat?.workspace.id &&
              tab.content.kind === "surface" &&
              tab.content.surfaceId === "captain-brief",
          );
          if (options?.openFromOverview || (profile && !canKeepDetails())) {
            useRightPanelStore.getState().closeSurface(panelRef, "captain-brief");
          }
          useRightPanelStore.getState().openLineageThread(panelRef, panelTarget);
          return;
        }
        if (linked) {
          linked.open("main");
        } else if (threadId !== null) {
          if (options?.openFromOverview) {
            options.openFromOverview(scopeThreadRef(panelRef.environmentId, threadId));
            return;
          }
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
  };
}
