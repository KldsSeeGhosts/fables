import { NodeId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import { delegatedCompletionWakeDetail } from "./delegatedCompletionWakeDetail.ts";

const task = (id: string, result: string | null) => ({
  id: NodeId.make(id),
  title: "Review",
  childThreadId: ThreadId.make("original-child"),
  status: "completed" as const,
  result,
});

it("keeps distinct follow-ups, short results and missing task references once", () => {
  const text = delegatedCompletionWakeDetail(
    ["first", "second", "second", "missing", "empty"],
    [task("first", "Ready."), task("second", "Retested."), task("empty", null)],
  );
  expect(text).toContain("Ready.");
  expect(text).toContain("original-child");
  expect(text.match(/Retested\./g)).toHaveLength(1);
  expect(text.match(/missing/g)).toHaveLength(1);
  expect(text).toContain("empty");
  expect(text).toContain("task_status");
});

it("shares overflow between reports, keeping late evidence and short replies", () => {
  const late = "Commit 1234567, checks failed. https://example.org/pull/42. Can we roll back?";
  const text = delegatedCompletionWakeDetail(
    ["one", "two", "three"],
    [
      task("one", "First finding" + "語".repeat(4900) + late),
      task("two", "Second finding" + "🗂".repeat(6000) + "Blocked on signing."),
      task("three", "Short answer."),
    ],
  );
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16_000);
  for (const part of [
    "First finding",
    "Second finding",
    late,
    "Blocked on signing.",
    "Short answer.",
    "task_status",
  ]) {
    expect(text).toContain(part);
  }
  expect(text).not.toContain("�");
});

it("omits only redundant initial child IDs and preserves unstructured evidence in full", () => {
  const id = "node:delegated-task:command%3Amcp%3A123";
  const childThreadId = ThreadId.make("thread:delegated-task:command%3Amcp%3A123");
  const report = "a".repeat(3000) + "Do we need approval?" + "b".repeat(3000);
  const text = delegatedCompletionWakeDetail([id], [{ ...task(id, report), childThreadId }]);
  expect(text).toContain(id);
  expect(text).not.toContain(childThreadId);
  expect(text).toContain(report);
});
