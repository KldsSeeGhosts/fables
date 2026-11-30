import { expect, it } from "vite-plus/test";

import {
  captainCreatures,
  chorusColors,
  mixInk,
  orbitAxes,
  orbitStops,
  pointOnEllipse,
  rollingWave,
  type CreatureWave,
} from "./captainCreatures.ts";
import { DUET_EMBLEM_ORDER } from "./captainPalette.ts";

it("gives every emblem a body, a pet and an orbit", () => {
  for (const emblem of DUET_EMBLEM_ORDER) {
    const design = captainCreatures[emblem];
    expect(design.body.length).toBeGreaterThan(0);
    expect(design.pet.path.length).toBeGreaterThan(0);
    expect(design.pet.orbit.rx).toBeGreaterThan(design.pet.orbit.ry);
  }
});

it("shows a fractional wave that still loops after one period", () => {
  for (const emblem of DUET_EMBLEM_ORDER) {
    const waves: ReadonlyArray<CreatureWave> = captainCreatures[emblem].waves;
    for (const wave of waves) {
      if (!wave.zig) expect(wave.k % 1).toBe(0.5);
      const strip = rollingWave(wave);
      const period = wave.w / wave.k;
      // Rolling by exactly one period of the strip lands on the same phase.
      expect((-strip.roll / 100) * strip.viewWidth).toBeCloseTo(period, 1);
      expect(strip.stripWidth).toBeCloseTo(((wave.w + period) / wave.w) * 100, 1);
    }
  }
});

it("walks the pet round its tilted orbit, in front for the lower half", () => {
  const orbit = captainCreatures.orb.pet.orbit;
  const stops = orbitStops(orbit);
  expect(stops).toHaveLength(37);
  expect(stops[0]!.front).toBe(true);
  expect(stops[27]!.front).toBe(false);
  expect(stops[0]!.dx).toBeCloseTo(stops.at(-1)!.dx, 5);
  const { ax, ay, bx, by } = orbitAxes(orbit);
  const [x, y] = pointOnEllipse(orbit, 40);
  const t = (40 * Math.PI) / 180;
  expect(orbit.cx + ax * Math.cos(t) + bx * Math.sin(t)).toBeCloseTo(x, 1);
  expect(orbit.cy + ay * Math.cos(t) + by * Math.sin(t)).toBeCloseTo(y, 1);
});

it("derives every colour from the palette ink", () => {
  expect(mixInk("#000000", "#ffffff", 0.5)).toBe("#808080");
  expect(chorusColors("#7e4fae").sky).toHaveLength(3);
});
