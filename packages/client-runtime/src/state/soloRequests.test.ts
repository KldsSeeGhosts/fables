import {
  CaptainId,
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
import type { CaptainAssignmentIndex } from "./captains.ts";
import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  createSoloRequestCardsAtom,
  getSoloRequestCardsAtom,
  selectSoloRequestTargets,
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
