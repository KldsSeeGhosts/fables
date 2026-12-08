import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";

import {
  buildReorderQueuedRunCommand,
  resolveThreadQueueRowControls,
} from "./threadQueueControlPresentation";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const THREAD_ID = ThreadId.make("thread-1");
const RUN_A = RunId.make("run-a");
const RUN_B = RunId.make("run-b");
const RUN_C = RunId.make("run-c");
const QUEUED_RUN_IDS = [RUN_A, RUN_B, RUN_C];

describe("threadQueueControlPresentation", () => {
  it.each([
    { busy: false, isEditing: false, expected: true },
    { busy: true, isEditing: false, expected: false },
  ])(
    "gates sending a stopped thread's queued message with $busy busy and $isEditing editing",
    ({ busy, isEditing, expected }) => {
      const controls = resolveThreadQueueRowControls({
        busy,
        isEditing,
        canPromoteToSteer: false,
        canSendNow: true,
        text: "Queued message",
      });

      expect(controls.canSend).toBe(expected);
    },
  );

  it("keeps the row already open in the composer from being reopened or steered", () => {
    const editing = resolveThreadQueueRowControls({
      busy: false,
      canPromoteToSteer: true,
      canSendNow: false,
      isEditing: true,
      text: "Being edited",
    });

    expect(editing.isEditing).toBe(true);
    expect(editing.canEdit).toBe(false);
    expect(editing.canSend).toBe(false);
    expect(editing.canDismiss).toBe(true);
  });

  it("enables moving only toward the inside of the queue", () => {
    const base = { busy: false, canPromoteToSteer: false, canSendNow: false, text: "Queued" };

    const first = resolveThreadQueueRowControls({ ...base, queueIndex: 0, queueCount: 3 });
    const middle = resolveThreadQueueRowControls({ ...base, queueIndex: 1, queueCount: 3 });
    const last = resolveThreadQueueRowControls({ ...base, queueIndex: 2, queueCount: 3 });
    const alone = resolveThreadQueueRowControls({ ...base, queueIndex: 0, queueCount: 1 });
    const busy = resolveThreadQueueRowControls({
      ...base,
      busy: true,
      queueIndex: 1,
      queueCount: 3,
    });

    expect([first.canMoveUp, first.canMoveDown]).toEqual([false, true]);
    expect([middle.canMoveUp, middle.canMoveDown]).toEqual([true, true]);
    expect([last.canMoveUp, last.canMoveDown]).toEqual([true, false]);
    expect([alone.canMoveUp, alone.canMoveDown]).toEqual([false, false]);
    expect([busy.canMoveUp, busy.canMoveDown]).toEqual([false, false]);
  });

  it("lets the owner cancel a guest's queued message but not rewrite it", () => {
    const guest = resolveThreadQueueRowControls({
      busy: false,
      canPromoteToSteer: true,
      canSendNow: false,
      isGuestMessage: true,
      text: "Why?",
    });

    expect(guest.canEdit).toBe(false);
    expect(guest.canDismiss).toBe(true);
  });
});

describe("buildReorderQueuedRunCommand", () => {
  const build = (runId: RunId, direction: "up" | "down") =>
    buildReorderQueuedRunCommand({
      direction,
      environmentId: ENVIRONMENT_ID,
      queuedRunIds: QUEUED_RUN_IDS,
      runId,
      threadId: THREAD_ID,
    });

  it("moves a run before the neighbour above it", () => {
    expect(build(RUN_B, "up")).toEqual({
      environmentId: ENVIRONMENT_ID,
      input: { beforeRunId: RUN_A, runId: RUN_B, threadId: THREAD_ID },
    });
    expect(build(RUN_C, "up")?.input.beforeRunId).toBe(RUN_B);
  });

  it("moves a run before the run after the one below it, or to the end", () => {
    expect(build(RUN_A, "down")).toEqual({
      environmentId: ENVIRONMENT_ID,
      input: { beforeRunId: RUN_C, runId: RUN_A, threadId: THREAD_ID },
    });
    // beforeRunId null is the server's end-of-queue target, not a no-op.
    expect(build(RUN_B, "down")).toEqual({
      environmentId: ENVIRONMENT_ID,
      input: { beforeRunId: null, runId: RUN_B, threadId: THREAD_ID },
    });
  });

  it("returns null at the queue ends and for a run that is no longer queued", () => {
    expect(build(RUN_A, "up")).toBeNull();
    expect(build(RUN_C, "down")).toBeNull();
    expect(build(RunId.make("run-gone"), "down")).toBeNull();
    expect(
      buildReorderQueuedRunCommand({
        direction: "down",
        environmentId: ENVIRONMENT_ID,
        queuedRunIds: [RUN_A],
        runId: RUN_A,
        threadId: THREAD_ID,
      }),
    ).toBeNull();
  });
});
