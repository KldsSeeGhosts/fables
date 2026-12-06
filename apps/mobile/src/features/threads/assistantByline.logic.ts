import type { ThreadFeedRow } from "./pending-thread-feed";

/** Each run's first assistant message, which carries the run's byline. */
export function assistantBylineMessageRuns(
  rows: ReadonlyArray<ThreadFeedRow>,
): ReadonlyMap<string, string> {
  const firstByRun = new Map<string, string>();
  for (const row of rows) {
    if (row.type !== "message" || row.message.role !== "assistant") continue;
    const runId = row.message.runId;
    if (runId == null || firstByRun.has(runId)) continue;
    firstByRun.set(runId, row.message.id);
  }
  return new Map([...firstByRun].map(([runId, messageId]) => [messageId, runId]));
}
