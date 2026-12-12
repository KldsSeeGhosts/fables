import { expect, it } from "vite-plus/test";

import {
  captainEmblemOf,
  DUET_EMBLEM_ORDER,
  DUET_PICKER,
  duetAvatar,
  normalizeCaptainAvatar,
} from "./captainPalette.ts";

it("maps legacy presets onto Duet emblems", () => {
  expect(captainEmblemOf({ preset: "compass", color: "violet" })).toBe("lantern");
  expect(captainEmblemOf({ preset: "squircle", color: "ink" })).toBe("lit-window");
  expect(captainEmblemOf({ preset: "mountain", color: "amber" })).toBe("horizon");
  expect(captainEmblemOf({ preset: "pebble", color: "gray" })).toBe("lantern");
  expect(captainEmblemOf({ preset: "gear", color: "gray" })).toBe("comet");
});

it("keeps the eight original picker shapes and stores new emblems in free ones", () => {
  expect(DUET_PICKER.emblems).toEqual({
    lantern: "circle",
    comet: "sparkle",
    "twin-peaks": "clover",
    bloom: "flower",
    "lit-window": "diamond",
    lighthouse: "triangle",
    orbit: "hexagon",
    horizon: "pentagon",
    "paper-boat": "drop",
    "open-book": "pill",
    moth: "cloud",
  });
  for (const emblem of DUET_EMBLEM_ORDER) {
    expect(captainEmblemOf(duetAvatar(emblem))).toBe(emblem);
  }
});

it("writes one fixed colour and no palette", () => {
  const colors = new Set(DUET_EMBLEM_ORDER.map((emblem) => duetAvatar(emblem).color));
  expect(colors.size).toBe(1);
  expect(duetAvatar("lantern")).not.toHaveProperty("palette");
  expect(normalizeCaptainAvatar({ preset: "flower", color: "green", palette: "sage" })).toEqual(
    duetAvatar("bloom"),
  );
});
