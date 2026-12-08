import "~/index.css";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CaptainId,
  EnvironmentId,
  NodeId,
  PlanId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type Captain,
  type CaptainPeerMessage,
  type CaptainSnapshot,
  type ModelSelection,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2PlanArtifact,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  captains: null as unknown,
  connection: "connected" as "connected" | "offline",
  peerMessaging: false,
  readOnly: false,
  transcript: [] as Array<{ item: { id: string; type: string; text: string; streaming: boolean } }>,
  /** The Duet's saved model, read from its primary thread. */
  primaryModel: null as ModelSelection | null,
  providers: null as ReadonlyArray<ServerProvider> | null,
}));

vi.mock(import("./useCaptain"), async (importOriginal) => ({
  ...(await importOriginal()),
  useCaptains: (() => ({
    data: state.captains,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: state.captains !== null,
    refresh: () => {},
  })) as never,
  useCaptain: ((threadRef: ScopedThreadRef | null) => {
    const snapshot = state.captains as { captains: Captain[] } | null;
    return threadRef === null || snapshot === null
      ? undefined
      : snapshot.captains.find(
          (captain) =>
            captain.primaryThreadId === threadRef.threadId ||
            captain.earlierThreadIds.includes(threadRef.threadId),
        );
  }) as never,
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: (() => ({
    connection: { phase: state.connection },
    ...(state.peerMessaging
      ? { serverConfig: { environment: { capabilities: { captainPeerMessaging: true } } } }
      : {}),
  })) as never,
  useEnvironmentProviders: (() =>
    new Map(state.providers === null ? [] : [[environmentId, state.providers]])) as never,
}));
vi.mock(import("../../state/entities"), async (importOriginal) => {
  const actual = await importOriginal();
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...actual,
    useTimelineVisibleTurnItems: (ref) => (ref === null ? [] : state.transcript) as never,
    useQuietThreadProjection: (ref) => {
      const detail = actual.useQuietThreadProjection(ref);
      const plan = useAtomValue(duetPlan);
      if (ref?.threadId !== duet.primaryThreadId || plan === null) return detail;
      const projection = makeThreadProjectionFixture();
      return {
        environmentId,
        projection: {
          ...projection,
          thread: {
            ...projection.thread,
            id: ref.threadId,
            providerInstanceId: ProviderInstanceId.make("claude"),
          },
          plans: [plan],
        },
      };
    },
    useQuietThreadShell: ((ref) => {
      const shell = actual.useQuietThreadShell(ref);
      const background = useAtomValue(duetBackground);
      if (ref?.threadId !== duet.primaryThreadId) return shell;
      if (state.primaryModel === null && background.length === 0) return shell;
      const base = shell ?? makeThreadFixture({ environmentId, id: ref.threadId });
      return {
        ...base,
        title: duet.name,
        modelSelection: state.primaryModel ?? base.modelSelection,
        pendingBackgroundTasks: background,
      };
    }) as typeof actual.useQuietThreadShell,
  };
});
vi.mock(import("../../state/session"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useEnvironmentScope: ((id, scope) =>
      id === environmentId &&
      (scope === AuthOrchestrationReadScope ||
        (scope === AuthOrchestrationOperateScope &&
          !state.readOnly))) as typeof actual.useEnvironmentScope,
  };
});
vi.mock(import("../../state/query"), async (importOriginal) => {
  const actual = await importOriginal();
  const { serverEnvironment } = await import("../../state/server");
  return {
    ...actual,
    useEnvironmentQuery: ((...args: Parameters<typeof actual.useEnvironmentQuery>) => {
      const result = actual.useEnvironmentQuery(...args);
      if (args[0] === null) return result;
      if (args[0] === serverEnvironment.scheduledTasksLive({ environmentId, input: {} })) {
        return { ...result, data: { tasks: [] }, error: null, isSuccess: true };
      }
      if (
        args[0] ===
        serverEnvironment.captainContinuityLive({ environmentId, input: { captainId: duet.id } })
      ) {
        return {
          ...result,
          isSuccess: true,
          data: {
            summary: { captainId: duet.id, documents: [], memoryCount: 2, essentialMemoryCount: 0 },
          },
        };
      }
      return result;
    }) as never,
  };
});
// Product data is mocked at the environment boundary. The Profile renders its real rows.
vi.mock(import("./CaptainBriefPanel"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useCaptainProfile: (input) => {
      const profile = actual.useCaptainProfile(input);
      return { ...profile, canUpdate: !state.readOnly };
    },
  };
});
vi.mock(import("../chat/ThreadDetailsMachineLoad"), async (importOriginal) => ({
  ...(await importOriginal()),
  useMachineLoad: () => ({
    connected: state.connection === "connected",
    pressure: undefined,
    snapshot: null,
  }),
}));
vi.mock(import("./CaptainTasksDrawer"), async () => {
  const { createElement } = await import("react");
  return {
    CaptainTasksDrawer: (({ onBack }: { onBack?: () => void }) =>
      createElement(
        "section",
        { "aria-label": "Tasks drawer" },
        createElement("button", { type: "button", onClick: onBack }, "Back to profile"),
      )) as never,
  };
});

import { act, render } from "../../../test/render";
import { AsyncResult, Atom } from "effect/reactivity";
import { serverEnvironment } from "../../state/server";
import { persistClientSettingsPatch } from "../../hooks/useSettings";
import { makeThreadFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { appAtomRegistry, AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { publishThreadChatBridge } from "../../layout/threadSurfaceBridge";
import { selectThreadPanelOpen, useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { ThreadDetailsCard } from "../chat/ThreadDetailsCard";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { HiddenThreadContext } from "../chat/backgroundThread";
import { useThreadDetailsSlot } from "../../layout/threadDetailsSlot";
import { createPortal } from "react-dom";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { captainDrawerTabAtom, duetSidebarViewAtom } from "./captainBriefTab";
import { DuetSidebar } from "./DuetSidebar";

const environmentId = EnvironmentId.make("environment");
const duetPlan = Atom.make<OrchestrationV2PlanArtifact | null>(null);
const duetBackground = Atom.make<ReadonlyArray<OrchestrationV2PendingBackgroundTask>>([]);
const duet = {
  id: CaptainId.make("maria"),
  primaryThreadId: ThreadId.make("captain:maria:2"),
  earlierThreadIds: [ThreadId.make("captain:maria:1")],
  name: "Maria",
  role: "Coordinator",
  instructions: "",
  avatar: { preset: "compass", color: "violet" },
  scopedProjectIds: [],
  reportPolicy: "context",
  coordinatorOnly: false,
  kind: "duet",
  createdAt: "2026-11-24T00:00:00.000Z",
  updatedAt: "2026-11-24T00:00:00.000Z",
  archivedAt: null,
} satisfies Captain;
const chorus = {
  ...duet,
  id: CaptainId.make("fleet"),
  primaryThreadId: ThreadId.make("captain:fleet:0"),
  earlierThreadIds: [],
  name: "Fleet",
  kind: "chorus",
} satisfies Captain;

function snapshot(...captains: Captain[]) {
  return { captains, documents: [], memories: [] } as unknown as CaptainSnapshot;
}

function setup(threadId: ThreadId, captains: Captain[] = [duet, chorus]) {
  const threadRef: ScopedThreadRef = { environmentId, threadId };
  state.captains = snapshot(...captains);
  appAtomRegistry.set(duetSidebarViewAtom(threadRef), "now");
  return {
    threadRef,
    [Symbol.dispose]: () => {
      state.captains = null;
      state.connection = "connected";
      state.peerMessaging = false;
      state.readOnly = false;
      state.transcript = [];
      state.primaryModel = null;
      state.providers = null;
      appAtomRegistry.set(duetPlan, null);
      appAtomRegistry.set(duetBackground, []);
    },
  };
}

it("shows a tracked provider task in Tasks without a hosted chat card", async () => {
  using fixture = setup(duet.primaryThreadId);
  const plan = {
    id: PlanId.make("claude-plan"),
    threadId: fixture.threadRef.threadId,
    runId: RunId.make("run"),
    nodeId: NodeId.make("node"),
    kind: "todo_list",
    status: "active",
    steps: [{ id: "task-178", text: "Run the evaluation", status: "running" }],
  } satisfies OrchestrationV2PlanArtifact;
  appAtomRegistry.set(duetPlan, plan);
  const sidebar = () => (
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>
  );
  const persist = async () => {};
  try {
    await persistClientSettingsPatch({ threadDetailsItems: {} }, persist);
    await using screen = await render(sidebar());
    const tasks = screen.getByRole("region", { name: "Tasks", exact: true });
    await expect.element(tasks.getByText("Run the evaluation", { exact: true })).toBeVisible();
    await expect.element(tasks.getByText("Running:", { exact: true })).toBeInTheDocument();
    await expect.element(tasks.getByText("task-178")).toBeVisible();

    await act(() =>
      appAtomRegistry.set(duetPlan, {
        ...plan,
        steps: [{ ...plan.steps[0]!, status: "completed" }],
      }),
    );
    await expect.element(tasks.getByText("All done")).toBeVisible();
    await tasks.getByRole("button", { name: "Expand tasks, 1 of 1 completed" }).click();
    await expect.element(tasks.getByText("Run the evaluation", { exact: true })).toBeVisible();
    await expect.element(tasks.getByText("Completed:", { exact: true })).toBeInTheDocument();
    await expect.element(tasks.getByText("task-178")).toBeVisible();

    await persistClientSettingsPatch({ threadDetailsItems: { tasks: false } }, persist);
    await expect.element(tasks).not.toBeInTheDocument();
    await persistClientSettingsPatch({ threadDetailsItems: {} }, persist);
    await expect.element(tasks).toBeVisible();

    await act(() => appAtomRegistry.set(duetPlan, { ...plan, steps: [] }));
    await expect.element(tasks).not.toBeInTheDocument();
  } finally {
    await persistClientSettingsPatch({ threadDetailsItems: {} }, persist);
  }
});

it("shows a pending shell job in Tasks until its roster entry clears", async () => {
  using fixture = setup(duet.primaryThreadId);
  appAtomRegistry.set(duetBackground, [
    { taskId: "bg-evaluation-178", kind: "command", description: "pwsh ./evaluate.ps1" },
  ]);
  const sidebar = () => (
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>
  );
  await using screen = await render(sidebar());
  const work = screen.getByRole("region", { name: "Background work" });
  await expect.element(work.getByText("pwsh ./evaluate.ps1")).toBeVisible();
  await expect.element(work.getByText("bg-evaluation-178")).toBeVisible();
  await expect.element(work.getByText("Running")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "All tasks 0" })).toBeVisible();

  await act(() => appAtomRegistry.set(duetBackground, []));
  await expect.element(work).not.toBeInTheDocument();
});

it("changes tabs with the keyboard, mounts only the active cards, and opens a document", async () => {
  using fixture = setup(duet.primaryThreadId);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const profile = page.getByRole("region", { name: "Duet profile" });
  await expect.element(profile.getByRole("heading", { name: "Maria" })).toBeVisible();
  await expect.element(profile.getByText("Coordinator")).toBeVisible();
  await expect.element(profile.getByRole("region", { name: "Solos" })).toBeVisible();
  await expect
    .element(profile.getByText("Nothing scheduled. Ask Maria", { exact: false }))
    .toBeVisible();
  await expect.element(profile.getByRole("region", { name: "Documents" })).not.toBeInTheDocument();
  expect(profile.getByRole("tab").elements()).toHaveLength(3);

  const now = profile.getByRole("tab", { name: "Tasks" });
  await now.click();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(profile.getByRole("region", { name: "Machine" })).toBeVisible();
  await userEvent.keyboard("{ArrowRight}");
  const library = profile.getByRole("tab", { name: "Library" });
  await expect.element(library).toHaveAttribute("aria-selected", "true");
  await expect.element(library).toHaveFocus();
  await expect.element(profile.getByText("2 memories")).toBeVisible();
  await expect.element(profile.getByText("Files Maria shares appear here.")).toBeVisible();
  await expect.element(profile.getByRole("region", { name: "Projects" })).toBeVisible();
  await expect.element(profile.getByRole("region", { name: "Notifications" })).toBeVisible();
  await expect.element(profile.getByRole("region", { name: "Solos" })).not.toBeInTheDocument();

  await userEvent.keyboard("{Home}");
  await expect.element(now).toHaveAttribute("aria-selected", "true");
  await library.click();
  await profile.getByRole("button", { name: /^Notes/ }).click();
  await expect.element(page.getByRole("dialog", { name: "Edit Duet" })).toBeVisible();
});

it("hosts the chat's details card in Workspace and falls back without it", async () => {
  using fixture = setup(duet.primaryThreadId);
  const handle = PopoverCreateHandle();
  const anchor = { current: null };
  await using screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("tab", { name: "Workspace" }).click();
  const workspace = page.getByRole("tabpanel", { name: "Workspace" });
  await expect.element(workspace.getByRole("region", { name: "Machine" })).toBeVisible();

  await screen.rerender(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
      <ThreadDetailsCard threadRef={fixture.threadRef} anchor={anchor} handle={handle}>
        {(_density, hosted) => <p>{hosted ? "Hosted branch picker" : "Popover branch picker"}</p>}
      </ThreadDetailsCard>
    </AppAtomRegistryProvider>,
  );
  await expect.element(workspace.getByText("Hosted branch picker")).toBeVisible();
  await expect.element(workspace.getByRole("region", { name: "Machine" })).not.toBeInTheDocument();
  expect(
    selectThreadPanelOpen(
      useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
      fixture.threadRef,
      "popover",
    ),
  ).toBe(false);

  await page.getByRole("tab", { name: "Library" }).click();
  await expect.element(page.getByText("Hosted branch picker")).not.toBeInTheDocument();
});

it("keeps the chat's context row above every tab", async () => {
  using fixture = setup(duet.primaryThreadId);
  // Stands in for the chat's details panel, which portals its context row into this slot.
  function ChatContextRow() {
    const slot = useThreadDetailsSlot(fixture.threadRef, true, "glance");
    return slot ? createPortal(<p>42% of the context window</p>, slot) : null;
  }
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
      <ChatContextRow />
    </AppAtomRegistryProvider>,
  );
  for (const tab of ["Tasks", "Workspace", "Library"] as const) {
    await page.getByRole("tab", { name: tab }).click();
    const row = document.querySelector<HTMLElement>("[data-duet-context]");
    expect(row, `${tab} keeps the sidebar's context row`).not.toBeNull();
    await expect.element(page.elementLocator(row!)).toBeVisible();
    await expect.element(page.elementLocator(row!)).toHaveTextContent("42% of the context window");
  }
});

it("leads Tasks with the Duet's own work, ahead of its Solos", async () => {
  using fixture = setup(duet.primaryThreadId);
  appAtomRegistry.set(duetPlan, {
    id: PlanId.make("claude-plan"),
    threadId: fixture.threadRef.threadId,
    runId: RunId.make("run"),
    nodeId: NodeId.make("node"),
    kind: "todo_list",
    status: "active",
    steps: [{ id: "task-178", text: "Run the evaluation", status: "running" }],
  } satisfies OrchestrationV2PlanArtifact);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const tasks = screen.getByRole("region", { name: "Tasks", exact: true }).element();
  const solos = screen.getByRole("region", { name: "Solos" }).element();
  expect(tasks.compareDocumentPosition(solos) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("fills the slot with one card, preferring a chat on screen, scoped to its environment", async () => {
  using fixture = setup(duet.primaryThreadId);
  const handle = PopoverCreateHandle();
  const anchor = { current: null };
  useRightPanelStore.getState().setThreadPanelOpen(fixture.threadRef, "inline", true);
  const card = (label: string, threadRef: ScopedThreadRef = fixture.threadRef) => (
    <ThreadDetailsCard threadRef={threadRef} anchor={anchor} handle={handle}>
      {(_density, hosted) => <p>{hosted ? `${label} hosted` : `${label} canvas`}</p>}
    </ThreadDetailsCard>
  );
  const sidebar = <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />;
  const otherEnvironment = {
    environmentId: EnvironmentId.make("other-environment"),
    threadId: fixture.threadRef.threadId,
  };
  await using screen = await render(
    <AppAtomRegistryProvider>
      {sidebar}
      <HiddenThreadContext value>{card("Hidden")}</HiddenThreadContext>
      {card("Visible")}
      {card("Elsewhere", otherEnvironment)}
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("tab", { name: "Workspace" }).click();
  const workspace = page.getByRole("tabpanel", { name: "Workspace" });
  await expect.element(workspace.getByText("Visible hosted")).toBeVisible();
  await expect.element(page.getByText("Hidden hosted")).not.toBeInTheDocument();
  await expect.element(page.getByText("Elsewhere hosted")).not.toBeInTheDocument();
  expect(document.querySelectorAll("[data-thread-details-panel='slot']")).toHaveLength(1);
  await expect.element(workspace.getByRole("region", { name: "Machine" })).not.toBeInTheDocument();
  expect(
    selectThreadPanelOpen(
      useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
      fixture.threadRef,
      "inline",
    ),
  ).toBe(false);

  // The on-screen chat closes; the kept-mounted one takes the slot over.
  await screen.rerender(
    <AppAtomRegistryProvider>
      {sidebar}
      <HiddenThreadContext value>{card("Hidden")}</HiddenThreadContext>
    </AppAtomRegistryProvider>,
  );
  await expect.element(workspace.getByText("Hidden hosted")).toBeVisible();

  // No chat left: the sidebar falls back to its read-only workspace.
  await screen.rerender(<AppAtomRegistryProvider>{sidebar}</AppAtomRegistryProvider>);
  await expect.element(workspace.getByRole("region", { name: "Machine" })).toBeVisible();
  expect(document.querySelectorAll("[data-thread-details-panel='slot']")).toHaveLength(0);
});

it("returns the card to the canvas when the sidebar closes", async () => {
  using fixture = setup(duet.primaryThreadId);
  const handle = PopoverCreateHandle();
  const anchor = { current: null };
  const card = (
    <ThreadDetailsCard threadRef={fixture.threadRef} anchor={anchor} handle={handle}>
      {(_density, hosted) => <p>{hosted ? "Hosted card" : "Canvas card"}</p>}
    </ThreadDetailsCard>
  );
  await using screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
      {card}
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("tab", { name: "Workspace" }).click();
  await expect.element(page.getByText("Hosted card")).toBeVisible();
  await screen.rerender(<AppAtomRegistryProvider>{card}</AppAtomRegistryProvider>);
  await expect.element(page.getByText("Hosted card")).not.toBeInTheDocument();
  // The canvas card stays closed until the user opens it again.
  await expect.element(page.getByText("Canvas card")).not.toBeInTheDocument();
  await screen.rerender(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
      {card}
    </AppAtomRegistryProvider>,
  );
  await expect.element(page.getByText("Hosted card")).toBeVisible();
});

it("opens a shared workspace image from the Library", async () => {
  using fixture = setup(duet.primaryThreadId);
  const key = scopedThreadKey(fixture.threadRef);
  const detach = publishThreadChatBridge(fixture.threadRef, {
    workspaceMutationId: null,
    sendReady: false,
    sendAnnotation: () => {},
    addTerminalContext: () => {},
    terminalLaunchContext: null,
  });
  using _panel = {
    [Symbol.dispose]: () => {
      detach();
      useRightPanelStore.getState().closeSurface(fixture.threadRef, "file:artifacts/chart.png");
    },
  };
  state.transcript = [
    {
      item: {
        id: "shared-artifact",
        type: "assistant_message",
        text: "![Chart](artifacts/chart.png)",
        streaming: false,
      },
    },
  ];
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("tab", { name: "Library" }).click();
  await page.getByRole("button", { name: "Open chart.png" }).click();
  expect(useRightPanelStore.getState().byThreadKey[key]?.activeSurfaceId).toBe(
    "file:artifacts/chart.png",
  );
});

it("closes the previous Duet's Library popover when the brief retargets", async () => {
  const scout = {
    ...duet,
    id: CaptainId.make("scout"),
    name: "Scout",
    primaryThreadId: ThreadId.make("captain:scout:2"),
    earlierThreadIds: [ThreadId.make("captain:scout:1")],
  };
  using fixture = setup(duet.primaryThreadId, [duet, scout]);
  const scoutRef = { environmentId, threadId: scout.primaryThreadId };
  const sidebar = (threadRef: ScopedThreadRef) => (
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>
  );
  appAtomRegistry.set(duetSidebarViewAtom(scoutRef), "library");
  await using screen = await render(sidebar(fixture.threadRef));
  await page.getByRole("tab", { name: "Library" }).click();
  await page.getByRole("button", { name: /^Earlier conversations/ }).click();
  await expect.element(page.getByRole("dialog", { name: "Earlier conversations" })).toBeVisible();

  await screen.rerender(sidebar(scoutRef));

  await expect.element(page.getByRole("heading", { name: "Scout" })).toBeVisible();
  await expect
    .element(page.getByRole("tab", { name: "Library" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(page.getByRole("dialog", { name: "Earlier conversations" }))
    .not.toBeInTheDocument();
});

it("navigates to Tasks inside the sidebar and back to the profile", async () => {
  using fixture = setup(duet.primaryThreadId);
  const tasksTab = captainDrawerTabAtom(fixture.threadRef);
  appAtomRegistry.set(tasksTab, "today");
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await page
    .getByRole("region", { name: "Duet profile" })
    .getByRole("button", { name: /^All tasks/ })
    .click();
  await expect.element(page.getByRole("region", { name: "Tasks drawer" })).toBeVisible();
  expect(appAtomRegistry.get(tasksTab)).toBe("all");
  await expect.element(page.getByRole("region", { name: "Duet profile" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Back to profile" }).click();
  await expect.element(page.getByRole("region", { name: "Duet profile" })).toBeVisible();
});

it("opens Handoffs from the Now tab and back to the profile", async () => {
  using fixture = setup(duet.primaryThreadId);
  state.peerMessaging = true;
  const peerMailbox = Atom.make<
    AsyncResult.AsyncResult<{ messages: ReadonlyArray<CaptainPeerMessage> }>
  >(AsyncResult.initial());
  using _mailbox = vi
    .spyOn(serverEnvironment, "captainPeerMailbox")
    .mockReturnValue(peerMailbox as never);
  appAtomRegistry.set(
    peerMailbox,
    AsyncResult.success({
      messages: [
        {
          id: "6fd0b0f2-9a37-4c1e-8f42-1a1b0c9d5e77",
          status: "delivered",
          sourceEnvironmentId: environmentId,
          sourceThreadId: ThreadId.make("captain:scout:2"),
          sourceTitle: "Scout",
          sourceEnvironmentLabel: "Linux box",
          origin: "peer-mail",
          recipientEnvironmentId: environmentId,
          recipientThreadId: duet.primaryThreadId,
          recipientCaptainId: duet.id,
          recipientName: duet.name,
          intent: "handoff",
          text: "Take over the release checklist.",
          createdAt: "2026-11-30T20:00:00.000Z",
        } satisfies CaptainPeerMessage,
      ],
    }),
  );
  const sidebar = (
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>
  );
  await using screen = await render(sidebar);

  const row = screen.getByRole("button", { name: "Handoffs, 1 unread" });
  await expect.element(row).toBeVisible();
  await expect.element(row.getByText("1 unread")).toBeVisible();
  await row.click();

  await expect.element(page.getByRole("heading", { name: "Handoffs", level: 2 })).toBeVisible();
  await expect.element(page.getByText("Take over the release checklist.")).toBeVisible();
  await page.getByRole("button", { name: "Back to profile" }).click();
  await expect.element(screen.getByRole("button", { name: "Handoffs, 1 unread" })).toBeVisible();
});

it("shows no Handoffs row without the peer messaging capability", async () => {
  using fixture = setup(duet.primaryThreadId);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  expect(
    page
      .getByRole("region", { name: "Duet profile" })
      .getByRole("button", { name: /^Handoffs/ })
      .elements(),
  ).toHaveLength(0);
});

it("names a Chorus as a Chorus", async () => {
  using fixture = setup(chorus.primaryThreadId);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const profile = page.getByRole("region", { name: "Chorus profile" });
  await expect.element(profile.getByRole("heading", { name: "Fleet", level: 2 })).toBeVisible();
  await expect.element(profile.getByRole("region", { name: "Fleet" })).toBeVisible();
  await expect.element(profile.getByRole("region", { name: "Solos" })).toBeVisible();
  await expect.element(page.getByRole("region", { name: "Duet profile" })).not.toBeInTheDocument();
});

it("shows the current Duet link in an earlier conversation", async () => {
  const earlier = duet.earlierThreadIds[0]!;
  using fixture = setup(earlier);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const profile = page.getByRole("region", { name: "Duet profile" });
  await expect.element(profile.getByRole("heading", { name: "Maria" })).toBeVisible();
  await expect.element(profile.getByText("Earlier conversation", { exact: true })).toBeVisible();
  const back = profile.getByRole("button", { name: /^Back to the current conversation/ });
  await expect.element(back).toBeVisible();
  // The way back keeps its fill on the flat Now panel; other cards drop theirs.
  const fill = (element: Element) => getComputedStyle(element).backgroundColor;
  const backCard = back.element().closest("[data-duet-profile-card]")!;
  expect(backCard.getAttribute("data-duet-profile-card")).toBe("");
  expect(fill(backCard)).not.toBe("rgba(0, 0, 0, 0)");
  const solos = profile.getByRole("region", { name: "Solos" }).element();
  const solosCard = solos.querySelector("[data-duet-profile-card]")!;
  expect(solosCard.getAttribute("data-duet-profile-card")).toBe("flat");
  expect(fill(solosCard)).toBe("rgba(0, 0, 0, 0)");

  // Library keeps its cards.
  await profile.getByRole("tab", { name: "Library" }).click();
  await expect.element(profile.getByRole("region", { name: "Projects" })).toBeVisible();
  const libraryCards = document.querySelectorAll("[data-duet-profile-card]");
  expect(libraryCards.length).toBeGreaterThan(0);
  for (const card of libraryCards) {
    expect(card.getAttribute("data-duet-profile-card")).toBe("");
    expect(fill(card)).not.toBe("rgba(0, 0, 0, 0)");
  }
});

it("keeps the last known profile offline without writes or live counts", async () => {
  using fixture = setup(duet.primaryThreadId);
  state.connection = "offline";
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const profile = page.getByRole("region", { name: "Duet profile" });
  await expect.element(profile.getByRole("heading", { name: "Maria" })).toBeVisible();
  await expect
    .element(profile.getByText("Offline · last known information", { exact: true }))
    .toBeVisible();
  await expect.element(profile.getByRole("button", { name: "Customize Duet" })).toBeDisabled();
  await expect.element(profile.getByText("Scheduled tasks are unavailable.")).toBeVisible();
  await profile.getByRole("tab", { name: "Library" }).click();
  await expect.element(profile.getByRole("button", { name: /^Notes/ })).toBeDisabled();
  await expect.element(profile.getByText("2 memories")).not.toBeInTheDocument();
  await profile.getByRole("tab", { name: "Workspace" }).click();
  await expect.element(profile.getByText(/Live load is unavailable/)).toBeVisible();
});

it("focuses the role when opened from the header", async () => {
  using fixture = setup(duet.primaryThreadId);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Coordinator" }).click();
  await expect
    .element(
      page.getByRole("dialog", { name: "Edit Duet" }).getByRole("textbox", { name: /^Role/ }),
    )
    .toHaveFocus();
});

it("shows the role as text and hides Customize with read-only access", async () => {
  using fixture = setup(duet.primaryThreadId);
  state.readOnly = true;
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const profile = page.getByRole("region", { name: "Duet profile" });
  await expect.element(profile.getByText("Coordinator")).toBeVisible();
  await expect
    .element(profile.getByRole("button", { name: "Coordinator" }))
    .not.toBeInTheDocument();
  await expect
    .element(profile.getByRole("button", { name: "Customize Duet" }))
    .not.toBeInTheDocument();
});

it("explains a conversation that has no Duet", async () => {
  using fixture = setup(ThreadId.make("captain:gone:0"));
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await expect.element(page.getByText("This conversation has no Duet profile.")).toBeVisible();
  expect(document.querySelector("[data-duet-profile]")).toBeNull();
});

it("names a saved combined Antigravity model by its family and thinking level", async () => {
  using fixture = setup(duet.primaryThreadId);
  const instanceId = ProviderInstanceId.make("antigravity_work");
  state.primaryModel = { instanceId, model: "gemini-3.1-pro-low" };
  state.providers = [
    {
      instanceId,
      driver: "antigravity",
      displayName: "Antigravity Work",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-11-24T00:00:00.000Z",
      slashCommands: [],
      skills: [],
      models: [
        {
          slug: "gemini-3.1-pro",
          name: "Gemini 3.1 Pro",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "thinkingLevel",
                label: "Thinking",
                type: "select",
                role: "reasoning",
                options: [
                  { id: "low", label: "Low" },
                  { id: "high", label: "High", isDefault: true },
                ],
              },
            ],
          },
          selectionAliases: [
            { model: "gemini-3.1-pro-low", options: [{ id: "thinkingLevel", value: "low" }] },
          ],
        },
      ],
    } as unknown as ServerProvider,
  ];
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const pill = page.getByRole("region", { name: "Duet profile" }).getByRole("button", {
    name: "Model",
  });
  await expect.element(pill.getByText("Gemini 3.1 Pro", { exact: true })).toBeVisible();
  await expect.element(pill.getByText("Low", { exact: true })).toBeVisible();
});

function scrollParent(element: Element): HTMLElement {
  let node = element.parentElement;
  while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY)) node = node.parentElement;
  return node!;
}

async function expectIdentityPinned(container: HTMLElement) {
  const profile = page.getByRole("region", { name: "Duet profile" });
  const header = container.querySelector<HTMLElement>("[data-duet-profile-header]")!;
  const before = header.getBoundingClientRect();
  const viewport = scrollParent(profile.getByRole("tablist").element());
  expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
  viewport.scrollTop = viewport.scrollHeight;
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
  const after = header.getBoundingClientRect();
  expect(after.top).toBe(before.top);
  expect(after.bottom).toBeLessThanOrEqual(viewport.getBoundingClientRect().top + 1);
  await expect.element(profile.getByRole("heading", { name: "Maria" })).toBeVisible();
  await expect.element(profile.getByRole("status")).toHaveTextContent("Unavailable");
}

it("keeps the name and live status above the scrolling Workspace panel", async () => {
  using fixture = setup(duet.primaryThreadId);
  appAtomRegistry.set(duetSidebarViewAtom(fixture.threadRef), "workspace");
  const handle = PopoverCreateHandle();
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <div data-testid="sidebar" style={{ width: 340, height: 420 }}>
        <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
      </div>
      <ThreadDetailsCard threadRef={fixture.threadRef} anchor={{ current: null }} handle={handle}>
        {() => <div style={{ height: 1200 }}>Tall hosted card</div>}
      </ThreadDetailsCard>
    </AppAtomRegistryProvider>,
  );
  await expect.element(page.getByText("Tall hosted card")).toBeInTheDocument();
  const container = page.getByTestId("sidebar").element() as HTMLElement;
  // Without a window-controls overlay the name shares the top row with the controls.
  const header = container.querySelector("[data-duet-profile-header]")!.getBoundingClientRect();
  const close = page.getByRole("button", { name: "Close" }).element().getBoundingClientRect();
  expect(header.top + header.height / 2).toBeCloseTo(close.top + close.height / 2, 0);
  expect(header.right).toBeLessThanOrEqual(close.left);
  await expectIdentityPinned(container);
});

it("gives the name its own row under a narrow window-controls overlay", async () => {
  using fixture = setup(duet.primaryThreadId);
  appAtomRegistry.set(duetSidebarViewAtom(fixture.threadRef), "workspace");
  const root = document.documentElement;
  root.classList.add("wco");
  const handle = PopoverCreateHandle();
  try {
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <div data-testid="sidebar" style={{ width: 240, height: 420 }}>
          <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
        </div>
        <ThreadDetailsCard threadRef={fixture.threadRef} anchor={{ current: null }} handle={handle}>
          {() => <div style={{ height: 1200 }}>Tall hosted card</div>}
        </ThreadDetailsCard>
      </AppAtomRegistryProvider>,
    );
    await expect.element(page.getByText("Tall hosted card")).toBeInTheDocument();
    const container = page.getByTestId("sidebar").element() as HTMLElement;
    const box = container.getBoundingClientRect();
    const header = container.querySelector("[data-duet-profile-header]")!.getBoundingClientRect();
    const close = page.getByRole("button", { name: "Close" }).element().getBoundingClientRect();
    expect(header.top).toBeGreaterThanOrEqual(close.bottom);
    // The name gets the sidebar's full width, not what the caption buttons leave.
    expect(header.width).toBeGreaterThan(box.width - 30);
    await expectIdentityPinned(container);
  } finally {
    root.classList.remove("wco");
  }
});

it("draws the hosted card as flat sections split by one line, skipping empty ones", async () => {
  using fixture = setup(duet.primaryThreadId);
  appAtomRegistry.set(duetSidebarViewAtom(fixture.threadRef), "workspace");
  const handle = PopoverCreateHandle();
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />
      <ThreadDetailsCard threadRef={fixture.threadRef} anchor={{ current: null }} handle={handle}>
        {() => (
          <div className="thread-details-stack flex flex-col gap-1">
            <ThreadDetailsSection title="Empty" variant="static" hosted>
              <div />
            </ThreadDetailsSection>
            <ThreadDetailsSection title="Workspace" variant="static" hosted>
              <div>Branch row</div>
            </ThreadDetailsSection>
            <ThreadDetailsSection title="Context" variant="static" hosted>
              <div />
            </ThreadDetailsSection>
            <ThreadDetailsSection title="Servers" summary="1 running" hosted>
              <ul>
                <li>localhost:3000</li>
              </ul>
            </ThreadDetailsSection>
          </div>
        )}
      </ThreadDetailsCard>
    </AppAtomRegistryProvider>,
  );
  const now = page.getByRole("tabpanel", { name: "Workspace" });
  await expect.element(now.getByText("localhost:3000")).toBeVisible();
  const line = (element: Element) => getComputedStyle(element).borderTopWidth;
  // Every Now section after the first starts with one line, the hosted card among them.
  const nowSections = [...now.element().children];
  expect(nowSections.map(line)).toEqual(["0px", ...nowSections.slice(1).map(() => "1px")]);
  await expect.element(now.getByRole("region", { name: "Empty" })).not.toBeInTheDocument();
  await expect.element(now.getByRole("region", { name: "Context" })).not.toBeInTheDocument();
  const workspace = now.getByRole("region", { name: "Workspace" }).element();
  const servers = now.getByRole("region", { name: "Servers" }).element() as HTMLElement;
  expect([line(workspace), line(servers)]).toEqual(["0px", "1px"]);
  // Servers keeps its collapse toggle, without the canvas card's drag order or handle.
  expect(servers.style.order).toBe("");
  expect(servers.querySelector("[draggable]")).toBeNull();
  await expect
    .element(now.getByRole("heading", { name: /^Servers/ }).getByRole("button"))
    .toHaveAttribute("aria-expanded", "true");
});
