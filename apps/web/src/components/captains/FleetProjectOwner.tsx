import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  fleetOwnerCandidates,
  fleetOwnerSummary,
  fleetOwnerView,
  fleetProjectOf,
  fleetProjectReplicas,
  fleetReplicaAuthorities,
  fleetTransferReviewer,
  isStaleFleetRevision,
  type FleetEnvironmentSnapshot,
  type FleetProjectReplica,
} from "@t3tools/client-runtime/state/fleet-ownership";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  FleetProjectOwnerRef,
  FleetProjectOwnershipInput,
  FleetProjectRecord,
  ProjectId,
} from "@t3tools/contracts";
import { ChevronDownIcon } from "lucide-react";
import * as Option from "effect/Option";
import { T, useGT, useMessages } from "gt-react";
import { useContext, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { serverEnvironment } from "../../state/server";
import { readPreparedConnection, usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";

interface FleetProjectOwnerProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly fleet: ReadonlyArray<FleetEnvironmentSnapshot>;
}

/** The project's fleet record, or null when its server predates fleet ownership. */
function fleetProjectRecord({ environmentId, projectId, fleet }: FleetProjectOwnerProps) {
  const entry = fleet.find((candidate) => candidate.environmentId === environmentId);
  return fleetProjectOf(entry?.snapshot, projectId);
}

/** Owner, revision, conflicts, and replicas of one project, as a few quiet lines. */
export function FleetProjectOwnerDetails(props: FleetProjectOwnerProps) {
  const gt = useGT();
  const m = useMessages();
  const record = fleetProjectRecord(props);
  if (record === null) return null;
  const view = fleetOwnerView(props.environmentId, record, props.fleet);
  const replicas = fleetProjectReplicas(props.environmentId, props.projectId, props.fleet);
  const warning = view.kind === "unavailable" || view.kind === "conflict";
  return (
    <span className="grid min-w-0 gap-0.5">
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className={warning ? "text-warning-foreground" : undefined}>
          {fleetOwnerSummary(view, m)}
        </span>
        <Badge variant="outline" size="sm">
          {gt("Revision {revision}", { revision: record.revision })}
        </Badge>
      </span>
      {view.kind === "unavailable" ? (
        <span>
          <T>Chorus will not start Solos here until you transfer or unassign it.</T>
        </span>
      ) : view.kind === "conflict" ? (
        <span>
          {gt("{duets} all cover this project. Choose one owner before Chorus routes work here.", {
            duets: view.candidates.join(", "),
          })}
        </span>
      ) : null}
      {replicas.length > 0 ? (
        <span className="truncate">
          {gt("Replicas: {replicas}", {
            replicas: replicas
              .map((replica) =>
                gt("{project} on {environment}", {
                  project: replica.title,
                  environment: replica.environmentLabel,
                }),
              )
              .join(", "),
          })}
        </span>
      ) : null}
    </span>
  );
}

const ownerLabel = (
  fleet: ReadonlyArray<FleetEnvironmentSnapshot>,
  owner: FleetProjectOwnerRef | null,
) =>
  owner === null
    ? null
    : (fleet
        .find((entry) => entry.environmentId === owner.environmentId)
        ?.snapshot?.captains.find((captain) => captain.id === owner.captainId)?.name ?? null);

/** Transfer, unassign, and replica controls. Each confirms and says what happens to running work. */
export function FleetProjectOwnerActions(props: FleetProjectOwnerProps) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const record = fleetProjectRecord(props);
  const canChange = useAtomValue(
    serverEnvironment.changeFleetProjectOwnership.permissionAtom(props.environmentId),
  );
  const connection = Option.getOrNull(usePreparedConnection(props.environmentId));
  const canEdit =
    canChange && connection !== null && connection.target._tag !== "RelayConnectionTarget";
  const linked = useLinkedEnvironments(
    canEdit && props.fleet.length > 1 ? props.environmentId : null,
  );
  const change = useAtomCommand(serverEnvironment.changeFleetProjectOwnership, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  if (record === null || !canEdit) return null;
  const project = record.title;
  const nextRevision = record.revision + 1;
  const nameOf = (owner: FleetProjectOwnerRef | null) =>
    ownerLabel(props.fleet, owner) ?? gt("its previous Duet");

  const run = async (
    input: FleetProjectOwnershipInput,
    message: string,
    confirmLabel: string,
    destructive = false,
  ) => {
    const confirmed = await (requestConfirmDialog(message, {
      confirmLabel,
      variant: destructive ? "destructive" : "default",
    }) ?? Promise.resolve(false));
    if (!confirmed) return;
    const latest = readPreparedConnection(props.environmentId);
    if (latest === null || latest.target._tag === "RelayConnectionTarget") return;
    setBusy(true);
    const result = await change({ environmentId: props.environmentId, input });
    setBusy(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    const stale = isStaleFleetRevision(error);
    if (stale) {
      registry.refresh(
        serverEnvironment.captainsLive({ environmentId: props.environmentId, input: {} }),
      );
    }
    toastManager.add(
      stale
        ? {
            type: "warning",
            title: gt("Ownership changed before this was saved"),
            description: gt("The latest owner is shown now. Review it and try again."),
          }
        : {
            type: "error",
            title: gt("Could not change project ownership"),
            description: error instanceof Error ? error.message : gt("An error occurred."),
          },
    );
  };

  const transfer = (record: FleetProjectRecord, to: FleetProjectOwnerRef, label: string) => {
    const reviewer = nameOf(fleetTransferReviewer(record, to));
    void run(
      { _tag: "assign", projectId: record.projectId, expectedRevision: record.revision, owner: to },
      gt(
        "Make {owner} the owner of {project}? New work for it routes to {owner}. Work already running keeps going. The receipt names {reviewer} to review it under revision {revision}.",
        { owner: label, project, reviewer, revision: nextRevision },
      ),
      gt("Transfer", { $context: "verb, transfers project ownership" }),
    );
  };

  const unassign = (record: FleetProjectRecord) => {
    const reviewer = nameOf(fleetTransferReviewer(record, null));
    void run(
      {
        _tag: "assign",
        projectId: record.projectId,
        expectedRevision: record.revision,
        owner: null,
      },
      gt(
        "Unassign {project}? No Duet owns it, so Chorus may start Solos for one-off work in it. Work already running keeps going. The receipt names {reviewer} to review it under revision {revision}.",
        { project, reviewer, revision: nextRevision },
      ),
      gt("Unassign", { $context: "verb, removes the owning Duet" }),
      true,
    );
  };

  const linkReplica = (record: FleetProjectRecord, authority: FleetProjectReplica) =>
    void run(
      {
        _tag: "replica",
        projectId: record.projectId,
        expectedRevision: record.revision,
        replicaOf: { environmentId: authority.environmentId, projectId: authority.projectId },
      },
      gt(
        "Link {project} as a replica of {authority} on {environment}? The owner of {authority} decides work here, and ownership changes happen on {environment}. Work already running here keeps going.",
        { project, authority: authority.title, environment: authority.environmentLabel },
      ),
      gt("Link replica"),
    );

  const detach = (record: FleetProjectRecord) =>
    void run(
      {
        _tag: "replica",
        projectId: record.projectId,
        expectedRevision: record.revision,
        replicaOf: null,
      },
      gt(
        "Detach {project} from its authority project? It becomes its own fleet project with no owner. Work already running keeps going.",
        { project },
      ),
      gt("Detach", { $context: "verb, detaches a project replica" }),
      true,
    );

  if (record.replicaOf !== null) {
    return (
      <Button size="xs" variant="secondary" disabled={busy} onClick={() => detach(record)}>
        <T>Detach replica</T>
      </Button>
    );
  }
  const candidates = fleetOwnerCandidates(props.environmentId, record, props.fleet).filter(
    (candidate) =>
      candidate.owner.environmentId === props.environmentId ||
      linked.has(candidate.owner.environmentId),
  );
  const authorities =
    record.owner === null
      ? fleetReplicaAuthorities(props.environmentId, props.fleet).filter((authority) =>
          linked.has(authority.environmentId),
        )
      : [];
  if (candidates.length === 0 && record.owner === null && authorities.length === 0) return null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant="secondary"
            disabled={busy}
            aria-label={gt("Change the owner of {project}", { project })}
          />
        }
      >
        {record.owner === null ? <T>Assign</T> : <T>Transfer</T>}
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {candidates.length > 0 ? (
          <MenuGroup>
            <MenuGroupLabel>
              {record.owner === null ? <T>Make owner</T> : <T>Transfer to</T>}
            </MenuGroupLabel>
            {candidates.map((candidate) => {
              const label =
                candidate.environmentLabel === null
                  ? candidate.name
                  : gt("{owner} on {environment}", {
                      owner: candidate.name,
                      environment: candidate.environmentLabel,
                    });
              return (
                <MenuItem
                  key={`${candidate.owner.environmentId}:${candidate.owner.captainId}`}
                  onClick={() => transfer(record, candidate.owner, label)}
                >
                  {label}
                </MenuItem>
              );
            })}
          </MenuGroup>
        ) : null}
        {authorities.length > 0 ? (
          <MenuGroup>
            <MenuGroupLabel>
              <T>Link as a replica of</T>
            </MenuGroupLabel>
            {authorities.map((authority) => (
              <MenuItem
                key={`${authority.environmentId}:${authority.projectId}`}
                onClick={() => linkReplica(record, authority)}
              >
                {gt("{project} on {environment}", {
                  project: authority.title,
                  environment: authority.environmentLabel,
                })}
              </MenuItem>
            ))}
          </MenuGroup>
        ) : null}
        {record.owner !== null ? (
          <MenuItem variant="destructive" onClick={() => unassign(record)}>
            <T>Unassign</T>
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
