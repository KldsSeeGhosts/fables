import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  accentBubbleColors,
  flattenThemeColor,
  themeColorContrastRatio,
  themeColorWithAlpha,
} from "../../lib/mobileTheme";
import { getMobileThemeRuntimeVariables } from "../../lib/mobileThemeVariables";
import { duetSkyTokens } from "../captains/chorusSky";
import { resolveDuetTokens } from "../captains/duetTokens";
import {
  FABLES_SKY_GLOW,
  FABLES_SKY_PALETTE,
  FABLES_SKY_THEME_ID,
  FABLES_USER_BUBBLE_RADIUS,
  fablesBubbleRim,
  fablesColumnSkyLayer,
  fablesRowRim,
  fablesSkyGeometry,
  fablesSkySurfaces,
  fablesSkyTokens,
  fablesSkyVeil,
  fablesThreadSkySurfaces,
  fablesUserBubbleColor,
  fablesUserBubbleGradient,
  fablesUserBubbleSurfaces,
} from "./fablesSkyTheme";

const APPEARANCES = ["light", "dark"] as const;
const ASSETS = NodePath.resolve(import.meta.dirname, "../../../assets/fables-sky");

function pngSize(file: string) {
  const png = NodeFS.readFileSync(file);
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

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
  it("ships both halftones at three pixels per dot and knows their every colour", () => {
    for (const appearance of APPEARANCES) {
      const art = NodePath.join(ASSETS, `sky-${appearance === "dark" ? "dark" : "light"}.png`);
      expect(pngSize(art)).toEqual({ width: 960 * 3, height: 540 * 3 });
      expect(pngPalette(art)).toEqual(FABLES_SKY_PALETTE[appearance]);
    }
    const notice = NodeFS.readFileSync(NodePath.join(ASSETS, "NOTICE.md"), "utf8");
    expect(notice).not.toContain("Nyx");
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
      expect(geometry.width / geometry.dot).toBeCloseTo(960);
      expect(geometry.line).toBeCloseTo(geometry.dot / 4);
    }
  });

  it("holds chat prose, metadata, links and inline code at 4.5:1 over every thread extreme", () => {
    for (const appearance of APPEARANCES) {
      for (const platform of ["ios", "android"]) {
        const theme = variables(appearance, platform);
        const tokens = resolveDuetTokens(FABLES_SKY_THEME_ID, appearance, theme);
        for (const boosted of [false, true]) {
          const surfaces = fablesThreadSkySurfaces(theme["--color-screen"], appearance, boosted);
          for (const [role, ink] of [
            ["body", theme["--color-md-body"]],
            ["metadata", theme["--color-foreground-secondary"]],
            ["muted metadata", theme["--color-foreground-muted"]],
            ["tertiary metadata", theme["--color-foreground-tertiary"]],
            ["inline code", theme["--color-foreground-secondary"]],
            ["link", tokens.link],
          ] as const) {
            for (const surface of surfaces) {
              expect(
                themeColorContrastRatio(ink, surface),
                `${platform} ${appearance} boosted=${boosted} ${role} on ${surface}`,
              ).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      }
    }
  });

  it("holds the new chat's greeting at 4.5:1 inside its veil, which lets more night sky through", () => {
    expect(fablesSkyVeil("hero", "dark", false)).toBeLessThan(
      fablesSkyVeil("thread", "dark", false),
    );
    expect(fablesSkyVeil("hero", "light", false)).toBe(fablesSkyVeil("thread", "light", false));
    for (const appearance of APPEARANCES) {
      const theme = variables(appearance);
      const hero = fablesSkyVeil("hero", appearance, false);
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

  it("selects sidebar rows and holds their ink at 4.5:1 on the veiled sky", () => {
    for (const appearance of APPEARANCES) {
      const tokens = resolveDuetTokens(FABLES_SKY_THEME_ID, appearance, variables(appearance));
      const sky = fablesSkyTokens(tokens, appearance);
      expect(sky).toBe(fablesSkyTokens(tokens, appearance));
      // Night rows glow; daylight rows are desktop's cream paper over the sage.
      expect(sky.row.startsWith(appearance === "dark" ? FABLES_SKY_GLOW.dark : "#f5f2e8")).toBe(
        true,
      );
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

  it("uses the approved daylight and night user-bubble treatments", () => {
    expect(FABLES_USER_BUBBLE_RADIUS).toBe(14);
    expect(variables("light")["--color-md-body"]).toBe("#1b2a2e");
    expect(variables("light")["--color-foreground-secondary"]).toBe("#3b4e53");
    expect(fablesUserBubbleColor("light", false)).toBe("#dbe6e1");
    expect(fablesUserBubbleColor("dark", false)).toBe("#111027ec");
    expect(fablesUserBubbleColor("dark", true)).toBe("#111027");
    for (const appearance of APPEARANCES) {
      const theme = variables(appearance);
      expect(resolveDuetTokens(FABLES_SKY_THEME_ID, appearance, theme).userBubble).toBe(
        fablesUserBubbleColor(appearance, false),
      );
    }

    const light = fablesUserBubbleGradient("light", false);
    expect(light).toMatchObject({
      startColor: "#dbe6e1",
      startOpacity: 1,
      endColor: "#efebdd",
      endOpacity: 1,
    });
    const dark = fablesUserBubbleGradient("dark", false);
    expect(dark?.startColor).toBe("#887bec");
    expect(dark?.startOpacity).toBeCloseTo(0x40 / 255, 8);
    expect(dark?.endColor).toBe("#7187fa");
    expect(dark?.endOpacity).toBeCloseTo(0x0c / 255, 8);
    expect(fablesUserBubbleGradient("dark", true)).toBeNull();

    expect(fablesBubbleRim("light", false)).toBeNull();
    expect(fablesBubbleRim("dark", false)).toBe(`${FABLES_SKY_GLOW.dark}4d`);
    expect(fablesBubbleRim("dark", true)).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("holds user bubble text, links, inline code, chips and metadata at 4.5:1", () => {
    for (const appearance of APPEARANCES) {
      for (const platform of ["ios", "android"]) {
        const theme = variables(appearance, platform);
        for (const boosted of [false, true]) {
          const bubble = fablesUserBubbleColor(appearance, boosted);
          const accent = accentBubbleColors(bubble);
          const userInk = theme["--color-user-bubble-foreground"];
          const chipOverlay = themeColorWithAlpha(
            accent.foreground === "#ffffff" ? "#000000" : "#ffffff",
            0.16,
          );
          const surfaces = fablesUserBubbleSurfaces(theme["--color-screen"], appearance, boosted);
          for (const surface of surfaces) {
            const chip = flattenThemeColor(chipOverlay, surface);
            const muted = flattenThemeColor(theme["--color-user-bubble-foreground-muted"], surface);
            for (const [role, ink, surfaceColor] of [
              ["text and links", userInk, surface],
              ["inline code and chips", userInk, chip],
              ["metadata", muted, surface],
            ] as const) {
              expect(
                themeColorContrastRatio(ink, surfaceColor),
                `${platform} ${appearance} boosted=${boosted} ${role} on ${surfaceColor}`,
              ).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      }
    }
  });

  it("paints a chat's sky, or a draft's hero, across its whole workspace column", () => {
    expect(fablesColumnSkyLayer({ name: "Thread", params: { threadId: "t" } })).toBe("thread");
    expect(fablesColumnSkyLayer({ name: "Thread", params: { draft: { projectId: "p" } } })).toBe(
      "hero",
    );
    expect(fablesColumnSkyLayer({ name: "Thread" })).toBe("thread");
    expect(fablesColumnSkyLayer({ name: "Settings" })).toBeUndefined();
  });
});
