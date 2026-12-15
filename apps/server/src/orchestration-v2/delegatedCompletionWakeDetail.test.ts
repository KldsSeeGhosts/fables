import { NodeId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import {
  DELEGATED_RESULT_INLINE_BYTES,
  delegatedCompletionWakeDetail,
} from "./delegatedCompletionWakeDetail.ts";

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

it("packs whole reports shortest-first and points overflowing reports to task_status without duplicate excerpts", () => {
  const middleApproval = "Approval needed: may I rotate the staging signing key?";
  const lateBlocker =
    "Commit 1234567, checks failed. https://example.org/pull/42. Can we roll back?";
  const fitting = "First finding\n" + "a".repeat(200) + `\n${middleApproval}\n` + "b".repeat(200);
  const overflowing =
    "Second finding\n" + "語".repeat(400) + `\n${middleApproval}\n` + "🗂".repeat(400) + lateBlocker;
  const text = delegatedCompletionWakeDetail(
    ["one", "two", "three"],
    [
      task("one", fitting),
      { ...task("two", overflowing), childThreadId: null },
      task("three", "Short answer."),
    ],
  );
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(DELEGATED_RESULT_INLINE_BYTES);
  expect(text).toContain("Short answer.");
  expect(text).toContain(fitting);
  expect(text).not.toContain("Second finding");
  expect(text).toContain(
    `Result omitted (${Buffer.byteLength(overflowing)} bytes; flags failure, approval/blocker, question).`,
  );
  expect(text).toContain('task_status(taskId: "two")');
  expect(text).not.toContain("\uFFFD");

  // Amending the queued batch after acknowledging "one" lets another fitting sibling inline whole.
  const secondFitting = "x".repeat(520) + `\n${lateBlocker}`;
  const batched = delegatedCompletionWakeDetail(
    ["one", "two"],
    [task("one", fitting), task("two", secondFitting)],
  );
  expect(batched).toContain(fitting);
  expect(batched).toContain('task_status(taskId: "two")');
  const amended = delegatedCompletionWakeDetail(["two"], [task("two", secondFitting)]);
  expect(amended).toContain(secondFitting);
  expect(amended).not.toContain("Result omitted");
});

it("keeps single overflowing local and linked wakes to a compact pointer so retrieval never duplicates excerpts", () => {
  const id = "node:delegated-task:command%3Amcp%3Aoverflow";
  const childThreadId = ThreadId.make("thread:delegated-task:command%3Amcp%3Aoverflow");
  const report =
    "Summary header.\n" +
    "evidence ".repeat(1_200) +
    "\nApproval needed before running migration?\n" +
    "evidence ".repeat(1_200) +
    "\nRelease blocked on signing.";
  const localWake = delegatedCompletionWakeDetail([id], [{ ...task(id, report), childThreadId }]);
  const linkedWake = delegatedCompletionWakeDetail(
    ["node:delegated-task:remote-1"],
    [{ ...task("node:delegated-task:remote-1", report), childThreadId: null }],
  );
  expect(localWake.split(id)).toHaveLength(2);
  for (const wake of [localWake, linkedWake]) {
    expect(Buffer.byteLength(wake)).toBeLessThan(260);
    expect(wake).toContain("Result omitted");
    expect(wake).toContain("flags approval/blocker");
    expect(wake).toContain("task_status(taskId:");
    expect(wake).not.toContain("Summary header.");
    expect(wake).not.toContain("Release blocked on signing.");
  }
  expect(localWake).not.toContain(childThreadId);
});

it("points medium Solo reports over the compact inline budget to durable task_status retrieval", () => {
  const id = "node:delegated-task:command%3Amcp%3Amedium";
  const childThreadId = ThreadId.make("thread:delegated-task:command%3Amcp%3Amedium");
  const mediumReport = "Outcome: updated parser and ran vitest.\n" + "detail ".repeat(300);
  const text = delegatedCompletionWakeDetail([id], [{ ...task(id, mediumReport), childThreadId }]);
  expect(Buffer.byteLength(text)).toBeLessThan(260);
  expect(text).toContain(`Result omitted (${Buffer.byteLength(mediumReport)} bytes).`);
  expect(text).toContain(`task_status(taskId: "${id}")`);
  expect(text).not.toContain(childThreadId);
  expect(text).not.toContain("Outcome: updated parser");
});

it("omits only redundant initial child IDs and preserves short unstructured evidence in full", () => {
  const id = "node:delegated-task:command%3Amcp%3A123";
  const childThreadId = ThreadId.make("thread:delegated-task:command%3Amcp%3A123");
  const report = "a".repeat(250) + "Do we need approval?" + "b".repeat(250);
  const text = delegatedCompletionWakeDetail([id], [{ ...task(id, report), childThreadId }]);
  expect(text).toContain(id);
  expect(text).not.toContain(childThreadId);
  expect(text).toContain(report);
});

it("captures 'Waiting for your go-ahead.' and question-only cues on omitted Solo reports", () => {
  const goAheadReport =
    "Prepared the migration plan.\n" +
    "details ".repeat(300) +
    "\nWaiting for your go-ahead.\n" +
    "trailing ".repeat(100);
  const goAheadWake = delegatedCompletionWakeDetail(
    ["task-go-ahead"],
    [task("task-go-ahead", goAheadReport)],
  );
  expect(goAheadWake).toContain("flags approval/blocker");
  expect(goAheadWake).toContain('task_status(taskId: "task-go-ahead")');

  const questionReport =
    "Reviewed both routing paths.\n" +
    "details ".repeat(300) +
    "\nShould we keep the legacy route or drop it?\n" +
    "trailing ".repeat(100);
  const questionWake = delegatedCompletionWakeDetail(
    ["task-question"],
    [task("task-question", questionReport)],
  );
  expect(questionWake).toContain("flags question");
  expect(questionWake).toContain('task_status(taskId: "task-question")');
});
