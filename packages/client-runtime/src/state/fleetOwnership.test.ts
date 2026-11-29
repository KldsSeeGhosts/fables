import {
  CaptainError,
  EnvironmentId,
  ProjectId,
  fleetProjectIdForProject,
  type Captain,
  type CaptainSnapshot,
  type FleetProjectRecord,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  fleetOwnerCandidates,
  fleetOwnerSummary,
  fleetOwnerView,
  fleetPlatformLabel,
  fleetProjectReplicas,
  fleetReplicaAuthorities,
  fleetTransferReviewer,
  isStaleFleetRevision,
  type FleetEnvironmentSnapshot,
} from "./fleetOwnership.ts";

const mac = EnvironmentId.make("mac");
const vps = EnvironmentId.make("vps");
const app = ProjectId.make("app");
const appCopy = ProjectId.make("app-copy");

const duet = (id: string, name: string, archived = false) =>
  ({
    id,
    name,
    kind: "duet",
    archivedAt: archived ? "2026-11-01T00:00:00.000Z" : null,
  }) as unknown as Captain;

const record = (overrides: Partial<FleetProjectRecord> = {}): FleetProjectRecord => ({
  projectId: app,
  fleetProjectId: fleetProjectIdForProject(mac, app),
  replicaOf: null,
  owner: null,
  revision: 0,
  updatedAt: "2026-11-01T00:00:00.000Z",
  transfer: null,
  title: "App",
  workspaceRoot: "/src/app",
  repositoryKey: null,
  scopePath: null,
  candidateCaptainIds: [],
  ownerStatus: "unassigned",
  ...overrides,
});

const snapshot = (
  captains: ReadonlyArray<Captain>,
  fleetProjects: ReadonlyArray<FleetProjectRecord>,
) => ({ captains, fleetProjects }) as unknown as CaptainSnapshot;

const replica = record({
  projectId: appCopy,
  fleetProjectId: fleetProjectIdForProject(mac, app),
  replicaOf: { environmentId: mac, projectId: app },
  title: "App copy",
  ownerStatus: "replica",
});

const fleet = (macRecord: FleetProjectRecord): ReadonlyArray<FleetEnvironmentSnapshot> => [
  {
    environmentId: mac,
    label: "Mac",
    snapshot: snapshot([duet("atlas", "Atlas"), duet("old", "Old", true)], [macRecord]),
  },
  { environmentId: vps, label: "VPS", snapshot: snapshot([duet("rook", "Rook")], [replica]) },
];

it("names a local owner, a remote owner, and an owner whose Duet is gone", () => {
  const local = record({
    owner: { environmentId: mac, captainId: "atlas" },
    ownerStatus: "active",
  });
  expect(fleetOwnerSummary(fleetOwnerView(mac, local, fleet(local)))).toBe("Owned by Atlas");

  const remote = record({
    owner: { environmentId: vps, captainId: "rook" },
    ownerStatus: "remote",
  });
  expect(fleetOwnerSummary(fleetOwnerView(mac, remote, fleet(remote)))).toBe(
    "Owned by Rook on VPS",
  );

  const removedRemote = record({
    owner: { environmentId: vps, captainId: "gone" },
    ownerStatus: "remote",
  });
  expect(fleetOwnerView(mac, removedRemote, fleet(removedRemote)).kind).toBe("unavailable");

  const archived = record({
    owner: { environmentId: mac, captainId: "old" },
    ownerStatus: "unavailable",
  });
  expect(fleetOwnerSummary(fleetOwnerView(mac, archived, fleet(archived)))).toBe(
    "Unavailable: Old was archived or removed",
  );
});

it("names overlapping scopes and replica authorities", () => {
  const conflict = record({ candidateCaptainIds: ["atlas", "old"], ownerStatus: "conflict" });
  expect(fleetOwnerSummary(fleetOwnerView(mac, conflict, fleet(conflict)))).toBe(
    "Conflict: 2 Duets cover this project",
  );
  expect(fleetOwnerSummary(fleetOwnerView(vps, replica, fleet(record())))).toBe(
    "Replica of App on Mac",
  );
});

it("offers local Duets and Duets on replica environments, but not the current owner", () => {
  const owned = record({
    owner: { environmentId: mac, captainId: "atlas" },
    ownerStatus: "active",
  });
  expect(fleetOwnerCandidates(mac, owned, fleet(owned)).map(({ name }) => name)).toEqual(["Rook"]);
  expect(
    fleetOwnerCandidates(
      mac,
      owned,
      fleet(owned).map((entry) =>
        entry.environmentId === vps
          ? {
              ...entry,
              snapshot: snapshot(
                [duet("rook", "Rook")],
                [replica, { ...replica, projectId: ProjectId.make("second-copy") }],
              ),
            }
          : entry,
      ),
    ),
  ).toEqual([]);
  expect(fleetProjectReplicas(mac, app, fleet(owned))).toEqual([
    { environmentId: vps, environmentLabel: "VPS", projectId: appCopy, title: "App copy" },
  ]);
  expect(fleetReplicaAuthorities(vps, fleet(owned)).map(({ projectId }) => projectId)).toEqual([
    app,
  ]);
});

it("names the new owner as reviewer, or the previous owner when unassigning", () => {
  const owner = { environmentId: mac, captainId: "atlas" };
  const to = { environmentId: vps, captainId: "rook" };
  expect(fleetTransferReviewer({ owner }, to)).toEqual(to);
  expect(fleetTransferReviewer({ owner }, null)).toEqual(owner);
});

it("recognizes only the stale-revision conflict", () => {
  expect(
    isStaleFleetRevision(
      new CaptainError({
        code: "conflict",
        message: "Fleet project ownership changed before the transfer.",
      }),
    ),
  ).toBe(true);
  expect(
    isStaleFleetRevision(
      new CaptainError({ code: "conflict", message: "Unassign this project before linking it." }),
    ),
  ).toBe(false);
});

it("labels platforms", () => {
  expect(fleetPlatformLabel({ os: "darwin", arch: "arm64" })).toBe("macOS arm64");
  expect(fleetPlatformLabel({ os: "linux", arch: "x64", wsl: true })).toBe("Linux x64 (WSL)");
});
