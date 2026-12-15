import { describe, expect, it } from "vite-plus/test";

import { captainBriefingLedgerKey, makeCaptainBriefingLedger } from "./captainBriefingLedger.ts";

const deliveredAt = "2026-11-24T12:00:00.000Z";
const turn = (providerThreadId: string, usedTokens: number | null = null) => ({
  providerThreadId,
  usedTokens,
});

describe("makeCaptainBriefingLedger", () => {
  it("sends the briefing once per provider thread, then only after it changes", () => {
    const ledger = makeCaptainBriefingLedger();
    const first = ledger.plan(turn("a"), "profile v1");
    expect(first.full).toBe(true);
    first.commit(deliveredAt);

    expect(ledger.plan(turn("a"), "profile v1").full).toBe(false);
    expect(ledger.plan(turn("a"), "profile v2").full).toBe(true);
    expect(ledger.plan(turn("b"), "profile v1").full).toBe(true);
  });

  it("keys the briefing by native session as well as provider thread", () => {
    const ledger = makeCaptainBriefingLedger();
    ledger.plan({ ...turn("a"), nativeThreadId: "session-1" }, "profile").commit(deliveredAt);

    expect(ledger.plan({ ...turn("a"), nativeThreadId: "session-1" }, "profile").full).toBe(false);
    expect(ledger.plan({ ...turn("a"), nativeThreadId: "session-2" }, "profile").full).toBe(true);
  });

  it("forgets a delivery when its prompt is dropped", () => {
    const ledger = makeCaptainBriefingLedger();
    const delivery = turn("a");
    ledger.plan(delivery, "profile").commit(deliveredAt);
    expect(ledger.plan(delivery, "profile").full).toBe(false);

    ledger.forget(captainBriefingLedgerKey(delivery));

    expect(ledger.plan(delivery, "profile").full).toBe(true);
  });

  it("does not treat a turn that never started as delivered", () => {
    const ledger = makeCaptainBriefingLedger();
    expect(ledger.plan(turn("a"), "profile").full).toBe(true);
    expect(ledger.plan(turn("a"), "profile").full).toBe(true);
  });

  it("refreshes a briefing after reports displaced part of it", () => {
    const ledger = makeCaptainBriefingLedger();
    ledger.plan(turn("a", 5_000), "profile").commit(deliveredAt, false);
    expect(ledger.plan(turn("a", 6_000), "profile")).toMatchObject({
      full: true,
      compacted: false,
    });
  });

  it("sends it again after the provider compacts its context", () => {
    const ledger = makeCaptainBriefingLedger();
    ledger.plan(turn("a", 50_000), "profile").commit(deliveredAt);
    ledger.plan(turn("a", 60_000), "profile").commit("2026-11-24T12:01:00.000Z");
    expect(ledger.plan(turn("a", 9_000), "profile").full).toBe(true);
  });

  it("ignores minor per-turn usage jitter that does not indicate compaction", () => {
    const ledger = makeCaptainBriefingLedger();
    const delivery = { ...turn("a", 80_000), nativeThreadId: "session-jitter" };
    const hashes = new Map([["core", "hash"]]);
    ledger.plan(delivery, hashes).commit(deliveredAt);

    const jitter = ledger.plan({ ...delivery, usedTokens: 78_500 }, hashes);
    expect(jitter.compacted).toBe(false);
    expect(jitter.full).toBe(false);

    const compacted = ledger.plan({ ...delivery, usedTokens: 64_000 }, hashes);
    expect(compacted.compacted).toBe(true);
    expect(compacted.full).toBe(false);
    expect(compacted.compactRefresh).toBe(true);
    expect(compacted.mode).toBe("compact_refresh");
  });

  it("refreshes on consecutive drops or completed items including adjacent opposite signals", () => {
    const ledger = makeCaptainBriefingLedger();
    const briefing = new Map([["profile", "hash"]]);
    const send = (second: number, tokens: number, item?: number) => {
      const at = (value: number) => `2026-11-24T12:00:0${value}.000Z`;
      const plan = ledger.plan(
        {
          ...turn("a", tokens),
          nativeThreadId: "session",
          ...(item === undefined ? {} : { latestCompletedCompactionAt: at(item) }),
        },
        briefing,
      );
      plan.commit(at(second));
      return plan.compacted;
    };
    send(0, 50_000);
    expect(send(1, 30_000)).toBe(true);
    expect(send(2, 10_000)).toBe(true);
    expect(send(3, 11_000, 3)).toBe(true);
    expect(send(4, 11_000, 4)).toBe(true);
    expect(send(5, 8_000, 4)).toBe(true);
    expect(send(6, 5_000, 6)).toBe(true);
    expect(send(7, 2_000, 6)).toBe(true);
  });

  it("detects a completed compaction without requiring token usage to drop", () => {
    const ledger = makeCaptainBriefingLedger();
    ledger.plan(turn("a", 50_000), "profile").commit(deliveredAt);

    expect(
      ledger.plan(
        {
          ...turn("a", 80_000),
          latestCompletedCompactionAt: "2026-11-24T12:00:01.000Z",
        },
        "profile",
      ),
    ).toMatchObject({ full: true, compacted: true });
    expect(
      ledger.plan(
        {
          ...turn("a", null),
          latestCompletedCompactionAt: "2026-11-24T12:00:01.000Z",
        },
        "profile",
      ).compacted,
    ).toBe(true);
    expect(
      ledger.plan(
        {
          ...turn("a", 80_000),
          latestCompletedCompactionAt: deliveredAt,
        },
        "profile",
      ).compacted,
    ).toBe(false);
  });

  it("treats a persisted compaction as live state when the ledger was lost in a restart", () => {
    const ledger = makeCaptainBriefingLedger();

    expect(
      ledger.plan(
        {
          ...turn("a", null),
          latestCompletedCompactionAt: "2026-11-24T12:00:01.000Z",
        },
        "profile",
      ),
    ).toMatchObject({ full: true, compacted: true });
  });

  it("uses compact refresh when the effective model changes in an already-briefed native session", () => {
    const ledger = makeCaptainBriefingLedger();
    const delivery = { ...turn("a"), nativeThreadId: "session", model: "gpt-5" };
    ledger.plan(delivery, "profile").commit(deliveredAt);

    expect(ledger.plan(delivery, "profile")).toMatchObject({
      mode: "delta",
      full: false,
      compactRefresh: false,
    });
    expect(ledger.plan({ ...delivery, model: "gpt-5-mini" }, "profile")).toMatchObject({
      mode: "compact_refresh",
      full: false,
      compactRefresh: true,
    });
  });

  it("keeps a native Duet session warm and retries partial updates without replaying full briefings", () => {
    const ledger = makeCaptainBriefingLedger(2);
    const delivery = { ...turn("a", 100), nativeThreadId: "session" };
    const original = new Map([["core", "one"]]);
    const updated = new Map([...original, ["notes", "two"]]);
    ledger.plan(delivery, original).commit(deliveredAt);
    ledger.plan({ ...delivery, usedTokens: null }, original).commit(deliveredAt);
    const delta = ledger.plan(delivery, updated);
    expect(delta.mode).toBe("delta");
    expect([...delta.changed]).toEqual(["notes"]);
    expect(ledger.plan({ ...delivery, usedTokens: 50 }, updated)).toMatchObject({
      compacted: true,
      mode: "compact_refresh",
      full: false,
    });
    delta.commit(deliveredAt, false);
    const retry = ledger.plan(delivery, original);
    expect(retry.mode).toBe("delta");
    expect(retry.full).toBe(false);
    expect([...retry.changed]).toEqual(["notes"]);
  });

  it("uses compact refresh when continuity breaks on an already-briefed native session", () => {
    const ledger = makeCaptainBriefingLedger();
    const hashes = new Map([["NOTES.md", "hash"]]);
    const next = (runId: string, previousRunId: string | null) =>
      ledger.plan(
        { ...turn("a"), nativeThreadId: "native", continuity: { runId, previousRunId } },
        hashes,
        "notes",
      );
    next("first", null).commit(deliveredAt);
    const second = next("second", "first");
    expect(second.previousNotes).toBe("notes");
    second.commit(deliveredAt);
    expect(next("reload", null)).toMatchObject({
      mode: "compact_refresh",
      full: false,
      previousNotes: undefined,
    });
    expect(next("return", "another-session")).toMatchObject({
      mode: "compact_refresh",
      full: false,
    });
    expect(next("rewound", "first")).toMatchObject({
      mode: "compact_refresh",
      full: false,
    });
  });

  it("uses compact refresh on a cold ledger when SQLite proves a prior native briefing landed", () => {
    const ledger = makeCaptainBriefingLedger();
    const hashes = new Map([
      ["core", "one"],
      ["NOTES.md", "two"],
    ]);
    const postRestart = ledger.plan(
      {
        ...turn("a", 25_000),
        nativeThreadId: "native-legacy",
        priorBriefingDeliveredAt: "2026-11-24T12:05:00.000Z",
        latestCompletedCompactionAt: "2026-11-24T12:00:00.000Z",
      },
      hashes,
      "notes",
    );
    expect(postRestart).toMatchObject({
      mode: "compact_refresh",
      full: false,
      compacted: false,
      includeOpenLoops: true,
    });
    expect([...postRestart.changed]).toEqual([]);

    const unackedCompaction = ledger.plan(
      {
        ...turn("b", 12_000),
        nativeThreadId: "native-legacy-2",
        priorBriefingDeliveredAt: "2026-11-24T12:05:00.000Z",
        latestCompletedCompactionAt: "2026-11-24T12:06:00.000Z",
      },
      hashes,
      "notes",
    );
    expect(unackedCompaction).toMatchObject({
      mode: "compact_refresh",
      full: false,
      compacted: true,
      includeOpenLoops: true,
    });
  });

  it("refreshes the full briefing every few turns", () => {
    const ledger = makeCaptainBriefingLedger(3);
    const plans = Array.from({ length: 6 }, (_, index) => {
      const plan = ledger.plan(turn("a"), "profile");
      plan.commit(`2026-11-24T12:0${index}:00.000Z`);
      return plan.full;
    });
    expect(plans).toEqual([true, false, false, true, false, false]);
  });

  it("hydrates durable section/report hashes on cold restart and detects equal-timestamp compactions by item id", () => {
    const ledger = makeCaptainBriefingLedger();
    const persisted = {
      hashes: new Map([
        ["core", "h-core"],
        ["NOTES.md", "h-notes-1"],
        ["AGENTS.md", "h-agents-1"],
      ]),
      reports: new Set(["r-already-sent"]),
      hasBaseline: true,
      incomplete: false,
      retrySections: [],
      retryOpenLoops: false,
      usedTokens: 20_000,
      offeredAt: "2026-11-24T12:05:00.000Z",
      compactionItemId: null,
      model: "gpt-5.4",
    };
    const equalTsCompaction = ledger.plan(
      {
        ...turn("a", 22_000),
        nativeThreadId: "native-eq",
        model: "gpt-5.4",
        persisted,
        authoritativePersistence: true,
        latestCompletedCompactionAt: "2026-11-24T12:05:00.000Z",
        latestCompletedCompactionItemId: "compact-eq-1",
      },
      new Map([
        ["core", "h-core"],
        ["NOTES.md", "h-notes-2"],
      ]),
      "notes v2",
      new Set(["r-already-sent", "r-inflight"]),
    );
    expect(equalTsCompaction).toMatchObject({
      mode: "compact_refresh",
      full: false,
      compacted: true,
      includeOpenLoops: true,
    });
    expect([...equalTsCompaction.changed].sort()).toEqual(["AGENTS.md", "NOTES.md"]);
    expect([...(equalTsCompaction.previousReports ?? [])]).toEqual(["r-already-sent"]);
    equalTsCompaction.commit("2026-11-24T12:05:00.000Z");

    // Same timestamp and same compaction item id must NOT re-trigger compaction.
    const sameItemNext = ledger.plan(
      {
        ...turn("a", 23_000),
        nativeThreadId: "native-eq",
        model: "gpt-5.4",
        latestCompletedCompactionAt: "2026-11-24T12:05:00.000Z",
        latestCompletedCompactionItemId: "compact-eq-1",
      },
      new Map([
        ["core", "h-core"],
        ["NOTES.md", "h-notes-2"],
      ]),
      "notes v2",
      new Set(["r-already-sent", "r-inflight"]),
    );
    expect(sameItemNext).toMatchObject({
      mode: "delta",
      compacted: false,
      includeOpenLoops: false,
    });
    expect([...sameItemNext.changed]).toEqual([]);

    // Distinct compaction item id at the exact same timestamp DOES trigger compaction.
    const secondEqualTsItem = ledger.plan(
      {
        ...turn("a", 24_000),
        nativeThreadId: "native-eq",
        model: "gpt-5.4",
        latestCompletedCompactionAt: "2026-11-24T12:05:00.000Z",
        latestCompletedCompactionItemId: "compact-eq-2",
      },
      new Map([
        ["core", "h-core"],
        ["NOTES.md", "h-notes-2"],
      ]),
    );
    expect(secondEqualTsItem).toMatchObject({
      mode: "compact_refresh",
      compacted: true,
      includeOpenLoops: true,
    });
  });

  it("restores prior hashes on revoke, clears relative notes anchors, and drops stale memory when authoritative persistence is empty", () => {
    const ledger = makeCaptainBriefingLedger();
    const delivery = { ...turn("a", 10_000), nativeThreadId: "native-revoke" };
    // Revoking Turn 1 removes the baseline completely.
    const droppedFirst = ledger.plan(delivery, new Map([["NOTES.md", "h1"]]), "notes-1");
    droppedFirst.commit("2026-11-24T12:00:00.000Z");
    droppedFirst.revoke();
    const retryFirst = ledger.plan(delivery, new Map([["NOTES.md", "h1"]]), "notes-1");
    expect(retryFirst.mode).toBe("full");
    retryFirst.commit("2026-11-24T12:00:01.000Z");

    // Revoking Turn 2 preserves Turn 1 hashes/reports but clears relative NOTES anchors and queues retry.
    const droppedSecond = ledger.plan(
      delivery,
      new Map([["NOTES.md", "h2"]]),
      "notes-2",
      new Set(["r-dropped"]),
    );
    droppedSecond.commit("2026-11-24T12:00:02.000Z");
    droppedSecond.revoke();
    const retrySecond = ledger.plan(
      delivery,
      new Map([["NOTES.md", "h2"]]),
      "notes-2",
      new Set(["r-dropped"]),
    );
    expect(retrySecond.mode).toBe("delta");
    expect([...retrySecond.changed]).toEqual(["NOTES.md"]);
    expect(retrySecond.previousNotes).toBeUndefined();
    expect(retrySecond.previousReports?.has("r-dropped")).toBeFalsy();

    // When authoritative persistence reports no valid durable/legacy row, stale memory is discarded.
    const invalidated = ledger.plan(
      { ...delivery, authoritativePersistence: true },
      new Map([["NOTES.md", "h2"]]),
      "notes-2",
    );
    expect(invalidated.mode).toBe("full");
  });
});
