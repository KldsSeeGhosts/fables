import type {
  CaptainAssignmentCard,
  CaptainInboxItem,
} from "@t3tools/client-runtime/state/captains";
import type { Captain, CaptainId, EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";

import { scopedThreadKey } from "../../lib/scopedEntities";

export type DuetNeedsYouEntry =
  | {
      readonly kind: "approval" | "input";
      readonly key: string;
      readonly title: string;
      readonly environmentId: EnvironmentId;
      readonly captainId: CaptainId;
      readonly threadRef: ScopedThreadRef;
      /** The request to show first in the thread, when known. */
      readonly requestId: string | null;
      readonly createdAt?: string;
      readonly updatedAt: string;
    }
  | {
      readonly kind: "review";
      readonly key: string;
      readonly cardKey: string;
      readonly title: string;
      readonly environmentId: EnvironmentId;
      readonly captainId: CaptainId;
      readonly updatedAt: string;
    };

/**
 * Needs you on Home: questions, approvals and results awaiting review, newest first and
 * capped at `limit`. `total` counts all of them so the heading never undercounts.
 */
export function duetNeedsYouQueue(
  inbox: ReadonlyArray<CaptainInboxItem>,
  reviews: ReadonlyArray<CaptainAssignmentCard>,
  limit: number,
): { readonly entries: ReadonlyArray<DuetNeedsYouEntry>; readonly total: number } {
  const requests: DuetNeedsYouEntry[] = inbox.flatMap((item) =>
    item.kind === "approval" || item.kind === "input"
      ? [
          {
            kind: item.kind,
            key: `${item.kind}:${item.threadRef.environmentId}:${item.threadRef.threadId}`,
            title: item.title,
            environmentId: item.environmentId,
            captainId: item.captainId,
            threadRef: item.threadRef,
            requestId: item.requestId,
            ...(item.createdAt === undefined ? {} : { createdAt: item.createdAt }),
            updatedAt: item.updatedAt,
          },
        ]
      : [],
  );
  const results: DuetNeedsYouEntry[] = reviews.map((card) => ({
    kind: "review",
    key: `review:${card.cardKey}`,
    cardKey: card.cardKey,
    title: card.title,
    environmentId: card.ownerEnvironmentId,
    captainId: card.captainId,
    updatedAt: card.updatedAt,
  }));
  const byNewest = (a: DuetNeedsYouEntry, b: DuetNeedsYouEntry) =>
    b.updatedAt.localeCompare(a.updatedAt);
  const entries = [...requests, ...results].sort(byNewest);
  return { entries: entries.slice(0, limit), total: entries.length };
}

/**
 * Keep the selected Duet in the short roster when its normal position is past the limit, and
 * every Duet that waits on the user.
 */
export function shortDuetRoster<
  T extends {
    readonly environment: { readonly environmentId: EnvironmentId };
    readonly captain: Pick<Captain, "id" | "kind" | "primaryThreadId" | "archivedAt">;
  },
>(
  rows: ReadonlyArray<T>,
  limit: number,
  selectedThreadKey: string | null,
  /** Duets with something waiting on the user stay listed past the limit. */
  isWaiting: (row: T) => boolean = () => false,
): { readonly rows: ReadonlyArray<T>; readonly hidden: number } {
  const active = rows.filter(({ captain }) => captain.archivedAt === null);
  const chorus = active.filter(({ captain }) => captain.kind === "chorus");
  const duets = active.filter(({ captain }) => captain.kind !== "chorus");
  const shown = duets.slice(0, limit);
  const selected = duets.find(
    ({ environment, captain }) =>
      scopedThreadKey(environment.environmentId, captain.primaryThreadId) === selectedThreadKey,
  );
  if (shown.length > 0 && selected !== undefined && !shown.includes(selected)) {
    shown[shown.length - 1] = selected;
  }
  const waiting = duets.filter((row) => !shown.includes(row) && isWaiting(row));
  const visible = [...chorus, ...shown, ...waiting];
  return { rows: visible, hidden: rows.length - visible.length };
}
