import { selectFleetChorus } from "@t3tools/client-runtime/state/captains";
import type { EnvironmentId, FleetChorusHome, FleetChorusStatus } from "@t3tools/contracts";

export function sameChorusHome(a: FleetChorusHome | null, b: FleetChorusHome | null) {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.environmentId === b.environmentId &&
      a.label === b.label &&
      a.threadId === b.threadId)
  );
}

export function resolveHomeFleetChorus(input: {
  readonly candidates: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly enabled: boolean;
    readonly fleetChorusCapability: boolean | undefined;
  }>;
  readonly denied: ReadonlySet<EnvironmentId>;
  readonly live: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly connected: boolean;
    readonly status: FleetChorusStatus | null;
  }>;
  readonly cached: ReadonlyMap<EnvironmentId, FleetChorusHome>;
}) {
  const live = new Map(
    input.live
      .filter((entry) => entry.connected)
      .map((entry) => [entry.environmentId, entry.status]),
  );
  const changes = new Map<EnvironmentId, FleetChorusHome | null>();
  const verified = [];
  const offline = [];
  for (const { environmentId, enabled, fleetChorusCapability } of input.candidates) {
    const cached = input.cached.get(environmentId) ?? null;
    if (!enabled || fleetChorusCapability === false || input.denied.has(environmentId)) {
      if (cached !== null) changes.set(environmentId, null);
      continue;
    }
    const status = live.get(environmentId);
    if (status != null) {
      if (!sameChorusHome(cached, status.home)) changes.set(environmentId, status.home);
      if (status.home !== null) verified.push({ environmentId, status });
      continue;
    }
    if (cached !== null) {
      offline.push({
        environmentId,
        status: {
          home: cached,
          state: "offline" as const,
          localHome: false,
          conflictingHomes: [],
          updatedAt: "1970-01-01T00:00:00.000Z",
        },
      });
    }
  }
  return { fleet: selectFleetChorus(verified) ?? selectFleetChorus(offline), changes };
}
