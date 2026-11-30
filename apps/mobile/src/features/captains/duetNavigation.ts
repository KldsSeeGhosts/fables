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
 * A short roster: active rows in their order up to `limit`, plus the selected Duet when it is
 * further down, so a fold or rotation never drops the open conversation from the list.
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
): { readonly rows: ReadonlyArray<T>; readonly hidden: number } {
  const active = rows.filter(({ captain }) => captain.archivedAt === null);
  const chorus = active.filter(({ captain }) => captain.kind === "chorus");
  const duets = active.filter(({ captain }) => captain.kind !== "chorus");
  const shown = [...chorus, ...duets.slice(0, limit)];
  const selected = active.find(
    ({ environment, captain }) =>
      scopedThreadKey(environment.environmentId, captain.primaryThreadId) === selectedThreadKey,
  );
  if (selected !== undefined && !shown.includes(selected)) shown.push(selected);
  return { rows: shown, hidden: rows.length - shown.length };
}
