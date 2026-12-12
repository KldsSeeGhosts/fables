import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_MOBILE_THEME_ID,
  flattenThemeColor,
  themeColorContrastRatio,
} from "../../lib/mobileTheme";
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

  it("keeps the wash deep enough that the rows never sit on near-white", () => {
    for (const mode of ["light", "dark"] as const) {
      const wash = DUET_SKY_WASH[mode];
      expect(wash.map(([offset]) => offset)).toEqual([0, 0.22, 0.5, 0.8, 1]);
    }
    expect(Math.min(...DUET_SKY_WASH.light.map(([, opacity]) => opacity))).toBe(0.13);
  });

  it("holds sky ink at 4.5:1 on the deepest sky, darkening it in light and lifting it in dark", () => {
    const light = duetSkyTokens(salon("light"), "light");
    const deepest = "#b7b5dd";
    for (const ink of [
      light.muted,
      light.workingText,
      light.needsInputText,
      light.readyText,
      light.failedText,
    ]) {
      expect(themeColorContrastRatio(ink, deepest)).toBeGreaterThanOrEqual(4.5);
    }
    expect(themeColorContrastRatio(light.badgeForeground, light.needsInput)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(light.row).toBe("#4f48b521");
    const defaultTokens = resolveDuetTokens(
      DEFAULT_MOBILE_THEME_ID,
      "light",
      getMobileThemeRuntimeVariables(DEFAULT_MOBILE_THEME_ID, "light", "ios"),
    );
    const defaultSky = duetSkyTokens(defaultTokens, "light");
    for (const [ink, base] of [
      [defaultSky.muted, defaultTokens.muted],
      [defaultSky.needsInputText, defaultTokens.needsInputText],
      [defaultSky.readyText, defaultTokens.readyText],
      [defaultSky.failedText, defaultTokens.failedText],
    ] as const) {
      expect(themeColorContrastRatio(ink, deepest)).toBeGreaterThanOrEqual(4.5);
      expect(themeColorContrastRatio(ink, deepest)).toBeGreaterThan(
        themeColorContrastRatio(base, deepest),
      );
    }
    const defaultDark = resolveDuetTokens(
      DEFAULT_MOBILE_THEME_ID,
      "dark",
      getMobileThemeRuntimeVariables(DEFAULT_MOBILE_THEME_ID, "dark", "ios"),
    );
    expect(
      themeColorContrastRatio(duetSkyTokens(defaultDark, "dark").muted, "#25242d"),
    ).toBeGreaterThanOrEqual(4.5);
    const dark = salon("dark");
    const darkSky = duetSkyTokens(dark, "dark");
    expect(darkSky.row).toBe("#ffffff1c");
    // A selected row on the deepest dark sky: 26% sky, then the 11% white row fill.
    const darkZenith = flattenThemeColor(
      "#aaa4f642",
      flattenThemeColor(dark.sidebar, dark.background),
    );
    const darkSelected = flattenThemeColor("#ffffff1c", darkZenith);
    for (const ink of [
      darkSky.muted,
      darkSky.workingText,
      darkSky.needsInputText,
      darkSky.readyText,
      darkSky.failedText,
    ]) {
      expect(themeColorContrastRatio(ink, darkSelected)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("holds sky ink at 4.5:1 on the grouped cards that tab pages float on the sky", () => {
    for (const themeId of [DEFAULT_MOBILE_THEME_ID, "ksg-salon"] as const) {
      for (const mode of ["light", "dark"] as const) {
        const variables = getMobileThemeRuntimeVariables(themeId, mode, "ios");
        const sky = duetSkyTokens(resolveDuetTokens(themeId, mode, variables), mode);
        const card = flattenThemeColor(
          variables["--color-grouped-card"],
          flattenThemeColor(variables["--color-screen"], "#000000"),
        );
        for (const ink of [sky.muted, sky.meta, sky.icon]) {
          expect(themeColorContrastRatio(ink, card)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});
