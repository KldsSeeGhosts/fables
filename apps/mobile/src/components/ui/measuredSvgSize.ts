export interface SvgCanvasSize {
  readonly width: number;
  readonly height: number;
}

/** Percentages fill the first canvas; after layout the numeric size forces SVG geometry invalidation. */
export function measuredSvgDimensions(size: SvgCanvasSize | null) {
  return size ?? ({ width: "100%", height: "100%" } as const);
}

/** Keep the same object for a bounds event that changed nothing, so React skips a render. */
export function nextSvgCanvasSize(
  previous: SvgCanvasSize | null,
  next: SvgCanvasSize,
): SvgCanvasSize {
  return previous !== null && previous.width === next.width && previous.height === next.height
    ? previous
    : next;
}
