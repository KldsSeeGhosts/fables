import { fleetProjectOf } from "@t3tools/client-runtime/state/fleet-ownership";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { T, Var } from "gt-react";

import { useFleetSnapshots } from "./captainsDirectory";
import { FleetProjectOwnerActions, FleetProjectOwnerDetails } from "./FleetProjectOwner";

/** Who owns each project in a Duet's scope. Scope lets a Duet work there; ownership routes work. */
export function CaptainScopeOwners({
  environmentId,
  projects,
  selected,
}: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selected: ReadonlyArray<ProjectId>;
}) {
  const fleet = useFleetSnapshots();
  const snapshot = fleet.find((entry) => entry.environmentId === environmentId)?.snapshot;
  const tracked = selected.filter((projectId) => fleetProjectOf(snapshot, projectId) !== null);
  if (tracked.length === 0) return null;
  return (
    <div className="grid gap-1.5">
      <span className="text-label">
        <T>Owner</T>
      </span>
      <div className="grid gap-1 rounded-lg border border-border p-1">
        {tracked.map((projectId) => (
          <div key={projectId} className="flex items-start gap-3 rounded-md px-2 py-1.5">
            <div className="grid min-w-0 flex-1 gap-0.5 text-meta text-muted-foreground">
              <span className="truncate text-body text-foreground">
                <Var>
                  {projects.find((project) => project.id === projectId)?.title ??
                    fleetProjectOf(snapshot, projectId)?.title}
                </Var>
              </span>
              <FleetProjectOwnerDetails
                environmentId={environmentId}
                projectId={projectId}
                fleet={fleet}
              />
            </div>
            <FleetProjectOwnerActions
              environmentId={environmentId}
              projectId={projectId}
              fleet={fleet}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
