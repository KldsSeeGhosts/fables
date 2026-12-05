import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { BUILT_IN_THEMES, getThemeColorsForAppearance } from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";

import { MOBILE_THEME_IDS } from "../../lib/mobileTheme";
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
      background: "#f8f8f6",
      card: "#efeee9",
      cardHover: "#e9e8e3",
      cardActive: "#e5e4df",
      userBubble: "#ba5936",
      needsInputText: "#86621f",
      ready: "#1e7d2c",
      working: "#d97757",
      workingText: "#a9502f",
    });
    expect(
      resolveDuetTokens(
        "ksg-salon",
        "dark",
        getMobileThemeRuntimeVariables("ksg-salon", "dark", "ios"),
      ),
    ).toMatchObject({
      background: "#0b0b0b",
      card: "#262626",
      cardHover: "#2e2e2e",
      cardActive: "#333333",
      userBubble: "#562412",
      ready: "#57b565",
      working: "#d97757",
      workingText: "#e8957a",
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
          bubble: theme["--color-user-bubble"],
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
      const colors = getThemeColorsForAppearance(theme, appearance)!;
      const variables = getMobileThemeRuntimeVariables("ksg-salon", appearance, "ios");
      const tokens = resolveDuetTokens("ksg-salon", appearance, variables);
      expect(tokens.background).toBe(colors.canvas);
      expect(tokens.foreground).toBe(colors.text);
      expect(tokens.bubble).toBe(colors.messageSurface);
      expect(tokens.row).toBe(colors.sidebarRowSelected);
    }
  });

  it("returns one frozen object for the same theme variables and appearance", () => {
    const theme = getMobileThemeRuntimeVariables("ksg-salon", "dark", "ios");
    const first = resolveDuetTokens("ksg-salon", "dark", theme);

    expect(resolveDuetTokens("ksg-salon", "dark", theme)).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(resolveDuetTokens("ksg-salon", "light", theme)).not.toBe(first);
  });

  it("keeps hardcoded hex colors out of every Duet component", () => {
    const directory = NodePath.resolve(import.meta.dirname);
    const offenders = NodeFS.readdirSync(directory)
      .filter((name) => name.endsWith(".tsx"))
      .flatMap((name) => {
        const source = NodeFS.readFileSync(NodePath.join(directory, name), "utf8");
        return /#[0-9a-fA-F]{3,8}\b/.test(source) ? [name] : [];
      });
    expect(offenders).toEqual([]);
  });
});
