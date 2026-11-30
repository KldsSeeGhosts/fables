import { expect, it } from "vite-plus/test";

import {
  captainEmblemOf,
  captainPaletteFor,
  captainPaletteOf,
  DUET_PALETTE_ORDER,
  DUET_PALETTE_SWATCH,
  DUET_PICKER,
  duetAvatar,
  normalizeCaptainAvatar,
} from "./captainPalette.ts";

it("maps legacy presets and colors onto the Duet system", () => {
  expect(captainEmblemOf({ preset: "compass", color: "violet" })).toBe("orb");
  expect(captainPaletteOf({ preset: "compass", color: "violet" })).toBe("plum");
  expect(captainEmblemOf({ preset: "squircle", color: "ink" })).toBe("terminal");
  expect(captainPaletteOf({ preset: "squircle", color: "ink" })).toBe("slate");
  expect(captainEmblemOf({ preset: "mountain", color: "amber" })).toBe("horizon");
  expect(captainPaletteOf({ preset: "mountain", color: "amber" })).toBe("ochre");
});

it("writes the canonical picker value for every Duet emblem and palette", () => {
  expect(DUET_PICKER.emblems).toEqual({
    orb: "circle",
    sunburst: "sparkle",
    "twin-arcs": "clover",
    "heart-wave": "flower",
    terminal: "diamond",
    prism: "triangle",
    orbit: "hexagon",
    horizon: "pentagon",
  });
  expect(DUET_PICKER.palettes).toEqual({
    terracotta: "tangerine",
    rose: "pink",
    cobalt: "blue",
    sage: "green",
    ochre: "orange",
    plum: "purple",
    coral: "red",
    slate: "gray",
    teal: "green",
    moss: "green",
    indigo: "blue",
    berry: "purple",
  });
  for (const palette of DUET_PALETTE_ORDER) {
    const avatar = duetAvatar("orb", palette);
    expect(avatar.palette).toBe(palette);
    expect(captainPaletteOf(avatar)).toBe(palette);
  }
});

it.each([
  ["teal", "sage"],
  ["moss", "sage"],
  ["indigo", "cobalt"],
  ["berry", "plum"],
] as const)("draws %s as %s when an older client drops the palette", (palette, fallback) => {
  const { preset, color } = duetAvatar("orb", palette);
  expect(captainPaletteOf({ preset, color })).toBe(fallback);
});

it("draws the stored color for an unknown palette and preserves the id on save", () => {
  const avatar = { preset: "compass", color: "violet", palette: "constructor" } as const;
  expect(captainPaletteOf(avatar)).toBe("plum");
  expect(normalizeCaptainAvatar(avatar)).toEqual({
    preset: "circle",
    color: "purple",
    palette: "constructor",
  });
});

it("keeps the Anthropic palette values available without theme CSS", () => {
  expect(DUET_PALETTE_SWATCH.terracotta).toEqual({
    ink: "#c15f3c",
    tint: "#fbe4da",
    bubble: "#fdceba",
  });
  expect(DUET_PALETTE_SWATCH.cobalt).toEqual({
    ink: "#2f67b3",
    tint: "#e1ecf9",
    bubble: "#b5d3f6",
  });
  expect(DUET_PALETTE_SWATCH.slate).toEqual({
    ink: "#5b6472",
    tint: "#e8eaee",
    bubble: "#d8dde4",
  });
});

it("upgrades the original Chorus default and preserves palette choices on save", () => {
  const legacyDefault = { preset: "circle", color: "orange" } as const;
  expect(captainPaletteFor({ kind: "chorus", avatar: legacyDefault })).toBe("plum");
  expect(normalizeCaptainAvatar(legacyDefault, "chorus")).toEqual(duetAvatar("orb", "plum"));
  expect(
    captainPaletteFor({
      kind: "chorus",
      avatar: { ...legacyDefault, palette: "ochre" },
    }),
  ).toBe("ochre");
  expect(captainPaletteFor({ kind: "chorus", avatar: { ...legacyDefault, color: "blue" } })).toBe(
    "cobalt",
  );
  expect(
    captainPaletteFor({ kind: "chorus", avatar: { ...legacyDefault, palette: "future-palette" } }),
  ).toBe("ochre");
  expect(captainPaletteFor({ kind: "duet", avatar: legacyDefault })).toBe("ochre");
  expect(normalizeCaptainAvatar(duetAvatar("orb", "ochre"), "chorus")).toEqual(
    duetAvatar("orb", "ochre"),
  );
});
