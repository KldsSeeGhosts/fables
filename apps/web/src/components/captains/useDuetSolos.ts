import { selectDuetSolos } from "@t3tools/client-runtime/state/captain-tasks";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import type { Captain, ScopedThreadRef } from "@t3tools/contracts";

import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import {
  useQuietThreadProjection,
  useQuietThreadShellsWhen,
  useReopenedRemoteTasks,
} from "../../state/entities";
import { useCaptainAssignments } from "./captainsDirectory";

export function useDuetSolos(ref: ScopedThreadRef, captain: Captain | undefined) {
  const { environmentId, threadId } = ref;
  const projection = useQuietThreadProjection(captain === undefined ? null : ref)?.projection;
  const connectedShells = useQuietThreadShellsWhen(captain !== undefined);
  const archived = useArchivedThreadSnapshots(captain === undefined ? [] : [environmentId]);
  const archivedShells = archived.snapshots.find((entry) => entry.environmentId === environmentId)
    ?.snapshot.threads;
  const reopened = useReopenedRemoteTasks(ref);
  const assignments = useCaptainAssignments(captain !== undefined);
  if (captain === undefined) return null;
  const shells = [
    ...(archivedShells ?? []).map((shell) => presentThreadShell(environmentId, shell)),
    ...connectedShells,
  ];
  const subagents = (projection?.subagents ?? []).map((agent) =>
    reopened.has(agent.id) ? { ...agent, status: "running" as const, startedAt: null } : agent,
  );
  return selectDuetSolos({
    captain,
    shells,
    assignments,
    lineage: { environmentId, threadId, subagents },
  });
}
