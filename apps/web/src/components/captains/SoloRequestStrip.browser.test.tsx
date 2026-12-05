import { RegistryContext } from "@effect/atom-react";
import type { CaptainAssignmentIndex } from "@t3tools/client-runtime/state/captains";
import {
  CaptainId,
  EnvironmentId,
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2RpcSchemas,
  type OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const { approve, answer, openLinked } = vi.hoisted(() => ({
  approve: vi.fn(),
  answer: vi.fn(),
  openLinked: vi.fn(),
}));

vi.mock("../../state/linkedThreadView", () => ({
  useLinkedThreadOpener: () => ({ mode: "linked", open: openLinked }),
}));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: {
    v2: {
      pendingRequests: () => requests,
      linkedPendingRequests: () => requests,
    },
  },
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { connectionPhaseAtom: () => phase },
}));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: {
    childThreadInputsAtom: () => children,
    quietThreadShellAtom: () => childShell,
  },
  threadEnvironment: {
    respondToApproval: approve,
    respondToUserInput: answer,
    respondToRequestPermissionAtom: () => permission,
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));
vi.mock("./captainsDirectory", () => ({ useCaptainAssignmentsAtom: () => assignmentsAtom }));

import { SoloRequestStrip } from "./SoloRequestStrip";

const parent = {
  environmentId: EnvironmentId.make("duet-host"),
  threadId: ThreadId.make("captain:release:0"),
};
const captainId = CaptainId.make("release");
const worker = {
  environmentId: EnvironmentId.make("worker-host"),
  threadId: ThreadId.make("solo"),
};
const approvalId = RuntimeRequestId.make("solo-approval");
const questionId = RuntimeRequestId.make("solo-question");
const at = DateTime.makeUnsafe("2026-11-30T20:00:00Z");
const newer = DateTime.add(at, { seconds: 1 });
const nodeId = NodeId.make("node");
const pending = {
  nodeId,
  providerTurnId: null,
  nativeRequestRef: null,
  status: "pending",
  responseCapability: {
    type: "live",
    providerSessionId: ProviderSessionId.make("session"),
  },
  resolvedAt: null,
} satisfies Partial<OrchestrationV2RuntimeRequest>;
const item = {
  threadId: worker.threadId,
  runId: null,
  nodeId,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "waiting" as const,
  title: null,
  startedAt: at,
  completedAt: null,
  updatedAt: at,
};
type Snapshot = typeof OrchestrationV2RpcSchemas.subscribePendingRequests.output.Type;
const snapshot: Snapshot = {
  model: "gpt-5.4",
  runtimeRequests: [
    { ...pending, id: questionId, kind: "user_input", createdAt: newer },
    { ...pending, id: approvalId, kind: "command", createdAt: at },
  ],
  turnItems: [
    {
      ...item,
      id: TurnItemId.make("approval"),
      type: "approval_request",
      requestId: approvalId,
      requestKind: "command",
      prompt: "npm run release:check",
    },
    {
      ...item,
      id: TurnItemId.make("question"),
      type: "user_input_request",
      requestId: questionId,
      questions: [
        {
          id: "target",
          header: "Release",
          question: "Which release should I prepare?",
          options: [{ label: "Nightly", value: "nightly", description: "Prepare a nightly build" }],
        },
      ],
    },
  ],
};
const permission = Atom.make(true);
const phase = Atom.make<"connected" | undefined>("connected");
const children = Atom.make([]);
const childShell = Atom.make(null);
const requests = Atom.make<AsyncResult.AsyncResult<Snapshot>>(AsyncResult.initial());
const assignments: CaptainAssignmentIndex = {
  byEnvironment: new Map([
    [
      parent.environmentId,
      new Map([
        [
          captainId,
          [
            {
              ...worker,
              id: "task:solo",
              assignmentId: worker.threadId,
              cardKey: "solo",
              captainId,
              ownerEnvironmentId: parent.environmentId,
              sourceThreadId: parent.threadId,
              receiptKey: null,
              destinationProjection: false,
              runId: null,
              title: "Release checks",
              delivery: "destination_accepted",
              execution: "running",
              settlement: "none",
              statusAvailable: true,
              pendingRequest: { id: approvalId, kind: "command" },
              updatedAt: DateTime.formatIso(at),
            },
          ],
        ],
      ]),
    ],
  ]),
  needsYou: new Map(),
  partial: new Map(),
};
const assignmentsAtom = Atom.make(assignments);

it("answers the Solo's approval and question from the parent and follows server resolution", async () => {
  approve.mockReset();
  answer.mockReset();
  const registry = AtomRegistry.make();
  registry.set(requests, AsyncResult.success(snapshot));
  approve.mockResolvedValue(AsyncResult.success(undefined));
  answer.mockResolvedValue(AsyncResult.success(undefined));

  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <SoloRequestStrip parent={parent} captainId={captainId} duet />
    </RegistryContext.Provider>,
  );
  const approval = screen.getByRole("article", { name: "Command approval from Release checks" });
  const question = screen.getByRole("article", { name: "Question from Release checks" });
  await expect.element(approval.getByText("npm run release:check")).toBeVisible();
  await expect.element(question.getByText("Your answer")).toBeVisible();
  await expect.element(question.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await expect.element(question.getByText("Which release should I prepare?")).toBeVisible();
  expect(approval.element().nextElementSibling).toBe(question.element());

  // Enter belongs to the Duet's composer here, so the card must not advertise it.
  expect(approval.element().querySelector("kbd")).toBeNull();
  await approval.getByRole("button", { name: "Allow", exact: true }).click();
  expect(approve).toHaveBeenCalledWith({
    environmentId: worker.environmentId,
    input: { threadId: worker.threadId, requestId: approvalId, decision: "accept" },
  });
  await expect.element(approval.getByRole("button", { name: "Allow", exact: true })).toBeDisabled();
  await act(() =>
    registry.set(
      requests,
      AsyncResult.success({
        ...snapshot,
        runtimeRequests: snapshot.runtimeRequests.filter(({ id }) => id !== approvalId),
      }),
    ),
  );
  await expect.element(approval).not.toBeInTheDocument();

  await question.getByRole("button", { name: "Nightly", exact: true }).click();
  await question.getByRole("button", { name: "Send answer", exact: true }).click();
  expect(answer).toHaveBeenCalledWith({
    environmentId: worker.environmentId,
    input: { threadId: worker.threadId, requestId: questionId, answers: { target: "nightly" } },
  });
  await expect
    .element(question.getByRole("button", { name: "Send answer", exact: true }))
    .toBeDisabled();
  await act(() =>
    registry.set(
      requests,
      AsyncResult.success({
        ...snapshot,
        runtimeRequests: [],
        turnItems: [],
      }),
    ),
  );
  await expect
    .element(screen.getByRole("region", { name: "Solo requests" }))
    .not.toBeInTheDocument();
});

it("shows linked-only requests with Open Solo as their response path", async () => {
  openLinked.mockReset();
  const registry = AtomRegistry.make();
  registry.set(phase, undefined);
  registry.set(requests, AsyncResult.success(snapshot));
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <SoloRequestStrip parent={parent} captainId={captainId} />
    </RegistryContext.Provider>,
  );
  const question = screen.getByRole("article", { name: "Question from Release checks" });
  await expect.element(question.getByText("Connect to the Solo's machine to reply.")).toBeVisible();
  await expect.element(question.getByRole("button", { name: "Nightly" })).not.toBeInTheDocument();
  await question.getByRole("button", { name: "Open Solo" }).click();
  expect(openLinked).toHaveBeenCalledWith("main");
});
