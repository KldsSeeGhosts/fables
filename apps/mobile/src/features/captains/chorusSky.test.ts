import { describe, expect, it } from "vite-plus/test";

import {
  CHORUS_GLOW,
  CHORUS_RING,
  CHORUS_WASH,
  CHORUS_WASH_TOP,
  chorusSkyColors,
} from "./chorusSky";

describe("chorusSky", () => {
  it("gives Chorus its own sky in light and dark", () => {
    expect(chorusSkyColors("light")).toEqual({ color: "#4f48b5", ring: "#4f48b538" });
    expect(chorusSkyColors("dark")).toEqual({ color: "#aaa4f6", ring: "#aaa4f638" });
  });

  it("keeps the opacities PR 40's duetShell.css chose", () => {
    expect([CHORUS_WASH_TOP, CHORUS_WASH, CHORUS_GLOW, CHORUS_RING]).toEqual([
      0.06, 0.12, 0.16, 0.22,
    ]);
  });
});
