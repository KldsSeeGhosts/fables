import type {
  CaptainAssignmentCard,
  CaptainInboxItem,
} from "@t3tools/client-runtime/state/captains";
import type { CaptainId, EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";

export type DuetNeedsYouEntry =
  | {
      readonly kind: "approval" | "input";
      readonly key: string;
      readonly title: string;
      readonly environmentId: EnvironmentId;
      readonly captainId: CaptainId;
      readonly threadRef: ScopedThreadRef;
      readonly sourceThreadId?: ScopedThreadRef["threadId"];
      /** The request to show first in the thread, when known. */
      readonly requestId: string | null;
      readonly decisionTarget?: NonNullable<CaptainInboxItem["decisionTarget"]>;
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
  const unique = new Map(
    inbox.map((item) => [
      JSON.stringify([item.threadRef.environmentId, item.threadRef.threadId, item.requestId]),
      item,
    ]),
  );
  const requests: DuetNeedsYouEntry[] = Array.from(unique.values()).flatMap((item) =>
    item.kind === "approval" || item.kind === "input"
      ? [
          {
            kind: item.kind,
            key: `${item.kind}:${item.threadRef.environmentId}:${item.threadRef.threadId}:${item.requestId}`,
            ...(item.decisionTarget ? { decisionTarget: item.decisionTarget } : {}),
            title: item.title,
            environmentId: item.environmentId,
            captainId: item.captainId,
            threadRef: item.threadRef,
            ...(item.sourceThreadId ? { sourceThreadId: item.sourceThreadId } : {}),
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
