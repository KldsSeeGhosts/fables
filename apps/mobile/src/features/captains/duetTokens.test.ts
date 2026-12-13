import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { BUILT_IN_THEMES, getThemeColorsForAppearance } from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";

import { getMobileThemeColors, MOBILE_THEME_IDS } from "../../lib/mobileTheme";
import { getMobileThemeRuntimeVariables } from "../../lib/mobileThemeVariables";
import { resolveDuetTokens } from "./duetTokens";

describe("duetTokens", () => {
  it("mirrors the ksg-salon light and dark design values", () => {
    expect(
      resolveDuetTokens(
        "ksg-salon",
        "light",
        getMobileThemeRuntimeVariables("ksg-salon", "light", "ios"),
      ),
    ).toMatchObject({
      background: "#f2f7fd",
      sidebar: "#f2f7fd",
      card: "#e7eff9",
      cardHover: "#e1eaf7",
      cardActive: "#d7e4f6",
      bubble: "#e4edf8",
      userBubble: "#dce8f7",
      link: "#1f4fae",
      foreground: "#1d223b",
      muted: "#535f7b",
      meta: "#535f7b",
      cardMuted: "#535f7b",
      icon: "#535f7b",
      // The palette's #86621f darkens to hold 4.5:1 on the cooler row and card surfaces.
      needsInputText: "#835f1e",
      ready: "#1e7d2c",
      working: "#1f4fae",
      workingText: "#1f4fae",
    });
    expect(
      resolveDuetTokens(
        "ksg-salon",
        "dark",
        getMobileThemeRuntimeVariables("ksg-salon", "dark", "ios"),
      ),
    ).toMatchObject({
      background: "#07071a",
      card: "#141231",
      cardHover: "#1a1840",
      cardActive: "#231f52",
      bubble: "#121029",
      userBubble: "#111027ec",
      needsInputText: "#e3b866",
      ready: "#57b565",
      working: "#a99fff",
      workingText: "#c3bcff",
    });
  });

  it.each(MOBILE_THEME_IDS.filter((id) => id !== "ksg-salon"))(
    "derives Duet colors from the active variables in %s",
    (themeId) => {
      for (const appearance of ["light", "dark"] as const) {
        const theme = getMobileThemeRuntimeVariables(themeId, appearance, "ios");
        const tokens = resolveDuetTokens(themeId, appearance, theme);
        expect(tokens).toMatchObject({
          background: theme["--color-screen"],
          foreground: theme["--color-foreground"],
          card: theme["--color-grouped-card"],
          userBubble: theme["--color-primary"],
          link: theme["--color-md-link"],
          working: theme["--color-primary"],
        });
        expect(Object.values(tokens).every(Boolean)).toBe(true);
      }
    },
  );

  it("shares its surfaces with the ksg-salon palette", () => {
    const theme = BUILT_IN_THEMES.find((candidate) => candidate.id === "ksg-salon")!;
    for (const appearance of ["light", "dark"] as const) {
      const colors =
        appearance === "light"
          ? getMobileThemeColors("ksg-salon", appearance)
          : getThemeColorsForAppearance(theme, appearance)!;
      const variables = getMobileThemeRuntimeVariables("ksg-salon", appearance, "ios");
      const tokens = resolveDuetTokens("ksg-salon", appearance, variables);
      expect(tokens.background).toBe(colors.canvas);
      expect(tokens.foreground).toBe(colors.text);
      expect(tokens.row).toBe(colors.sidebarRowSelected);
      expect(tokens.userBubble).not.toBe(colors.accent);
    }
  });

  it("returns one frozen object for the same theme variables and appearance", () => {
    const theme = getMobileThemeRuntimeVariables("ksg-salon", "dark", "ios");
    const first = resolveDuetTokens("ksg-salon", "dark", theme);

    expect(resolveDuetTokens("ksg-salon", "dark", theme)).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(resolveDuetTokens("ksg-salon", "light", theme)).not.toBe(first);
  });

  it("keeps hardcoded hex colors out of every production Duet component", () => {
    const directory = NodePath.resolve(import.meta.dirname);
    const offenders = NodeFS.readdirSync(directory)
      .filter((name) => name.endsWith(".tsx") && !name.endsWith(".test.tsx"))
      .flatMap((name) => {
        const source = NodeFS.readFileSync(NodePath.join(directory, name), "utf8");
        return /#[0-9a-fA-F]{3,8}\b/.test(source) ? [name] : [];
      });
    expect(offenders).toEqual([]);
  });
});
