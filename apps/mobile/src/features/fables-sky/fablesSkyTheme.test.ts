import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  accentBubbleColors,
  flattenThemeColor,
  themeColorContrastRatio,
} from "../../lib/mobileTheme";
import { getMobileThemeRuntimeVariables } from "../../lib/mobileThemeVariables";
import { duetSkyTokens } from "../captains/chorusSky";
import { resolveDuetTokens } from "../captains/duetTokens";
import {
  FABLES_SKY_GLOW,
  FABLES_SKY_PALETTE,
  FABLES_SKY_THEME_ID,
  fablesBubbleRim,
  fablesRowRim,
  fablesSkyGeometry,
  fablesSkySurfaces,
  fablesSkyTokens,
  fablesSkyVeil,
} from "./fablesSkyTheme";

const APPEARANCES = ["light", "dark"] as const;
const ASSETS = NodePath.resolve(import.meta.dirname, "../../../assets/fables-sky");
const WEB_ASSETS = NodePath.resolve(import.meta.dirname, "../../../../web/src/assets/fables-sky");

function pngPalette(file: string): ReadonlyArray<string> {
  const png = NodeFS.readFileSync(file);
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    if (png.toString("ascii", offset + 4, offset + 8) === "PLTE") {
      const colors: Array<string> = [];
      for (let index = 0; index < length; index += 3) {
        const start = offset + 8 + index;
        colors.push(`#${png.subarray(start, start + 3).toString("hex")}`);
      }
      return colors;
    }
    offset += 12 + length;
  }
  return [];
}

const variables = (appearance: (typeof APPEARANCES)[number], platform = "ios") =>
  getMobileThemeRuntimeVariables(FABLES_SKY_THEME_ID, appearance, platform);

describe("fables sky", () => {
  it("ships web's art unchanged, with its MIT notice, and knows its every colour", () => {
    for (const appearance of APPEARANCES) {
      const file = `sky-${appearance}.png`;
      expect(NodeFS.readFileSync(NodePath.join(ASSETS, file))).toEqual(
        NodeFS.readFileSync(NodePath.join(WEB_ASSETS, file)),
      );
      expect(pngPalette(NodePath.join(ASSETS, file))).toEqual(FABLES_SKY_PALETTE[appearance]);
    }
    const notice = NodeFS.readFileSync(NodePath.join(ASSETS, "NOTICE.md"), "utf8");
    expect(notice).toContain("MIT License");
    expect(notice).toContain("Copyright (c) 2026 Deepusleepy");
  });

  it("covers the window at every fold and rotation, anchored on whole dots", () => {
    for (const window of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 904, height: 2316 },
      { width: 1812, height: 2176 },
      { width: 1366, height: 1024 },
    ]) {
      const geometry = fablesSkyGeometry(window);
      expect(geometry.width).toBeGreaterThanOrEqual(window.width);
      expect(geometry.height).toBeGreaterThanOrEqual(window.height - 0.001);
      expect(geometry.width / geometry.dot).toBeCloseTo(480);
      expect(geometry.line).toBeCloseTo(geometry.dot / 4);
    }
  });

  it("holds chat text at 4.5:1 over every art colour under the thread veil", () => {
    for (const appearance of APPEARANCES) {
      for (const platform of ["ios", "android"]) {
        const theme = variables(appearance, platform);
        for (const boosted of [false, true]) {
          const surfaces = fablesSkySurfaces(
            theme["--color-screen"],
            appearance,
            fablesSkyVeil("thread", appearance, boosted),
          );
          for (const role of [
            "--color-foreground",
            "--color-foreground-secondary",
            "--color-foreground-muted",
            "--color-foreground-tertiary",
            "--color-placeholder",
            "--color-primary-text",
            "--color-md-body",
            "--color-md-link",
          ] as const) {
            for (const surface of surfaces) {
              expect(
                themeColorContrastRatio(theme[role], surface),
                `${platform} ${appearance} ${role} on ${surface}`,
              ).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      }
    }
  });

  it("holds the new chat's greeting at 4.5:1 inside its veil, which lets more sky through", () => {
    for (const appearance of APPEARANCES) {
      const theme = variables(appearance);
      const hero = fablesSkyVeil("hero", appearance, false);
      expect(hero).toBeLessThan(fablesSkyVeil("thread", appearance, false));
      expect(fablesSkyVeil("hero", appearance, true)).toBeGreaterThan(hero);
      for (const surface of fablesSkySurfaces(theme["--color-screen"], appearance, hero)) {
        for (const role of [
          "--color-foreground",
          "--color-foreground-secondary",
          "--color-foreground-muted",
        ] as const) {
          expect(
            themeColorContrastRatio(theme[role], surface),
            `${appearance} ${role} on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("selects sidebar rows in lavender and holds their ink at 4.5:1 on the veiled sky", () => {
    for (const appearance of APPEARANCES) {
      const tokens = resolveDuetTokens(FABLES_SKY_THEME_ID, appearance, variables(appearance));
      const sky = fablesSkyTokens(tokens, appearance);
      expect(sky).toBe(fablesSkyTokens(tokens, appearance));
      expect(sky.row.startsWith(FABLES_SKY_GLOW[appearance])).toBe(true);
      expect(fablesRowRim(appearance).startsWith(FABLES_SKY_GLOW[appearance])).toBe(true);
      expect(sky.row).not.toBe(duetSkyTokens(tokens, appearance).row);
      const sidebar = flattenThemeColor(tokens.sidebar, tokens.background);
      const surfaces = fablesSkySurfaces(
        sidebar,
        appearance,
        fablesSkyVeil("sidebar", appearance, false),
      );
      for (const surface of [...surfaces, ...surfaces.map((s) => flattenThemeColor(sky.row, s))]) {
        for (const role of [
          "foreground",
          "muted",
          "meta",
          "icon",
          "cardMuted",
          "readyText",
          "failedText",
          "workingText",
          "needsInputText",
        ] as const) {
          expect(
            themeColorContrastRatio(sky[role], surface),
            `${appearance} ${role} on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
      // Status hues stay recognisably theirs; only their lightness moves.
      expect(sky.ready).toBe(tokens.ready);
      expect(sky.needsInput).toBe(tokens.needsInput);
      expect(sky.failed).toBe(tokens.failed);
    }
  });

  it("keeps user bubbles soft and legible", () => {
    for (const appearance of APPEARANCES) {
      const theme = variables(appearance);
      const tokens = resolveDuetTokens(FABLES_SKY_THEME_ID, appearance, theme);
      expect(tokens.userBubble).not.toBe(theme["--color-primary"]);
      expect(themeColorContrastRatio(tokens.userBubble, theme["--color-screen"])).toBeLessThan(1.6);
      expect(
        themeColorContrastRatio(
          accentBubbleColors(tokens.userBubble).foreground,
          tokens.userBubble,
        ),
      ).toBeGreaterThanOrEqual(4.5);
      expect(fablesBubbleRim(appearance).startsWith(FABLES_SKY_GLOW[appearance])).toBe(true);
    }
  });
});
