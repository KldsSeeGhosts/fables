import { useAtom } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronLeftIcon, ChevronsRightIcon } from "lucide-react";
import { lazy, Suspense } from "react";

import { isElectron } from "../../env";
import { useLayoutPane } from "../../layout/layoutPaneContext";
import { threadDetailsSlotRef, useThreadDetailsClaimed } from "../../layout/threadDetailsSlot";
import { cn } from "../../lib/utils";
import { usePanelTabSlots } from "../PanelTabBreadcrumb";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Text } from "../ui/text";
import { ThreadDetailsIdentity } from "./ThreadDetailsHeader";
import { threadDetailsViewAtom } from "./threadDetailsTab";

const DuetSoloHistory = lazy(async () => ({
  default: (await import("../captains/DuetSoloHistory")).DuetSoloHistory,
}));

/**
 * The side pane every thread opens its details in. The thread's chat fills it (see
 * threadDetailsSlot), so it shows only while that chat is mounted. A Duet's Solo history opens
 * in its place; the details stay mounted underneath, so going back keeps their scroll.
 */
export function ThreadDetailsPane({
  threadRef,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  onClose: () => void;
}) {
  const gt = useGT();
  const [view, setView] = useAtom(threadDetailsViewAtom(threadRef));
  const { trailingEdge } = useLayoutPane();
  const panelTabSlots = usePanelTabSlots();
  // Beside other tabs the tab strip names the pane and closes it.
  const inTabStrip = panelTabSlots?.showPanelTabs === true;
  const claimed = useThreadDetailsClaimed(threadRef);
  const history = view === "history";
  const back = () => setView("details");
  return (
    <div
      className="flex h-full min-h-0 flex-col bg-(--details-pane-fill,var(--background))"
      data-thread-details-pane={view}
      onKeyDown={
        history
          ? (event) => {
              if (event.key !== "Escape") return;
              event.stopPropagation();
              back();
            }
          : undefined
      }
    >
      <div
        className={cn(
          "flex min-h-(--workspace-topbar-height) shrink-0 items-center gap-1 ps-4 pe-2.5",
          history ? "ps-2" : "pt-3.5 pb-2.5",
          isElectron && "drag-region",
          isElectron && trailingEdge && "wco:pe-(--workspace-native-controls-inset)",
        )}
      >
        {history ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0 [-webkit-app-region:no-drag]"
            aria-label={gt`Back to details`}
            onClick={back}
          >
            <ChevronLeftIcon />
          </Button>
        ) : null}
        {history ? (
          <div className="min-w-0 flex-1">
            <Text variant="label" emphasis truncate render={<h2 />}>
              <T>Solo history</T>
            </Text>
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 [-webkit-app-region:no-drag]">
            <ThreadDetailsIdentity threadRef={threadRef} />
          </div>
        )}
        {inTabStrip ? null : (
          <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
            {panelTabSlots?.addSurfaceButton}
            <Button variant="ghost" size="icon-sm" aria-label={gt`Close`} onClick={onClose}>
              <ChevronsRightIcon />
            </Button>
          </div>
        )}
      </div>
      <ScrollArea
        scrollFade
        orientation="vertical"
        className={cn("min-h-0 flex-1", history && "hidden")}
      >
        <div ref={threadDetailsSlotRef(scopedThreadKey(threadRef))} className="min-w-0" />
        {claimed ? null : (
          <p className="px-4 py-2 text-meta text-muted-foreground">
            <T>Open this thread to see its details.</T>
          </p>
        )}
      </ScrollArea>
      {history ? (
        <Suspense fallback={null}>
          <DuetSoloHistory threadRef={threadRef} />
        </Suspense>
      ) : null}
    </div>
  );
}
