import { expect, it } from "vite-plus/test";

import {
  captainEmblemOf,
  DUET_EMBLEM_ORDER,
  LATER_EMBLEM_PRESET,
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

it("keeps the original picker shapes and names later emblems beside a shared shape", () => {
  expect(duetAvatar("lantern")).toEqual({ preset: "circle", color: "purple" });
  expect(duetAvatar("moth")).toEqual({ preset: "cloud", color: "purple" });
  expect(duetAvatar("potion")).toEqual({
    preset: LATER_EMBLEM_PRESET,
    color: "purple",
    emblem: "potion",
  });
  expect(captainEmblemOf({ preset: LATER_EMBLEM_PRESET, color: "purple" })).toBe("lantern");
  expect(captainEmblemOf({ preset: "circle", color: "purple", emblem: "retired" })).toBe("lantern");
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
