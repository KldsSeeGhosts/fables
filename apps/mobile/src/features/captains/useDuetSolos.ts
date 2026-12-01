import { useAtomValue } from "@effect/atom-react";
import { selectDuetSolos } from "@t3tools/client-runtime/state/captain-tasks";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import type { Captain, EnvironmentId } from "@t3tools/contracts";

import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { useArchivedThreadSnapshots } from "../archive/useArchivedThreadSnapshots";
import { useCaptainDelegations, useCaptainFamilies } from "./captainSheetSupport";
import { useCaptainAssignments, useCaptainDirectoryShells } from "./useCaptainsDirectory";

export function useCaptainArchivedShells(environmentId: EnvironmentId | null) {
  const { snapshots } = useArchivedThreadSnapshots(environmentId === null ? [] : [environmentId]);
  if (environmentId === null) return [];
  const archived = snapshots.find((entry) => entry.environmentId === environmentId);
  return archived?.snapshot.threads.map((shell) => presentThreadShell(environmentId, shell)) ?? [];
}

export function useDuetSolos(environmentId: EnvironmentId, captain: Captain | null) {
  const connected = useAtomValue(connectedEnvironmentIdsAtom, (ids) => ids.includes(environmentId));
  const threadId = captain?.primaryThreadId ?? null;
  const enabled = threadId !== null && connected;
  const assignments = useCaptainAssignments(enabled);
  const liveShells = useCaptainDirectoryShells(enabled);
  const archivedShells = useCaptainArchivedShells(enabled ? environmentId : null);
  const subagents = useCaptainDelegations(
    enabled ? environmentId : null,
    enabled ? threadId : null,
  );
  useCaptainFamilies(
    enabled && captain !== null
      ? [{ environmentId, captains: [{ ...captain, earlierThreadIds: [] }] }]
      : [],
  );
  return enabled && captain !== null
    ? selectDuetSolos({
        captain,
        shells: [...archivedShells, ...liveShells],
        assignments,
        lineage: { environmentId, threadId: captain.primaryThreadId, subagents },
      })
    : null;
}
