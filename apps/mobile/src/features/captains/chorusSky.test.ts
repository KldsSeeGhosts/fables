import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_MOBILE_THEME_ID, themeColorContrastRatio } from "../../lib/mobileTheme";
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

  it("holds sky ink at 4.5:1, darkening it in light and keeping dark ink where it passes", () => {
    const light = duetSkyTokens(salon("light"), "light");
    const deepest = "#dddcec";
    for (const ink of [light.muted, light.workingText, light.needsInputText]) {
      expect(themeColorContrastRatio(ink, deepest)).toBeGreaterThanOrEqual(4.5);
    }
    expect(themeColorContrastRatio(light.badgeForeground, light.needsInput)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(light.row).toBe("#4f48b521");
    const fables = resolveDuetTokens(
      DEFAULT_MOBILE_THEME_ID,
      "light",
      getMobileThemeRuntimeVariables(DEFAULT_MOBILE_THEME_ID, "light", "ios"),
    );
    const fablesSky = duetSkyTokens(fables, "light");
    for (const [ink, base] of [
      [fablesSky.muted, fables.muted],
      [fablesSky.needsInputText, fables.needsInputText],
    ] as const) {
      expect(themeColorContrastRatio(ink, deepest)).toBeGreaterThanOrEqual(4.5);
      expect(themeColorContrastRatio(ink, deepest)).toBeGreaterThan(
        themeColorContrastRatio(base, deepest),
      );
    }
    const fablesDark = resolveDuetTokens(
      DEFAULT_MOBILE_THEME_ID,
      "dark",
      getMobileThemeRuntimeVariables(DEFAULT_MOBILE_THEME_ID, "dark", "ios"),
    );
    expect(
      themeColorContrastRatio(duetSkyTokens(fablesDark, "dark").muted, "#25242d"),
    ).toBeGreaterThanOrEqual(4.5);
    const dark = salon("dark");
    const darkSky = duetSkyTokens(dark, "dark");
    expect(darkSky.row).toBe("#ffffff1c");
    expect(themeColorContrastRatio(darkSky.muted, "#3c3b45")).toBeGreaterThanOrEqual(4.5);
    expect(darkSky.needsInputText).toBe(dark.needsInputText);
  });
});
