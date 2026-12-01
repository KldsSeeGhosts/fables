import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { MOBILE_THEME_IDS } from "../../lib/mobileTheme";
import { getMobileThemeRuntimeVariables } from "../../lib/mobileThemeVariables";
import { resolveDuetTokens, SALON_DUET_TOKENS } from "./duetTokens";

describe("duetTokens", () => {
  it("mirrors the ksg-salon light and dark design values", () => {
    expect(
      resolveDuetTokens(
        "ksg-salon",
        "light",
        getMobileThemeRuntimeVariables("ksg-salon", "light", "ios"),
      ),
    ).toMatchObject({
      background: "#ffffff",
      card: "#f6f6f6",
      cardHover: "#efefef",
      cardActive: "#ededed",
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
      background: "#191919",
      card: "#222222",
      cardHover: "#282828",
      cardActive: "#2b2b2b",
      ready: "#57b565",
      working: "#d97757",
      workingText: "#e8957a",
    });
    expect(Object.keys(SALON_DUET_TOKENS.light).sort()).toEqual(
      Object.keys(SALON_DUET_TOKENS.dark).sort(),
    );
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
          link: theme["--color-md-link"],
          working: theme["--color-primary"],
        });
        expect(Object.values(tokens).every(Boolean)).toBe(true);
      }
    },
  );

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
