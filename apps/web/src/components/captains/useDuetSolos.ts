import {
  selectDuetSolos,
  selectEarlierWaitingSolos,
} from "@t3tools/client-runtime/state/captain-tasks";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import type { Captain, ScopedThreadRef } from "@t3tools/contracts";

import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import {
  useQuietThreadProjection,
  useQuietThreadShellsWhen,
  useReopenedRemoteTasks,
} from "../../state/entities";
import { useCaptainAssignments } from "./captainsDirectory";

export function useDuetSolos(
  ref: ScopedThreadRef,
  captain: Captain | undefined,
  { activeOnly = false }: { readonly activeOnly?: boolean } = {},
) {
  const { environmentId, threadId } = ref;
  const projection = useQuietThreadProjection(captain === undefined ? null : ref)?.projection;
  const connectedShells = useQuietThreadShellsWhen(captain !== undefined);
  const reopened = useReopenedRemoteTasks(ref);
  const subagents = (projection?.subagents ?? []).map((agent) =>
    reopened.has(agent.id) ? { ...agent, status: "running" as const, startedAt: null } : agent,
  );
  const needsArchivedShells =
    captain !== undefined &&
    (!activeOnly ||
      subagents.some(
        (agent) =>
          isOrchestrationV2WorkActive(agent.status) &&
          agent.childThreadId !== null &&
          !connectedShells.some(
            (shell) => shell.environmentId === environmentId && shell.id === agent.childThreadId,
          ),
      ));
  const archived = useArchivedThreadSnapshots(
    captain === undefined || !needsArchivedShells ? [] : [environmentId],
  );
  const archivedShells = archived.snapshots.find((entry) => entry.environmentId === environmentId)
    ?.snapshot.threads;
  const assignments = useCaptainAssignments(captain !== undefined);
  if (captain === undefined) return null;
  const shells = [
    ...(archivedShells ?? []).map((shell) => presentThreadShell(environmentId, shell)),
    ...connectedShells,
  ];
  const selection = selectDuetSolos({
    captain,
    shells,
    assignments,
    lineage: { environmentId, threadId, subagents },
  });
  if (activeOnly || threadId !== captain.primaryThreadId) return selection;
  const earlierWaiting = selectEarlierWaitingSolos({
    captain,
    environmentId,
    shells,
    exclude: selection.rows,
  });
  return earlierWaiting.length === 0
    ? selection
    : { ...selection, visible: [...earlierWaiting, ...selection.visible] };
}
