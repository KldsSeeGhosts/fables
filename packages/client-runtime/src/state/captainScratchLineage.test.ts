import {
  CaptainId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type CaptainScratchLineageEntry,
  type CaptainSnapshot,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  captainForConversation,
  captainScratchOfflineSnapshot,
  captainScratchStatus,
  captainScratchStatusLabel,
  selectCaptainScratchLineage,
} from "./captainScratchLineage.ts";

const environmentId = EnvironmentId.make("environment");
const captainId = CaptainId.make("duet");
const conversation = ThreadId.make("captain:duet:1");

const entry = (
  overrides: Partial<CaptainScratchLineageEntry["state"]> = {},
  origin: Partial<CaptainScratchLineageEntry["origin"]> = {},
  statusAvailable = true,
): CaptainScratchLineageEntry => ({
  origin: { environmentId, captainId, kind: "duet", threadId: conversation, ...origin },
  destination: {
    environmentId: EnvironmentId.make("studio"),
    label: "Mac Studio",
    threadId: ThreadId.make("scratch"),
    projectId: ProjectId.make("scratch"),
    link: "",
  },
  state: {
    title: "Spike",
    status: "running",
    archived: false,
    pendingRequestKind: null,
    ...overrides,
  },
  acceptedAt: "2026-11-29T10:00:00.000Z" as CaptainScratchLineageEntry["acceptedAt"],
  lastConfirmedAt: "2026-11-29T10:05:00.000Z" as CaptainScratchLineageEntry["lastConfirmedAt"],
  statusAvailable,
});

it.each([
  [{ status: "running" }, "working"],
  [{ status: "queued" }, "working"],
  [{ status: "idle" }, "idle"],
  [{ status: "completed" }, "done"],
  [{ status: "failed" }, "failed"],
  [{ status: "interrupted" }, "stopped"],
  [{ status: "running", pendingRequestKind: "user_input" }, "needs-input"],
  [{ status: "running", pendingRequestKind: "command" }, "needs-approval"],
  [{ status: "completed", archived: true }, "archived"],
  [{ status: "deleted", archived: true }, "deleted"],
] as const)("maps destination state %j to %s", (state, expected) => {
  expect(captainScratchStatus(entry(state).state)).toBe(expected);
});

it("labels every Scratch status in English by default", () => {
  expect(captainScratchStatusLabel("needs-approval")).toBe("Needs approval");
  expect(captainScratchStatusLabel("deleted")).toBe("Deleted");
});

it("keeps only entries the displayed Captain conversation started", () => {
  const rows = selectCaptainScratchLineage({
    captainId,
    conversationThreadId: conversation,
    live: true,
    snapshot: {
      entries: [
        entry({ title: "Mine" }),
        entry({ title: "Before reset" }, { threadId: ThreadId.make("captain:duet:0") }),
        entry({ title: "Other Duet" }, { captainId: CaptainId.make("other") }),
      ],
    },
  });
  expect(rows.map((row) => row.entry.state.title)).toEqual(["Mine"]);
  expect(rows[0]).toMatchObject({ key: "studio:scratch", status: "working", live: true });
});

it("is live only when the client is live and the source confirmed the status recently", () => {
  const snapshot = { entries: [entry({}, {}, true), entry({ title: "Stale" }, {}, false)] };
  const select = (live: boolean) =>
    selectCaptainScratchLineage({
      captainId,
      conversationThreadId: conversation,
      live,
      snapshot,
    }).map((row) => row.live);
  expect(select(true)).toEqual([true, false]);
  expect(select(false)).toEqual([false, false]);
  expect(
    selectCaptainScratchLineage({
      captainId,
      conversationThreadId: conversation,
      live: true,
      snapshot: null,
    }),
  ).toEqual([]);
});

it("remembers the snapshot held while offline until the connection returns", () => {
  const before = { id: "before" };
  expect(captainScratchOfflineSnapshot({ connected: true, snapshot: before, previous: null })).toBe(
    null,
  );
  expect(
    captainScratchOfflineSnapshot({ connected: false, snapshot: before, previous: null }),
  ).toBe(before);
  expect(
    captainScratchOfflineSnapshot({ connected: true, snapshot: before, previous: before }),
  ).toBe(before);
});

it("finds the Captain for its current or an earlier conversation", () => {
  const snapshot = {
    captains: [
      {
        id: captainId,
        primaryThreadId: conversation,
        earlierThreadIds: [ThreadId.make("captain:duet:0")],
      },
    ],
  } as unknown as CaptainSnapshot;
  expect(captainForConversation(snapshot, conversation)?.id).toBe(captainId);
  expect(captainForConversation(snapshot, ThreadId.make("captain:duet:0"))?.id).toBe(captainId);
  expect(captainForConversation(snapshot, ThreadId.make("captain:other:0"))).toBeUndefined();
  expect(captainForConversation(null, conversation)).toBeUndefined();
});
