import { expect, it } from "vite-plus/test";

import { DUET_EMBLEM_ORDER } from "./captainPalette.ts";
import {
  DUET_EMBLEM_ACCENT,
  DUET_EMBLEM_SVG,
  DUET_SIDEBAR_GLINTS,
  DUET_SIDEBAR_STARS,
  DUET_SIDEBAR_WINK_PERIODS,
  EMBLEM_MOTION,
  emblemMotionPolicy,
  moonMotionPolicy,
  nightSkyPhaseOffset,
  soloMoonLayers,
  soloMoonState,
  soloMoonSvg,
  soloProviderTone,
  turnItemMoonState,
} from "./nightSky.ts";

it("draws every Duet emblem from static 32px art", () => {
  for (const emblem of DUET_EMBLEM_ORDER) {
    expect(DUET_EMBLEM_SVG[emblem]).toMatch(/^<svg [^>]*viewBox="0 0 32 32"/);
    expect(DUET_EMBLEM_ACCENT[emblem]).toMatch(/^#[0-9a-f]{6}$/);
  }
});

it("matches the exported Codex moons and their mixed shades", () => {
  const codex = soloProviderTone("codex");
  expect(codex).toEqual({ tone: "#a9c6e6", crater: "#4b576b", night: "#292e3b" });
  expect(soloMoonSvg(codex, "working")).toContain('<circle cx="8" cy="8" r="6.4" fill="#4b576b"/>');
  expect(soloMoonSvg(codex, "queued")).toContain('stroke="#a9c6e6" stroke-width="1"');
  expect(soloMoonSvg(codex, "waiting")).toBe(soloMoonSvg(soloProviderTone("pi"), "waiting"));
});

it("gives unknown drivers a neutral tone", () => {
  expect(soloProviderTone("someday").tone).toBe(soloProviderTone(null).tone);
});

it("maps task and turn statuses to moon phases", () => {
  expect(soloMoonState("scheduled")).toEqual({ phase: "queued", dimmed: false });
  expect(soloMoonState("needs-input")).toEqual({ phase: "waiting", dimmed: false });
  expect(soloMoonState("ready").phase).toBe("done");
  expect(soloMoonState("offline")).toEqual({ phase: "queued", dimmed: true });
  expect(turnItemMoonState("running").phase).toBe("working");
  expect(turnItemMoonState("interrupted")).toEqual({ phase: "queued", dimmed: true });
});

it("shares the Duet sidebar's stars, bright and dense up top and faint over the horizon", () => {
  expect(DUET_SIDEBAR_STARS).toHaveLength(22);
  expect(
    DUET_SIDEBAR_STARS.filter(([, , , opacity]) => opacity >= 0.4).every(([, top]) => top <= 12),
  ).toBe(true);
  expect(
    DUET_SIDEBAR_STARS.filter(([, top]) => top > 70).every(([, , , opacity]) => opacity < 0.15),
  ).toBe(true);
  expect(DUET_SIDEBAR_GLINTS.every(([, top]) => top <= 15)).toBe(true);
  expect(Object.keys(DUET_SIDEBAR_WINK_PERIODS).map(Number)).toEqual([2, 5, 9, 13]);
});

it("gates emblem signatures, smaller loops and the waiting spark by display size", () => {
  expect(emblemMotionPolicy(18)).toMatchObject({ signatureOnHover: false, working: false });
  expect(emblemMotionPolicy(20, true)).toMatchObject({ signatureOnHover: true, working: false });
  expect(emblemMotionPolicy(28)).toEqual({
    signatureOnHover: true,
    signatureOnAppear: false,
    working: true,
    amplitude: 0.6,
  });
  expect(emblemMotionPolicy(44)).toMatchObject({ signatureOnAppear: true, amplitude: 1 });
  expect(moonMotionPolicy(14, "waiting", false)).toMatchObject({ entrance: false, loop: true });
  expect(moonMotionPolicy(22, "working", false).loop).toBe(false);
  expect(moonMotionPolicy(28, "working", false)).toMatchObject({
    entrance: true,
    loop: true,
    discStar: false,
  });
  expect(moonMotionPolicy(56, "working", false).discStar).toBe(true);
  expect(moonMotionPolicy(56, "queued", true)).toEqual({
    entrance: false,
    loop: false,
    discStar: false,
  });
});

it("gives the lighthouse, lantern and orbital moonlet distinct movement", () => {
  expect(EMBLEM_MOTION.prism.signature["beam-right"]?.frames[0]).toEqual([0, { sx: 0 }]);
  expect(EMBLEM_MOTION.prism.working["beam-left"]?.frames[2]).toEqual([0.5, { opacity: 1 }]);
  expect(EMBLEM_MOTION.orb.stageSignature?.frames.map(([, pose]) => pose?.angle ?? 0)).toEqual([
    7, -4.5, 2.2, -0.8, 0,
  ]);
  expect(
    EMBLEM_MOTION.orbit.signature["moonlet-front"]?.frames.map(([, pose]) => pose?.opacity),
  ).toEqual(
    EMBLEM_MOTION.orbit.signature["moonlet-back"]?.frames.map(
      ([, pose]) => 1 - (pose?.opacity ?? 0),
    ),
  );
  expect(EMBLEM_MOTION["night-sky"].working.smile?.duration).toBe(3200);
  expect(nightSkyPhaseOffset("duet-a")).toBe(nightSkyPhaseOffset("duet-a"));
  expect(nightSkyPhaseOffset("duet-a")).not.toBe(nightSkyPhaseOffset("duet-b"));
});

it("keeps the moon entrance distinct from its repeating and settled phases", () => {
  const provider = soloProviderTone("codex");
  const working = soloMoonLayers(provider, "working", true).find(
    ({ name }) => name === "terminator",
  );
  expect(working?.entrance?.frames.at(-1)).toEqual([1, { sx: 0.53125 }]);
  expect(working?.loop?.frames[1]).toEqual([0.5, { sx: 0.74 }]);
  const waiting = soloMoonLayers(provider, "waiting", false);
  expect(waiting.find(({ name }) => name === "crescent")?.loop).toBeUndefined();
  expect(waiting.find(({ name }) => name === "spark")?.loop?.duration).toBe(2800);
  expect(soloMoonLayers(provider, "done", true).every((layer) => !layer.loop)).toBe(true);
  expect(
    soloMoonLayers(provider, "failed", true).find(({ name }) => name === "ring")?.entrance?.delay,
  ).toBe(500);
});
