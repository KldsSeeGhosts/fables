import { RegistryContext } from "@effect/atom-react";
import type { CaptainAssignmentIndex } from "@t3tools/client-runtime/state/captains";
import {
  CaptainId,
  EnvironmentId,
  NodeId,
  ProviderSessionId,
  RunId,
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
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { useSoloInbox } from "../../state/soloInbox";
import { useReviewSolo } from "./useReviewSolo";
import SoloCheckpointPanel from "./SoloCheckpointPanel";

const { approve, answer, openLinked, relay, dispatchCommand } = vi.hoisted(() => ({
  dispatchCommand: vi.fn(),
  relay: vi.fn(),
  approve: vi.fn(),
  answer: vi.fn(),
  openLinked: vi.fn(),
}));
vi.mock("../../state/peerLinks", () => ({
  peerLinkEnvironment: {
    answerSolo: Object.assign(relay, { permissionAtom: () => permission }),
    threadItem: () => questionDetail,
  },
}));
vi.mock("../../state/environments", () => ({
  useEnvironment: () => ({
    connection: { phase: "connected" },
    serverConfig: { environment: { capabilities: { linkSoloDecisions: true } } },
  }),
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadProjection: () => ({
    environmentId: worker.environmentId,
    projection: {
      thread: {
        id: worker.threadId,
        projectId: "release",
        worktreePath: "/release/nightly",
        pullRequests: [],
      },
      checkpoints: [
        {
          id: "checkpoint",
          scopeId: "root",
          threadId: worker.threadId,
          runId: "nightly",
          status: "ready",
          appRunOrdinal: 2,
          files: ["manifest"],
        },
        {
          id: "other",
          scopeId: "root",
          threadId: worker.threadId,
          runId: "unrelated",
          status: "ready",
          appRunOrdinal: 3,
          files: ["secret"],
        },
      ],
    },
  }),
}));
vi.mock("../../state/queries", () => ({
  useCheckpointDiff: () => ({
    isPending: false,
    error: null,
    data: {
      threadId: worker.threadId,
      fromTurnCount: 1,
      toTurnCount: 2,
      diff: "+release manifest",
    },
  }),
}));

vi.mock("../../state/linkedThreadView", () => ({
  useLinkedThreadOpener: () => ({ mode: "linked", open: openLinked }),
}));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: {
    turnItem: () => questionDetail,
    v2: {
      dispatchCommand,
      pendingRequests: () => requests,
      linkedPendingRequests: () => requests,
    },
  },
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    connectionPhaseAtom: (id: string) => (id === "duet-host" ? hostPhase : phase),
  },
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
import { SoloJobs } from "./SoloJobs";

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
          allowCustomAnswer: true,
          question: "Which release should I prepare?",
          options: [{ label: "Nightly", value: "nightly", description: "Prepare a nightly build" }],
        },
      ],
    },
  ],
};
const questionDetail = Atom.make(AsyncResult.success({ item: snapshot.turnItems[1] }));
const permission = Atom.make(true);
const phase = Atom.make<"connected" | undefined>("connected");
const hostPhase = Atom.make("connected");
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

it("keeps the draft across link loss and stops retrying a resolved request", async () => {
  const registry = AtomRegistry.make();
  const target = { ...worker, runId: null, requestId: questionId, revision: "d".repeat(64) };
  registry.set(phase, undefined);
  registry.set(
    requests,
    AsyncResult.success({
      ...snapshot,
      runtimeRequests: [snapshot.runtimeRequests[0]!],
      decisions: [target],
    }),
  );
  relay
    .mockReset()
    .mockResolvedValueOnce(AsyncResult.success({ status: "unavailable", current: null }))
    .mockResolvedValueOnce(AsyncResult.success({ status: "resolved", current: null }));
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <SoloRequestStrip parent={parent} captainId={captainId} inline />
    </RegistryContext.Provider>,
  );
  const note = screen.getByRole("textbox", { name: "Optional note" });
  const send = screen.getByRole("button", { name: "Send answer" });
  await screen.getByRole("button", { name: "Nightly" }).click();
  await note.fill("Use staging");
  const article = screen.getByRole("article").element();
  await act(() => registry.set(hostPhase, "disconnected"));
  await expect.element(send).toBeDisabled();
  expect(screen.getByRole("article").element()).toBe(article);
  await act(() => registry.set(hostPhase, "connected"));
  await expect.element(note).toHaveValue("Use staging");
  await send.click();
  expect(relay).toHaveBeenCalledTimes(1);
  expect(article.textContent).toContain("Request unavailable");
  await screen.getByRole("button", { name: "Try again" }).click();
  await expect.element(note).toHaveValue("Use staging");
  await send.click();
  await expect.element(screen.getByText("Request resolved")).toBeVisible();
  await expect.element(send).not.toBeInTheDocument();
  expect(relay).toHaveBeenCalledTimes(2);
});

it("groups two Solos, retains the parent scroll and draft, and only offers the matching worktree", async () => {
  const registry = AtomRegistry.make();
  const source = assignments.byEnvironment.get(parent.environmentId)!.get(captainId)![0]!;
  const first = {
    ...source,
    sourceRunId: RunId.make("job"),
    runId: RunId.make("nightly"),
    execution: "completed" as const,
    settlement: "result_produced" as const,
    pendingRequest: null,
  };
  const second = {
    ...first,
    cardKey: "docs",
    threadId: ThreadId.make("docs"),
    title: "Release notes",
    runId: RunId.make("docs-run"),
  };
  const timeline = { parent, captainId, focus: null, agents: undefined, rows: [first, second] };
  openLinked.mockReset();
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <div data-testid="timeline" style={{ height: 350, overflow: "auto" }}>
        <div style={{ height: 400 }} />
        <SoloJobs timeline={timeline} anchors={new Map([["job", "message"]])} anchor="message" />
        <div style={{ height: 400 }} />
      </div>
      <input aria-label="Composer" />
    </RegistryContext.Provider>,
  );
  const composer = screen.getByRole("textbox", { name: "Composer" });
  await composer.fill("Review these together");
  const lane = screen.getByTestId("timeline").element();
  lane.scrollTop = 380;
  for (const name of [/Release checks/, /Release notes/]) {
    await screen.getByRole("button", { name }).click();
    expect(lane.scrollTop).toBe(380);
    await expect.element(composer).toHaveValue("Review these together");
  }
  expect(openLinked).toHaveBeenCalledTimes(2);
  await expect.element(screen.getByRole("heading", { name: "Ready to review" })).toBeVisible();
  const review = screen.getByRole("button", { name: "Review changes" });
  await review.nth(1).click();
  await expect.element(screen.getByText("No changes available")).toBeVisible();
  await review.first().click();
  const diff = screen.getByRole("button", { name: "/release/nightly #2" });
  await expect.element(diff).toBeVisible();
  await expect.element(screen.getByText("/release/nightly #3")).not.toBeInTheDocument();
  const before = lane.scrollTop;
  await diff.click();
  const panels = useRightPanelStore.getState().byThreadKey;
  expect(selectThreadRightPanelState(panels, parent).surfaces).toContainEqual(
    expect.objectContaining({
      kind: "diff",
      checkpoint: expect.objectContaining({
        ...worker,
        checkpointId: "checkpoint",
        scopeId: "root",
        runId: "nightly",
        fromTurnCount: 1,
        toTurnCount: 2,
      }),
    }),
  );
  expect(selectThreadRightPanelState(panels, worker).isOpen).toBe(false);
  expect(lane.scrollTop).toBe(before);
  await expect.element(composer).toHaveValue("Review these together");
  const tab = selectThreadRightPanelState(panels, parent).surfaces.find(
    (surface) => surface.kind === "diff" && "checkpoint" in surface,
  );
  if (!tab || !("checkpoint" in tab)) throw new Error("Missing Solo diff tab");
  await screen.rerender(<SoloCheckpointPanel checkpoint={tab.checkpoint} />);
  await expect.element(screen.getByText("+release manifest")).toBeVisible();
  await screen.rerender(
    <SoloCheckpointPanel checkpoint={{ ...tab.checkpoint, runId: RunId.make("unrelated") }} />,
  );
  await expect.element(screen.getByText("+release manifest")).not.toBeInTheDocument();
  await expect.element(screen.getByText("No changes available")).toBeVisible();
});

it("keeps finished Duet history out of the footer while live work and its request stay reachable", async () => {
  approve.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  const registry = AtomRegistry.make();
  registry.set(requests, AsyncResult.success(snapshot));
  const source = assignments.byEnvironment.get(parent.environmentId)!.get(captainId)![0]!;
  const history = Array.from({ length: 83 }, (_, index) => ({
    ...source,
    id: `task:history-${index}`,
    assignmentId: ThreadId.make(`history-${index}`),
    cardKey: `history-${index}`,
    threadId: ThreadId.make(`history-${index}`),
    sourceRunId: RunId.make(`history-run-${index}`),
    runId: RunId.make(`history-worker-${index}`),
    title: `History ${index}`,
    execution: index % 2 === 0 ? ("completed" as const) : ("failed" as const),
    settlement: "none" as const,
    pendingRequest: null,
  }));
  const live = {
    ...source,
    id: "task:live",
    assignmentId: ThreadId.make("live-solo"),
    cardKey: "live",
    threadId: ThreadId.make("live-solo"),
    title: "Running Solo",
    execution: "running" as const,
    settlement: "none" as const,
  };
  const anchored = {
    ...source,
    id: "task:anchored",
    cardKey: "anchored",
    sourceRunId: RunId.make("anchored-run"),
    runId: RunId.make("nightly"),
    title: "Anchored result",
    execution: "completed" as const,
    settlement: "result_produced" as const,
    pendingRequest: null,
  };
  const rows = [...history, live];
  const timeline = { parent, captainId, focus: null, agents: undefined, rows };
  registry.set(assignmentsAtom, {
    ...assignments,
    byEnvironment: new Map([[parent.environmentId, new Map([[captainId, rows]])]]),
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <SoloJobs timeline={timeline} anchors={new Map()} anchor={null} />
    </RegistryContext.Provider>,
  );
  // The 83 finished rows keep their own messages, so none of them reaches the footer.
  expect(screen.getByText("Finished, no result recorded").elements()).toHaveLength(0);
  expect(screen.getByText("Failed").elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: /^History \d+$/ }).elements()).toHaveLength(0);
  await expect.element(screen.getByRole("button", { name: /^Running Solo/ })).toBeVisible();
  const approval = screen.getByRole("article", { name: "Command approval from Running Solo" });
  await expect.element(approval).toBeVisible();
  await approval.getByRole("button", { name: "Allow", exact: true }).click();
  expect(approve).toHaveBeenCalledWith({
    environmentId: worker.environmentId,
    input: { threadId: live.threadId, requestId: approvalId, decision: "accept" },
  });
  // Finished work still renders at the message that owns it, with its review.
  await screen.rerender(
    <RegistryContext.Provider value={registry}>
      <SoloJobs
        timeline={{ ...timeline, rows: [...rows, anchored] }}
        anchors={new Map([["anchored-run", "message"]])}
        anchor="message"
      />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByRole("button", { name: /^Anchored result/ })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Ready to review" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Review changes" })).toBeVisible();
  expect(screen.getByRole("button", { name: /^History \d+$/ }).elements()).toHaveLength(0);
});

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

it("keeps both drafts when a host-only Solo changes its question and rejects a stale reply", async () => {
  const registry = AtomRegistry.make();
  registry.set(phase, undefined);
  const target = { ...worker, runId: null, requestId: questionId, revision: "a".repeat(64) };
  const revised = { ...target, revision: "b".repeat(64) };
  const live = {
    ...snapshot,
    runtimeRequests: snapshot.runtimeRequests.filter((r) => r.id === questionId),
  };
  registry.set(requests, AsyncResult.success({ ...live, decisions: [target] }));
  relay
    .mockReset()
    .mockResolvedValueOnce(AsyncResult.success({ status: "changed", current: revised }))
    .mockResolvedValueOnce(AsyncResult.success({ status: "accepted", current: null }));
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <SoloRequestStrip parent={parent} captainId={captainId} inline duet />
      <SoloRequestStrip parent={parent} captainId={captainId} dock />
      <input aria-label="Composer" />
    </RegistryContext.Provider>,
  );
  const composer = screen.getByRole("textbox", { name: "Composer" });
  await composer.fill("Keep drafting");
  await screen.getByRole("button", { name: /Release checks.*Which release/ }).click();
  await expect.element(screen.getByRole("article")).toHaveFocus();
  await screen.getByRole("button", { name: "Nightly" }).click();
  const note = screen.getByRole("textbox", { name: "Optional note" });
  await note.fill("Use staging");
  const submit = screen.getByRole("button", { name: "Send answer" });
  await submit.click();
  await expect.element(submit).toBeDisabled();
  await act(() => registry.set(requests, AsyncResult.success({ ...live, decisions: [revised] })));
  await expect.element(submit).toBeDisabled();
  await expect.element(note).toHaveValue("Use staging");
  await expect.element(composer).toHaveValue("Keep drafting");
  await screen.getByRole("button", { name: "Review update" }).click();
  await submit.click();
  expect(relay).toHaveBeenLastCalledWith({
    environmentId: parent.environmentId,
    input: { ...revised, answers: { target: "nightly\n\nUse staging" } },
  });
  await act(() =>
    registry.set(requests, AsyncResult.success({ ...live, runtimeRequests: [], decisions: [] })),
  );
  await expect.element(screen.getByText("Answered: Nightly Use staging")).toBeVisible();
});

function InboxReview({ open }: { open: Parameters<typeof useReviewSolo>[2] }) {
  const [entry] = useSoloInbox(assignments, []);
  return entry ? <Review entry={entry} open={open} /> : null;
}

function Review({
  entry,
  open,
}: {
  entry: Parameters<typeof useReviewSolo>[0];
  open: Parameters<typeof useReviewSolo>[2];
}) {
  const review = useReviewSolo(entry, ThreadId.make("wrong-primary"), open);
  return <button onClick={review}>Review</button>;
}

it("focuses one source row from inbox and dock, locks a direct answer and restores the server receipt", async () => {
  const registry = AtomRegistry.make();
  const target = { ...worker, runId: null, requestId: questionId, revision: "a".repeat(64) };
  const request = snapshot.runtimeRequests[0]!;
  registry.set(
    requests,
    AsyncResult.success({ ...snapshot, runtimeRequests: [request], decisions: [target] }),
  );
  const reply = Promise.withResolvers<ReturnType<typeof AsyncResult.success<void>>>();
  dispatchCommand.mockReset().mockReturnValue(reply.promise);
  const open = vi.fn();
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <InboxReview open={open} />
      <SoloRequestStrip
        parent={{ ...parent, threadId: ThreadId.make("wrong-primary") }}
        captainId={captainId}
        inline
      />
      <SoloRequestStrip parent={parent} captainId={captainId} inline belongs={() => false} />
      <SoloRequestStrip parent={parent} captainId={captainId} inline />
      <SoloRequestStrip parent={parent} captainId={captainId} dock />
    </RegistryContext.Provider>,
  );
  expect(screen.getByRole("region", { name: "Solo requests" }).elements()).toHaveLength(1);
  await screen.getByRole("button", { name: "Review" }).click();
  expect(open).toHaveBeenCalledWith(parent, null);
  await expect.element(screen.getByRole("article")).toHaveFocus();
  await screen.getByRole("button", { name: /Release checks.*Which release/ }).click();
  await expect.element(screen.getByRole("article")).toHaveFocus();
  await screen.getByRole("button", { name: "Nightly" }).click();
  const send = screen.getByRole("button", { name: "Send answer" }).element() as HTMLButtonElement;
  await act(() => {
    send.click();
    send.click();
  });
  expect(dispatchCommand).toHaveBeenCalledTimes(1);
  await act(() => reply.resolve(AsyncResult.success(undefined)));
  const resolved: Snapshot = {
    ...snapshot,
    runtimeRequests: [],
    recentAnswers: [
      {
        request: {
          ...request,
          status: "resolved",
          answers: { target: "Other client" },
          resolvedAt: newer,
        },
        itemId: TurnItemId.make("question"),
        runId: null,
      },
    ],
  };
  await act(() => registry.set(requests, AsyncResult.success(resolved)));
  await expect.element(screen.getByText("Answered: Other client")).toBeVisible();
  const reload = AtomRegistry.make();
  reload.set(
    requests,
    AsyncResult.success({
      ...resolved,
      turnItems: [],
      recentAnswers: resolved.recentAnswers!.map((entry) => ({
        ...entry,
        request: { ...entry.request, answers: { target: "nightly" } },
      })),
    }),
  );
  await screen.rerender(
    <RegistryContext.Provider value={reload}>
      <SoloRequestStrip parent={parent} captainId={captainId} inline />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText("Answered: Nightly")).toBeVisible();
  await expect.element(screen.getByText("Which release should I prepare?")).toBeVisible();
  await act(() =>
    reload.set(
      requests,
      AsyncResult.success({
        ...resolved,
        turnItems: [],
        recentAnswers: resolved.recentAnswers!.map((entry) => ({
          ...entry,
          request: { ...entry.request, answers: { target: "nightly" } },
          questions: [
            {
              id: "target",
              question: "Original release?",
              options: [{ value: "nightly", label: "Original nightly" }],
            },
          ],
        })),
      }),
    ),
  );
  await expect.element(screen.getByText("Answered: Original nightly")).toBeVisible();
  await expect.element(screen.getByText("Original release?")).toBeVisible();
});
