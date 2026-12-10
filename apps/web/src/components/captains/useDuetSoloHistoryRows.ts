import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  captainAssignmentsOf,
  captainDelegatedLocalTasks,
  captainForThread,
  type CaptainDelegatedLocalTask,
} from "@t3tools/client-runtime/state/captains";
import {
  captainLocalTaskStatus,
  captainTaskActivityMs,
  captainTaskDetail,
  compareCaptainTasks,
  withCaptainTaskAssignments,
  type CaptainTaskRow,
} from "@t3tools/client-runtime/state/captain-tasks";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  type CaptainId,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  useQuietThreadProjection,
  useQuietThreadShells,
  useServerConfigs,
} from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { threadFamilies } from "../../state/threads";
import { useCaptainAssignments } from "./captainsDirectory";
import { useCaptains } from "./useCaptain";

function useCaptainDelegatedTasksHistory(
  environmentId: EnvironmentId,
  captainId: CaptainId | undefined,
  historyScope: ThreadId | undefined,
  enabled: boolean,
) {
  const key = JSON.stringify([captainId ?? null, historyScope ?? null]);
  const [request, setRequest] = useState<{ key: string; cursor: string | null } | null>(null);
  const [loadedPages, setLoadedPages] = useState<
    ReadonlyArray<{
      key: string;
      cursor: string | null;
      subagents: ReadonlyArray<OrchestrationV2Subagent>;
    }>
  >([]);
  const cursor = request?.key === key ? request.cursor : null;
  const query = useEnvironmentQuery(
    enabled && captainId !== undefined
      ? serverEnvironment.captainsDelegatedTasksPage(
          {
            environmentId,
            input: { captainId, cursor, limit: 100 },
          },
          { cacheScope: historyScope },
        )
      : null,
  );
  const loadMore = () => {
    const page = query.data;
    if (!page?.hasMore || page.nextCursor === null) return;
    setLoadedPages((current) => [...current, { key, cursor, subagents: page.subagents }]);
    setRequest({ key, cursor: page.nextCursor });
  };
  return {
    subagents: [
      ...loadedPages.filter((page) => page.key === key).flatMap((page) => page.subagents),
      ...(query.data?.subagents ?? []),
    ],
    hasMore: query.data?.hasMore === true && query.data.nextCursor !== null,
    isPending: query.isPending,
    isFirstPagePending: query.isPending && query.data === null && cursor === null,
    loadMore,
    incomplete:
      query.error !== null || (query.data?.hasMore === true && query.data.nextCursor === null),
  };
}

function localTaskRow(
  entry: CaptainDelegatedLocalTask,
  environmentId: EnvironmentId,
  fallbackTitle: string,
): CaptainTaskRow | null {
  const { thread, subagent } = entry;
  const threadId = thread?.id ?? subagent?.childThreadId;
  if (threadId == null) return null;
  const status = captainLocalTaskStatus(thread, subagent);
  return {
    key: threadId,
    thread,
    subagent,
    target: { environmentId, threadId },
    status,
    updatedAtMs: captainTaskActivityMs({ status, thread, subagent }),
    title: subagent?.title ?? thread?.title ?? fallbackTitle,
    detail: captainTaskDetail({ status, thread, subagent }),
  };
}

function remoteTaskRow(
  task: OrchestrationV2Subagent,
  child: NonNullable<OrchestrationV2Subagent["remoteChild"]>,
  thread: EnvironmentThreadShell | null,
): CaptainTaskRow {
  const status = captainLocalTaskStatus(thread, task);
  return {
    key: task.id,
    thread,
    subagent: task,
    target: child,
    status,
    updatedAtMs: captainTaskActivityMs({ status, thread, subagent: task }),
    title: task.title ?? child.title ?? child.label,
    detail: captainTaskDetail({ status, subagent: task }) ?? child.label,
  };
}

/**
 * Every piece of work a Duet delegated, newest first: archived Solos, handoffs and the durable
 * assignments that date remote work by when it finished. Solo history and the details' Today
 * group read the same rows.
 */
export function useDuetSoloHistoryRows(threadRef: ScopedThreadRef) {
  const gt = useGT();
  const captains = useCaptains(threadRef.environmentId);
  const captain = captainForThread(captains.data, threadRef.threadId);
  const assignmentIndex = useCaptainAssignments();

  // Joined so a Captain snapshot refresh with the same conversations keeps the mounts.
  const conversationIdsKey =
    captain === undefined ? "" : [captain.primaryThreadId, ...captain.earlierThreadIds].join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds each Captain conversation's family rows in shell state while the history is open
  useEffect(() => {
    if (conversationIdsKey === "") return;
    const releases = conversationIdsKey
      .split("\n")
      .map((threadId) =>
        threadFamilies.mount(appAtomRegistry, threadRef.environmentId, ThreadId.make(threadId)),
      );
    return () => {
      for (const release of releases) release();
    };
  }, [conversationIdsKey, threadRef.environmentId]);

  const liveShells = useQuietThreadShells();
  const archived = useArchivedThreadSnapshots([threadRef.environmentId]);
  const archivedShells =
    archived.snapshots.find((entry) => entry.environmentId === threadRef.environmentId)?.snapshot
      .threads ?? [];
  const shells = [
    ...liveShells,
    ...archivedShells.map((thread) => presentThreadShell(threadRef.environmentId, thread)),
  ];
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const currentDelegated = (projection?.subagents ?? []).filter(
    (task) => task.origin === "app_owned",
  );
  const serverConfigs = useServerConfigs();
  const historySupported =
    serverConfigs.get(threadRef.environmentId)?.environment.capabilities
      .captainDelegatedTaskHistory === true;
  const history = useCaptainDelegatedTasksHistory(
    threadRef.environmentId,
    captain?.id,
    captain?.primaryThreadId,
    historySupported && captain !== undefined,
  );
  const historyIncomplete = !historySupported || history.incomplete;
  if (captain === undefined) {
    return { captains, captain, rows: [], history, historyIncomplete };
  }

  const delegatedById = new Map<string, OrchestrationV2Subagent>();
  for (const task of history.subagents) delegatedById.set(task.id, task);
  for (const task of currentDelegated) delegatedById.set(task.id, task);
  const delegated = [...delegatedById.values()];
  const shellsByRef = new Map<string, EnvironmentThreadShell>();
  for (const thread of shells) {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    if (!shellsByRef.has(key)) shellsByRef.set(key, thread);
  }
  const fallbackTitle = gt`Subagent`;
  const shellRows = [
    ...captainDelegatedLocalTasks({
      environmentId: threadRef.environmentId,
      captain,
      shells,
      subagents: delegated,
      includeArchived: true,
    }).flatMap((entry) => {
      const row = localTaskRow(entry, threadRef.environmentId, fallbackTitle);
      return row === null ? [] : [row];
    }),
    ...delegated.flatMap((task) => {
      const child = task.remoteChild;
      if (child === undefined) return [];
      return [remoteTaskRow(task, child, shellsByRef.get(threadKey(child)) ?? null)];
    }),
  ];
  const rows = withCaptainTaskAssignments(
    shellRows,
    captainAssignmentsOf(assignmentIndex, threadRef.environmentId, captain.id),
    undefined,
    shellsByRef,
    true,
  ).sort(compareCaptainTasks);
  return { captains, captain, rows, history, historyIncomplete };
}
