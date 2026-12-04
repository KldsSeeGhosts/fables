/** How many prompted turns may reuse a briefing before it is sent again in full. */
const CAPTAIN_BRIEFING_REFRESH_TURNS = 8;
const MAX_TRACKED_PROVIDER_THREADS = 512;

export interface CaptainBriefingDelivery {
  /** The durable provider thread row; combined with the native session below for the ledger key. */
  readonly providerThreadId: string;
  /** The native conversation receiving this turn. A replacement session must not reuse the old briefing. */
  readonly nativeThreadId?: string | null;
  /** The model this turn is starting with, when orchestration knows it. */
  readonly model?: string | null;
  /** Latest completed compaction persisted for this native session. */
  readonly latestCompletedCompactionAt?: string;
  /** The provider thread's last reported context size; a drop means it was compacted. */
  readonly usedTokens: number | null;
  /** The same session's context limits, for the context pressure note. */
  readonly maxTokens?: number | null;
  readonly autoCompactThreshold?: number | null;
  /** The prompt budget's reservation for this briefing, when the turn starter has computed it. */
  readonly maxBytes?: number;
}

export const captainBriefingLedgerKey = (
  delivery: Pick<CaptainBriefingDelivery, "providerThreadId" | "nativeThreadId">,
) => `${delivery.providerThreadId}\0${delivery.nativeThreadId ?? ""}`;

// FNV-1a; only compares one briefing with the last one sent, so collisions just skip one refresh.
const fingerprint = (text: string) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return `${text.length}:${hash >>> 0}`;
};

interface SentBriefing {
  readonly hash: string;
  readonly turnsSince: number;
  readonly usedTokens: number | null;
  readonly deliveredAt: string;
  readonly model?: string | null;
}

const timestampMillis = (value: string) => {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
};

/**
 * Tracks which Captain briefing each provider thread already holds, so a long-lived Captain gets
 * its profile once and then only what changed. It lives in memory: after a server restart every
 * provider thread is sent the full briefing again, which is the safe direction to be wrong in.
 */
export function makeCaptainBriefingLedger(refreshTurns = CAPTAIN_BRIEFING_REFRESH_TURNS) {
  const sent = new Map<string, SentBriefing>();

  return {
    forget(key: string) {
      sent.delete(key);
    },
    /** Whether this turn must carry the full briefing, and how to record that the turn took it. */
    plan(delivery: CaptainBriefingDelivery, briefing: string) {
      const key = captainBriefingLedgerKey(delivery);
      const hash = fingerprint(briefing);
      const previous = sent.get(key);
      const compactedByUsage =
        previous?.usedTokens != null &&
        delivery.usedTokens !== null &&
        delivery.usedTokens < previous.usedTokens;
      const deliveredAt =
        previous?.deliveredAt === undefined ? undefined : timestampMillis(previous.deliveredAt);
      const compactedAt =
        delivery.latestCompletedCompactionAt === undefined
          ? undefined
          : timestampMillis(delivery.latestCompletedCompactionAt);
      const compactedByTurnItem =
        compactedAt !== undefined && (deliveredAt === undefined || compactedAt > deliveredAt);
      const compacted = compactedByUsage || compactedByTurnItem;
      const modelChanged = previous !== undefined && previous.model !== delivery.model;
      const full =
        previous === undefined ||
        previous.hash !== hash ||
        compacted ||
        modelChanged ||
        previous.turnsSince + 1 >= refreshTurns;
      const commit = (offeredAt: string, fullBriefingDelivered = true) => {
        sent.delete(key);
        sent.set(key, {
          hash: fullBriefingDelivered ? hash : "",
          turnsSince: full ? 0 : previous!.turnsSince + 1,
          usedTokens: delivery.usedTokens,
          deliveredAt: full ? offeredAt : previous!.deliveredAt,
          ...(delivery.model === undefined ? {} : { model: delivery.model }),
        });
        if (sent.size > MAX_TRACKED_PROVIDER_THREADS) {
          sent.delete(sent.keys().next().value!);
        }
      };
      return { key, full, compacted, commit };
    },
  };
}
