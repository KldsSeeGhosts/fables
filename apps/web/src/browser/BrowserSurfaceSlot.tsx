import { T } from "gt-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "../components/ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { useOwnerWindow } from "../lib/ownerWindow";
import { useReturnToMainWindow } from "../threadPopoutActions";

import { observeResize } from "../lib/observeResize";
import {
  acquireBrowserSurface,
  browserSurfaceElementId,
  type BrowserSurfacePlacement,
} from "./browserSurfaceStore";
import {
  type BrowserSurfaceSlotPhase,
  kickBrowserSurfaceTracking,
  trackBrowserSurfaceSlot,
} from "./browserSurfaceTracking";

const focusReplayOrigins = new WeakMap<Event, EventTarget | null>();

/** Original target of a synthetic `pointerdown` replayed from `aboveWebview` onto its slot. */
export function browserSurfaceFocusReplayTarget(event: Event): EventTarget | null {
  return focusReplayOrigins.get(event) ?? null;
}

/** An ancestor that clips the slot: its pane, the strip, the overview's frame. */
interface ClipAncestor {
  readonly element: Element;
  /** Corner radii in its own pixels: top-left, top-right, bottom-right, bottom-left. */
  readonly radii: readonly [number, number, number, number];
}

function clipAncestorsOf(element: HTMLElement): ClipAncestor[] {
  const ancestors: ClipAncestor[] = [];
  for (
    let node = element.parentElement;
    node && node !== document.body;
    node = node.parentElement
  ) {
    const style = getComputedStyle(node);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    ancestors.push({
      element: node,
      radii: [
        parseFloat(style.borderTopLeftRadius) || 0,
        parseFloat(style.borderTopRightRadius) || 0,
        parseFloat(style.borderBottomRightRadius) || 0,
        parseFloat(style.borderBottomLeftRadius) || 0,
      ],
    });
  }
  return ancestors;
}

const near = (value: number, edges: readonly number[]) =>
  edges.some((edge) => Math.abs(edge - value) < 1);

function resolveCornerRadii(
  corners: readonly (readonly [number, number])[],
  scale: number,
  ancestors: readonly ClipAncestor[],
  boxes: readonly DOMRect[],
) {
  return corners.map(([x, y], corner) => {
    let radius = 0;
    ancestors.forEach((ancestor, index) => {
      const own = ancestor.radii[corner]!;
      if (own <= 0) return;
      const box = boxes[index]!;
      const outer = boxes.slice(index + 1);
      const xs = [box.left, box.right, ...outer.flatMap((edge) => [edge.left, edge.right])];
      const ys = [box.top, box.bottom, ...outer.flatMap((edge) => [edge.top, edge.bottom])];
      if (!near(x, xs) || !near(y, ys)) return;
      const ownScale = box.width / Math.max(1, (ancestor.element as HTMLElement).offsetWidth || 1);
      radius = Math.max(radius, own * ownScale);
    });
    return radius / scale;
  });
}

function formatInset(insets: readonly number[], radii: readonly number[]) {
  const round = radii.some((radius) => radius > 0)
    ? ` round ${radii.map((radius) => `${radius}px`).join(" ")}`
    : "";
  return `inset(${insets.map((inset) => `${inset}px`).join(" ")}${round})`;
}

/** Max overhang (px) of portaled controls such as resize handles and coarse touch targets. */
const ABOVE_WEBVIEW_OVERHANG_PX = 16;

/** Visible `clip-path`s: `webview` clamps to the slot; `above` keeps negative
 * ancestor insets so overhanging resize handles stay unclipped on open sides. */
function resolveClipPaths(rect: DOMRect, scale: number, ancestors: readonly ClipAncestor[]) {
  if (ancestors.length === 0) return { webview: "", above: "" };
  const boxes = ancestors.map((ancestor) => ancestor.element.getBoundingClientRect());
  let clipLeft = Number.NEGATIVE_INFINITY;
  let clipTop = Number.NEGATIVE_INFINITY;
  let clipRight = Number.POSITIVE_INFINITY;
  let clipBottom = Number.POSITIVE_INFINITY;
  for (const box of boxes) {
    clipLeft = Math.max(clipLeft, box.left);
    clipTop = Math.max(clipTop, box.top);
    clipRight = Math.min(clipRight, box.right);
    clipBottom = Math.min(clipBottom, box.bottom);
  }
  const left = Math.max(rect.left, clipLeft);
  const top = Math.max(rect.top, clipTop);
  const right = Math.min(rect.right, clipRight);
  const bottom = Math.min(rect.bottom, clipBottom);
  if (right - left < 1 || bottom - top < 1) return { webview: "inset(50%)", above: "inset(50%)" };
  const radii = resolveCornerRadii(
    [
      [left, top],
      [right, top],
      [right, bottom],
      [left, bottom],
    ],
    scale,
    ancestors,
    boxes,
  );
  const insets = [top - rect.top, rect.right - right, rect.bottom - bottom, left - rect.left].map(
    (inset) => Math.max(0, inset / scale),
  );
  const webview =
    insets.every((inset) => inset < 0.5) && radii.every((radius) => radius === 0)
      ? ""
      : formatInset(insets, radii);
  const aboveInsets = [
    (clipTop - rect.top) / scale,
    (rect.right - clipRight) / scale,
    (rect.bottom - clipBottom) / scale,
    (clipLeft - rect.left) / scale,
  ];
  const above =
    webview === "" && aboveInsets.every((inset) => inset <= -ABOVE_WEBVIEW_OVERHANG_PX)
      ? ""
      : formatInset(
          aboveInsets,
          resolveCornerRadii(
            [
              [clipLeft, clipTop],
              [clipRight, clipTop],
              [clipRight, clipBottom],
              [clipLeft, clipBottom],
            ],
            scale,
            ancestors,
            boxes,
          ),
        );
  return { webview, above };
}

interface AboveWebviewWritten {
  readonly width: number;
  readonly height: number;
  readonly transform: string;
  readonly clipPath: string;
  readonly inert: boolean;
}

const aboveWebviewWritten = new WeakMap<HTMLElement, AboveWebviewWritten>();

function placeAboveWebview(
  layer: HTMLElement,
  placement: BrowserSurfacePlacement,
  clipPath: string,
  width: number,
  height: number,
  hidden: boolean,
) {
  const last = aboveWebviewWritten.get(layer);
  const transform = `translate(${placement.x}px, ${placement.y}px) scale(${placement.scale})`;
  const inert = !placement.interactive || hidden;
  if (last?.width !== width) layer.style.width = `${width}px`;
  if (last?.height !== height) layer.style.height = `${height}px`;
  if (last?.transform !== transform) layer.style.transform = transform;
  if (last?.clipPath !== clipPath) layer.style.clipPath = clipPath;
  if (last?.inert !== inert) layer.inert = inert;
  aboveWebviewWritten.set(layer, { width, height, transform, clipPath, inert });
}

interface BrowserSurfaceSlotProps {
  readonly tabId: string;
  readonly visible: boolean;
  readonly cornerRadius?: number;
  readonly zIndex?: number;
  readonly layoutVersion?: string | number;
  readonly className?: string;
  readonly fitSourceContent?: boolean;
  readonly children?: ReactNode;
  readonly aboveWebview?: ReactNode;
  readonly aboveWebviewLabel?: string;
}

/**
 * Where a desktop-hosted browser page shows. The page is a webview in the main window, and
 * Electron destroys a webview that moves to another document, so a thread pop-out offers the
 * way back to it instead. Only that explicit action moves the thread.
 */
export function BrowserSurfaceSlot(props: BrowserSurfaceSlotProps) {
  return useOwnerWindow() === window ? (
    <MainWindowBrowserSurfaceSlot {...props} />
  ) : (
    <BrowserInMainWindow className={props.className} />
  );
}

function BrowserInMainWindow({ className }: { readonly className?: string | undefined }) {
  const returnToMainWindow = useReturnToMainWindow();
  return (
    <Empty className={className}>
      <EmptyHeader>
        <EmptyTitle>
          <T>This browser tab is in the main window</T>
        </EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" variant="secondary" onClick={() => returnToMainWindow?.()}>
          <T>Return to main window to view browser</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function MainWindowBrowserSurfaceSlot(props: BrowserSurfaceSlotProps) {
  const {
    tabId,
    visible,
    cornerRadius = 0,
    zIndex = 30,
    layoutVersion,
    className,
    fitSourceContent = false,
    children,
    aboveWebview,
    aboveWebviewLabel,
  } = props;
  const presentationRef = useRef({ visible, cornerRadius, zIndex });
  const updateRef = useRef<((phase: BrowserSurfaceSlotPhase) => boolean) | null>(null);
  const aboveWebviewRef = useRef<HTMLDivElement | null>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const [sheetLayer, setSheetLayer] = useState<{ container: Element; zIndex: number } | null>(null);

  // The lease lives as long as this element for one tab, so the ref callback owns it.
  const attachSurface = (element: HTMLDivElement) => {
    slotRef.current = element;
    const sheet = element.closest('[data-slot="sheet-viewport"]');
    const sheetZIndex = sheet ? Number(getComputedStyle(sheet).zIndex) + 1 || 0 : 0;
    const container = sheet?.parentElement;
    setSheetLayer((current) =>
      current?.container === container && current?.zIndex === sheetZIndex
        ? current
        : container && sheetZIndex > 0
          ? { container, zIndex: sheetZIndex }
          : null,
    );
    let lease = acquireBrowserSurface(tabId, fitSourceContent);
    let ancestors = clipAncestorsOf(element);
    let presented = "";
    let placed: BrowserSurfacePlacement | null = null;
    let placedAboveClip = "";
    let placedHidden = false;
    // The webview keeps the slot's own size and follows it on screen with a
    // transform, so a pane sliding or zooming never resizes the page.
    const update = (
      phase: BrowserSurfaceSlotPhase,
      scheduleWrite?: (write: () => void) => void,
    ) => {
      const rect = element.getBoundingClientRect();
      const hidden = element.offsetWidth === 0 || element.offsetHeight === 0;
      const width = Math.max(1, element.offsetWidth);
      const height = Math.max(1, element.offsetHeight);
      const presentation = presentationRef.current;
      const shown = presentation.visible && !hidden;
      const surfaceZIndex = Math.max(presentation.zIndex, sheetZIndex);
      if (phase !== "frame") ancestors = clipAncestorsOf(element);
      const key = `${width}:${height}:${shown}:${presentation.cornerRadius}:${surfaceZIndex}`;
      const presentationChanged = key !== presented;
      // Position alone reaches the store once it settles; size and visibility at once.
      let ownsSurface = true;
      if (presentationChanged || phase !== "frame") {
        const box = {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width,
          height,
        };
        if (!lease.present(box, shown, presentation.cornerRadius, surfaceZIndex)) {
          // Another slot took the tab (the mini player); a visible one takes it back,
          // but not every frame, so two never trade it back and forth.
          if (!shown || phase === "frame") {
            ownsSurface = false;
          } else {
            lease.release();
            lease = acquireBrowserSurface(tabId, fitSourceContent);
            lease.present(box, shown, presentation.cornerRadius, surfaceZIndex);
          }
        }
        if (ownsSurface) presented = key;
      }
      if (!ownsSurface && !aboveWebviewRef.current) return false;
      const scale = rect.width / width;
      const clips = resolveClipPaths(rect, scale, ancestors);
      const next: BrowserSurfacePlacement = {
        x: rect.x,
        y: rect.y,
        scale,
        clipPath: clips.webview,
        // Under the overview (aria-hidden) or off the focused workspace mid-switch (inert).
        interactive: element.closest('[inert], [aria-hidden="true"]') === null,
      };
      const moved =
        placed === null ||
        Math.abs(placed.x - next.x) > 0.01 ||
        Math.abs(placed.y - next.y) > 0.01 ||
        Math.abs(placed.scale - next.scale) > 0.0001 ||
        placed.clipPath !== next.clipPath ||
        placed.interactive !== next.interactive;
      const aboveChanged = placedAboveClip !== clips.above || placedHidden !== hidden;
      const shouldPlaceWebview = ownsSurface && (moved || phase !== "frame");
      const shouldPlaceAbove =
        aboveWebviewRef.current !== null &&
        (moved || aboveChanged || presentationChanged || phase !== "frame");
      if (shouldPlaceWebview || shouldPlaceAbove) {
        const apply = () => {
          if (shouldPlaceWebview) lease.place(next);
          if (shouldPlaceAbove && aboveWebviewRef.current) {
            placeAboveWebview(aboveWebviewRef.current, next, clips.above, width, height, hidden);
          }
        };
        if (scheduleWrite) scheduleWrite(apply);
        else apply();
      }
      placed = next;
      placedAboveClip = clips.above;
      placedHidden = hidden;
      return moved || aboveChanged;
    };
    updateRef.current = update;
    update("start");
    const stopTracking = trackBrowserSurfaceSlot(element, update);
    const observed: Element[] = [element];
    // Inline shells animate without resizing the slot, so observe the shell too.
    const panel = element.closest('[data-preview-panel-mode="inline"]');
    if (panel) observed.push(panel);
    // Sidebar width changes move the slot without changing its size or column offset.
    observed.push(...document.querySelectorAll('[data-slot="sidebar-gap"]'));
    const stopObserving = observeResize(observed, () => {
      update("start");
      kickBrowserSurfaceTracking();
    });
    return () => {
      if (slotRef.current === element) slotRef.current = null;
      stopObserving();
      stopTracking();
      if (updateRef.current === update) updateRef.current = null;
      lease.release();
    };
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes visibility, radius and stacking to the desktop browser surface after layout
  useLayoutEffect(() => {
    presentationRef.current = { visible, cornerRadius, zIndex };
    updateRef.current?.("start");
  }, [
    cornerRadius,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A layoutVersion bump means the slot moved without resizing, so it re-presents at the new position.
    layoutVersion,
    visible,
    zIndex,
  ]);

  const attachAboveWebview = (node: HTMLDivElement | null) => {
    aboveWebviewRef.current = node;
    if (node) updateRef.current?.("start");
  };

  const overlay = aboveWebview ?? (sheetLayer && visible ? children : undefined);
  return (
    <>
      <div
        ref={attachSurface}
        className={className}
        data-browser-surface-slot={tabId}
        // A modal sheet aria-hides the webview's fixed layer, so the slot adopts it in the
        // accessibility tree; the webview cannot move into the sheet without losing its guest.
        aria-owns={sheetLayer !== null && visible ? browserSurfaceElementId(tabId) : undefined}
      />
      {sheetLayer === null ? children : null}
      {overlay === undefined
        ? null
        : createPortal(
            <div
              ref={attachAboveWebview}
              role={aboveWebviewLabel ? "region" : undefined}
              aria-label={aboveWebviewLabel}
              onPointerDownCapture={(event) => {
                // Portaled controls claim pane focus through their slot, as guest presses do.
                const replay = new PointerEvent("pointerdown", {
                  bubbles: true,
                  pointerType: event.pointerType,
                });
                focusReplayOrigins.set(replay, event.target);
                slotRef.current?.dispatchEvent(replay);
              }}
              className="pointer-events-none fixed top-0 left-0 origin-top-left"
              data-browser-surface-overlay={tabId}
              data-base-ui-portal={sheetLayer ? "" : undefined}
              style={{
                zIndex: Math.max(zIndex, sheetLayer?.zIndex ?? 0) + 1,
                borderRadius: cornerRadius,
              }}
            >
              {overlay}
            </div>,
            sheetLayer?.container ?? document.body,
          )}
    </>
  );
}
