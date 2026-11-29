import type {
  Captain,
  CaptainSnapshot,
  EnvironmentId,
  FleetExecutionCapabilities,
  FleetProjectOwnerRef,
  FleetProjectRecord,
  ProjectId,
} from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

/** One connected environment's live Captain snapshot, or null before it loads. */
export interface FleetEnvironmentSnapshot {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly snapshot:
    | {
        readonly captains: ReadonlyArray<Pick<Captain, "id" | "name" | "kind" | "archivedAt">>;
        readonly fleetProjects?: CaptainSnapshot["fleetProjects"];
      }
    | null
    | undefined;
}

export interface FleetProjectReplica {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly projectId: ProjectId;
  readonly title: string;
}

export interface FleetOwnerCandidate {
  readonly owner: FleetProjectOwnerRef;
  readonly name: string;
  /** Null when the Duet runs on the project's own environment. */
  readonly environmentLabel: string | null;
}

export type FleetOwnerView =
  | {
      readonly kind: "owned";
      readonly owner: FleetProjectOwnerRef;
      readonly name: string | null;
      readonly environmentLabel: string | null;
    }
  | {
      readonly kind: "unavailable";
      readonly owner: FleetProjectOwnerRef;
      readonly name: string | null;
    }
  | { readonly kind: "unassigned" }
  | { readonly kind: "conflict"; readonly candidates: ReadonlyArray<string> }
  | {
      readonly kind: "replica";
      readonly environmentLabel: string;
      readonly title: string | null;
    };

export const fleetProjectOf = (
  snapshot: FleetEnvironmentSnapshot["snapshot"],
  projectId: ProjectId,
): FleetProjectRecord | null =>
  snapshot?.fleetProjects?.find((project) => project.projectId === projectId) ?? null;

const snapshotOf = (fleet: ReadonlyArray<FleetEnvironmentSnapshot>, environmentId: EnvironmentId) =>
  fleet.find((entry) => entry.environmentId === environmentId);

const activeDuet = (snapshot: FleetEnvironmentSnapshot["snapshot"], captainId: string) =>
  snapshot?.captains.find(
    (captain) => captain.id === captainId && captain.kind === "duet" && captain.archivedAt === null,
  );

/**
 * What a project's owner line says. The server only knows local Duets, so a remote owner is
 * checked against that environment's own snapshot when this client has one.
 */
export function fleetOwnerView(
  environmentId: EnvironmentId,
  record: FleetProjectRecord,
  fleet: ReadonlyArray<FleetEnvironmentSnapshot>,
): FleetOwnerView {
  const local = snapshotOf(fleet, environmentId)?.snapshot;
  if (record.replicaOf !== null) {
    const authority = snapshotOf(fleet, record.replicaOf.environmentId);
    const title =
      authority?.snapshot?.fleetProjects?.find(
        (project) => project.projectId === record.replicaOf?.projectId,
      )?.title ?? null;
    return {
      kind: "replica",
      environmentLabel: authority?.label ?? record.replicaOf.environmentId,
      title,
    };
  }
  if (record.owner === null) {
    if (record.ownerStatus !== "conflict") return { kind: "unassigned" };
    return {
      kind: "conflict",
      candidates: record.candidateCaptainIds.map(
        (id) => local?.captains.find((captain) => captain.id === id)?.name ?? id,
      ),
    };
  }
  const owner = record.owner;
  const ownerEntry = snapshotOf(fleet, owner.environmentId);
  const named = ownerEntry?.snapshot?.captains.find((captain) => captain.id === owner.captainId);
  if (record.ownerStatus === "unavailable") {
    return { kind: "unavailable", owner, name: named?.name ?? null };
  }
  if (
    owner.environmentId !== environmentId &&
    ownerEntry?.snapshot != null &&
    activeDuet(ownerEntry.snapshot, owner.captainId) === undefined
  ) {
    return { kind: "unavailable", owner, name: named?.name ?? null };
  }
  return {
    kind: "owned",
    owner,
    name: named?.name ?? null,
    environmentLabel:
      owner.environmentId === environmentId ? null : (ownerEntry?.label ?? owner.environmentId),
  };
}

/** Local projects on other environments that name this project as their authority. */
export function fleetProjectReplicas(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  fleet: ReadonlyArray<FleetEnvironmentSnapshot>,
): ReadonlyArray<FleetProjectReplica> {
  return fleet.flatMap((entry) =>
    entry.environmentId === environmentId
      ? []
      : (entry.snapshot?.fleetProjects ?? [])
          .filter(
            (project) =>
              project.replicaOf?.environmentId === environmentId &&
              project.replicaOf.projectId === projectId,
          )
          .map((project) => ({
            environmentId: entry.environmentId,
            environmentLabel: entry.label,
            projectId: project.projectId,
            title: project.title,
          })),
  );
}

/**
 * Duets the server accepts as a new owner: an active local Duet, or an active Duet on an
 * environment holding exactly one registered replica of this project.
 */
export function fleetOwnerCandidates(
  environmentId: EnvironmentId,
  record: FleetProjectRecord,
  fleet: ReadonlyArray<FleetEnvironmentSnapshot>,
): ReadonlyArray<FleetOwnerCandidate> {
  if (record.replicaOf !== null) return [];
  const duets = (entry: FleetEnvironmentSnapshot) =>
    entry.snapshot?.captains.filter(
      (captain) => captain.kind === "duet" && captain.archivedAt === null,
    ) ?? [];
  return fleet
    .filter((entry) => {
      if (entry.environmentId === environmentId) return true;
      const matches = entry.snapshot?.fleetProjects?.filter(
        (project) => project.fleetProjectId === record.fleetProjectId,
      );
      return matches?.length === 1 && matches[0]?.replicaOf != null;
    })
    .flatMap((entry) =>
      duets(entry)
        .filter(
          (captain) =>
            record.owner?.environmentId !== entry.environmentId ||
            record.owner.captainId !== captain.id,
        )
        .map((captain) => ({
          owner: { environmentId: entry.environmentId, captainId: captain.id },
          name: captain.name,
          environmentLabel: entry.environmentId === environmentId ? null : entry.label,
        })),
    );
}

/** Authority projects on other environments this project can be linked to as a replica. */
export function fleetReplicaAuthorities(
  environmentId: EnvironmentId,
  fleet: ReadonlyArray<FleetEnvironmentSnapshot>,
): ReadonlyArray<FleetProjectReplica> {
  return fleet.flatMap((entry) =>
    entry.environmentId === environmentId
      ? []
      : (entry.snapshot?.fleetProjects ?? [])
          .filter((project) => project.replicaOf === null)
          .map((project) => ({
            environmentId: entry.environmentId,
            environmentLabel: entry.label,
            projectId: project.projectId,
            title: project.title,
          })),
  );
}

/** Who the transfer receipt names to review in-flight work; mirrors the server's rule. */
export const fleetTransferReviewer = (
  record: Pick<FleetProjectRecord, "owner">,
  to: FleetProjectOwnerRef | null,
): FleetProjectOwnerRef | null => to ?? record.owner;

/** The server's answer when another change landed after the client read the revision. */
export function isStaleFleetRevision(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { _tag, code, message } = error as Record<string, unknown>;
  return (
    _tag === "CaptainError" &&
    code === "conflict" &&
    typeof message === "string" &&
    message.startsWith("Fleet project ownership changed")
  );
}

export function fleetOwnerSummary(view: FleetOwnerView, resolve: MFunctionType = mFallback) {
  switch (view.kind) {
    case "owned":
      return view.environmentLabel === null
        ? view.name === null
          ? resolve(msg("Owned by a Duet"))
          : resolve(msg("Owned by {owner}", { owner: view.name }))
        : view.name === null
          ? resolve(msg("Owned by a Duet on {environment}", { environment: view.environmentLabel }))
          : resolve(
              msg("Owned by {owner} on {environment}", {
                owner: view.name,
                environment: view.environmentLabel,
              }),
            );
    case "unavailable":
      return view.name === null
        ? resolve(msg("Unavailable: its owner Duet was archived or removed"))
        : resolve(msg("Unavailable: {owner} was archived or removed", { owner: view.name }));
    case "unassigned":
      return resolve(msg("Unassigned", { $context: "project has no owning Duet" }));
    case "conflict":
      return resolve(
        msg("Conflict: {count, plural, other {{count} Duets cover this project}}", {
          count: view.candidates.length,
        }),
      );
    case "replica":
      return view.title === null
        ? resolve(
            msg("Replica of a project on {environment}", { environment: view.environmentLabel }),
          )
        : resolve(
            msg("Replica of {project} on {environment}", {
              project: view.title,
              environment: view.environmentLabel,
            }),
          );
  }
}

const OS_LABELS: Record<FleetExecutionCapabilities["platform"]["os"], string> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
  unknown: "",
};

/** OS and architecture as one name, like "macOS arm64" or "Linux x64 (WSL)". */
export function fleetPlatformLabel(
  platform: FleetExecutionCapabilities["platform"],
  resolve: MFunctionType = mFallback,
) {
  const os = OS_LABELS[platform.os] || resolve(msg("Unknown OS"));
  const arch = platform.arch === "other" ? "" : ` ${platform.arch}`;
  return platform.wsl === true
    ? resolve(msg("{platform} (WSL)", { platform: `${os}${arch}` }))
    : `${os}${arch}`;
}
