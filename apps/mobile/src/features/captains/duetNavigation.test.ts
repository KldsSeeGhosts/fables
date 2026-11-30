import type {
  CaptainAssignmentCard,
  CaptainInboxItem,
} from "@t3tools/client-runtime/state/captains";
import { CaptainId, EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { duetNeedsYouQueue, shortDuetRoster } from "./duetNavigation";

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

describe("shortDuetRoster", () => {
  const row = (id: string, archived = false) => ({
    environment: { environmentId: home },
    captain: {
      id: CaptainId.make(id),
      kind: id === "chorus" ? ("chorus" as const) : ("duet" as const),
      primaryThreadId: ThreadId.make(`captain:${id}:1`),
      archivedAt: archived ? "2026-11-01T00:00:00Z" : null,
    },
  });
  const rows = [row("chorus"), row("a"), row("b"), row("c"), row("gone", true)];

  it("keeps the first active rows and counts the rest as hidden", () => {
    const roster = shortDuetRoster(rows, 2, null);
    expect(roster.rows.map(({ captain }) => captain.id)).toEqual(["chorus", "a", "b"]);
    expect(roster.hidden).toBe(2);
  });

  it("keeps the selected Duet in the roster whatever the layout", () => {
    const roster = shortDuetRoster(rows, 2, `${home}:captain:c:1`);
    expect(roster.rows.map(({ captain }) => captain.id)).toEqual(["chorus", "a", "c"]);
    expect(roster.hidden).toBe(2);
  });

  it("keeps every Duet that waits on the user, past the limit", () => {
    const roster = shortDuetRoster(rows, 1, null, ({ captain }) => captain.id === "c");
    expect(roster.rows.map(({ captain }) => captain.id)).toEqual(["chorus", "a", "c"]);
    expect(roster.hidden).toBe(2);
  });
});
