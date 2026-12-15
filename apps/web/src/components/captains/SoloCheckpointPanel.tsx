import { T } from "gt-react";
import type { SoloCheckpoint } from "../../rightPanelStore";
import { useQuietThreadProjection } from "../../state/entities";
import { useCheckpointDiff } from "../../state/queries";

export default function SoloCheckpointPanel({ checkpoint }: { checkpoint: SoloCheckpoint }) {
  const {
    environmentId,
    threadId,
    runId,
    scopeId,
    checkpointId,
    worktreePath,
    fromTurnCount,
    toTurnCount,
  } = checkpoint;
  const detail = useQuietThreadProjection({ environmentId, threadId });
  const projection = detail?.projection;
  const turns = projection?.checkpoints.filter((entry) => entry.appRunOrdinal === toTurnCount);
  const turn = turns?.length === 1 ? turns[0] : undefined;
  const verified =
    detail?.environmentId === environmentId &&
    projection?.thread.id === threadId &&
    projection.thread.worktreePath === worktreePath &&
    turn?.id === checkpointId &&
    turn.threadId === threadId &&
    turn.runId === runId &&
    turn.scopeId === scopeId &&
    turn.status === "ready" &&
    !turn.conversationOnly &&
    turn.files.length > 0 &&
    fromTurnCount === toTurnCount - 1;
  const { data, error, isPending } = useCheckpointDiff(
    { environmentId, threadId, fromTurnCount, toTurnCount, ignoreWhitespace: false },
    { enabled: verified },
  );
  if (!detail || (verified && isPending)) return <T>Loading…</T>;
  if (
    !verified ||
    error ||
    data?.threadId !== threadId ||
    data.fromTurnCount !== fromTurnCount ||
    data.toTurnCount !== toTurnCount
  ) {
    return <T>No changes available</T>;
  }
  const repositories = data.repositories?.filter((repo) =>
    projection.checkpointScopes.some(
      (scope) =>
        scope.threadId === threadId &&
        scope.repositoryPath === repo.repositoryPath &&
        projection.checkpoints.some(
          (entry) =>
            entry.scopeId === scope.id &&
            entry.threadId === threadId &&
            entry.runId === runId &&
            entry.ordinalWithinScope === toTurnCount &&
            entry.status === "ready" &&
            !entry.conversationOnly,
        ),
    ),
  );
  return (
    <section className="h-full overflow-auto p-3">
      <h2 className="text-label">
        {worktreePath} #{toTurnCount}
      </h2>
      {data.diff && <pre className="text-meta">{data.diff}</pre>}
      {repositories?.map((repo) => (
        <div key={repo.repositoryPath}>
          <h3 className="text-label">{repo.repositoryPath}</h3>
          <pre className="text-meta">{repo.diff}</pre>
        </div>
      ))}
      {!data.diff && !repositories?.length && <T>No changes available</T>}
    </section>
  );
}
