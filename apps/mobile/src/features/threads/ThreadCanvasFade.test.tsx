import { expect, it } from "vite-plus/test";

import { resolveThreadCanvasBackdrop } from "./threadCanvasBackdrop";

it("uses a masked sky continuation under Fables", () => {
  expect(resolveThreadCanvasBackdrop({ fablesSky: true, fadeHeight: 8 })).toEqual({
    kind: "fables-sky",
    mask: {
      fadeHeight: 8,
      gradientUnits: "userSpaceOnUse",
      fadeStartOpacity: 0,
      fadeEndOpacity: 1,
      opaqueY: 8,
    },
  });
});

it("keeps the screen-colored backdrop outside the Fables sky", () => {
  expect(resolveThreadCanvasBackdrop({ fablesSky: false, fadeHeight: 8 })).toEqual({
    kind: "screen",
  });
});
