import { describe, expect, it } from "vite-plus/test";

import { themeColorContrastRatio } from "../../lib/mobileTheme";
import { getMobileThemeRuntimeVariables } from "../../lib/mobileThemeVariables";
import { chorusSkyColors, DUET_SKY_WASH, duetSkyStarColor, duetSkyTokens } from "./chorusSky";
import { resolveDuetTokens } from "./duetTokens";

const salon = (mode: "light" | "dark") =>
  resolveDuetTokens("ksg-salon", mode, getMobileThemeRuntimeVariables("ksg-salon", mode, "ios"));

describe("chorusSky", () => {
  it("gives Chorus its own sky in light and dark", () => {
    expect(chorusSkyColors("light")).toEqual({ color: "#4f48b5", ring: "#4f48b538" });
    expect(chorusSkyColors("dark")).toEqual({ color: "#aaa4f6", ring: "#aaa4f638" });
  });

  it("tints the sidebar's stars with the sky in light and leaves them plain in dark", () => {
    expect(duetSkyStarColor("light", "#0a0a0a")).toBe("#3a3582");
    expect(duetSkyStarColor("dark", "#f4f4f5")).toBe("#f4f4f5");
  });

  it("settles the wash from indigo to the dusk horizon", () => {
    for (const mode of ["light", "dark"] as const) {
      const wash = DUET_SKY_WASH[mode];
      expect(wash[0]![1]).toBe(chorusSkyColors(mode).color);
      expect(wash.at(-1)![1]).not.toBe(chorusSkyColors(mode).color);
      expect(wash.map(([offset]) => offset)).toEqual([0, 0.25, 0.55, 0.82, 1]);
    }
  });

  it("darkens light ink over the sky to at least 4.5:1 and keeps dark ink", () => {
    const light = duetSkyTokens(salon("light"), "light");
    const deepest = "#dddcec";
    for (const ink of [light.muted, light.workingText, light.needsInputText]) {
      expect(themeColorContrastRatio(ink, deepest)).toBeGreaterThanOrEqual(4.5);
    }
    expect(themeColorContrastRatio(light.badgeForeground, light.needsInput)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(light.row).toBe("#4f48b521");
    const dark = salon("dark");
    expect(duetSkyTokens(dark, "dark")).toMatchObject({ muted: dark.muted, row: "#ffffff1c" });
  });
});
