export interface ThreadCanvasSkyMask {
  readonly fadeHeight: number;
  readonly gradientUnits: "userSpaceOnUse";
  readonly fadeStartOpacity: 0;
  readonly fadeEndOpacity: 1;
  readonly opaqueY: number;
}

export type ThreadCanvasBackdropModel =
  | { readonly kind: "screen" }
  | { readonly kind: "fables-sky"; readonly mask: ThreadCanvasSkyMask };

export function resolveThreadCanvasBackdrop(input: {
  readonly fablesSky: boolean;
  readonly fadeHeight: number;
}): ThreadCanvasBackdropModel {
  if (!input.fablesSky) return { kind: "screen" };
  return {
    kind: "fables-sky",
    mask: {
      fadeHeight: input.fadeHeight,
      gradientUnits: "userSpaceOnUse",
      fadeStartOpacity: 0,
      fadeEndOpacity: 1,
      opaqueY: input.fadeHeight,
    },
  };
}
