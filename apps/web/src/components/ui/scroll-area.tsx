import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";
import { useLayoutEffect, useRef } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

function getVirtualizedScrollFadeClassName({ top, bottom }: { top: boolean; bottom: boolean }) {
  if (!top && !bottom) return undefined;

  return cn(
    "virtualized-scroll-fade [--fade-size:1.5rem]",
    top &&
      bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,transparent,black_var(--fade-size),black_calc(100%-var(--fade-size)),transparent)]",
    top &&
      !bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,transparent,black_var(--fade-size))]",
    !top &&
      bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,black_calc(100%-var(--fade-size)),transparent)]",
  );
}

type ScrollAreaOrientation = "both" | "vertical" | "horizontal";

const SCROLL_FADE_VARS = [
  "--scroll-area-overflow-x-start",
  "--scroll-area-overflow-x-end",
  "--scroll-area-overflow-y-start",
  "--scroll-area-overflow-y-end",
] as const;

const pendingFadeMeasures = new Map<HTMLElement, ScrollAreaOrientation>();
let fadeFlushScheduled = false;

function flushFadeMeasures() {
  fadeFlushScheduled = false;
  if (pendingFadeMeasures.size === 0) return;
  const batch = Array.from(pendingFadeMeasures);
  pendingFadeMeasures.clear();

  // Read all viewports before writing any style properties so sibling ScrollAreas do not thrash layout.
  const writes: Array<readonly [HTMLElement, readonly [number, number, number, number]]> = [];
  for (const [viewport, orientation] of batch) {
    if (!viewport.isConnected) continue;
    const maxX =
      orientation === "vertical" ? 0 : Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    const maxY =
      orientation === "horizontal" ? 0 : Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const x =
      maxX === 0
        ? 0
        : Math.max(
            0,
            Math.min(
              maxX,
              getComputedStyle(viewport).direction === "rtl"
                ? -viewport.scrollLeft
                : viewport.scrollLeft,
            ),
          );
    const y = maxY === 0 ? 0 : Math.max(0, Math.min(maxY, viewport.scrollTop));
    writes.push([viewport, [x, maxX - x, y, maxY - y]]);
  }

  for (const [viewport, values] of writes) {
    for (let i = 0; i < SCROLL_FADE_VARS.length; i++) {
      const prop = SCROLL_FADE_VARS[i]!;
      const value = values[i]!;
      const next = `${value}px`;
      const current = viewport.style.getPropertyValue(prop);
      if (current === next || (current === "" && value === 0)) continue;
      viewport.style.setProperty(prop, next);
    }
  }
}

function scheduleFadeMeasure(viewport: HTMLElement, orientation: ScrollAreaOrientation) {
  pendingFadeMeasures.set(viewport, orientation);
  if (fadeFlushScheduled) return;
  fadeFlushScheduled = true;
  queueMicrotask(flushFadeMeasures);
}

function ScrollArea({
  className,
  children,
  orientation = "both",
  scrollFade = false,
  scrollFadePadding = true,
  scrollbarGutter = false,
  hideScrollbars = false,
  chainVerticalScroll = false,
  observeContent = false,
  radius = "inherit",
  viewportTabIndex,
  focusRing = true,
  ...props
}: ScrollAreaPrimitive.Root.Props & {
  orientation?: "both" | "vertical" | "horizontal";
  scrollFade?: boolean;
  scrollFadePadding?: boolean;
  scrollbarGutter?: boolean;
  hideScrollbars?: boolean;
  chainVerticalScroll?: boolean;
  observeContent?: boolean;
  radius?: "inherit" | "none";
  viewportTabIndex?: number;
  /**
   * Off for a pane whose own contents take the keys, where a ring would only outline the
   * whole pane, clipped at its edges. Such a pane is then no Tab stop either, so Tab never
   * lands on something it cannot show; a click still focuses it.
   */
  focusRing?: boolean;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const fadeWatch = useRef<{ watched: Element[]; orientation: string; stop: () => void } | null>(
    null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the DOM mask in sync when content resizes without a scroll event
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!scrollFade || !viewport) {
      fadeWatch.current?.stop();
      fadeWatch.current = null;
      return;
    }
    const watched = [viewport, ...viewport.children];
    const current = fadeWatch.current;
    if (
      current?.orientation === orientation &&
      current.watched.length === watched.length &&
      current.watched.every((el, i) => el === watched[i])
    ) {
      return;
    }
    fadeWatch.current?.stop();
    const stopObserving = observeResize(watched, () => scheduleFadeMeasure(viewport, orientation));
    fadeWatch.current = {
      watched,
      orientation,
      stop: () => {
        pendingFadeMeasures.delete(viewport);
        stopObserving();
      },
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops observing the viewport when the scroll area unmounts
  useLayoutEffect(
    () => () => {
      fadeWatch.current?.stop();
      fadeWatch.current = null;
    },
    [],
  );
  return (
    <ScrollAreaPrimitive.Root
      className={cn(
        "relative size-full min-h-0 overflow-hidden",
        radius === "none" ? "rounded-none" : "rounded-[inherit]",
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        ref={scrollFade ? viewportRef : undefined}
        {...(viewportTabIndex === undefined
          ? focusRing
            ? {}
            : { tabIndex: -1 }
          : { tabIndex: viewportTabIndex })}
        style={
          orientation === "vertical"
            ? { overflowX: "hidden" }
            : orientation === "horizontal"
              ? { overflowY: "hidden" }
              : undefined
        }
        className={cn(
          "h-full max-h-[inherit] overflow-auto overscroll-contain rounded-[inherit] outline-none data-has-overflow-x:overscroll-x-contain",
          focusRing &&
            "focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          chainVerticalScroll && "overscroll-y-auto",
          scrollFade &&
            "mask-t-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-y-start,0px)))] mask-b-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-y-end,0px)))] mask-l-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-x-start,0px)))] mask-r-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-x-end,0px)))] focus-visible:mask-none [--fade-size:1.5rem]",
          scrollFade && scrollFadePadding && "scroll-p-[var(--fade-size)]",
          scrollFade && !scrollFadePadding && "has-focus-visible:mask-none",
          scrollbarGutter && "scrollbar-gutter-stable",
          hideScrollbars &&
            "[-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        )}
        data-slot="scroll-area-viewport"
      >
        {observeContent ? (
          // Base UI only observes content resizes through Content; minWidth overrides its fit-content default.
          <ScrollAreaPrimitive.Content style={{ minWidth: 0 }}>
            {children}
          </ScrollAreaPrimitive.Content>
        ) : (
          children
        )}
      </ScrollAreaPrimitive.Viewport>
      {!hideScrollbars && (
        <>
          {orientation !== "horizontal" && <ScrollBar orientation="vertical" />}
          {orientation !== "vertical" && <ScrollBar orientation="horizontal" />}
          {orientation === "both" && <ScrollAreaPrimitive.Corner data-slot="scroll-area-corner" />}
        </>
      )}
    </ScrollAreaPrimitive.Root>
  );
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: ScrollAreaPrimitive.Scrollbar.Props) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      className={cn(
        "flex opacity-0 transition-opacity delay-300 data-[orientation=horizontal]:mx-1 data-[orientation=horizontal]:mb-px data-[orientation=horizontal]:h-1.5 data-[orientation=vertical]:my-1 data-[orientation=vertical]:mr-px data-[orientation=vertical]:w-1.5 data-[orientation=horizontal]:flex-col data-hovering:opacity-100 data-scrolling:opacity-100 data-hovering:delay-0 data-scrolling:delay-0 data-hovering:duration-100 data-scrolling:duration-100",
        className,
      )}
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        className="relative flex-1 rounded-full bg-[var(--app-scrollbar-thumb)] transition-colors hover:bg-[var(--app-scrollbar-thumb-hover)]"
        data-slot="scroll-area-thumb"
      />
    </ScrollAreaPrimitive.Scrollbar>
  );
}

export { getVirtualizedScrollFadeClassName, ScrollArea, ScrollBar };
