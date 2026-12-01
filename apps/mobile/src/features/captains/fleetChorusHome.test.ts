import { EnvironmentId, ThreadId, type FleetChorusStatus } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { resolveHomeFleetChorus } from "./fleetChorusHome";

const reporter = EnvironmentId.make("reporter");
const home = {
  environmentId: EnvironmentId.make("linked-home"),
  label: "Linked home",
  threadId: ThreadId.make("captain:chorus:0"),
};
const ready: FleetChorusStatus = {
  state: "ready",
  home,
  localHome: false,
  conflictingHomes: [],
  updatedAt: "2026-12-01T00:00:00.000Z",
};
const input: Parameters<typeof resolveHomeFleetChorus>[0] = {
  candidates: [{ environmentId: reporter, enabled: true, fleetChorusCapability: undefined }],
  cached: new Map([[reporter, home]]),
  denied: new Set(),
  live: [],
};

it("keeps a linked Chorus home offline until verified by the reporting server", () => {
  const live = { environmentId: reporter, status: ready };
  expect(resolveHomeFleetChorus(input).fleet).toMatchObject({
    viaEnvironmentId: reporter,
    status: { home, state: "offline" },
  });
  expect(
    resolveHomeFleetChorus({ ...input, live: [{ ...live, connected: false }] }).fleet?.status.state,
  ).toBe("offline");
  expect(resolveHomeFleetChorus({ ...input, live: [{ ...live, connected: true }] }).fleet).toEqual({
    viaEnvironmentId: reporter,
    status: ready,
  });
});

it("replaces the saved home when a current subscription changes it", () => {
  const updatedHome = { ...home, threadId: ThreadId.make("captain:chorus:1") };
  const result = resolveHomeFleetChorus({
    ...input,
    live: [{ environmentId: reporter, connected: true, status: { ...ready, home: updatedHome } }],
  });
  expect(result.fleet?.status.home).toEqual(updatedHome);
  expect(result.changes).toEqual(new Map([[reporter, updatedHome]]));
});

it("removes and discards a cached home when a current subscription clears it", () => {
  const live = {
    environmentId: reporter,
    status: { ...ready, state: "unconfigured" as const, home: null },
  };
  expect(
    resolveHomeFleetChorus({ ...input, live: [{ ...live, connected: false }] }).changes.size,
  ).toBe(0);
  expect(resolveHomeFleetChorus({ ...input, live: [{ ...live, connected: true }] })).toEqual({
    fleet: null,
    changes: new Map([[reporter, null]]),
  });
});

it("removes and discards a cached Chorus home on read denial or disable", () => {
  const discarded = { fleet: null, changes: new Map([[reporter, null]]) };
  expect(resolveHomeFleetChorus({ ...input, denied: new Set([reporter]) })).toEqual(discarded);
  expect(
    resolveHomeFleetChorus({
      ...input,
      candidates: input.candidates.map((entry) => ({ ...entry, enabled: false })),
    }),
  ).toEqual(discarded);
});
