import {
  CaptainId,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  NodeId,
  ProviderSessionId,
  RunId,
  EnvironmentId,
  RuntimeRequestId,
  ThreadId,
  type CaptainAssignmentSummary,
  type OrchestrationV2RpcSchemas,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import {
  indexCaptainAssignments,
  soloJobGroups,
  soloReviewTargets,
  type CaptainAssignmentIndex,
} from "./captains.ts";
import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  createSoloRequestCardsAtom,
  getSoloRequestCardsAtom,
  matchSoloDecision,
  selectSoloRequestTargets,
  selectInboxSoloTargets,
  soloInboxItems,
} from "./soloRequests.ts";

const environmentId = EnvironmentId.make("duet-host");
const parent = { environmentId, threadId: ThreadId.make("captain:release:0") };
const captainId = CaptainId.make("release");
const worker = {
  environmentId: EnvironmentId.make("worker-host"),
  threadId: ThreadId.make("solo"),
};
const assignment = {
  ...worker,
  id: "task:solo",
  captainId,
  ownerEnvironmentId: environmentId,
  sourceThreadId: parent.threadId,
  receiptKey: null,
  destinationProjection: false,
  runId: null,
  title: "Release checks",
  delivery: "destination_accepted",
  execution: "running",
  settlement: "none",
  statusAvailable: true,
  pendingRequest: null,
  updatedAt: "2026-11-30T20:00:00.000Z",
} satisfies CaptainAssignmentSummary;

it("shares exact host-only inbox decisions and opens only the named Solo's checkpoint", () => {
  const runId = RunId.make("worker-run");
  const sourceRunId = RunId.make("job");
  const rows = [worker.threadId, ThreadId.make("other")].map((threadId) => ({
    ...assignment,
    threadId,
    id: `task:${threadId}`,
    runId,
    sourceRunId,
  }));
  const index = indexCaptainAssignments([
    { environmentId, connected: true, page: { assignments: rows, nextCursor: null } },
  ]);
  const targets = selectInboxSoloTargets(index, environmentId);
  const group = soloJobGroups(index.byEnvironment.get(environmentId)!.get(captainId)!);
  expect([...group.values()].map((job) => job.length)).toEqual([2]);
  const now = DateTime.makeUnsafe(0);
  const cards = createSoloRequestCardsAtom({
    targets: Atom.make(targets),
    viaEnvironmentId: environmentId,
    connectionPhase: (id) => Atom.make(id === environmentId ? ("connected" as const) : undefined),
    pendingRequests: () => {
      throw new Error("no direct connection");
    },
    linkedPendingRequests: ({ input }) => {
      const ids = ["one", "two"].map((id) => RuntimeRequestId.make(id));
      return Atom.make(
        AsyncResult.success({
          model: "test",
          turnItems: [],
          runtimeRequests: ids.map((id) => ({
            id,
            kind: "command" as const,
            status: "pending" as const,
            nodeId: NodeId.make(id),
            providerTurnId: null,
            nativeRequestRef: null,
            createdAt: now,
            resolvedAt: null,
            responseCapability: {
              type: "live" as const,
              providerSessionId: ProviderSessionId.make("provider"),
            },
          })),
          decisions: ids.map((requestId) => ({
            ...input,
            requestId,
            runId,
            revision: "b".repeat(64),
          })),
        }),
      );
    },
  });
  const live = AtomRegistry.make().get(cards);
  const inbox = soloInboxItems(live, index);
  expect(inbox).toHaveLength(4);
  expect(inbox.every((item) => item.sourceThreadId === parent.threadId)).toBe(true);
  const previous = {
    ...assignment,
    id: "task:previous",
    runId: RunId.make("previous-run"),
    sourceThreadId: ThreadId.make("previous-duet"),
  };
  const reused = indexCaptainAssignments([
    {
      environmentId,
      connected: true,
      page: { assignments: [previous, ...rows], nextCursor: null },
    },
  ]);
  const stale = live.map((card) => ({ ...card, sourceThreadId: previous.sourceThreadId }));
  expect(soloInboxItems(stale, reused)).toEqual(inbox);
  expect(
    inbox.find((item) => item.threadRef.threadId === worker.threadId && item.requestId === "two")
      ?.decisionTarget,
  ).toEqual({ ...worker, requestId: "two", runId, revision: "b".repeat(64) });
  const opened = inbox[0]!.decisionTarget!;
  expect(matchSoloDecision(live, opened).status).toBe("current");
  expect(matchSoloDecision(live, { ...opened, revision: "a".repeat(64) }).status).toBe("changed");
  expect(matchSoloDecision([], opened).status).toBe("unavailable");
  const detail = {
    environmentId: worker.environmentId,
    thread: { id: worker.threadId, worktreePath: "/work/solo" },
    checkpoints: [
      {
        id: CheckpointId.make("checkpoint"),
        threadId: worker.threadId,
        runId,
        nodeId: NodeId.make("node"),
        scopeId: CheckpointScopeId.make("scope"),
        ref: CheckpointRef.make("refs/t3/cp"),
        parentCheckpointId: null,
        status: "ready" as const,
        ordinalWithinScope: 4,
        appRunOrdinal: 3,
        capturedAt: now,
        files: [{ path: "file.ts", kind: "modified", additions: 1, deletions: 0 }],
      },
    ],
  };
  expect(soloReviewTargets(rows[0]!, detail)).toMatchObject({
    diffs: [{ ...worker, runId, fromTurnCount: 2, toTurnCount: 3 }],
    tests: null,
    review: null,
  });
  expect(soloReviewTargets(rows[1]!, detail).diffs).toEqual([]);
  expect(soloReviewTargets({ ...rows[0]!, runId: RunId.make("later") }, detail).diffs).toEqual([]);
});

it("scopes linked requests to their source conversation except in the global inbox", () => {
  const other = ThreadId.make("previous-solo");
  const rows = [
    assignment,
    { ...assignment, id: "previous", threadId: other, sourceThreadId: ThreadId.make("previous") },
    { ...assignment, id: "orphan", threadId: ThreadId.make("orphan"), sourceThreadId: null },
  ];
  const assignments = indexCaptainAssignments([
    { environmentId, connected: true, page: { assignments: rows, nextCursor: null } },
  ]);
  expect(
    selectInboxSoloTargets(assignments, environmentId)
      .map((t) => t.thread.threadId)
      .sort(),
  ).toEqual([other, worker.threadId]);
  expect(
    selectSoloRequestTargets({ parent, captainId, children: [], assignments }).map((t) => t.thread),
  ).toEqual([worker]);
});

it("keeps a side chat's request, which the Duet no longer shows anywhere else", () => {
  const requestId = RuntimeRequestId.make("side-chat-approval");
  const sideChat = presentThreadShell(environmentId, {
    ...v2ThreadShell,
    id: ThreadId.make("side-chat"),
    title: "Side chat",
    lineage: { ...v2ThreadShell.lineage, parentThreadId: parent.threadId, sideChat: true },
    pendingRuntimeRequest: {
      id: requestId,
      kind: "command",
      createdAt: DateTime.makeUnsafe("2026-11-30T20:00:00Z"),
    },
  });

  expect(
    selectSoloRequestTargets({
      parent,
      captainId: CaptainId.make("release"),
      children: [sideChat],
      assignments: null,
    }).map(({ thread, request }) => ({ thread, request: request?.id })),
  ).toEqual([
    { thread: { environmentId, threadId: ThreadId.make("side-chat") }, request: requestId },
  ]);
});

function remoteSolo() {
  type Snapshot = typeof OrchestrationV2RpcSchemas.subscribePendingRequests.output.Type;
  const snapshot = Atom.make<AsyncResult.AsyncResult<Snapshot, string>>(AsyncResult.initial());
  const phase = Atom.make<EnvironmentConnectionPhase | undefined>(undefined);
  const connected = Atom.make<EnvironmentConnectionPhase>("connected");
  const pendingRequests = vi.fn(() => snapshot);
  const linkedPendingRequests = vi.fn(() => snapshot);
  const cards = createSoloRequestCardsAtom({
    targets: Atom.make(
      selectSoloRequestTargets({
        parent,
        captainId,
        children: [],
        assignments: {
          byEnvironment: new Map([
            [
              environmentId,
              new Map([
                [
                  captainId,
                  [assignment, { ...assignment, id: "task:retry" }].map((row) => ({
                    ...row,
                    cardKey: row.id,
                  })),
                ],
              ]),
            ],
          ]),
          needsYou: new Map(),
          partial: new Map(),
        },
      }),
    ),
    viaEnvironmentId: environmentId,
    connectionPhase: (id) => (id === environmentId ? connected : phase),
    pendingRequests,
    linkedPendingRequests,
  });
  const registry = AtomRegistry.make();
  return { registry, cards, snapshot, phase, pendingRequests, linkedPendingRequests };
}

it("watches a remote Solo once across duplicate assignments and switches to a direct subscription when paired", () => {
  const { registry, cards, phase, pendingRequests, linkedPendingRequests } = remoteSolo();
  registry.get(cards);
  expect(linkedPendingRequests).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: worker,
  });
  expect(pendingRequests).not.toHaveBeenCalled();

  registry.set(phase, "connected");
  registry.get(cards);
  expect(pendingRequests).toHaveBeenCalledExactlyOnceWith({
    environmentId: worker.environmentId,
    input: { threadId: worker.threadId },
  });
  expect(linkedPendingRequests).toHaveBeenCalledOnce();
});

it("reports a failed relay without a parent request summary and clears it on a new snapshot", () => {
  const { registry, cards, snapshot } = remoteSolo();
  registry.set(
    snapshot,
    AsyncResult.success({ model: "gpt-5.4", runtimeRequests: [], turnItems: [] }),
  );
  expect(registry.get(cards)).toEqual([]);

  registry.set(snapshot, AsyncResult.failure(Cause.fail("relay closed")));
  expect(registry.get(cards)).toEqual([
    expect.objectContaining({ thread: worker, state: "stream-unavailable", request: null }),
  ]);

  registry.set(
    snapshot,
    AsyncResult.success({ model: "gpt-5.4", runtimeRequests: [], turnItems: [] }),
  );
  expect(registry.get(cards)).toEqual([]);
});

it("reuses the cards atom without keeping its request streams alive after unmount", async () => {
  type Snapshot = typeof OrchestrationV2RpcSchemas.subscribePendingRequests.output.Type;
  const stopStream = vi.fn();
  const snapshot = Atom.make((get): AsyncResult.AsyncResult<Snapshot, string> => {
    get.addFinalizer(stopStream);
    return AsyncResult.initial();
  }).pipe(Atom.setIdleTTL(0));
  const phase = Atom.make<EnvironmentConnectionPhase | undefined>(undefined);
  const connected = Atom.make<EnvironmentConnectionPhase>("connected");
  const children = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);
  const assignments = Atom.make<CaptainAssignmentIndex | null>(null);
  const pendingRequests = vi.fn(() => snapshot);
  const linkedPendingRequests = vi.fn(() => snapshot);
  const input = {
    parent,
    captainId,
    children,
    assignments,
    connectionPhase: (id: EnvironmentId) => (id === environmentId ? connected : phase),
    pendingRequests,
    linkedPendingRequests,
  };

  const cards = getSoloRequestCardsAtom(input);
  expect(getSoloRequestCardsAtom({ ...input })).toBe(cards);
  expect(getSoloRequestCardsAtom({ ...input, captainId: CaptainId.make("other") })).not.toBe(cards);
  expect(getSoloRequestCardsAtom({ ...input, viaEnvironmentId: worker.environmentId })).not.toBe(
    cards,
  );
  expect(
    getSoloRequestCardsAtom({
      ...input,
      parent: { ...parent, threadId: ThreadId.make("captain:release:1") },
    }),
  ).not.toBe(cards);

  const registry = AtomRegistry.make();
  const unmount = registry.mount(cards);
  expect(registry.get(cards)).toEqual([]);
  expect(linkedPendingRequests).not.toHaveBeenCalled();

  registry.set(assignments, {
    byEnvironment: new Map([
      [environmentId, new Map([[captainId, [{ ...assignment, cardKey: assignment.id }]]])],
    ]),
    needsYou: new Map(),
    partial: new Map(),
  });
  expect(registry.get(cards)).toEqual([]);
  expect(linkedPendingRequests).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: worker,
  });

  registry.set(phase, "connected");
  expect(registry.get(cards)).toEqual([]);
  expect(pendingRequests).toHaveBeenCalledExactlyOnceWith({
    environmentId: worker.environmentId,
    input: { threadId: worker.threadId },
  });
  expect(linkedPendingRequests).toHaveBeenCalledOnce();

  unmount();
  try {
    await new Promise<void>((resolve) => {
      registry.schedulerAsync.makeDispatcher().scheduleTask(() => resolve(), 0);
    });
    expect(stopStream).toHaveBeenCalledOnce();
    expect(getSoloRequestCardsAtom({ ...input })).toBe(cards);
  } finally {
    registry.dispose();
  }
});
