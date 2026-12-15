/** How many prompted turns may reuse a briefing before it is sent again in full. */
const CAPTAIN_BRIEFING_REFRESH_TURNS = 8;
const MAX_TRACKED_PROVIDER_THREADS = 512;

export interface CaptainBriefingDelivery {
  /** Only a completed predecessor on a still-loaded session can carry a relative update. */
  readonly continuity?: { readonly runId: string; readonly previousRunId: string | null };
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

type SectionHashes = ReadonlyMap<string, string>;

interface SentBriefing {
  readonly runId: string | undefined;
  readonly hashes: SectionHashes;
  readonly notes: string | undefined;
  readonly reports: ReadonlySet<string> | undefined;
  readonly incomplete: boolean;
  readonly retrySections: readonly string[];
  readonly retryOpenLoops: boolean;
  readonly turnsSince: number;
  readonly usedTokens: number | null;
  readonly coveredThrough: string;
  readonly unpairedSignal: "usage" | "item" | undefined;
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
    /** Strings are indivisible Chorus and crew briefings. Duet sends named sections. */
    plan(
      delivery: CaptainBriefingDelivery,
      briefing: string | SectionHashes,
      notes?: string,
      reports?: ReadonlySet<string>,
    ) {
      const key = captainBriefingLedgerKey(delivery);
      const indivisible = typeof briefing === "string";
      const hashes = indivisible ? new Map([["briefing", briefing]]) : briefing;
      const previous = sent.get(key);
      const compactedByUsage =
        previous?.usedTokens != null &&
        delivery.usedTokens !== null &&
        delivery.usedTokens < previous.usedTokens;
      const coveredThrough = previous && timestampMillis(previous.coveredThrough);
      const compactedAt =
        delivery.latestCompletedCompactionAt === undefined
          ? undefined
          : timestampMillis(delivery.latestCompletedCompactionAt);
      const compactedByTurnItem =
        compactedAt !== undefined && (coveredThrough === undefined || compactedAt > coveredThrough);
      // Usage and the completed item can arrive a turn apart. Pair only opposite, lone
      // signals across adjacent accepted prompts. A repeated signal is a new compaction.
      const loneSignal =
        compactedByUsage === compactedByTurnItem ? undefined : compactedByUsage ? "usage" : "item";
      const paired =
        loneSignal !== undefined &&
        previous?.unpairedSignal !== undefined &&
        loneSignal !== previous.unpairedSignal;
      const compacted = !paired && (compactedByUsage || compactedByTurnItem);
      const modelChanged = previous !== undefined && previous.model !== delivery.model;
      const changed = new Set(previous?.retrySections);
      for (const [name, hash] of hashes) {
        if (previous?.hashes.get(name) !== hash) changed.add(name);
      }
      for (const name of previous?.hashes.keys() ?? []) {
        if (!hashes.has(name)) changed.add(name);
      }
      // Without a native session we cannot look up persisted compactions.
      const periodic = indivisible || delivery.nativeThreadId == null;
      const full =
        previous === undefined ||
        previous.incomplete ||
        (delivery.continuity !== undefined &&
          delivery.continuity.previousRunId !== previous.runId) ||
        compacted ||
        modelChanged ||
        (indivisible && changed.size > 0) ||
        (periodic && previous.turnsSince + 1 >= refreshTurns);
      const includeOpenLoops = compacted || previous?.retryOpenLoops === true;
      const commit = (
        offeredAt: string,
        complete = true,
        retrySections: readonly string[] = [],
      ) => {
        const reusable = complete || retrySections.length > 0;
        sent.delete(key);
        sent.set(key, {
          // A partial prompt may contain either version. Retry even if the edit is reverted.
          hashes: reusable ? hashes : new Map([...(previous?.hashes ?? []), ...hashes]),
          runId: delivery.continuity?.runId,
          notes: reusable && !retrySections.includes("NOTES.md") ? notes : undefined,
          reports: reusable && !retrySections.includes("reports") ? reports : undefined,
          incomplete: !reusable,
          retrySections,
          retryOpenLoops: includeOpenLoops && !complete,
          turnsSince: full ? 0 : previous!.turnsSince + 1,
          usedTokens: reusable
            ? (delivery.usedTokens ?? previous?.usedTokens ?? null)
            : (previous?.usedTokens ?? null),
          coveredThrough:
            reusable && (full || compactedByTurnItem)
              ? offeredAt
              : (previous?.coveredThrough ?? offeredAt),
          unpairedSignal: reusable && compacted ? loneSignal : undefined,
          ...(delivery.model === undefined ? {} : { model: delivery.model }),
        });
        if (sent.size > MAX_TRACKED_PROVIDER_THREADS) {
          sent.delete(sent.keys().next().value!);
        }
      };
      const previousNotes = full || !delivery.nativeThreadId ? undefined : previous.notes;
      const previousReports = full || !delivery.nativeThreadId ? undefined : previous.reports;
      return {
        key,
        full,
        changed,
        compacted,
        includeOpenLoops,
        commit,
        previousNotes,
        previousReports,
      };
    },
  };
}
