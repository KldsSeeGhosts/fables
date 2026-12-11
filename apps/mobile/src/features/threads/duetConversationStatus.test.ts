import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  createEnvironmentThreadDetailAtoms,
  EMPTY_ENVIRONMENT_THREAD_STATE,
} from "@t3tools/client-runtime/state/threads";
import {
  EnvironmentId,
  MessageId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { m } from "../../i18n/messages";
import {
  buildThreadFeed,
  deriveThreadFeedPresentation,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { makeRawThreadShell } from "../../test-fixtures";
import {
  createDuetConversationActivityAtom,
  resolveDuetConversationStatus,
} from "./duetConversationStatus";

const home = EnvironmentId.make("home");
const current = { environmentId: home, threadId: ThreadId.make("captain:duet:1") };
const earlier = { ...current, threadId: ThreadId.make("captain:duet:0") };
const remote = { ...current, environmentId: EnvironmentId.make("remote") };
const now = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
const later = DateTime.makeUnsafe("2026-12-01T00:01:00.000Z");
const runId = RunId.make("run");

function setup() {
  const scopeKey = (ref: ScopedThreadRef) => JSON.stringify([ref.environmentId, ref.threadId]);
  const shells = Atom.family((_key: string) => Atom.make<EnvironmentThreadShell | null>(null));
  const states = Atom.family((_key: string) =>
    Atom.make(AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE)),
  );
  const details = createEnvironmentThreadDetailAtoms((environmentId, threadId) =>
    states(scopeKey({ environmentId, threadId })),
  );
  const statusAtom = createDuetConversationActivityAtom({
    ...details,
    quietThreadShellAtom: (ref) => shells(scopeKey(ref)),
  });
  const registry = AtomRegistry.make();
  for (const ref of [current, earlier, remote]) registry.mount(statusAtom(ref));
  const read = (
    ref: ScopedThreadRef,
    overrides: Partial<Omit<Parameters<typeof resolveDuetConversationStatus>[0], "thread">> = {},
  ) => {
    const { kind, activity } = resolveDuetConversationStatus({
      thread: registry.get(statusAtom(ref)),
      connected: true,
      captainArchived: false,
      workingSolos: 0,
      solosNeedingInput: 0,
      ...overrides,
    });
    return { kind, label: activity === null ? null : m(activity.message) };
  };
  return {
    read,
    subscribe: (ref: ScopedThreadRef, listener: () => void) =>
      registry.subscribe(statusAtom(ref), listener),
    shell: (ref: ScopedThreadRef, overrides: Partial<OrchestrationV2ThreadShell>) =>
      registry.set(
        shells(scopeKey(ref)),
        presentThreadShell(
          ref.environmentId,
          makeRawThreadShell({
            id: ref.threadId,
            latestRunId: runId,
            activeRunId: runId,
            ...overrides,
          }),
        ),
      ),
    project: (ref: ScopedThreadRef, items: ReadonlyArray<OrchestrationV2TurnItem>) => {
      const thread = { ...makeRawThreadShell({ id: ref.threadId }), lastVisitedAt: null };
      const projection: OrchestrationV2ThreadProjection = {
        thread,
        runs: [],
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
        messages: [],
        plans: [],
        turnItems: items,
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [],
        contextTransfers: [],
        visibleTurnItems: items.map((item, position) => ({
          position,
          item,
          visibility: "local",
          sourceThreadId: ref.threadId,
          sourceItemId: item.id,
        })),
        updatedAt: now,
      };
      registry.set(
        states(scopeKey(ref)),
        AsyncResult.success({
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          data: Option.some(projection),
        }),
      );
      return projection.visibleTurnItems;
    },
    [Symbol.dispose]: () => registry.dispose(),
  };
}

function activeItem(threadId: ThreadId, name: string) {
  return {
    id: TurnItemId.make(name),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "running",
    title: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  } as const;
}

it("reads activity from the opened conversation before timeline visibility filters", () => {
  using status = setup();
  status.shell(current, { status: "starting" });
  status.shell(earlier, { status: "running" });
  status.shell(remote, { status: "queued" });
  const search = status.project(earlier, [
    { ...activeItem(earlier.threadId, "search"), type: "file_search" },
  ]);
  const feed = buildThreadFeed(search);
  expect(feed.some((row) => row.type === "activity-group")).toBe(true);
  const zen = deriveThreadFeedPresentation(
    feed,
    null,
    new Set([runId]),
    new Set(),
    null,
    false,
    undefined,
    {
      toolCallVisibility: "zen",
      revealedMessageId: null,
    },
  );
  expect(zen.some((row) => row.type === "activity-group")).toBe(false);
  expect(status.read(earlier).label).toBe("Searching the codebase");
  expect(status.read(remote).label).toBe("Queued");
  expect(status.read(current).label).toBe("Starting");
  status.shell(current, { status: "running" });
  expect(status.read(current).label).toBe("Thinking");
  status.project(current, [
    {
      ...activeItem(current.threadId, "read"),
      type: "dynamic_tool",
      toolName: "Read",
      input: { filePath: "a.ts", locations: [{ filePath: "b.ts" }] },
    },
  ]);
  expect(status.read(current).label).toBe("Reading a.ts");
  status.project(current, [
    { ...activeItem(current.threadId, "exec"), type: "command_execution", input: "vp test" },
  ]);
  expect(status.read(current).label).toBe("Running vp test");
  expect(status.read(current, { workingSolos: 2 }).label).toBe("Running vp test");
  expect(status.read(earlier).label).toBe("Searching the codebase");
});

it("puts offline and archive before attention, then resets to the current activity or resting state", () => {
  using status = setup();
  status.shell(current, {
    status: "running",
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("approve"),
      kind: "command",
      createdAt: now,
    },
  });
  status.project(current, [
    { ...activeItem(current.threadId, "write"), type: "file_change", fileName: "src/math.ts" },
  ]);
  expect(
    status.read(current, { workingSolos: 3, captainArchived: true, connected: false }).kind,
  ).toBe("offline");
  expect(status.read(current, { captainArchived: true }).kind).toBe("archived");
  expect(status.read(current, { workingSolos: 3 })).toEqual({
    kind: "approval",
    label: "Needs your approval to continue",
  });
  status.shell(current, { status: "running" });
  expect(status.read(current, { solosNeedingInput: 1 }).kind).toBe("input");
  expect(status.read(current)).toEqual({ kind: "working", label: "Editing math.ts" });
  status.shell(current, { status: "running", archivedAt: now });
  expect(status.read(current).kind).toBe("archived");
  status.shell(current, { status: "failed", latestRunCompletedAt: now, lastVisitedAt: null });
  expect(status.read(current).kind).toBe("failed");
  status.shell(current, { status: "idle", latestRunCompletedAt: later, lastVisitedAt: now });
  expect(status.read(current).kind).toBe("done");
  status.shell(current, { status: "idle", lastVisitedAt: later });
  expect(status.read(current)).toEqual({ kind: "quiet", label: null });
});

it("does not notify the header on streamed tokens or output that leaves the activity unchanged", () => {
  using status = setup();
  status.shell(current, { status: "running" });
  const assistant = {
    ...activeItem(current.threadId, "reply"),
    type: "assistant_message",
    messageId: MessageId.make("reply"),
    text: "Hel",
    streaming: true,
  } as const;
  status.project(current, [assistant]);
  expect(status.read(current).label).toBe("Writing a response");
  const listener = vi.fn();
  const unsubscribe = status.subscribe(current, listener);
  status.project(current, [{ ...assistant, text: "Hello", updatedAt: later }]);
  status.shell(current, { status: "running", itemCount: 4, updatedAt: later });
  status.project(remote, [
    { ...activeItem(remote.threadId, "command"), type: "command_execution", input: "vp test" },
  ]);
  expect(listener).not.toHaveBeenCalled();
  const command = {
    ...activeItem(current.threadId, "command"),
    type: "command_execution",
    input: "vp test",
  } as const;
  status.project(current, [assistant, command]);
  expect(listener).toHaveBeenCalledTimes(1);
  status.project(current, [assistant, { ...command, output: "one line", updatedAt: later }]);
  expect(listener).toHaveBeenCalledTimes(1);
  unsubscribe();
});

it("puts attention and a blocking Solo wait above the tool and reasoning heading", () => {
  using status = setup();
  const reasoning = {
    ...activeItem(current.threadId, "reasoning"),
    type: "reasoning",
    text: "**Tracing History navigation**\n\nChecking the routes.",
    streaming: true,
  } as const;
  const command = {
    ...activeItem(current.threadId, "command"),
    type: "command_execution",
    input: "vp test",
  } as const;
  const delegate = {
    ...activeItem(current.threadId, "delegate"),
    type: "dynamic_tool",
    toolName: "mcp__t3_code__delegate_task",
    input: { title: "Review History", mode: "wait" },
  } as const;

  status.shell(current, { status: "running", blockedOnThreadWait: true });
  status.project(current, [reasoning, command, delegate]);
  expect(status.read(current).label).toBe('Waiting on "Review History"');
  status.shell(current, {
    status: "running",
    blockedOnThreadWait: true,
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("question"),
      kind: "user_input",
      createdAt: now,
    },
  });
  expect(status.read(current).label).toBe("Has a question for you");
  status.shell(current, { status: "running" });
  status.project(current, [reasoning, command]);
  expect(status.read(current, { workingSolos: 2 }).label).toBe("Running vp test");
  status.project(current, [reasoning]);
  expect(status.read(current, { workingSolos: 2 }).label).toBe("Tracing History navigation");
  const listener = vi.fn();
  status.subscribe(current, listener);
  status.project(current, [{ ...reasoning, text: reasoning.text + " More details." }]);
  expect(listener).not.toHaveBeenCalled();
});
