import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  CaptainId,
  type Captain,
  type ModelSelection,
  type RuntimeMode,
} from "@t3tools/contracts";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  v2MessageRow,
  v2Now,
  v2Projection,
} from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import { scopedThreadKey } from "../../lib/scopedEntities";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  structure: null as EnvironmentThreadStructure | null,
  shell: null as { modelSelection: ModelSelection; runtimeMode: RuntimeMode } | null,
  queues: {} as Record<string, ReadonlyArray<QueuedThreadMessage>>,
  dispatchingIds: {} as Record<string, true>,
  canOperate: true,
  enqueue: vi.fn(),
  alert: vi.fn(),
  fontScale: 1,
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => state.dispatchingIds,
}));
vi.mock("../../state/use-thread-detail", () => ({
  useQuietThreadStructure: () => state.structure,
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: () => state.shell,
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => state.canOperate,
}));
vi.mock("../../state/thread-outbox", () => ({
  enqueueThreadOutboxMessage: (...args: ReadonlyArray<unknown>) => state.enqueue(...args),
}));
vi.mock("../../state/use-thread-outbox", () => ({
  dispatchingQueuedMessageIdsAtom: { label: "dispatching-queued-message-ids" },
  useThreadOutboxMessages: () => state.queues,
}));
vi.mock("../../lib/commandMetadata", () => ({
  makeQueuedMessageMetadata: () => ({
    commandId: "command-1",
    messageId: "message-1",
    createdAt: "2026-12-08T00:00:00.000Z",
  }),
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: (...args: ReadonlyArray<unknown>) => state.alert(...args),
}));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}), useDuetDetailsSky: () => ({}) }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    accessibilityLabel,
    className,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    className?: string;
  }) => (
    <span data-a11y={accessibilityLabel} className={className}>
      {children}
    </span>
  ),
}));
vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: state.fontScale }),
  View: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityHint?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button
      type="button"
      disabled={props.disabled}
      aria-label={props.accessibilityLabel}
      data-hint={props.accessibilityHint}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));

import { DuetContextRow } from "./DuetContextRow";

const environmentId = EnvironmentId.make("duet-env");
const primaryThreadId = ThreadId.make("captain:duet:1");
const captain: Captain = {
  id: CaptainId.make("duet-1"),
  name: "Duet 1",
  role: "",
  instructions: "",
  avatar: { preset: "circle", color: "blue" },
  scopedProjectIds: [],
  reportPolicy: "react",
  coordinatorOnly: false,
  kind: "duet",
  primaryThreadId,
  earlierThreadIds: [],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  archivedAt: null,
};
const threadKey = scopedThreadKey(environmentId, primaryThreadId);
const shell = {
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
} satisfies { modelSelection: ModelSelection; runtimeMode: RuntimeMode };

/** The provider's live usage: 30,000 of 200,000 tokens, 15% used. */
function usageStructure(
  visibleTurnItems: EnvironmentThreadStructure["projection"]["visibleTurnItems"] = [
    v2MessageRow("Fix the failing test", 0),
  ],
): EnvironmentThreadStructure {
  return {
    environmentId,
    projection: {
      ...v2Projection,
      providerTurns: [
        {
          id: ProviderTurnId.make("turn-1"),
          providerThreadId: ProviderThreadId.make("provider-thread-1"),
          nodeId: NodeId.make("node-1"),
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal: 1,
          status: "running",
          startedAt: v2Now,
          completedAt: null,
          tokenUsage: {
            usedTokens: 30_000,
            maxTokens: 200_000,
            updatedAt: "2026-06-20T00:00:00.000Z",
          },
        },
      ],
      visibleTurnItems,
    },
  };
}

function queuedCompact(): QueuedThreadMessage {
  return {
    environmentId,
    threadId: primaryThreadId,
    messageId: MessageId.make("queued-compact"),
    commandId: CommandId.make("queued-compact-command"),
    text: "/compact",
    attachments: [],
    createdAt: "2026-06-20T00:00:00.000Z",
  };
}

async function renderRow(options: { readonly hostAvailable?: boolean } = {}) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(() =>
    root.render(
      <DuetContextRow
        environmentId={environmentId}
        captain={captain}
        hostAvailable={options.hostAvailable ?? true}
      />,
    ),
  );
  return { container, root };
}

beforeEach(() => {
  state.structure = null;
  state.shell = null;
  state.queues = {};
  state.dispatchingIds = {};
  state.canOperate = true;
  state.enqueue.mockReset();
  state.enqueue.mockImplementation(async () => undefined);
  state.alert.mockReset();
  state.fontScale = 1;
});

it("shows the conversation's context percent beside an enabled Compact", async () => {
  state.structure = usageStructure();
  state.shell = shell;
  const { container, root } = await renderRow();
  try {
    expect(container.textContent).toContain("Context");
    expect(container.textContent).toContain("15%");
    expect(container.querySelector("[data-a11y]")?.getAttribute("data-a11y")).toContain(
      "tokens, 15% used",
    );
    const compact = container.querySelector("button")!;
    expect(compact.disabled).toBe(false);
    expect(compact.ariaLabel).toBe("Compact context");
  } finally {
    await act(() => root.unmount());
  }
});

it("queues the thread's own /compact when Compact is tapped", async () => {
  state.structure = usageStructure();
  state.shell = shell;
  const { container, root } = await renderRow();
  try {
    await act(async () => {
      container.querySelector("button")!.click();
    });
    expect(state.enqueue).toHaveBeenCalledTimes(1);
    expect(state.enqueue.mock.calls[0]![0]).toEqual({
      environmentId,
      threadId: primaryThreadId,
      messageId: MessageId.make("message-1"),
      commandId: CommandId.make("command-1"),
      text: "/compact",
      restoreToDraft: false,
      attachments: [],
      modelSelection: shell.modelSelection,
      runtimeMode: "full-access",
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      createdAt: "2026-12-08T00:00:00.000Z",
    });
    expect(state.alert).not.toHaveBeenCalled();
  } finally {
    await act(() => root.unmount());
  }
});

it("says Compacting… while a queued /compact is delivering now", async () => {
  state.structure = usageStructure();
  state.shell = shell;
  state.queues = { [threadKey]: [queuedCompact()] };
  state.dispatchingIds = { "queued-compact": true };
  const { container, root } = await renderRow();
  try {
    const compact = container.querySelector("button")!;
    expect(compact.textContent).toBe("Compacting…");
    expect(compact.disabled).toBe(true);
  } finally {
    await act(() => root.unmount());
  }
});

it("holds Compact while a /compact waits in the queue behind the delivering message", async () => {
  state.structure = usageStructure();
  state.shell = shell;
  state.queues = { [threadKey]: [queuedCompact()] };
  const { container, root } = await renderRow();
  try {
    const compact = container.querySelector("button")!;
    // It has not started delivering, so the label stays truthful while the tap is held.
    expect(compact.textContent).toBe("Compact");
    expect(compact.disabled).toBe(true);
    await act(async () => {
      compact.click();
    });
    expect(state.enqueue).not.toHaveBeenCalled();
  } finally {
    await act(() => root.unmount());
  }
});

it("enqueues one /compact across repeated taps", async () => {
  state.structure = usageStructure();
  state.shell = shell;
  // The outbox publishes the message as soon as it is enqueued, as the real manager does.
  state.enqueue.mockImplementation(async (message: QueuedThreadMessage) => {
    state.queues = { [threadKey]: [message] };
  });
  const { container, root } = await renderRow();
  try {
    const row = () => (
      <DuetContextRow environmentId={environmentId} captain={captain} hostAvailable={true} />
    );
    await act(async () => {
      container.querySelector("button")!.click();
    });
    expect(state.enqueue).toHaveBeenCalledTimes(1);
    // The next tap lands on the re-rendered row, which now sees the queued /compact.
    await act(() => root.render(row()));
    const compact = container.querySelector("button")!;
    expect(compact.disabled).toBe(true);
    await act(async () => {
      compact.click();
    });
    expect(state.enqueue).toHaveBeenCalledTimes(1);
  } finally {
    await act(() => root.unmount());
  }
});

it("holds Compact while the conversation holds nothing to summarize", async () => {
  state.structure = usageStructure([]);
  state.shell = shell;
  const { container, root } = await renderRow();
  try {
    const compact = container.querySelector("button")!;
    expect(compact.disabled).toBe(true);
    expect(compact.textContent).toBe("Compact");
    expect(compact.getAttribute("data-hint")).toBe("Nothing to compact yet");
  } finally {
    await act(() => root.unmount());
  }
});

it("holds Compact while the host is unavailable or the scope is missing", async () => {
  state.structure = usageStructure();
  state.shell = shell;
  const offline = await renderRow({ hostAvailable: false });
  try {
    expect(offline.container.querySelector("button")!.disabled).toBe(true);
  } finally {
    await act(() => offline.root.unmount());
  }
  state.canOperate = false;
  const denied = await renderRow();
  try {
    expect(denied.container.querySelector("button")!.disabled).toBe(true);
  } finally {
    await act(() => denied.root.unmount());
  }
});

it("says N/A and why while the provider reports no usage", async () => {
  state.structure = { environmentId, projection: v2Projection };
  state.shell = shell;
  const { container, root } = await renderRow();
  try {
    expect(container.textContent).toContain("N/A");
    expect(container.querySelector("[data-a11y]")?.getAttribute("data-a11y")).toBe(
      "The provider has not reported context usage.",
    );
  } finally {
    await act(() => root.unmount());
  }
});

it("moves Compact under the usage at accessibility text sizes", async () => {
  state.structure = { environmentId, projection: v2Projection };
  state.shell = shell;
  const normal = await renderRow();
  try {
    const row = normal.container.querySelector("button")!.parentElement!;
    expect(row.classList.contains("flex-row")).toBe(true);
    expect(normal.container.querySelector("[data-a11y]")!.classList.contains("shrink-0")).toBe(
      true,
    );
  } finally {
    await act(() => normal.root.unmount());
  }

  state.fontScale = 3.1;
  const large = await renderRow();
  try {
    const compact = large.container.querySelector("button")!;
    const row = compact.parentElement!;
    expect(row.classList.contains("flex-row")).toBe(false);
    const usage = row.firstElementChild!;
    expect(usage).not.toBe(compact);
    expect(usage.textContent).toBe("ContextN/A");
    expect(usage.querySelector("[data-a11y]")!.classList.contains("shrink-0")).toBe(true);
    expect(compact.textContent).toBe("Compact");
  } finally {
    await act(() => large.root.unmount());
  }
});

it("reports a failed compact instead of failing silently", async () => {
  state.structure = usageStructure();
  state.shell = shell;
  state.enqueue.mockRejectedValueOnce(new Error("storage is full"));
  const { container, root } = await renderRow();
  try {
    await act(async () => {
      container.querySelector("button")!.click();
    });
    expect(state.alert).toHaveBeenCalledWith("Failed to compact context.", "storage is full");
  } finally {
    await act(() => root.unmount());
  }
});
