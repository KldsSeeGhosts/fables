import { EnvironmentId, ScheduledTaskId } from "@t3tools/contracts";
import { compactT3McpToolOutput } from "@t3tools/shared/toolOutput";
import { describe, expect, it } from "vite-plus/test";

import {
  readScheduledTaskConfirmation,
  summarizeT3ToolCalls,
  type T3ToolSummaryCall,
} from "./t3ToolSummary.ts";

function completed(input: unknown, output?: unknown): T3ToolSummaryCall {
  return { input, output, outcome: "completed" };
}

it("recovers a scoped schedule confirmation from compact chat history", () => {
  const environmentId = EnvironmentId.make("remote");
  const toolName = "mcp__t3-code__schedule_task";
  const scheduledTaskId = ScheduledTaskId.make("scheduled-task:review");
  const confirmation = (call: T3ToolSummaryCall) =>
    readScheduledTaskConfirmation({ ...call, environmentId, toolName });
  const compact = (created: boolean) =>
    compactT3McpToolOutput(toolName, {
      structuredContent: { scheduledTaskId, title: "Review", created },
    });
  expect(confirmation(completed(undefined, compact(true)))).toEqual({
    environmentId,
    scheduledTaskId,
    operation: "created",
  });
  expect(confirmation(completed(undefined, compact(false)))?.operation).toBe("updated");
  expect(confirmation(completed({ scheduledTaskId }, { scheduledTaskId }))?.operation).toBe(
    "updated",
  );
  expect(confirmation(completed(undefined, { scheduledTaskId }))?.operation).toBe("saved");
  expect(
    confirmation(
      completed(undefined, {
        isError: true,
        structuredContent: { scheduledTaskId, created: true },
      }),
    ),
  ).toBeNull();
  expect(confirmation(completed({ scheduledTaskId }))).toBeNull();
});

describe("summarizeT3ToolCalls", () => {
  it("excludes failed and unfinished sends even if the provider reports completed", () => {
    const calls: T3ToolSummaryCall[] = [
      completed({ threadId: "success" }, { messageId: "ok", threadId: "success" }),
      completed(
        { threadId: "failed" },
        { isError: true, structuredContent: { threadId: "failed" } },
      ),
      completed({ threadId: "failed" }, [
        { type: "text", text: JSON.stringify({ _tag: "OrchestratorMcpFailure" }) },
      ]),
      { input: { threadId: "cancelled" }, output: undefined, outcome: "unfinished" },
    ];
    expect(summarizeT3ToolCalls("thread-send", calls)).toEqual({
      label: "Sent 1 message to 1 thread",
      failedCount: 2,
    });
    expect(summarizeT3ToolCalls("thread-send", [calls[1]!])).toEqual({
      label: "Tried to send 1 message to 1 thread",
      failedCount: 1,
    });
  });

  it("does not confuse a child's failure or wait timeout with failure of the orchestration call", () => {
    const failedChild = { taskId: "task-1", status: "failed", summary: "command not found" };
    expect(
      summarizeT3ToolCalls("delegate", [completed({}, failedChild), completed({}, failedChild)]),
    ).toEqual({
      label: "Delegated 1 task",
      failedCount: 0,
    });
    expect(
      summarizeT3ToolCalls(
        "task-status",
        Array.from({ length: 4 }, () => completed({ taskId: "task-1" }, failedChild)),
      ).label,
    ).toBe("Checked task status 4 times");
    expect(
      summarizeT3ToolCalls("thread-wait", [
        completed({ threadId: "thread-1" }, { threadId: "thread-1", timedOut: true }),
      ]),
    ).toEqual({
      label: "Waited on 1 thread",
      failedCount: 0,
    });
  });
});
