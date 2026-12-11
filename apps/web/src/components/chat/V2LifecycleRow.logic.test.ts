import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { linkedThreadSurface } from "../../linkedThreadSurface";
import {
  duetTimelineSoloStatus,
  soloPanelSelected,
  subagentResumedSince,
} from "./V2LifecycleRow.logic";

const failedAt = "2026-10-09T12:21:00.000Z";
const beforeFailure = DateTime.makeUnsafe("2026-10-09T12:05:00.000Z");
const afterFailure = DateTime.makeUnsafe("2026-10-09T12:48:00.000Z");

describe("subagentResumedSince", () => {
  it("is true while it runs even when the notification was delivered after the resume", () => {
    expect(
      subagentResumedSince(
        { status: "running", startedAt: afterFailure },
        "2026-10-09T12:50:00.000Z",
      ),
    ).toBe(true);
  });

  // regression: #18099 a resumed subagent's old failure notification row showed failed instead of resumed
  it("is true once a run started after the notification has settled", () => {
    expect(subagentResumedSince({ status: "completed", startedAt: afterFailure }, failedAt)).toBe(
      true,
    );
  });

  it("is false for the run the notification reported on", () => {
    expect(subagentResumedSince({ status: "failed", startedAt: beforeFailure }, failedAt)).toBe(
      false,
    );
  });
});

describe("soloPanelSelected", () => {
  const local = ThreadId.make("local-solo");
  const remote = {
    environmentId: EnvironmentId.make("environment-linked"),
    threadId: ThreadId.make("linked-solo"),
  };
  const linkedTab = (threadId: ThreadId) =>
    linkedThreadSurface({
      viaEnvironmentId: EnvironmentId.make("environment-local"),
      environmentId: remote.environmentId,
      threadId,
      label: "Studio",
      title: null,
    });

  it("selects a local Solo whose thread tab is open", () => {
    const surface = { id: `thread:${local}` as const, kind: "thread" as const, threadId: local };
    expect(soloPanelSelected(surface, local, undefined)).toBe(true);
    expect(soloPanelSelected(surface, ThreadId.make("other"), undefined)).toBe(false);
  });

  it("selects a linked Solo whose linked-thread tab is open", () => {
    expect(soloPanelSelected(linkedTab(remote.threadId), null, remote)).toBe(true);
    expect(soloPanelSelected(linkedTab(ThreadId.make("other")), null, remote)).toBe(false);
    expect(soloPanelSelected(null, null, remote)).toBe(false);
  });
});

describe("duetTimelineSoloStatus", () => {
  const remote = (status: "pending" | "running" | "waiting" | "completed" | "failed") =>
    duetTimelineSoloStatus({
      task: { status },
      remote: true,
      historical: false,
      threadId: null,
      // A client connected only to the Duet's host has no shell for the Solo on its machine.
      shell: null,
    });

  it("shows a remote Solo's host-reported state to a client that cannot reach its machine", () => {
    // This was "Offline" while the client had no connection of its own to the Solo's machine.
    expect(remote("running")).toBe("working");
    expect(remote("waiting")).toBe("needs-input");
  });

  it("reads pending work as queued and keeps terminal outcomes", () => {
    expect(remote("pending")).toBe("scheduled");
    expect(remote("completed")).toBe("ready");
    expect(remote("failed")).toBe("failed");
  });

  it("waits for a local Solo's own thread before naming its state", () => {
    expect(
      duetTimelineSoloStatus({
        task: { status: "running" },
        remote: false,
        historical: false,
        threadId: ThreadId.make("solo"),
        shell: null,
      }),
    ).toBe("unknown");
  });
});
