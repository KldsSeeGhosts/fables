import { describe, expect, it } from "vite-plus/test";

import {
  CHORUS_GLOW,
  CHORUS_RING,
  CHORUS_WASH,
  CHORUS_WASH_TOP,
  chorusSkyColors,
  duetSkyStarColor,
  DUET_SKY_GLOW,
  DUET_SKY_WASH_BOTTOM,
  DUET_SKY_WASH_LOW,
  DUET_SKY_WASH_MID,
  DUET_SKY_WASH_TOP,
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

  it("keeps the sidebar wash's opacities duetShell.css chose", () => {
    expect([
      DUET_SKY_GLOW,
      DUET_SKY_WASH_TOP,
      DUET_SKY_WASH_MID,
      DUET_SKY_WASH_LOW,
      DUET_SKY_WASH_BOTTOM,
    ]).toEqual([0.12, 0.08, 0.05, 0.03, 0.02]);
  });

  it("tints the sidebar's stars with the sky in light and leaves them plain in dark", () => {
    expect(duetSkyStarColor("light", "#0a0a0a")).toBe("#3a3582");
    expect(duetSkyStarColor("dark", "#f4f4f5")).toBe("#f4f4f5");
  });
});
