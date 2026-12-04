import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { handoffByteCap, handoffBudget, handoffTokenCapConfig } from "./handoffBudget.ts";

const now = DateTime.makeUnsafe("2026-09-17T00:00:00Z");
const providerThread: OrchestrationV2ProviderThread = {
  id: ProviderThreadId.make("provider-thread:target"),
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerSessionId: null,
  appThreadId: ThreadId.make("thread:handoff"),
  ownerNodeId: null,
  nativeThreadRef: null,
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: null,
  lastRunOrdinal: null,
  handoffIds: [],
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
};

const largeWindowInput = (tokenCap: number) => ({
  tokenCap,
  userText: "",
  attachments: [],
  providerThread: {
    ...providerThread,
    contextUsage: { usedTokens: 0, maxTokens: 1_000_000 },
  },
  nativeContextEstimate: 0,
  modelContextWindow: 1_000_000,
});

describe("handoffByteCap", () => {
  it("converts tokens to bytes without a secondary byte ceiling", () => {
    for (const [tokenCap, expected] of [
      [16_000, 64_000],
      [32_000, 128_000],
      [64_000, 256_000],
    ] as const) {
      assert.equal(handoffByteCap(tokenCap), expected);
    }
  });

  it("lets handoff budgets use configured caps above sixteen thousand tokens", () => {
    assert.equal(handoffBudget(largeWindowInput(32_000)), 128_000);
    assert.equal(handoffBudget(largeWindowInput(64_000)), 256_000);
  });
});

describe("handoffTokenCapConfig", () => {
  it.effect.each([
    { name: "default", env: {}, expected: 16_000 },
    { name: "below minimum", env: { T3CODE_CONTEXT_HANDOFF_TOKEN_CAP: "512" }, expected: 1_024 },
    { name: "lower bound", env: { T3CODE_CONTEXT_HANDOFF_TOKEN_CAP: "1024" }, expected: 1_024 },
    { name: "raised cap", env: { T3CODE_CONTEXT_HANDOFF_TOKEN_CAP: "32000" }, expected: 32_000 },
    { name: "upper bound", env: { T3CODE_CONTEXT_HANDOFF_TOKEN_CAP: "64000" }, expected: 64_000 },
    {
      name: "above maximum",
      env: { T3CODE_CONTEXT_HANDOFF_TOKEN_CAP: "128000" },
      expected: 64_000,
    },
  ])("resolves $name within the supported token range", ({ env, expected }) =>
    Effect.gen(function* () {
      const tokenCap = yield* handoffTokenCapConfig.pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
      );
      assert.equal(tokenCap, expected);
      assert.equal(handoffByteCap(tokenCap), expected * 4);
    }),
  );
});
