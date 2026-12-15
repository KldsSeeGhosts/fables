import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  NodeId,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  findBaselineSourceOrdinal,
  resolveCaptainAuthorityMessage,
} from "./ProviderTurnStartService.ts";

const now = DateTime.makeUnsafe(0);
const threadId = ThreadId.make("baseline");
const instanceId = ProviderInstanceId.make("codex");

function run(
  ordinal: number,
  status: OrchestrationV2Run["status"],
  checkpointId: CheckpointId | null = null,
): OrchestrationV2Run {
  return {
    id: RunId.make(`run-${ordinal}`),
    threadId,
    ordinal,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "test-model" },
    providerThreadId: null,
    userMessageId: MessageId.make(`message-${ordinal}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId,
    contextHandoffId: null,
  };
}

const checkpointId = CheckpointId.make("checkpoint-1");
const completed = run(1, "completed", checkpointId);
const cancelled = run(2, "cancelled");
const checkpoint: OrchestrationV2Checkpoint = {
  id: checkpointId,
  threadId,
  scopeId: CheckpointScopeId.make("scope"),
  runId: completed.id,
  nodeId: NodeId.make("node-1"),
  parentCheckpointId: null,
  ordinalWithinScope: 1,
  appRunOrdinal: 1,
  ref: CheckpointRef.make("refs/test/baseline"),
  status: "ready",
  files: [],
  capturedAt: now,
};

function promoted(owner: number, messageOrdinal = 2): OrchestrationV2TurnItem {
  return {
    type: "user_message",
    id: TurnItemId.make(`promoted-${messageOrdinal}`),
    threadId,
    runId: RunId.make(`run-${owner}`),
    messageId: MessageId.make(`message-${messageOrdinal}`),
    createdBy: "user",
    creationSource: "web",
    inputIntent: "promoted_queued_to_steer",
    text: "Queued follow-up",
    attachments: [],
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: messageOrdinal,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: now,
    updatedAt: now,
  };
}

it.effect.each([
  { label: "a queued message steered into the previous run", prompt: promoted(1), expected: 1 },
  { label: "a removed queued message" },
  { label: "a queued message that ran", second: run(2, "completed"), prompt: promoted(1) },
  { label: "a message steered into the starting run", prompt: promoted(3) },
  { label: "a checkpoint capture error", prompt: promoted(1), checkpointStatus: "error" },
  { label: "a failed source run", first: run(1, "failed", checkpointId), prompt: promoted(1) },
])("selects the baseline after $label", ({ first, second, prompt, checkpointStatus, expected }) =>
  Effect.gen(function* () {
    const source = yield* findBaselineSourceOrdinal(
      [first ?? completed, second ?? cancelled],
      { ordinal: 3 },
      (id) =>
        Effect.succeed(prompt?.type === "user_message" && prompt.messageId === id ? prompt : null),
      (id) =>
        Effect.succeed({
          checkpoints:
            id === checkpoint.id
              ? [{ ...checkpoint, status: checkpointStatus === "error" ? "error" : "ready" }]
              : [],
        }),
    );
    assert.equal(source, expected);
  }),
);

function userMessage(
  id: string,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make(id),
    threadId,
    runId: null,
    nodeId: null,
    role: "user",
    createdBy: "user",
    creationSource: "web",
    text: "Continue",
    attachments: [],
    streaming: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

it.effect(
  "traces manual, restart, and usage-limit continuations back to the originating turn authority",
  () =>
    Effect.sync(() => {
      const soloWakeMessage = userMessage("msg-solo-wake", {
        createdBy: "system",
        creationSource: "server",
        text: "Delegated task finished.",
      });
      const chorusRouteMessage = userMessage("msg-chorus-route", {
        senderThreadId: ThreadId.make("captain:chorus:0"),
        text: "Route from Chorus",
      });
      const scheduledMessage = userMessage("msg-scheduled", {
        scheduledTaskId: ScheduledTaskId.make("sched-1"),
        text: "Nightly check",
      });
      const directUserMessage = userMessage("msg-direct", { text: "Fix bug directly" });
      const resumeClickMessage = userMessage("msg-resume-click", { text: "Continue" });

      const soloRun: OrchestrationV2Run = {
        ...run(1, "interrupted"),
        userMessageId: soloWakeMessage.id,
      };
      const restartOfSolo: OrchestrationV2Run = {
        ...run(2, "interrupted"),
        userMessageId: resumeClickMessage.id,
        restartContinuationOfRunId: soloRun.id,
      };
      const manualOfRestartOfSolo: OrchestrationV2Run = {
        ...run(3, "starting"),
        userMessageId: resumeClickMessage.id,
        manualContinuationOfRunId: restartOfSolo.id,
      };
      const chorusRun: OrchestrationV2Run = {
        ...run(4, "interrupted"),
        userMessageId: chorusRouteMessage.id,
      };
      const manualOfChorus: OrchestrationV2Run = {
        ...run(5, "starting"),
        userMessageId: resumeClickMessage.id,
        manualContinuationOfRunId: chorusRun.id,
      };
      const scheduledRun: OrchestrationV2Run = {
        ...run(6, "interrupted"),
        userMessageId: scheduledMessage.id,
      };
      const usageLimitOfScheduled: OrchestrationV2Run = {
        ...run(7, "starting"),
        userMessageId: resumeClickMessage.id,
        usageLimitContinuationOfRunId: scheduledRun.id,
      };
      const directRun: OrchestrationV2Run = {
        ...run(8, "interrupted"),
        userMessageId: directUserMessage.id,
      };
      const manualOfDirect: OrchestrationV2Run = {
        ...run(9, "starting"),
        userMessageId: resumeClickMessage.id,
        manualContinuationOfRunId: directRun.id,
      };

      const runs = [
        soloRun,
        restartOfSolo,
        manualOfRestartOfSolo,
        chorusRun,
        manualOfChorus,
        scheduledRun,
        usageLimitOfScheduled,
        directRun,
        manualOfDirect,
      ];
      const messages = [
        soloWakeMessage,
        chorusRouteMessage,
        scheduledMessage,
        directUserMessage,
        resumeClickMessage,
      ];

      assert.strictEqual(
        resolveCaptainAuthorityMessage({
          run: manualOfRestartOfSolo,
          message: resumeClickMessage,
          runs,
          messages,
        }).createdBy,
        "system",
      );
      assert.strictEqual(
        resolveCaptainAuthorityMessage({
          run: manualOfChorus,
          message: resumeClickMessage,
          runs,
          messages,
        }).senderThreadId,
        chorusRouteMessage.senderThreadId,
      );
      assert.strictEqual(
        resolveCaptainAuthorityMessage({
          run: usageLimitOfScheduled,
          message: resumeClickMessage,
          runs,
          messages,
        }).scheduledTaskId,
        scheduledMessage.scheduledTaskId,
      );
      assert.strictEqual(
        resolveCaptainAuthorityMessage({
          run: manualOfDirect,
          message: resumeClickMessage,
          runs,
          messages,
        }).id,
        directUserMessage.id,
      );
    }),
);
