import type {
  CaptainId,
  CaptainScratchLineageEntry,
  CaptainScratchLineageSnapshot,
  CaptainSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

export type CaptainScratchStatus =
  | "needs-approval"
  | "needs-input"
  | "working"
  | "idle"
  | "done"
  | "failed"
  | "stopped"
  | "archived"
  | "deleted";

export interface CaptainScratchLineageRow {
  readonly key: string;
  readonly entry: CaptainScratchLineageEntry;
  readonly status: CaptainScratchStatus;
  /**
   * The source confirmed this status recently and this client is connected to it with a settled
   * subscription. Otherwise the status is only what was last confirmed at `lastConfirmedAt`.
   */
  readonly live: boolean;
}

/** The Captain whose current or earlier conversation is this thread, so a reset keeps its rows. */
export const captainForConversation = (snapshot: CaptainSnapshot | null, threadId: ThreadId) =>
  snapshot?.captains.find(
    (captain) =>
      captain.primaryThreadId === threadId || captain.earlierThreadIds.includes(threadId),
  );

export function captainScratchStatus(
  state: CaptainScratchLineageEntry["state"],
): CaptainScratchStatus {
  if (state.status === "deleted") return "deleted";
  if (state.archived) return "archived";
  if (state.pendingRequestKind != null)
    return state.pendingRequestKind === "user_input" ? "needs-input" : "needs-approval";
  switch (state.status) {
    case "idle":
      return "idle";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
    case "rolled_back":
      return "stopped";
    default:
      return "working";
  }
}

export function captainScratchStatusLabel(
  status: CaptainScratchStatus,
  resolve: MFunctionType = mFallback,
): string {
  switch (status) {
    case "needs-approval":
      return resolve(msg("Needs approval"));
    case "needs-input":
      return resolve(msg("Needs input"));
    case "working":
      return resolve(msg("Working"));
    case "idle":
      return resolve(msg("Idle", { $context: "agent status" }));
    case "done":
      return resolve(msg("Done", { $context: "agent status" }));
    case "failed":
      return resolve(msg("Failed", { $context: "agent status" }));
    case "stopped":
      return resolve(msg("Stopped", { $context: "agent status" }));
    case "archived":
      return resolve(msg("Archived", { $context: "thread status" }));
    case "deleted":
      return resolve(msg("Deleted", { $context: "thread status" }));
  }
}

/**
 * The subscription keeps its last snapshot across a reconnect, so remember the one held while the
 * source was offline; only a later answer is live again.
 */
export function captainScratchOfflineSnapshot<Snapshot>(input: {
  readonly connected: boolean;
  readonly snapshot: Snapshot | null;
  readonly previous: Snapshot | null;
}): Snapshot | null {
  return input.connected ? input.previous : input.snapshot;
}

/**
 * Accepted linked Scratch work for one displayed conversation. Entries attributed to another
 * Captain or conversation are dropped, so a previous thread's snapshot never shows here.
 */
export function selectCaptainScratchLineage(input: {
  readonly captainId: CaptainId;
  readonly conversationThreadId: ThreadId;
  readonly snapshot: CaptainScratchLineageSnapshot | null | undefined;
  /** Connected to the source and holding a settled answer from this connection. */
  readonly live: boolean;
}): ReadonlyArray<CaptainScratchLineageRow> {
  return (input.snapshot?.entries ?? [])
    .filter(
      ({ origin }) =>
        origin.captainId === input.captainId && origin.threadId === input.conversationThreadId,
    )
    .map((entry) => ({
      key: `${entry.destination.environmentId}:${entry.destination.threadId}`,
      entry,
      status: captainScratchStatus(entry.state),
      live: input.live && entry.statusAvailable,
    }));
}
