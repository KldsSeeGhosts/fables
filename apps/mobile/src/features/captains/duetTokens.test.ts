import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { BUILT_IN_THEMES, getThemeColorsForAppearance } from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";

import { DUET_TOKENS, duetTokensForAppearance } from "./duetTokens";

describe("duetTokens", () => {
  it("mirrors the ksg-salon light and dark design values", () => {
    expect(duetTokensForAppearance("light")).toMatchObject({
      background: "#f8f8f6",
      card: "#efeee9",
      cardHover: "#e9e8e3",
      cardActive: "#e5e4df",
      needsInputText: "#86621f",
      ready: "#1e7d2c",
      working: "#d97757",
      workingText: "#a9502f",
    });
    expect(duetTokensForAppearance("dark")).toMatchObject({
      background: "#0b0b0b",
      card: "#262626",
      cardHover: "#2e2e2e",
      cardActive: "#333333",
      ready: "#57b565",
      working: "#d97757",
      workingText: "#e8957a",
    });
    expect(Object.keys(DUET_TOKENS.light).sort()).toEqual(Object.keys(DUET_TOKENS.dark).sort());
  });

  it("shares its surfaces with the ksg-salon palette", () => {
    const theme = BUILT_IN_THEMES.find((candidate) => candidate.id === "ksg-salon")!;
    for (const appearance of ["light", "dark"] as const) {
      const colors = getThemeColorsForAppearance(theme, appearance)!;
      const tokens = duetTokensForAppearance(appearance);
      expect(tokens.background).toBe(colors.canvas);
      expect(tokens.foreground).toBe(colors.text);
      expect(tokens.bubble).toBe(colors.messageSurface);
      expect(tokens.row).toBe(colors.sidebarRowSelected);
    }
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
