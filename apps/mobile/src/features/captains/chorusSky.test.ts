import { describe, expect, it } from "vite-plus/test";

import { chorusSkyColors, duetSkyStarColor } from "./chorusSky";

describe("chorusSky", () => {
  it("gives Chorus its own sky in light and dark", () => {
    expect(chorusSkyColors("light")).toEqual({ color: "#4f48b5", ring: "#4f48b538" });
    expect(chorusSkyColors("dark")).toEqual({ color: "#aaa4f6", ring: "#aaa4f638" });
  });

  it("tints the sidebar's stars with the sky in light and leaves them plain in dark", () => {
    expect(duetSkyStarColor("light", "#0a0a0a")).toBe("#3a3582");
    expect(duetSkyStarColor("dark", "#f4f4f5")).toBe("#f4f4f5");
  });
});
