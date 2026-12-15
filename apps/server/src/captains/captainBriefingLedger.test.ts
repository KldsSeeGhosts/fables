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

  it("refreshes on consecutive drops or completed items and expires an unmatched signal", () => {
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
    expect(send(3, 11_000)).toBe(false);
    expect(send(4, 11_000, 4)).toBe(true);
    expect(send(5, 11_000, 5)).toBe(true);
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

  it("invalidates the briefing when the effective model changes in the same native session", () => {
    const ledger = makeCaptainBriefingLedger();
    const delivery = { ...turn("a"), nativeThreadId: "session", model: "gpt-5" };
    ledger.plan(delivery, "profile").commit(deliveredAt);

    expect(ledger.plan(delivery, "profile").full).toBe(false);
    expect(ledger.plan({ ...delivery, model: "gpt-5-mini" }, "profile").full).toBe(true);
  });

  it("keeps a native Duet session warm and retries partial updates even after a revert", () => {
    const ledger = makeCaptainBriefingLedger(2);
    const delivery = { ...turn("a", 100), nativeThreadId: "session" };
    const original = new Map([["core", "one"]]);
    const updated = new Map([...original, ["notes", "two"]]);
    ledger.plan(delivery, original).commit(deliveredAt);
    ledger.plan({ ...delivery, usedTokens: null }, original).commit(deliveredAt);
    const delta = ledger.plan(delivery, updated);
    expect(delta.full).toBe(false);
    expect([...delta.changed]).toEqual(["notes"]);
    expect(ledger.plan({ ...delivery, usedTokens: 50 }, updated).compacted).toBe(true);
    delta.commit(deliveredAt, false);
    const retry = ledger.plan(delivery, original);
    expect(retry.full).toBe(true);
    expect([...retry.changed]).toEqual(["notes"]);
  });

  it("requires the immediately preceding completed run even when returning to a known session", () => {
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
    expect(next("reload", null)).toMatchObject({ full: true, previousNotes: undefined });
    expect(next("return", "another-session").full).toBe(true);
    expect(next("rewound", "first").full).toBe(true);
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
});
