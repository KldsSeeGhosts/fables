import type {
  CaptainAssignmentCard,
  CaptainInboxItem,
} from "@t3tools/client-runtime/state/captains";
import { CaptainId, EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { duetNeedsYouQueue } from "./duetNavigation";
import {
  matchesSoloRun,
  receiptLines,
  soloDecision,
  soloFailure,
  soloApprovalAllowed,
} from "./soloDecision";
import type { SoloRequestCard } from "@t3tools/client-runtime/state/solo-requests";
import { RunId } from "@t3tools/contracts";

it("reconstructs question and answer pairs from another client's receipt without a draft", () => {
  const request = { answers: { detail: "Custom", os: ["lnx", "mac"] } };
  expect(
    receiptLines({
      request,
      questions: [
        {
          id: "os",
          question: "Which OS?",
          options: [
            { value: "lnx", label: "Linux" },
            { value: "mac", label: "macOS" },
          ],
        },
        { id: "detail", question: "Anything else?", options: [] },
      ],
    }),
  ).toEqual([
    { id: "os", prompt: "Which OS?", choice: "Linux, macOS" },
    { id: "detail", prompt: "Anything else?", choice: "Custom" },
  ]);
  expect(receiptLines({ request })[0]?.prompt).toBeUndefined();
  const run = RunId.make("first");
  expect(matchesSoloRun(run, null, true)).toBe(true);
  expect(matchesSoloRun(null, null, true)).toBe(true);
  expect(matchesSoloRun(run, null, false)).toBe(false);
  expect(matchesSoloRun(null, run, true)).toBe(false);
  expect(matchesSoloRun(run, RunId.make("next"), true)).toBe(false);
});

it("keeps a revised Linux answer but requires review before resending to the exact Solo", () => {
  const thread = { environmentId: EnvironmentId.make("linux"), threadId: ThreadId.make("worker") };
  const requestId = RuntimeRequestId.make("scope");
  const opened = {
    ...thread,
    requestId,
    runId: RunId.make("worker-run"),
    revision: "a".repeat(64),
  };
  const current = { ...opened, revision: "b".repeat(64) };
  const drafts = { os: { customAnswer: "Linux only" } };
  const card: SoloRequestCard = {
    thread,
    title: "Linux",
    model: null,
    linked: true,
    decisionTarget: current,
    state: "question",
    request: { id: requestId, kind: "user_input", createdAt: "2026-12-01T00:00:00Z" },
    question: {
      requestId,
      createdAt: "2026-12-01T00:00:00Z",
      responseCapability: "live",
      dismissible: false,
      questions: [
        {
          id: "os",
          header: "Scope",
          question: "Include Linux ARM?",
          multiSelect: false,
          options: [],
        },
      ],
    },
  };
  const revised = soloDecision(card, { opened, drafts, status: "changed" }, opened, true);
  const stale = soloFailure(
    {
      detail:
        "The request or its available choices changed. Review the current request before answering.",
    },
    false,
  );
  expect(stale).toBe("changed");
  expect(
    soloDecision(card, { opened: current, drafts, status: stale }, current, true).review,
  ).toBeNull();
  expect(soloFailure({ reason: "incompatible" }, true)).toBe("incompatible");
  expect(soloFailure({ message: "untrusted peer text" }, true)).toBe("unavailable");
  expect(soloApprovalAllowed("acceptForSession", false)).toBe(true);
  expect(soloApprovalAllowed("acceptForSession", true)).toBe(false);
  expect(soloApprovalAllowed("acceptAlways", false)).toBe(false);
  expect(revised.sendTarget).toBeNull();
  expect(revised.review).toEqual({ opened: current, drafts });
  const retry = soloDecision(card, { ...revised.review, status: "unavailable" }, opened, true);
  expect(retry.sendTarget).toBeNull();
  expect(retry.changed).toBe(false);
  expect(retry.review?.drafts).toEqual(drafts);
  expect(soloDecision(card, retry.review!, opened, false).sendTarget).toBeNull();
  expect(soloDecision(card, retry.review!, opened, true).sendTarget).toEqual(current);
  expect(
    soloDecision(card, { ...retry.review, status: "resolved" }, opened, true).sendTarget,
  ).toBeNull();
});

const home = EnvironmentId.make("home");
const request = (title: string, kind: CaptainInboxItem["kind"], updatedAt: string) =>
  ({
    kind,
    environmentId: home,
    captainId: CaptainId.make("duet"),
    threadRef: { environmentId: home, threadId: ThreadId.make(title) },
    requestId: RuntimeRequestId.make(`${title}-request`),
    title,
    isChild: true,
    updatedAt,
  }) satisfies CaptainInboxItem;
const review = (title: string, updatedAt: string) =>
  ({
    cardKey: title,
    title,
    ownerEnvironmentId: home,
    captainId: CaptainId.make("duet"),
    updatedAt,
  }) as CaptainAssignmentCard;

describe("duetNeedsYouQueue", () => {
  it("deduplicates assignment echoes without dropping a second question or a sibling Solo", () => {
    const linux = request("Linux", "input", "2026-11-01T00:00:00Z");
    const sibling = request("Windows", "input", linux.updatedAt);
    const decisionTarget = {
      ...linux.threadRef,
      requestId: linux.requestId,
      runId: null,
      revision: "b".repeat(64),
    };
    const queue = duetNeedsYouQueue(
      [
        linux,
        sibling,
        { ...linux, decisionTarget },
        { ...linux, requestId: RuntimeRequestId.make("second") },
      ],
      [],
      10,
    );
    expect(queue.total).toBe(3);
    expect(new Set(queue.entries.map((entry) => entry.key)).size).toBe(3);
    expect(queue.entries[0]).toMatchObject({ decisionTarget });
  });
  it("shows the newest requests and reviews and counts past the cap", () => {
    const queue = duetNeedsYouQueue(
      [
        request("old question", "input", "2026-11-01T00:00:00Z"),
        request("delegation", "subagent-request", "2026-11-04T00:00:00Z"),
        request("new approval", "approval", "2026-11-02T00:00:00Z"),
      ],
      [review("newest result", "2026-11-05T00:00:00Z"), review("result", "2026-11-03T00:00:00Z")],
      3,
    );
    expect(queue.entries.map(({ title }) => title)).toEqual([
      "newest result",
      "result",
      "new approval",
    ]);
    expect(queue.total).toBe(4);
    expect(queue.entries[0]).toMatchObject({ kind: "review", cardKey: "newest result" });
    const requestEntry = queue.entries[2]!;
    // A request opens its exact thread and request, not the Duet.
    expect(requestEntry).toMatchObject({
      kind: "approval",
      threadRef: { threadId: "new approval" },
      requestId: "new approval-request",
    });
  });
});
