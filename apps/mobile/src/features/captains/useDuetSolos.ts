import { useAtomValue } from "@effect/atom-react";
import { selectDuetSolos } from "@t3tools/client-runtime/state/captain-tasks";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { Captain, EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useCallback, useMemo } from "react";

import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { useArchivedThreadSnapshots } from "../archive/useArchivedThreadSnapshots";
import { useCaptainDelegations } from "./captainSheetSupport";
import { hasInFlightDuetSoloMissingLiveShell } from "./duetSoloArchivedShells";
import {
  useCaptainAssignments,
  useCaptainDirectoryShells,
  useCaptainDirectoryShellSelection,
} from "./useCaptainsDirectory";

export function useCaptainArchivedShells(environmentId: EnvironmentId | null) {
  const { snapshots } = useArchivedThreadSnapshots(environmentId === null ? [] : [environmentId]);
  return useMemo(() => {
    if (environmentId === null) return [];
    const archived = snapshots.find((entry) => entry.environmentId === environmentId);
    return (
      archived?.snapshot.threads.map((shell) => presentThreadShell(environmentId, shell)) ?? []
    );
  }, [environmentId, snapshots]);
}

export function useDuetSolos(
  environmentId: EnvironmentId,
  captain: Captain | null,
  threadId?: ThreadId,
) {
  const scope = useDuetSoloScope(
    environmentId,
    captain === null ? null : (threadId ?? captain.primaryThreadId),
  );
  const liveShells = useCaptainDirectoryShells(scope !== null && captain !== null);
  return scope === null || captain === null
    ? null
    : selectDuetSolos({
        captain,
        shells: [...scope.archivedShells, ...liveShells],
        assignments: scope.assignments,
        lineage: scope.lineage,
      });
}

const noSoloCounts = { active: 0, working: 0, needsInput: 0 };
const sameSoloCounts = (previous: typeof noSoloCounts, next: typeof noSoloCounts) =>
  previous.active === next.active &&
  previous.working === next.working &&
  previous.needsInput === next.needsInput;

export function useDuetSoloCounts(thread: ScopedThreadRef, captain: Captain) {
  const scope = useDuetSoloScope(
    thread.environmentId,
    captain.archivedAt === null ? thread.threadId : null,
  );
  const select = useCallback(
    (shells: ReadonlyArray<EnvironmentThreadShell>) => {
      if (scope === null) return noSoloCounts;
      const { active, working, needsInput } = selectDuetSolos({
        captain,
        shells: [...scope.archivedShells, ...shells],
        assignments: scope.assignments,
        lineage: scope.lineage,
      });
      return { active, working, needsInput };
    },
    [captain, scope],
  );
  return useCaptainDirectoryShellSelection(scope !== null, select, sameSoloCounts);
}

function useDuetSoloScope(environmentId: EnvironmentId, threadId: ThreadId | null) {
  const connected = useAtomValue(connectedEnvironmentIdsAtom, (ids) => ids.includes(environmentId));
  const enabled = threadId !== null && connected;
  const assignments = useCaptainAssignments(enabled);
  const subagents = useCaptainDelegations(
    enabled ? environmentId : null,
    enabled ? threadId : null,
  );
  const selectArchivedNeed = useCallback(
    (shells: ReadonlyArray<EnvironmentThreadShell>) =>
      hasInFlightDuetSoloMissingLiveShell({ environmentId, subagents, shells }),
    [environmentId, subagents],
  );
  const needsArchivedShells = useCaptainDirectoryShellSelection(
    enabled,
    selectArchivedNeed,
    Object.is,
  );
  const archivedShells = useCaptainArchivedShells(
    enabled && needsArchivedShells ? environmentId : null,
  );
  return useMemo(
    () =>
      enabled
        ? { archivedShells, assignments, lineage: { environmentId, threadId, subagents } }
        : null,
    [enabled, archivedShells, assignments, environmentId, threadId, subagents],
  );
}
