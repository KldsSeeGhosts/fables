import { useGT } from "gt-react";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  use,
  useLayoutEffect,
  useState,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
} from "react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createPortal } from "react-dom";
import { ScrollArea } from "../ui/scroll-area";
import { cn } from "../../lib/utils";
import { Popover, PopoverPopup, PopoverCreateHandle } from "../ui/popover";
import { selectThreadPanelOpen, useRightPanelStore } from "../../rightPanelStore";
import { isDuetShellEnabled } from "../../hooks/duetShell";
import { useChatCanvas } from "./ChatCanvasContext";
import { THREAD_DETAILS_CARD_GAP } from "./threadDetailsCardLayout";
import { observeResize } from "../../lib/observeResize";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { threadDetailsHostedRef, useThreadDetailsSlot } from "../../layout/threadDetailsSlot";
import { HiddenThreadContext } from "./backgroundThread";

export function ThreadDetailsCard({
  threadRef,
  anchor,
  handle,
  onContextMenu,
  onFocusRequest,
  onHosted,
  children,
}: {
  threadRef: ScopedThreadRef;
  anchor: RefObject<Element | null>;
  handle: ReturnType<typeof PopoverCreateHandle>;
  onContextMenu?: MouseEventHandler<HTMLDivElement>;
  onFocusRequest?: () => boolean;
  /** Called when the card lands in a Duet sidebar's slot. */
  onHosted?: () => void;
  /** `hosted` is true while a Duet's sidebar shows the card in place of the popover. */
  children: (density: "full" | "compact" | "essential", hosted: boolean) => ReactNode;
}) {
  const gt = useGT();
  const detailsArea = workspaceAreaProps("details", 3, gt`Thread details`);
  const duet = isDuetShellEnabled();
  const canvas = useChatCanvas();
  const preferredPlacement = canvas?.preferredDetailsCard ?? null;
  const placement = canvas?.detailsCardPlacement ?? null;
  const slot = useThreadDetailsSlot(threadRef, !use(HiddenThreadContext));
  const hostedRef = threadDetailsHostedRef(scopedThreadKey(threadRef), onHosted);
  const mode = slot ? "slot" : placement ? "inline" : "popover";
  const topInset = canvas?.detailsCardTopInset ?? 0;
  const inlineOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, threadRef, "inline"),
  );
  const popoverOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, threadRef, "popover"),
  );
  const height = placement?.height ?? Math.max(0, (canvas?.container.height ?? 0) - 52);
  // Cards scroll at full density so workspace controls and sections never disappear.
  const density = "full";
  const measureDetailsCard = canvas?.measureDetailsCard;
  const cardWidth = preferredPlacement?.width;
  // The mode derives from canvas measurements, the preview frame and the
  // inline flag, which live in three stores, so no single write site sees the
  // card leave popover mode. A flag left set would reopen the popover unasked
  // when the card returns to popover mode. An open card can move inline after layout measures.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the two open flags aligned with the measured details mode
  useLayoutEffect(() => {
    const store = useRightPanelStore.getState();
    if (mode === "inline" && popoverOpen) {
      store.setThreadPanelOpen(threadRef, "popover", false);
      store.setThreadPanelOpen(threadRef, "inline", true);
    }
    if (mode === "slot") {
      if (popoverOpen) store.setThreadPanelOpen(threadRef, "popover", false);
      if (inlineOpen) store.setThreadPanelOpen(threadRef, "inline", false);
    }
  }, [mode, popoverOpen, inlineOpen, threadRef]);
  const [contentElement, setContentElement] = useState<HTMLDivElement | null>(null);
  const hosted = mode === "slot";
  const { environmentId, threadId } = threadRef;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the card's DOM height via ResizeObserver and reports it to the canvas
  useLayoutEffect(() => {
    const element = contentElement;
    if (!element) return;
    const measure = () => {
      const frame = element.closest<HTMLElement>("[data-thread-details-frame]");
      const next = element.offsetHeight + (frame ? frame.offsetHeight - frame.clientHeight : 0);
      // Only the laid-out DOM knows the full card height, and the canvas keeps preview
      // frames clear of it, so it is reported from this measure effect. A card in the
      // sidebar takes no room on the canvas.
      if (cardWidth !== undefined) {
        measureDetailsCard?.({
          threadRef: { environmentId, threadId },
          width: cardWidth,
          fullContentHeight: hosted ? 0 : next,
        });
      }
    };
    measure();
    if (hosted) return;
    return observeResize(element, measure);
  }, [contentElement, cardWidth, measureDetailsCard, environmentId, threadId, hosted]);
  const card = (
    <div
      className={cn(
        "isolate grid min-w-0 max-h-full grid-rows-[minmax(0,1fr)]",
        mode === "popover" &&
          "max-h-[min(calc(100dvh-6.5rem),calc(var(--available-height,100dvh)-1rem))]",
      )}
      // A floating popover sizes to its content up to the max height. Duet docks the same
      // card, so it hugs its content too instead of filling the column.
      style={mode === "inline" ? (duet ? { maxHeight: height } : { height }) : undefined}
      onContextMenu={onContextMenu}
      data-thread-details-frame
    >
      <ScrollArea scrollFade orientation="vertical" className="min-h-0 min-w-0">
        <div ref={setContentElement} className="min-w-0 overflow-x-clip">
          {children(density, false)}
        </div>
      </ScrollArea>
    </div>
  );
  return (
    <Popover
      handle={handle}
      open={mode === "popover" && popoverOpen}
      onOpenChange={(open, details) => {
        // Escape during a block drag cancels the drag, which listens on the document.
        if (
          !open &&
          details.reason === "escape-key" &&
          details.event.target instanceof Element &&
          details.event.target.closest("[aria-roledescription='sortable'][aria-pressed='true']")
        ) {
          details.cancel();
          details.allowPropagation();
          return;
        }
        const target =
          details.reason === "focus-out"
            ? (details.event as FocusEvent).relatedTarget
            : details.reason === "outside-press"
              ? details.event.target
              : null;
        if (!open && target instanceof Element && target.closest("[data-thread-find-bar]")) {
          details.cancel();
          return;
        }
        useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", open);
      }}
    >
      {slot
        ? createPortal(
            <div
              {...detailsArea}
              ref={hostedRef}
              data-workspace-focus-key={`details:${threadRef.environmentId}:${threadRef.threadId}`}
              data-density={density}
              data-thread-details-panel="slot"
              data-thread-details-frame
              className="min-w-0"
              onContextMenu={onContextMenu}
            >
              <div ref={setContentElement} className="min-w-0">
                {children(density, true)}
              </div>
            </div>,
            slot,
          )
        : null}
      {mode === "inline" && placement && inlineOpen ? (
        <aside
          {...detailsArea}
          data-workspace-focus-key={`details:${threadRef.environmentId}:${threadRef.threadId}`}
          // Skip the return transition to avoid overlapping the rising preview.
          className={cn(
            "absolute z-20",
            topInset > 0 && "transition-[top] duration-150 ease-out motion-reduce:transition-none",
          )}
          style={{
            right: placement.right,
            top: placement.y,
            width: placement.width,
            maxHeight: height,
          }}
          data-density={density}
          data-thread-details-panel="inline"
          data-sidebar-slide-track="end"
        >
          {card}
        </aside>
      ) : null}
      {/* Rendered in both modes: base-ui keeps a popup that unmounts mid-open
          mounted, because its exit animation never finishes. Staying in the tree
          lets it close cleanly when the card switches inline. */}
      <PopoverPopup
        {...(mode === "popover" ? detailsArea : {})}
        role="dialog"
        data-workspace-focus-key={`details:${threadRef.environmentId}:${threadRef.threadId}`}
        initialFocus={() => {
          if (onFocusRequest?.()) return false;
          requestWorkspaceFocus({ area: "details" });
          return false;
        }}
        finalFocus={(closeType) => closeType === "keyboard"}
        anchor={anchor}
        align="end"
        // Account for the find panel's 8px card padding. Duet's header controls sit 8px
        // from the edge, so its popover needs no further offset.
        alignOffset={duet ? 0 : THREAD_DETAILS_CARD_GAP - 8}
        collisionAvoidance={{ side: "shift", align: "shift", fallbackAxisSide: "none" }}
        side="bottom"
        sideOffset={topInset}
        variant="panel"
        padding="none"
      >
        {mode === "popover" ? (
          <div data-density={density} data-thread-details-panel="popover">
            {card}
          </div>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
