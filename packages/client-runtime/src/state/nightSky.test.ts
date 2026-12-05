import { expect, it } from "vite-plus/test";

import { DUET_EMBLEM_ORDER } from "./captainPalette.ts";
import {
  DUET_EMBLEM_ACCENT,
  DUET_EMBLEM_SVG,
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
