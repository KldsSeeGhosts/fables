/** How many prompted turns may reuse a briefing before it is sent again in full. */
const CAPTAIN_BRIEFING_REFRESH_TURNS = 8;
const MAX_TRACKED_PROVIDER_THREADS = 512;

export type CaptainBriefingPlanMode = "full" | "compact_refresh" | "delta";

export interface CaptainBriefingPersistedState {
  readonly runId?: string | undefined;
  readonly hashes: ReadonlyMap<string, string>;
  readonly reports: ReadonlySet<string> | undefined;
  readonly hasBaseline: boolean;
  readonly incomplete: boolean;
  readonly retrySections: readonly string[];
  readonly retryOpenLoops: boolean;
  readonly usedTokens: number | null;
  readonly offeredAt: string;
  readonly compactionItemId: string | null;
  readonly model?: string | null;
}

export interface CaptainBriefingDelivery {
  /** Only a completed predecessor on a still-loaded session can carry a relative update. */
  readonly continuity?: {
    readonly runId: string;
    readonly previousRunId: string | null;
    /** False when the predecessor was not completed so relative anchor diffs are skipped. */
    readonly allowRelativeNotes?: boolean;
  };
  /** The active run attempt starting this turn, when invoked through ProviderTurnStartService. */
  readonly attemptId?: string;
  /** The durable provider thread row; combined with the native session below for the ledger key. */
  readonly providerThreadId: string;
  /** The native conversation receiving this turn. A replacement session must not reuse the old briefing. */
  readonly nativeThreadId?: string | null;
  /** The model this turn is starting with, when orchestration knows it. */
  readonly model?: string | null;
  /** Latest completed compaction persisted for this native session. */
  readonly latestCompletedCompactionAt?: string;
  /** Turn item id of the latest completed compaction, used to disambiguate equal timestamps. */
  readonly latestCompletedCompactionItemId?: string;
  /**
   * Latest persisted accepted native turn prompt-offer timestamp for this native session when no
   * durable briefing delivery row exists (legacy history). Empty string means a prior turn was
   * delivered without a recorded timestamp.
   */
  readonly priorBriefingDeliveredAt?: string;
  /** Durable briefing delivery hydrated from SQLite for this native session. */
  readonly persisted?: CaptainBriefingPersistedState;
  /**
   * True when the caller queried SQLite for persisted deliveries on this native session, so an
   * absent persisted/legacy record overrides any stale in-memory entry (e.g. after dropped cut turns).
   */
  readonly authoritativePersistence?: boolean;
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

export interface SentBriefing {
  readonly runId: string | undefined;
  readonly hashes: SectionHashes;
  readonly notes: string | undefined;
  readonly reports: ReadonlySet<string> | undefined;
  readonly hasBaseline: boolean;
  readonly incomplete: boolean;
  readonly retrySections: readonly string[];
  readonly retryOpenLoops: boolean;
  readonly turnsSince: number;
  readonly usedTokens: number | null;
  readonly deliveredAt: string;
  readonly offeredAt: string;
  readonly compactionItemId: string | null;
  readonly model?: string | null;
}

const COMPACTION_USAGE_DROP_RATIO = 0.8;

const timestampMillis = (value: string) => {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
};

/**
 * Tracks which Captain briefing each provider thread already holds, so a long-lived Captain gets
 * its full profile once per native session and then only deltas or a compact refresh after
 * compaction, restart, or interruption.
 */
export function makeCaptainBriefingLedger(refreshTurns = CAPTAIN_BRIEFING_REFRESH_TURNS) {
  const sent = new Map<string, SentBriefing>();

  return {
    has(key: string) {
      return sent.has(key);
    },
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
      const memoryPrevious = sent.get(key);
      const hasNativeSession = delivery.nativeThreadId != null;
      const persisted = hasNativeSession ? delivery.persisted : undefined;
      const memoryMatchesPersisted =
        persisted !== undefined &&
        memoryPrevious !== undefined &&
        memoryPrevious.offeredAt === persisted.offeredAt &&
        memoryPrevious.runId === persisted.runId;
      const previous: SentBriefing | undefined =
        persisted !== undefined
          ? {
              runId: persisted.runId,
              hashes: persisted.hashes,
              notes: memoryMatchesPersisted ? memoryPrevious.notes : undefined,
              reports: persisted.reports,
              hasBaseline: persisted.hasBaseline,
              incomplete: persisted.incomplete,
              retrySections: persisted.retrySections,
              retryOpenLoops: persisted.retryOpenLoops,
              turnsSince: memoryMatchesPersisted ? memoryPrevious.turnsSince : 0,
              usedTokens: persisted.usedTokens,
              deliveredAt: memoryMatchesPersisted
                ? memoryPrevious.deliveredAt
                : persisted.offeredAt,
              offeredAt: persisted.offeredAt,
              compactionItemId: persisted.compactionItemId,
              ...(persisted.model === undefined ? {} : { model: persisted.model }),
            }
          : hasNativeSession && delivery.authoritativePersistence === true
            ? undefined
            : memoryPrevious;
      const coldHydrated =
        hasNativeSession &&
        memoryPrevious === undefined &&
        (persisted !== undefined || delivery.priorBriefingDeliveredAt !== undefined);
      const hasLegacyBaseline =
        hasNativeSession &&
        persisted === undefined &&
        delivery.priorBriefingDeliveredAt !== undefined;
      const hasBaseline = previous?.hasBaseline === true || hasLegacyBaseline;
      // Require a material usage drop (>=20%) so minor per-turn prompt/attachment jitter never
      // false-triggers a compaction refresh; persisted compaction items still fire unconditionally.
      const compactedByUsage =
        previous?.usedTokens != null &&
        previous.usedTokens > 0 &&
        delivery.usedTokens !== null &&
        delivery.usedTokens <= previous.usedTokens * COMPACTION_USAGE_DROP_RATIO;
      const referenceDeliveredAt =
        previous?.deliveredAt ??
        (delivery.priorBriefingDeliveredAt ? delivery.priorBriefingDeliveredAt : undefined);
      const deliveredAt =
        referenceDeliveredAt === undefined ? undefined : timestampMillis(referenceDeliveredAt);
      const compactedAt =
        delivery.latestCompletedCompactionAt === undefined
          ? undefined
          : timestampMillis(delivery.latestCompletedCompactionAt);
      const compactedByTurnItem =
        compactedAt !== undefined &&
        (deliveredAt === undefined ||
          compactedAt > deliveredAt ||
          (compactedAt === deliveredAt &&
            delivery.latestCompletedCompactionItemId !== undefined &&
            previous?.compactionItemId !== delivery.latestCompletedCompactionItemId));
      const compacted = compactedByUsage || compactedByTurnItem;
      const modelChanged = previous !== undefined && previous.model !== delivery.model;
      const changed = new Set(previous?.retrySections);
      if (previous !== undefined) {
        for (const [name, hash] of hashes) {
          if (previous.hashes.get(name) !== hash) changed.add(name);
        }
        for (const name of previous.hashes.keys()) {
          if (!hashes.has(name)) changed.add(name);
        }
      }
      const continuityBroken =
        delivery.continuity !== undefined &&
        previous !== undefined &&
        delivery.continuity.previousRunId !== previous.runId;
      // Without a native session we cannot look up persisted compactions or rely on native history.
      const mode: CaptainBriefingPlanMode = !hasNativeSession
        ? previous === undefined ||
          previous.incomplete ||
          continuityBroken ||
          compacted ||
          modelChanged ||
          (indivisible && changed.size > 0) ||
          previous.turnsSince + 1 >= refreshTurns
          ? "full"
          : "delta"
        : !hasBaseline
          ? "full"
          : previous === undefined ||
              coldHydrated ||
              continuityBroken ||
              compacted ||
              modelChanged ||
              (previous.incomplete && changed.size === 0)
            ? "compact_refresh"
            : "delta";
      const full = mode === "full";
      const compactRefresh = mode === "compact_refresh";
      const includeOpenLoops = compacted || compactRefresh || previous?.retryOpenLoops === true;
      let committedEntry: SentBriefing | undefined;
      const commit = (
        offeredAt: string,
        complete = true,
        retrySections: readonly string[] = [],
      ): SentBriefing => {
        const reusable = complete || retrySections.length > 0;
        const nextRetrySections = reusable
          ? retrySections
          : [...new Set([...retrySections, ...changed])];
        const entry: SentBriefing = {
          // A partial prompt may contain either version. Retry even if the edit is reverted.
          hashes: reusable ? hashes : new Map([...(previous?.hashes ?? []), ...hashes]),
          runId: delivery.continuity?.runId,
          // compact_refresh points to captain_document_read instead of inlining NOTES.md, so do not
          // emit a relative anchor diff against a version of NOTES.md that was not inlined.
          notes:
            reusable && !compactRefresh && !nextRetrySections.includes("NOTES.md")
              ? notes
              : undefined,
          reports: reusable && !nextRetrySections.includes("reports") ? reports : previous?.reports,
          hasBaseline: hasBaseline || (full && reusable),
          incomplete: !reusable,
          retrySections: nextRetrySections,
          retryOpenLoops: includeOpenLoops && !complete,
          turnsSince: full || compactRefresh ? 0 : (previous?.turnsSince ?? 0) + 1,
          usedTokens: reusable
            ? (delivery.usedTokens ?? previous?.usedTokens ?? null)
            : (previous?.usedTokens ?? null),
          deliveredAt:
            (full || compactRefresh) && reusable ? offeredAt : (previous?.deliveredAt ?? offeredAt),
          offeredAt,
          compactionItemId: reusable
            ? (delivery.latestCompletedCompactionItemId ?? previous?.compactionItemId ?? null)
            : (previous?.compactionItemId ?? null),
          ...(delivery.model === undefined ? {} : { model: delivery.model }),
        };
        committedEntry = entry;
        sent.delete(key);
        sent.set(key, entry);
        if (sent.size > MAX_TRACKED_PROVIDER_THREADS) {
          sent.delete(sent.keys().next().value!);
        }
        return entry;
      };
      const revoke = () => {
        if (committedEntry === undefined || sent.get(key) !== committedEntry) return;
        if (previous === undefined || !previous.hasBaseline) {
          sent.delete(key);
          return;
        }
        sent.set(key, {
          ...previous,
          notes: undefined,
          retrySections: [...new Set([...previous.retrySections, ...changed])],
          retryOpenLoops: previous.retryOpenLoops || includeOpenLoops,
        });
      };
      const previousNotes =
        mode !== "delta" || !hasNativeSession || delivery.continuity?.allowRelativeNotes === false
          ? undefined
          : previous?.notes;
      const previousReports = full || !hasNativeSession ? undefined : previous?.reports;
      return {
        key,
        mode,
        full,
        compactRefresh,
        changed,
        compacted,
        includeOpenLoops,
        commit,
        revoke,
        previousNotes,
        previousReports,
      };
    },
  };
}
