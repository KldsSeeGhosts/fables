import "~/index.css";
import * as DateTime from "effect/DateTime";
import {
  CaptainId,
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  commandSucceeds: false,
  relatedShells: [] as unknown[],
  quietShells: [] as unknown[],
  remoteShells: new Map<string, { title: string }>(),
  connectedEnvironment: null as EnvironmentId | null,
  family: null as OrchestrationV2ThreadFamily | null,
  familyQuery: {},
  providers: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
  threadTitles: {} as Record<string, string>,
  threadTitlesLookup: "settled" as "settled" | "pending" | "failed",
  archivedThreads: [] as unknown[],
  captain: undefined as unknown,
  openSoloHistory: vi.fn(),
  scratchRows: [] as unknown[],
  environments: {} as Record<string, unknown>,
  nowMinute: null as string | null,
  canOperate: true,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => state.canOperate) as never,
}));

vi.mock(import("../../hooks/useNowMinute"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useNowMinute: ((enabled?: boolean) => state.nowMinute ?? actual.useNowMinute(enabled)) as never,
  };
});

vi.mock(import("../captains/useCaptainScratchLineage"), () => ({
  useCaptainScratchLineage: (() => state.scratchRows) as never,
}));
vi.mock(import("../captains/captainsDirectory"), async (original) => ({
  ...(await original()),
  useCaptainAssignments: () => null,
}));

vi.mock(import("../captains/useCaptain"), async (original) => ({
  ...(await original()),
  useCaptain: (() => state.captain) as never,
  useCaptains: (() => ({ data: { captains: [state.captain] } })) as never,
}));
vi.mock(import("./threadDetailsTab"), async (original) => ({
  ...(await original()),
  openSoloHistory: ((...args: unknown[]) => state.openSoloHistory(...args)) as never,
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) =>
    atom === null
      ? { data: null, isSuccess: false, isPending: false }
      : atom === state.familyQuery || state.threadTitlesLookup === "settled"
        ? {
            data: atom === state.familyQuery ? state.family : state.threadTitles,
            isSuccess: true,
            isPending: false,
            error: null,
          }
        : {
            data: null,
            isSuccess: false,
            isPending: state.threadTitlesLookup === "pending",
            error: state.threadTitlesLookup === "failed" ? "Lookup failed" : null,
          }) as never,
}));

vi.mock(import("../../state/orchestration"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      threadFamily: () => state.familyQuery as never,
    },
  };
});

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => false) as never,
}));

vi.mock(import("../../state/entities"), () => ({
  useReopenedRemoteTasks: () => new Set(),
  useQuietThreadShell: ((ref: { environmentId: EnvironmentId; threadId: ThreadId } | null) =>
    ref ? (state.remoteShells.get(`${ref.environmentId}/${ref.threadId}`) ?? null) : null) as never,
  useQuietThreadShellsWhen: (() => state.quietShells) as never,
  useQuietThreadShells: (() => state.quietShells) as never,
  useServerConfigs: () => new Map(),
  useQuietThreadProjection: ((ref: unknown) =>
    ref === null ? null : { projection: state.projection }) as never,
  useThreadRelationshipShells: (() =>
    state.projection === null
      ? []
      : [(state.projection as { thread: unknown }).thread, ...state.relatedShells]) as never,
  useProjects: (() => []) as never,
  useHiddenThreadKeys: (() => new Set()) as never,
  useAnyEnvironmentHiding: (() => false) as never,
}));
vi.mock(import("../../state/environments"), () => ({
  // The click rule reads the client setting, whose module asks for these.
  useEnvironments: (() => []) as never,
  usePrimaryEnvironment: (() => null) as never,
  useEnvironment: ((id: string | null) =>
    id === null
      ? null
      : (state.environments[id] ??
        (id === state.connectedEnvironment
          ? { label: "Linked machine", connection: { phase: "connected" } }
          : null))) as never,
  useEnvironmentMachines: (() => new Map()) as never,
  useEnvironmentProviders: () => state.providers,
}));
vi.mock(import("../../state/peerLinks"), () => ({
  peerLinkEnvironment: { readThread: {} } as never,
  useLinkedEnvironments: (() => new Map()) as never,
}));
vi.mock(import("../../lib/archivedThreadsState"), () => ({
  useArchivedThreadSnapshots: (() => ({
    snapshots: [{ environmentId: "environment", snapshot: { threads: state.archivedThreads } }],
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => async () =>
    state.commandSucceeds
      ? AsyncResult.success(undefined)
      : AsyncResult.failure(Cause.fail(new Error("Connection lost")))) as never,
}));

import { scopeThreadRef } from "@t3tools/client-runtime/environment";

import { act, fakeTimers, render } from "../../../test/render";
import { isMacPlatform } from "../../lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { makeThreadFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { ScrollArea } from "../ui/scroll-area";
import { ToastProvider } from "../ui/toast";
import { DuetSoloHistory } from "../captains/DuetSoloHistory";
import { BackgroundWorkDetails } from "./BackgroundWorkDetails";
import { ThreadDetailsDuetSolos, ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("fork");

function setup() {
  localStorage.clear();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  state.commandSucceeds = false;
  state.relatedShells = [];
  state.quietShells = [];
  state.remoteShells.clear();
  state.connectedEnvironment = null;
  state.family = null;
  state.providers = new Map();
  state.threadTitles = { source: "Source" };
  state.threadTitlesLookup = "settled";
  state.archivedThreads = [];
  state.captain = undefined;
  state.openSoloHistory.mockReset();
  state.scratchRows = [];
  state.environments = {};
  state.nowMinute = null;
  state.canOperate = true;
  state.projection = {
    thread: {
      id: threadId,
      title: "Fork",
      modelSelection: makeThreadProjectionFixture().thread.modelSelection,
      activeProviderThreadId: null,
      lineage: { parentThreadId: ThreadId.make("source"), relationshipToParent: "fork" },
      forkedFrom: null,
    },
    runs: [{ id: "run", ordinal: 1, status: "completed" }],
    subagents: [],
    contextTransfers: [],
    providerThreads: [],
    providerSessions: [{ id: "session", status: "ready" }],
  };
}

it.each([
  ["merge", "Could not merge back"],
  ["disconnect", "Could not disconnect agent session"],
])("reports a rejected %s command and clears the busy state", async (action, title) => {
  setup();
  await using screen = await render(
    <ToastProvider timeout={0}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats
      />
    </ToastProvider>,
  );

  if (action === "merge") {
    await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
  } else {
    await screen.getByRole("button", { name: "Lineage actions" }).click();
    await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
  }

  await expect.element(page.getByText(title, { exact: true })).toBeVisible();
  await expect
    .element(
      screen.getByRole("button", {
        name: action === "merge" ? "Merge back to source conversation" : "Lineage actions",
      }),
    )
    .toBeEnabled();
});

it.each([
  ["merge", "Could not merge back"],
  ["disconnect", "Could not disconnect agent session"],
])("clears the previous %s error after a successful retry", async (action, title) => {
  setup();
  const container = document.createElement("div");
  container.style.paddingTop = "240px";
  await using screen = await render(
    <ToastProvider timeout={0}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats
      />
    </ToastProvider>,
    { router: "/environment/fork", container },
  );

  const runAction = async () => {
    if (action === "merge") {
      await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
    } else {
      await screen.getByRole("button", { name: "Lineage actions" }).click();
      await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
    }
  };

  await runAction();
  await expect.element(page.getByText(title, { exact: true })).toBeVisible();
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");

  state.commandSucceeds = true;
  await runAction();

  await expect.element(page.getByText(title, { exact: true })).not.toBeInTheDocument();
  await vi.waitFor(() => {
    expect(screen.router?.state.location.pathname).toBe(
      action === "merge" ? "/environment/source" : "/environment/fork",
    );
  });
  if (action === "disconnect") {
    await expect.element(screen.getByRole("button", { name: "Lineage actions" })).toBeEnabled();
  }
});

it("waits for the title lookup before showing a transfer whose thread has no shell", async () => {
  setup();
  const deletedSideChat = "deleted-side-chat";
  state.projection = {
    ...(state.projection as object),
    contextTransfers: [
      {
        sourceThreadId: threadId,
        targetThreadId: ThreadId.make(deletedSideChat),
        status: "completed",
      },
    ],
  };
  const panel = (
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />
  );

  state.threadTitlesLookup = "pending";
  const pending = await render(panel);
  await expect.element(pending.getByText("source", { exact: true })).toBeVisible();
  expect(pending.container.textContent).not.toContain(deletedSideChat);
  await pending[Symbol.asyncDispose]();

  state.threadTitlesLookup = "failed";
  await using failed = await render(panel);
  await expect.element(failed.getByText(deletedSideChat, { exact: true })).toBeVisible();
});

it("opens an idle child beside the thread, and in its place with the modifier", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("omitted-child");
  const environmentId = EnvironmentId.make("local");
  state.projection = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: childId,
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title: "Idle child",
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: projection.thread.updatedAt,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  const previousAgents = screen.getByRole("button", { name: "Previous agents" });
  await expect.element(previousAgents).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByRole("button", { name: /Idle child/ })).not.toBeInTheDocument();
  await previousAgents.click();
  await expect.element(previousAgents).toHaveAttribute("aria-expanded", "true");
  const child = screen.getByRole("button", { name: /Idle child/ });
  await expect.element(child).toBeEnabled();
  const panelRef = scopeThreadRef(environmentId, projection.thread.id);
  const panel = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, panelRef);
  await child.click();
  expect(panel()).toMatchObject({
    isOpen: true,
    activeSurfaceId: "thread:omitted-child",
    surfaces: [{ kind: "thread", threadId: childId }],
  });
  expect(screen.router?.state.location.pathname).toBe("/");
  // Idle children can be omitted from the shell; the route loads the child's own detail.
  await child.click({ modifiers: [isMacPlatform(navigator.platform) ? "Meta" : "Control"] });
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/local/omitted-child"),
  );
  expect(panel().surfaces).toHaveLength(1);
});

it("lays a right-to-left parent thread title out right to left", async () => {
  setup();
  const parentTitle = "مراجعة صفحة الإعدادات قبل إطلاق النسخة الجديدة";
  state.threadTitles = { source: parentTitle };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />,
  );
  const title = screen.getByText(parentTitle, { exact: true });
  await expect.element(title).toBeVisible();
  expect(title.element().getAttribute("dir")).toBe("rtl");
});

it("lays a right-to-left title out right to left in the Lineage row tooltip", async () => {
  setup();
  const parentTitle = "مراجعة صفحة الإعدادات قبل إطلاق النسخة الجديدة (v2)";
  state.threadTitles = { source: parentTitle };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />,
  );
  await screen.getByText(parentTitle, { exact: true }).hover();
  const tooltipTitle = page.getByText(parentTitle, { exact: true }).last();
  await vi.waitFor(() => {
    expect(page.getByText(parentTitle, { exact: true }).all()).toHaveLength(2);
  });
  await expect.element(tooltipTitle).toBeVisible();
  expect(tooltipTitle.element().closest("button")).toBeNull();
  expect(tooltipTitle.element().getAttribute("dir")).toBe("rtl");
});

it("moves focus to the newly revealed agent after the last page", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const environmentId = EnvironmentId.make("local");
  const { updatedAt } = projection.thread;
  state.projection = {
    ...projection,
    subagents: Array.from({ length: 7 }, (_, index) => ({
      id: NodeId.make(`agent-${index}`),
      threadId: projection.thread.id,
      runId: null,
      parentNodeId: NodeId.make("parent"),
      origin: "app_owned",
      createdBy: "agent",
      driver: "codex",
      providerInstanceId: projection.thread.providerInstanceId,
      providerThreadId: null,
      childThreadId: ThreadId.make(`omitted-child-${index}`),
      nativeTaskRef: null,
      prompt: `Inspect the change part ${index}`,
      title: `Agent ${index}`,
      model: null,
      status: "completed",
      result: null,
      startedAt: null,
      completedAt: updatedAt,
      updatedAt,
    })),
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  await screen.getByRole("button", { name: "Show 1 more" }).click();
  await expect.element(screen.getByRole("button", { name: /Agent 6/ })).toHaveFocus();
});

it("shows a lineage thread's full title in its tooltip", async () => {
  setup();
  const longTitle = "Compare the lineage tooltip against a title that the row truncates";
  const sourceThread = {
    ...(state.projection as { thread: Record<string, unknown> }).thread,
    id: "source",
    title: longTitle,
    lineage: { parentThreadId: null, relationshipToParent: null },
  };
  state.relatedShells = [sourceThread];
  await using _screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
  );

  await userEvent.hover(page.getByText(longTitle, { exact: true }));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
});

it("shows the current Fast mode while a child runs and after its shell is omitted", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("opus-child");
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const model = "claude-opus-5-5";
  const title = "Opus child";
  const selection = (fastMode: boolean) => ({
    instanceId,
    model,
    options: [{ id: "fastMode", value: fastMode }],
  });
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: DateTime.formatIso(projection.thread.updatedAt),
    models: [
      {
        slug: model,
        name: "Opus 5.5",
        isCustom: false,
        capabilities: {
          optionDescriptors: [{ id: "fastMode", label: "Fast", type: "boolean" }],
        },
      },
    ],
    slashCommands: [],
    skills: [],
  };
  state.providers.set(environmentId, [provider]);
  const running = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        childThreadId: childId,
        providerThreadId: null,
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title,
        origin: "app_owned",
        createdBy: "agent",
        status: "running",
        driver: provider.driver,
        providerInstanceId: instanceId,
        model,
        modelSelection: selection(false),
        result: null,
        startedAt: projection.thread.updatedAt,
        completedAt: null,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  } satisfies OrchestrationV2ThreadProjection;
  state.projection = running;
  const childShell = (fastMode: boolean) =>
    makeThreadFixture({
      id: childId,
      title,
      providerInstanceId: instanceId,
      modelSelection: selection(fastMode),
      lineage: {
        parentThreadId: projection.thread.id,
        rootThreadId: projection.thread.id,
        relationshipToParent: "subagent",
      },
    }).source;
  const panel = () => (
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats={false}
    />
  );

  state.relatedShells = [childShell(true)];
  await using screen = await render(panel());
  await userEvent.hover(screen.getByText(title, { exact: true }));
  // The Lineage row also names the model, so the hover card is the last match.
  const popup = page.getByText("Opus 5.5", { exact: true }).last();
  const fast = page.getByText("Fast mode on", { exact: true });
  await expect.element(fast).toBeInTheDocument();

  state.relatedShells = [childShell(false)];
  await screen.rerender(panel());
  await expect.element(popup).toBeVisible();
  await expect.element(fast).not.toBeInTheDocument();

  state.relatedShells = [childShell(true)];
  await screen.rerender(panel());
  await expect.element(fast).toBeInTheDocument();

  state.projection = {
    ...running,
    subagents: running.subagents.map((agent) => ({
      ...agent,
      status: "completed",
      completedAt: projection.thread.updatedAt,
    })),
  } satisfies OrchestrationV2ThreadProjection;
  state.relatedShells = [];
  state.family = { snapshotSequence: 1, threads: [childShell(true)] };
  await screen.rerender(panel());
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  await userEvent.hover(screen.getByText(title, { exact: true }));
  await expect.element(fast).toBeInTheDocument();
});

it("shows a side chat's full title in its tooltip", async () => {
  setup();
  const longTitle = "Side chat question with a title that the side chat row truncates";
  state.relatedShells = [
    {
      id: "side",
      title: longTitle,
      modelSelection: makeThreadProjectionFixture().thread.modelSelection,
      lineage: {
        parentThreadId: threadId,
        relationshipToParent: "fork",
        rootThreadId: threadId,
        sideChat: true,
      },
    },
  ];
  await using _screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage={false}
      showSideChats
    />,
  );

  await userEvent.hover(page.getByText(longTitle, { exact: true }));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
});

it("folds a finished remote subagent into previous agents with its full title in its tooltip", async () => {
  setup();
  const longTitle = "Investigate a remote subagent issue across linked environments";
  const remoteEnvId = EnvironmentId.make("remote-env");
  const remoteThreadId = ThreadId.make("remote-thread");
  const now = DateTime.makeUnsafe("2026-10-31T20:00:00.000Z");
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    subagents: [
      {
        id: NodeId.make("remote-agent"),
        threadId,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: "provider",
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Run remote task",
        title: longTitle,
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
        remoteChild: {
          environmentId: remoteEnvId,
          threadId: remoteThreadId,
          label: "Remote VM with a long machine name in the office",
        },
      },
    ],
  };
  const panel = () => (
    <div style={{ width: 320 }}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats={false}
      />
    </div>
  );
  await using screen = await render(panel(), { router: "/environment/fork" });

  await expect
    .element(page.getByRole("button", { name: new RegExp(longTitle) }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Previous agents" }).click();
  const row = screen.getByRole("button", { name: new RegExp(longTitle) });
  // A long environment label must not squeeze the title out of the row.
  expect(
    page.getByText(longTitle, { exact: true }).element().getBoundingClientRect().width,
  ).toBeGreaterThan(0);
  await userEvent.hover(row);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
  // This client is not connected there, so the row reads the thread through this environment.
  expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
    "Read the thread on Remote VM with a long machine name in the office",
  );

  await row.click({ force: true });
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");

  const renamed = "Renamed remote child";
  state.connectedEnvironment = remoteEnvId;
  state.remoteShells.set(`${remoteEnvId}/${remoteThreadId}`, { title: renamed });
  await screen.rerender(panel());
  const renamedRow = screen.getByRole("button", { name: new RegExp(renamed) });
  await expect.element(renamedRow).toBeVisible();
  await userEvent.hover(screen.getByRole("button", { name: /Previous agents/ }));
  await userEvent.hover(renamedRow);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(renamed),
  );

  state.remoteShells.clear();
  state.threadTitles[remoteThreadId] = "Renamed idle remote child";
  await screen.rerender(panel());
  await expect
    .element(screen.getByRole("button", { name: /Renamed idle remote child/ }))
    .toBeVisible();
});

it("shows how long a running remote subagent has been running, as a local one does", async () => {
  setup();
  const remoteTitle = "Remote subagent running on a linked machine";
  using _timers = fakeTimers();
  vi.setSystemTime(new Date("2026-11-23T12:12:00.000Z"));
  const startedAt = DateTime.makeUnsafe("2026-11-23T12:00:00.000Z");
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    subagents: [
      {
        id: NodeId.make("remote-agent"),
        threadId,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "remote",
        providerInstanceId: "provider",
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Run remote task",
        title: remoteTitle,
        model: null,
        status: "running",
        result: null,
        startedAt,
        completedAt: null,
        updatedAt: startedAt,
        remoteChild: {
          environmentId: EnvironmentId.make("remote-env"),
          threadId: ThreadId.make("remote-thread"),
          label: "127x05",
        },
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/fork" },
  );

  // Assert synchronously: expect.element polls on timers this test fakes.
  const row = screen.getByRole("button", { name: new RegExp(remoteTitle) });
  expect(row.element().textContent).toContain("12m");
});

it("explains why Merge back is unavailable before the fork completes a run", async () => {
  setup();
  state.projection = { ...(state.projection as Record<string, unknown>), runs: [] };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/fork" },
  );

  const mergeBack = screen.getByRole("button", { name: "Merge back to source conversation" });
  await userEvent.hover(mergeBack);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(
      "Complete a run in this fork before merging it back",
    ),
  );

  state.commandSucceeds = true;
  await mergeBack.click({ force: true });
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");
});

it("shows a delegated-from thread's full title in its tooltip even when its environment is unavailable", async () => {
  setup();
  const longTitle = "Parent task delegated from another machine that has a long description";
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    thread: {
      ...(state.projection as { thread: Record<string, unknown> }).thread,
      delegatedFrom: {
        environmentId: EnvironmentId.make("parent-env"),
        threadId: ThreadId.make("parent-thread"),
        title: longTitle,
      },
    },
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/fork" },
  );

  const row = screen.getByRole("button", { name: new RegExp(longTitle) });
  await userEvent.hover(row);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
  expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
    "Delegated from a linked environment. Connect to it to open the parent thread.",
  );

  await row.click({ force: true });
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");
});

it("hides a deleted fork and keeps unloaded and archived forks with their current titles", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  state.threadTitles = { "unloaded-fork": "Unloaded fork", "archived-fork": "Archived fork" };
  state.archivedThreads = [
    {
      ...projection.thread,
      id: ThreadId.make("archived-fork"),
      title: "Old archived title",
      archivedAt: projection.thread.updatedAt,
      lineage: { parentThreadId: projection.thread.id, relationshipToParent: "fork" },
    },
  ];
  state.projection = {
    ...projection,
    contextTransfers: ["deleted-fork", "unloaded-fork", "archived-fork"].map((id) => ({
      sourceThreadId: projection.thread.id,
      targetThreadId: ThreadId.make(id),
      status: "pending",
    })),
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await expect.element(screen.getByText("Unloaded fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Archived fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("deleted-fork", { exact: true })).not.toBeInTheDocument();
});

it("shares the hover delay between adjacent lineage rows", async () => {
  setup();
  state.relatedShells = [
    { id: "source", title: "First agent", lineage: { parentThreadId: null } },
    {
      id: "child",
      title: "Second agent",
      lineage: { parentThreadId: threadId, relationshipToParent: "fork", sideChat: false },
    },
  ];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
  );
  using _timers = fakeTimers();
  const first = screen.getByRole("button", { name: /^First agent/ });
  const second = screen.getByRole("button", { name: /^Second agent/ });
  await userEvent.hover(first);
  await act(() => vi.advanceTimersByTime(200));
  expect(first.element()).toHaveAttribute("data-popup-open");
  await userEvent.hover(second);
  await act(() => vi.advanceTimersByTime(1));
  expect(second.element()).toHaveAttribute("data-popup-open");
});

it.each([1, 18])("continues scrolling the panel past a list of %i subagents", async (count) => {
  setup();
  const projection = makeThreadProjectionFixture();
  state.projection = projection;
  state.relatedShells = Array.from({ length: count }, (_, index) => ({
    ...projection.thread,
    id: ThreadId.make(`subagent-${index}`),
    title: `Subagent ${index}`,
    forkedFrom: null,
    lineage: { parentThreadId: projection.thread.id, relationshipToParent: "subagent" },
    activityRunStatus: "running",
    status: "running",
  }));
  await using screen = await render(
    <div data-testid="panel" style={{ height: 320, width: 280 }}>
      <ScrollArea>
        <ThreadRelationshipsPanel
          environmentId={environmentId}
          threadId={projection.thread.id}
          showLineage
          showSideChats
        />
        <div style={{ height: 600 }} />
      </ScrollArea>
    </div>,
  );
  if (count > 6) {
    await screen.getByRole("button", { name: "Show 12 more" }).click();
    await expect.element(screen.getByText("Subagent 17", { exact: true })).toBeInTheDocument();
  }
  const list = screen.getByRole("list", { name: "Related threads" }).element();
  const viewport = screen
    .getByTestId("panel")
    .element()
    .querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
  expect(list.scrollHeight).toBe(list.clientHeight);
  viewport.scrollTop = 0;
  await userEvent.wheel(list, { delta: { y: 300 } });
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
});

it("hides the Lineage card when an active session has no relatives", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  state.projection = {
    ...projection,
    thread: {
      ...projection.thread,
      id: threadId,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
    },
    providerSessions: [{ id: "session", status: "ready" }],
  };
  await using _screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />,
  );
  await expect.element(page.getByRole("region", { name: "Lineage" })).not.toBeInTheDocument();
});
function setupDuetSolos() {
  setup();
  vi.setSystemTime(new Date("2026-11-24T12:00:00.000Z"));
  const projection = makeThreadProjectionFixture();
  const captainThreadId = ThreadId.make("captain:duet:0");
  const at = (iso: string) => DateTime.makeUnsafe(iso);
  const remoteTask = (
    id: string,
    title: string,
    status: string,
    startedIso: string,
    completedIso: string | null,
  ) => ({
    id: NodeId.make(id),
    threadId: captainThreadId,
    runId: null,
    parentNodeId: NodeId.make("parent"),
    origin: "app_owned",
    createdBy: "agent",
    driver: "remote",
    providerInstanceId: projection.thread.providerInstanceId,
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: title,
    title,
    model: null,
    status,
    result: null,
    startedAt: at(startedIso),
    completedAt: completedIso === null ? null : at(completedIso),
    updatedAt: at(completedIso ?? startedIso),
    remoteChild: {
      environmentId: EnvironmentId.make("remote-env"),
      threadId: ThreadId.make(`${id}-thread`),
      label: "Remote VM",
    },
  });
  state.captain = {
    id: "duet",
    primaryThreadId: captainThreadId,
    earlierThreadIds: [],
    archivedAt: null,
  };
  const captainProjection = {
    ...projection,
    thread: {
      ...projection.thread,
      id: captainThreadId,
      title: "Duet",
      lineage: {
        rootThreadId: captainThreadId,
        parentThreadId: null,
        relationshipToParent: null,
      },
    },
    subagents: [
      remoteTask("waiting-old", "Old question", "waiting", "2026-11-20T08:00:00.000Z", null),
      remoteTask("working-old", "Old active Solo", "running", "2026-11-19T08:00:00.000Z", null),
      ...Array.from({ length: 7 }, (_, index) =>
        remoteTask(
          `working-${index}`,
          `Working ${index}`,
          "running",
          "2026-11-24T08:00:00.000Z",
          null,
        ),
      ),
      remoteTask(
        "finished-newest",
        "Newest success",
        "completed",
        "2026-11-24T10:00:00.000Z",
        "2026-11-24T11:00:00.000Z",
      ),
      remoteTask(
        "finished-incomplete",
        "Incomplete outcome",
        "completed",
        "2026-11-24T10:30:00.000Z",
        null,
      ),
      remoteTask(
        "finished-middle",
        "Middle failure",
        "failed",
        "2026-11-24T09:00:00.000Z",
        "2026-11-24T10:00:00.000Z",
      ),
      remoteTask(
        "finished-oldest-kept",
        "Oldest kept stop",
        "cancelled",
        "2026-11-24T08:00:00.000Z",
        "2026-11-24T09:00:00.000Z",
      ),
      remoteTask(
        "finished-capped",
        "Capped failure",
        "failed",
        "2026-11-24T07:00:00.000Z",
        "2026-11-24T08:00:00.000Z",
      ),
      remoteTask(
        "finished-stale",
        "Stale success",
        "completed",
        "2026-11-22T10:00:00.000Z",
        "2026-11-23T10:30:00.000Z",
      ),
      remoteTask(
        "finished-stale-failure",
        "Stale failure",
        "failed",
        "2026-11-22T10:00:00.000Z",
        "2026-11-23T10:30:00.000Z",
      ),
    ],
  };
  const openHistory = vi.fn();
  const renderSolos = () => (
    <ThreadDetailsDuetSolos
      environmentId={environmentId}
      threadId={captainThreadId}
      captain={{
        id: CaptainId.make("duet"),
        name: "Duet",
        primaryThreadId: captainThreadId,
        earlierThreadIds: [],
        role: "",
        instructions: "",
        avatar: { preset: "circle", color: "blue" },
        scopedProjectIds: [],
        reportPolicy: "react",
        coordinatorOnly: false,
        kind: "duet",
        createdAt: "2026-11-19T08:00:00.000Z",
        updatedAt: "2026-11-24T08:00:00.000Z",
        archivedAt: null,
      }}
      unavailable={false}
      onOpenHistory={openHistory}
    />
  );
  return { captainProjection, remoteTask, renderSolos, openHistory, captainThreadId, at };
}

it("adds the Working duration at the Solo's own two-minute boundary", async () => {
  using _timers = fakeTimers();
  const { captainProjection, remoteTask, renderSolos } = setupDuetSolos();
  state.projection = {
    ...captainProjection,
    subagents: [remoteTask("build", "Build", "running", "2026-11-24T11:58:30.000Z", null)],
  };
  await using profile = await render(renderSolos(), { router: "/environment/captain:duet:0" });
  const status = profile.container.querySelector("[data-duet-solo-status-text]");
  expect(status?.textContent).toBe("Working");
  await act(() => vi.advanceTimersByTime(29_999));
  expect(status?.textContent).toBe("Working");
  await act(() => vi.advanceTimersByTime(1));
  expect(status?.textContent).toBe("Working 2m");
});

it("shows the execution host and saved effort for local and disconnected Solos in a narrow panel", async () => {
  using _timers = fakeTimers();
  const { captainProjection, remoteTask, renderSolos } = setupDuetSolos();
  state.environments[environmentId] = {
    label: "Build team's Mac Studio",
    connection: { phase: "connected" },
    serverConfig: { environment: { platform: { os: "darwin", machine: "mac-studio" } } },
  };
  const task = (title: string, model: string, id: string, value: string) => {
    const row = remoteTask(title, title, "running", "2026-11-24T11:58:00.000Z", null);
    return {
      ...row,
      model,
      modelSelection: { instanceId: row.providerInstanceId, model, options: [{ id, value }] },
    };
  };
  const local = task("Review changes", "Opus 5.5", "effort", "medium");
  const { providers } = makeSwitchedProviders();
  state.providers.set(environmentId, [
    {
      ...providers[0]!,
      instanceId: local.providerInstanceId,
      models: [
        {
          slug: local.model,
          name: local.model,
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                type: "select",
                id: "effort",
                label: "Effort",
                currentValue: "high",
                options: [
                  { id: "medium", label: "Medium" },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
      ],
    },
  ]);
  const linked = task("Check the release build", "SWE-2.1 Medium", "thought_level", "Max");
  const host = "Remote build machine with a long name";
  const onHost = (title: string, os: string, machine?: string) => {
    const row = task(title, "6.3 Astra", "reasoningEffort", "high");
    const id = EnvironmentId.make(os);
    state.environments[id] = {
      label: os,
      connection: { phase: "connected" },
      serverConfig: {
        environment: { platform: { os, machine } },
        settings: { environmentIcon: os === "linux" ? "server" : undefined },
      },
    };
    return { ...row, remoteChild: { ...row.remoteChild, environmentId: id, label: os } };
  };
  state.projection = {
    ...captainProjection,
    subagents: [
      { ...local, remoteChild: undefined, childThreadId: ThreadId.make("local-child") },
      onHost("Build packages", "linux", "laptop"),
      onHost("Check Windows", "windows"),
      onHost("Review installer", "darwin", "laptop"),
      { ...linked, remoteChild: { ...linked.remoteChild, label: host } },
      task("Run tests", "6.3 Astra", "reasoningEffort", "high"),
    ],
  };
  await using profile = await render(<div className="w-72">{renderSolos()}</div>, {
    router: "/environment/captain:duet:0",
  });
  for (const [title, model, effort, machine] of [
    ["Review changes", "Opus 5.5", "Medium", "Build team's Mac Studio"],
    ["Build packages", "6.3 Astra", "high", "linux"],
    ["Check Windows", "6.3 Astra", "high", "windows"],
    ["Review installer", "6.3 Astra", "high", "darwin"],
    ["Check the release build", "SWE-2.1 Medium", "Max", host],
    ["Run tests", "6.3 Astra", "high", "Remote VM"],
  ] as const) {
    const row = profile.getByRole("button", { name: new RegExp(title) });
    const icon = row.getByRole("img", { name: machine });
    await expect.element(icon).toBeVisible();
    const bounds = icon.element().getBoundingClientRect();
    const status = row.getByText("Working 2m").element().getBoundingClientRect();
    expect(bounds.right).toBeCloseTo(status.right, 0);
    expect(bounds.top).toBeGreaterThanOrEqual(status.bottom);
    expect(bounds.left).toBeGreaterThan(
      row.getByText(effort, { exact: true }).element().getBoundingClientRect().right,
    );
    expect(row.element().textContent).not.toContain(machine);
    expect(row.element().getAttribute("aria-label")).toContain(machine);
    for (const text of [model, effort]) {
      await expect.element(row.getByText(text, { exact: true })).toBeVisible();
      expect(row.element().getAttribute("aria-label")).toContain(text);
    }
    expect(row.element().scrollWidth).toBeLessThanOrEqual(row.element().clientWidth);
    for (const label of [model, effort]) {
      const part = row.getByText(label, { exact: true }).element();
      expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth);
    }
  }
  const icons = profile.container.querySelectorAll("[data-duet-solo-machine] svg");
  expect(new Set([...icons].map((icon) => icon.innerHTML)).size).toBe(5);
  const localRow = profile.getByRole("button", { name: /^Review changes/ });
  await userEvent.keyboard("{Tab}");
  await act(() => (localRow.element() as HTMLElement).focus());
  await expect.element(localRow).toHaveFocus();
  await expect
    .element(page.getByText(/Reasoning effort Medium, Build team's Mac Studio/))
    .toBeVisible();
});

it("lists only a Duet's live Solos and leaves finished ones to History", async () => {
  using _timers = fakeTimers();
  const { captainProjection, renderSolos, openHistory, captainThreadId, at } = setupDuetSolos();
  const profileTasks = new Set([
    "waiting-old",
    "working-old",
    "finished-newest",
    "finished-stale",
    "finished-stale-failure",
  ]);
  const profileSubagents = captainProjection.subagents.filter(({ id }) => profileTasks.has(id));
  state.projection = { ...captainProjection, subagents: profileSubagents };
  {
    await using profile = await render(renderSolos(), { router: "/environment/captain:duet:0" });
    await expect
      .element(profile.getByRole("button", { name: /Old question, Needs you/ }))
      .toBeVisible();
    await expect
      .element(profile.getByRole("button", { name: /Old active Solo, Working/ }))
      .toBeVisible();
    // The summary counts only the Solo actually working, not the one needing input beside it.
    await expect.element(profile.getByText("1 running")).toBeVisible();
    await expect.element(profile.getByText("2 running")).not.toBeInTheDocument();
    await expect.element(profile.getByText("Stale failure")).not.toBeInTheDocument();
    await expect.element(profile.getByText("Stale success")).not.toBeInTheDocument();
    // A Solo leaves the section as soon as it finishes; History keeps it.
    const live = [...document.querySelectorAll("[data-duet-solo]")].map((row) =>
      row.getAttribute("data-duet-solo"),
    );
    expect(live).toEqual(["live", "live"]);
    await expect.element(profile.getByText("Newest success")).not.toBeInTheDocument();
    await expect.element(profile.getByText("Today", { exact: true })).not.toBeInTheDocument();
    await expect.element(profile.getByText("Working 5d")).toBeVisible();
    await expect.element(profile.getByRole("button", { name: /^History 5$/ })).toBeVisible();

    const completedAt = at("2026-11-24T12:00:00.000Z");
    state.projection = {
      ...captainProjection,
      subagents: profileSubagents.map((task) =>
        task.completedAt === null
          ? {
              ...task,
              status: "completed",
              completedAt,
              updatedAt: completedAt,
              result: "Tests passed",
            }
          : task,
      ),
    };
    await profile.rerender(renderSolos());
    await expect.element(profile.getByText("No Solos running")).toBeVisible();
    await expect.element(profile.getByText("1 running")).not.toBeInTheDocument();
    await expect.element(profile.getByText("Today", { exact: true })).not.toBeInTheDocument();
    await expect.element(profile.getByText("Old active Solo")).not.toBeInTheDocument();
    expect(profile.container.querySelectorAll("[data-duet-solo]")).toHaveLength(0);
    await profile.getByRole("button", { name: /^History 5$/ }).click();
    expect(openHistory).toHaveBeenCalledOnce();
    await profile.rerender(
      <DuetSoloHistory threadRef={{ environmentId, threadId: captainThreadId }} />,
    );
    await expect.element(profile.getByText("Today", { exact: true })).toBeVisible();
    await expect
      .element(profile.getByRole("button", { name: /Old active Solo.*Tests passed/ }))
      .toBeVisible();
  }
  state.projection = captainProjection;
  const renderPanel = (targetEnvironment = environmentId) => (
    <ThreadRelationshipsPanel
      environmentId={targetEnvironment}
      threadId={captainThreadId}
      showLineage
      showSideChats={false}
    />
  );
  localStorage.setItem("t3code:duet-lineage-finished-expanded", JSON.stringify(true));
  await using screen = await render(renderPanel());

  await expect.element(screen.getByText("Needs you", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Working", { exact: true }).first()).toBeVisible();
  const finishedToggle = screen.getByRole("button", { name: /3 finished/ });
  await expect.element(finishedToggle).toHaveAttribute("aria-expanded", "false");
  expect(finishedToggle.element().textContent).toContain("latest 1h ago");
  await expect.element(screen.getByRole("button", { name: /Old question/ })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Old active Solo/ }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Show 2 more" })).toBeVisible();
  state.projection = {
    ...captainProjection,
    subagents: captainProjection.subagents.map((task) =>
      task.id === "working-old" ? { ...task, status: "waiting" } : task,
    ),
  };
  await screen.rerender(renderPanel());
  await expect.element(screen.getByRole("button", { name: /Old active Solo/ })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Show 1 more" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: /Middle failure/ }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: /Stale failure/ }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("Newest success", { exact: true })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "View Solo history" }))
    .not.toBeInTheDocument();

  await finishedToggle.click();
  await expect.element(finishedToggle).toHaveAttribute("aria-expanded", "true");
  expect(JSON.parse(localStorage.getItem("t3code:duet-lineage-finished-expanded")!)).toEqual([
    JSON.stringify([environmentId, "duet"]),
  ]);
  await screen.rerender(renderPanel(EnvironmentId.make("other-environment")));
  await expect.element(finishedToggle).toHaveAttribute("aria-expanded", "false");
  await screen.rerender(renderPanel());
  await expect.element(finishedToggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: /Newest success/ }).element().textContent).toContain(
    "1h ago",
  );
  expect(screen.getByRole("button", { name: /Middle failure/ }).element().textContent).toContain(
    "Failed",
  );
  expect(screen.getByRole("button", { name: /Oldest kept stop/ }).element().textContent).toContain(
    "Stopped",
  );

  const section = finishedToggle.element().parentElement!;
  const outcomeTitles = [...section.querySelectorAll("li button")].map(
    (button) => button.textContent ?? "",
  );
  expect(outcomeTitles).toHaveLength(3);
  expect(outcomeTitles[0]).toContain("Newest success");
  expect(outcomeTitles[1]).toContain("Middle failure");
  expect(outcomeTitles[2]).toContain("Oldest kept stop");
  const { innerWidth, innerHeight } = window;
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
  await page.viewport(1100, 850);
  await screen.getByRole("button", { name: /Newest success/ }).click();
  await screen.getByRole("button", { name: /Middle failure/ }).click();
  const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, {
    environmentId,
    threadId: captainThreadId,
  });
  expect(panel.surfaces).toMatchObject([
    { kind: "linked-thread", title: "Middle failure", viaEnvironmentId: environmentId },
  ]);
  expect(panel.lineageThreadSurfaceId).toBe(panel.surfaces[0]!.id);
  await expect.element(screen.getByText("Capped failure", { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByText("Stale failure", { exact: true })).not.toBeInTheDocument();
  await expect
    .element(screen.getByText("Incomplete outcome", { exact: true }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("Stale success", { exact: true })).not.toBeInTheDocument();
  await expect
    .element(screen.getByText("Previous agents", { exact: true }))
    .not.toBeInTheDocument();

  await expect
    .element(screen.getByRole("button", { name: "View Solo history" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Lineage actions" }).click();
  await screen.getByRole("menuitem", { name: "View Solo history" }).click();
  expect(state.openSoloHistory).toHaveBeenCalledWith({
    environmentId,
    threadId: captainThreadId,
  });
});

it("uses an already connected remote child shell for live approval state", async () => {
  setup();
  using _timers = fakeTimers();
  vi.setSystemTime(new Date("2026-11-24T12:00:00.000Z"));
  const projection = makeThreadProjectionFixture();
  const captainThreadId = ThreadId.make("captain:duet:0");
  const childThreadId = ThreadId.make("remote-child");
  const at = (iso: string) => DateTime.makeUnsafe(iso);
  state.captain = {
    id: "duet",
    primaryThreadId: captainThreadId,
    earlierThreadIds: [],
    archivedAt: null,
  };
  state.projection = {
    ...projection,
    thread: {
      ...projection.thread,
      id: captainThreadId,
      lineage: {
        rootThreadId: captainThreadId,
        parentThreadId: null,
        relationshipToParent: null,
      },
    },
    subagents: [
      {
        id: NodeId.make("delegation"),
        threadId: captainThreadId,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "remote",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Remote approval",
        title: "Remote approval",
        model: null,
        status: "failed",
        result: null,
        startedAt: at("2026-11-24T09:00:00.000Z"),
        completedAt: at("2026-11-24T10:00:00.000Z"),
        updatedAt: at("2026-11-24T10:00:00.000Z"),
        remoteChild: {
          environmentId: EnvironmentId.make("remote-env"),
          threadId: childThreadId,
          label: "Remote VM",
        },
      },
    ],
  };
  state.quietShells = [
    {
      id: childThreadId,
      environmentId: EnvironmentId.make("remote-env"),
      title: "Remote approval",
      lineage: { parentThreadId: null, relationshipToParent: null },
      status: "waiting",
      runtime: { status: "waiting" },
      latestRun: {
        status: "running",
        requestedAt: "2026-11-24T11:00:00.000Z",
        startedAt: "2026-11-24T11:00:00.000Z",
        completedAt: null,
      },
      hasPendingUserInput: false,
      hasPendingApprovals: false,
      pendingSubagentRequest: "approval",
      settledAt: null,
      archivedAt: null,
      createdAt: "2026-11-24T09:00:00.000Z",
      updatedAt: "2026-11-24T11:00:00.000Z",
    },
  ];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={captainThreadId}
      showLineage
      showSideChats={false}
    />,
  );
  await expect.element(screen.getByText("Needs you", { exact: true })).toBeVisible();
  const rowText = screen.getByRole("button", { name: /Remote approval/ }).element().textContent;
  expect(rowText).toContain("Needs approval");
  expect(rowText).not.toContain("Failed");
});

it.each([false, true])(
  "keeps remote Duet history available with relay = %s and no operate grant",
  async (relayManaged) => {
    setup();
    const projection = makeThreadProjectionFixture();
    const captainThreadId = ThreadId.make("captain:duet:0");
    const remoteEnvironmentId = EnvironmentId.make("remote");
    state.environments = { [remoteEnvironmentId]: { label: "Remote", relayManaged } };
    state.canOperate = false;
    state.captain = {
      id: "duet",
      primaryThreadId: captainThreadId,
      earlierThreadIds: [],
      archivedAt: null,
    };
    state.projection = {
      ...projection,
      thread: {
        ...projection.thread,
        id: captainThreadId,
        lineage: {
          rootThreadId: captainThreadId,
          parentThreadId: null,
          relationshipToParent: null,
        },
      },
      subagents: [],
      providerSessions: [{ id: "session", status: "ready" }],
    };
    await using screen = await render(
      <ThreadRelationshipsPanel
        environmentId={remoteEnvironmentId}
        threadId={captainThreadId}
        showLineage
        showSideChats={false}
      />,
    );
    // With nothing finished, history lives in the Lineage menu.
    await screen.getByRole("button", { name: "Lineage actions" }).click();
    await expect
      .element(screen.getByRole("menuitem", { name: "Disconnect agent session" }))
      .not.toBeInTheDocument();
    await screen.getByRole("menuitem", { name: "View Solo history" }).click();
    expect(state.openSoloHistory).toHaveBeenCalledWith({
      environmentId: remoteEnvironmentId,
      threadId: captainThreadId,
    });
  },
);

function scratchRow(input: {
  readonly id: string;
  readonly title: string;
  readonly status: "running" | "completed" | "failed" | "deleted";
  readonly scratchStatus: string;
  readonly live: boolean;
  readonly lastConfirmedAt?: string;
}) {
  const destinationEnvironmentId = EnvironmentId.make("studio");
  return {
    key: `studio:${input.id}`,
    status: input.scratchStatus,
    live: input.live,
    entry: {
      origin: {
        environmentId,
        captainId: "duet",
        kind: "duet",
        threadId: ThreadId.make("captain:duet:0"),
      },
      destination: {
        environmentId: destinationEnvironmentId,
        label: "Mac Studio",
        threadId: ThreadId.make(input.id),
        projectId: "scratch",
        link: `t3://studio/${input.id}`,
      },
      state: {
        title: input.title,
        status: input.status,
        archived: false,
        pendingRequestKind: null,
      },
      acceptedAt: "2026-11-29T10:00:00.000Z",
      lastConfirmedAt: input.lastConfirmedAt ?? "2026-11-29T10:00:00.000Z",
      statusAvailable: input.live,
    },
  };
}

function setupDuetConversation() {
  setup();
  const projection = makeThreadProjectionFixture();
  const captainThreadId = ThreadId.make("captain:duet:0");
  state.captain = {
    id: "duet",
    primaryThreadId: captainThreadId,
    earlierThreadIds: [],
    archivedAt: null,
  };
  state.projection = {
    ...projection,
    thread: {
      ...projection.thread,
      id: captainThreadId,
      lineage: { rootThreadId: captainThreadId, parentThreadId: null, relationshipToParent: null },
    },
    subagents: [],
  };
  return captainThreadId;
}

it("shows accepted linked Scratch work with its destination and live status, and opens it there", async () => {
  const captainThreadId = setupDuetConversation();
  state.environments = { studio: { label: "Mac Studio", connection: { phase: "connected" } } };
  state.scratchRows = [
    scratchRow({
      id: "scratch-a",
      title: "Profile the build",
      status: "running",
      scratchStatus: "working",
      live: true,
    }),
    scratchRow({
      id: "scratch-b",
      title: "Draft the notes",
      status: "completed",
      scratchStatus: "done",
      live: true,
    }),
  ];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={captainThreadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/captain:duet:0" },
  );

  await expect.element(screen.getByText("Linked Scratch")).toBeVisible();
  const working = screen.getByRole("button", { name: "Profile the build, Mac Studio, Working" });
  await expect.element(working).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Draft the notes, Mac Studio, Done" }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Last confirmed");
  // Solo history stays reachable from the Lineage menu for the Duet.
  await expect.element(screen.getByRole("button", { name: "Lineage actions" })).toBeVisible();

  await working.click();
  expect(screen.router?.state.location.pathname).toBe("/studio/scratch-a");
});

it("shows the last confirmed time with the last known Scratch status when it is not live", async () => {
  const captainThreadId = setupDuetConversation();
  state.nowMinute = "2026-11-29T10:10";
  state.scratchRows = [
    scratchRow({
      id: "scratch-a",
      title: "Profile the build",
      status: "running",
      scratchStatus: "working",
      live: false,
      lastConfirmedAt: "2026-11-29T10:00:00.000Z",
    }),
  ];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={captainThreadId}
      showLineage
      showSideChats={false}
    />,
  );

  const row = screen.getByRole("button", {
    name: /^Profile the build, Mac Studio, Working, Last confirmed 10m ago$/,
  });
  await expect.element(row).toBeVisible();
  // A status that is not live does not claim to be running.
  expect(row.element().querySelector('[aria-label="Working"]')).toBeNull();
});

it("keeps a deleted Scratch destination listed without opening it", async () => {
  const captainThreadId = setupDuetConversation();
  state.environments = { studio: { label: "Mac Studio", connection: { phase: "connected" } } };
  state.scratchRows = [
    scratchRow({
      id: "scratch-a",
      title: "Old spike",
      status: "deleted",
      scratchStatus: "deleted",
      live: true,
    }),
  ];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={captainThreadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/captain:duet:0" },
  );

  const row = screen.getByRole("button", { name: "Old spike, Mac Studio, Deleted" });
  await expect.element(row).toHaveAttribute("aria-disabled", "true");
  await userEvent.hover(row);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
      "Deleted on Mac Studio",
    ),
  );
  await row.click({ force: true });
  expect(screen.router?.state.location.pathname).toBe("/environment/captain:duet:0");
});

it("shows an earlier Duet conversation's Scratch work after a reset", async () => {
  setup();
  const earlierThreadId = ThreadId.make("captain:duet:0");
  // After a reset the earlier conversation is no longer the Duet's primary thread.
  state.captain = undefined;
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    thread: {
      ...(state.projection as { thread: Record<string, unknown> }).thread,
      id: earlierThreadId,
      lineage: { rootThreadId: earlierThreadId, parentThreadId: null, relationshipToParent: null },
    },
  };
  state.scratchRows = [
    scratchRow({
      id: "scratch-a",
      title: "Profile the build",
      status: "completed",
      scratchStatus: "done",
      live: true,
    }),
  ];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={earlierThreadId}
      showLineage
      showSideChats={false}
    />,
  );

  await expect
    .element(screen.getByRole("button", { name: "Profile the build, Mac Studio, Done" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "View Solo history" }))
    .not.toBeInTheDocument();
});

function makeSwitchedProviders() {
  const claudeId = ProviderInstanceId.make("claude_pool");
  const gemini1Id = ProviderInstanceId.make("antigravity");
  const gemini2Id = ProviderInstanceId.make("antigravity_2");
  const providers: ReadonlyArray<ServerProvider> = [
    {
      instanceId: claudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: null },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: gemini1Id,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Gemini 1",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false, capabilities: null },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: gemini2Id,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Gemini 2",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false, capabilities: null },
      ],
      slashCommands: [],
      skills: [],
    },
  ];
  return { claudeId, gemini2Id, providers };
}

it("updates the lineage row icon, badge, and hover card when a delegated child switches providers, including when omitted from the shell", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("switched-child");
  const title = "Switched child";
  const { claudeId, gemini2Id, providers } = makeSwitchedProviders();
  state.providers.set(environmentId, providers);
  const completedOnClaude = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("task:switched"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("node:parent"),
        createdBy: "agent",
        prompt: "Work",
        origin: "app_owned",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: claudeId,
        providerThreadId: null,
        childThreadId: childId,
        nativeTaskRef: null,
        title,
        model: "claude-opus-5-5",
        modelSelection: { instanceId: claudeId, model: "claude-opus-5-5" },
        status: "completed",
        result: "done",
        startedAt: projection.thread.createdAt,
        completedAt: projection.thread.updatedAt,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  } satisfies OrchestrationV2ThreadProjection;
  const switchedChildShell = (status: "running" | "completed") => ({
    ...makeThreadFixture({
      id: childId,
      title,
      providerInstanceId: gemini2Id,
      modelSelection: { instanceId: gemini2Id, model: "gemini-4-neon" },
      lineage: {
        parentThreadId: projection.thread.id,
        rootThreadId: projection.thread.id,
        relationshipToParent: "subagent",
      },
    }).source,
    status,
    activityRunStatus: status === "running" ? ("running" as const) : null,
  });

  state.projection = completedOnClaude;
  state.relatedShells = [switchedChildShell("running")];
  const panel = () => (
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats={false}
    />
  );
  await using screen = await render(panel());

  const activeRow = screen.getByRole("button", { name: new RegExp(title) });
  await expect.element(activeRow).toBeVisible();
  expect(activeRow.element().textContent).toContain("G2");
  expect(activeRow.element().querySelector('svg[viewBox="0 0 128 128"] image')).not.toBeNull();

  // Once idle and omitted from the shell, expanding Previous agents loads the family
  // so the row icon, badge, and hover card reflect Antigravity (G2) instead of Claude.
  state.relatedShells = [];
  state.family = { snapshotSequence: 2, threads: [switchedChildShell("completed")] };
  await screen.rerender(panel());
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  const previousRow = screen.getByRole("button", { name: new RegExp(title) });
  await expect.element(previousRow).toBeVisible();
  expect(previousRow.element().textContent).toContain("G2");
  expect(previousRow.element().querySelector('svg[viewBox="0 0 128 128"] image')).not.toBeNull();

  await userEvent.hover(previousRow);
  await vi.waitFor(() => {
    const popup = document.querySelector('[data-slot="tooltip-popup"]');
    // Model and instance name are sibling spans with layout spacing, so their
    // text nodes adjoin in textContent without a separator character.
    expect(popup?.textContent).toContain("4 Neon");
    expect(popup?.textContent).toContain("Gemini 2");
    expect(popup?.textContent).not.toContain("Claude");
    expect(popup?.querySelector('svg[viewBox="0 0 128 128"] image')).not.toBeNull();
  });
});

it("opens waiting Solos in one Duet split and keeps other background work accessible", async () => {
  using _clock = fakeTimers();
  const { captainProjection, remoteTask, captainThreadId } = setupDuetSolos();
  const linked = remoteTask("linked", "Build release", "running", "2026-11-24T11:59:00.000Z", null);
  const local = ThreadId.make("local-child");
  state.projection = {
    ...captainProjection,
    subagents: [
      linked,
      {
        ...linked,
        id: NodeId.make("local"),
        title: "Run tests",
        remoteChild: undefined,
        childThreadId: local,
      },
    ],
  };
  const parent = scopeThreadRef(environmentId, captainThreadId);
  const panel = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, parent);
  const details = (mixed: boolean) => (
    <BackgroundWorkDetails
      {...parent}
      tasks={[
        { taskId: "linked", kind: "subagent" },
        { taskId: "local", kind: "subagent", childThreadId: local },
        ...(mixed ? [{ taskId: "cmd", kind: "command" as const, command: "pnpm test" }] : []),
      ]}
      turnItems={[]}
      lineLabel={undefined}
      onOpenThread={vi.fn()}
    />
  );
  const { innerWidth, innerHeight } = window;
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
  await page.viewport(1440, 900);
  await using screen = await render(details(false), { router: "/environment/captain:duet:0" });
  await screen.getByRole("button", { name: "Details" }).click();
  await expect.element(page.getByRole("dialog", { name: "Solos" })).toBeVisible();
  const row = page.getByRole("button", { name: /Build release, Working. Open Solo.*Remote VM/ });
  await act(() => (row.element() as HTMLElement).focus());
  await userEvent.keyboard("{Enter}");
  expect(panel().surfaces).toMatchObject([
    { kind: "linked-thread", viaEnvironmentId: environmentId, ...linked.remoteChild },
  ]);
  await screen.rerender(details(true));
  await screen.getByRole("button", { name: "Details" }).click();
  await expect.element(page.getByText("pnpm test")).toBeVisible();
  await page.getByRole("button", { name: /Run tests, Working. Open Solo/ }).click();
  expect(panel().surfaces).toMatchObject([{ kind: "thread", threadId: local }]);
});
