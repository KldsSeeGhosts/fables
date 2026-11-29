import { fleetProjectOf } from "@t3tools/client-runtime/state/fleet-ownership";
import { useGT } from "gt-react";

import { useFleetSnapshots } from "../captains/captainsDirectory";
import { FleetProjectOwnerActions, FleetProjectOwnerDetails } from "../captains/FleetProjectOwner";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/** Each checkout's owning Duet. Hidden when no checkout's server tracks fleet ownership. */
export function ProjectFleetOwnerSettings({
  members,
}: {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const gt = useGT();
  const fleet = useFleetSnapshots();
  const tracked = members.filter(
    (member) =>
      fleetProjectOf(
        fleet.find((entry) => entry.environmentId === member.environmentId)?.snapshot,
        member.id,
      ) !== null,
  );
  if (tracked.length === 0) return null;
  return (
    <SettingsSection title={gt("Owner", { $context: "the Duet that owns a project" })}>
      {tracked.map((member) => (
        <SettingsRow
          key={member.physicalProjectKey}
          title={member.environmentLabel ?? gt("Environment")}
          description={
            <FleetProjectOwnerDetails
              environmentId={member.environmentId}
              projectId={member.id}
              fleet={fleet}
            />
          }
          control={
            <FleetProjectOwnerActions
              environmentId={member.environmentId}
              projectId={member.id}
              fleet={fleet}
            />
          }
        />
      ))}
    </SettingsSection>
  );
}
