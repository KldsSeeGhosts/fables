import {
  indexCaptainAssignments,
  type CaptainAssignmentIndex,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  CaptainId,
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type AssetResource,
  type Captain,
  type CaptainAssignmentSummary,
  type CaptainSnapshot,
  type OrchestrationV2Subagent,
  type ScheduledTask,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { makeThreadFixture } from "../../test-fixtures";

const state = vi.hoisted(() => ({
  captains: null as CaptainSnapshot | null,
  children: [] as ReturnType<typeof makeThreadFixture>[],
  parent: null as ReturnType<typeof makeThreadFixture> | null,
  subagents: [] as OrchestrationV2Subagent[],
  assetResources: [] as AssetResource[],
  scheduledTasks: [] as ScheduledTask[],
  startTurn: vi.fn(),
  runNow: vi.fn(),
  setEnabled: vi.fn(),
  deleteTask: vi.fn(),
  duetShell: false,
  historySupported: true,
  historyPages: {} as Record<
    string,
    { subagents: OrchestrationV2Subagent[]; nextCursor: string | null; hasMore: boolean }
  >,
  emptyHistoryPage: { subagents: [], nextCursor: null, hasMore: false } as {
    subagents: OrchestrationV2Subagent[];
    nextCursor: string | null;
    hasMore: boolean;
  },
  historyCursors: [] as Array<string | null>,
  historyInputs: [] as unknown[],
  historyScopes: [] as unknown[],
  historyCache: new Map<
    string,
    { subagents: OrchestrationV2Subagent[]; nextCursor: string | null; hasMore: boolean }
  >(),
  historyPending: false,
  historyError: null as string | null,
  environments: {} as Record<string, { label: string; connection: { phase: string } }>,
  linkedEnvironments: new Map<string, string>(),
  assignments: null as CaptainAssignmentIndex | null,
}));

vi.mock(import("./captainsDirectory"), async (importOriginal) => ({
  ...(await importOriginal()),
  useCaptainAssignments: (() => state.assignments) as never,
}));

vi.mock(import("../../hooks/duetShell"), () => ({
  isDuetShellEnabled: () => state.duetShell,
}));

vi.mock(import("./useCaptain"), async (importOriginal) => ({
  ...(await importOriginal()),
  useCaptains: (() => ({
    data: state.captains,
    dataUpdatedAt: 0,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: state.captains !== null,
    refresh: () => {},
  })) as never,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useProjects: (() => []) as never,
  useQuietThreadProjection: (() => ({ projection: { subagents: state.subagents } })) as never,
  useQuietThreadShells: (() => state.children) as never,
  useQuietThreadShell: ((ref: { threadId: ThreadId }) =>
    ref.threadId === state.parent?.id
      ? state.parent
      : (state.children.find((thread) => thread.id === ref.threadId) ?? null)) as never,
  useServerConfigs: (() =>
    new Map([
      [
        "environment",
        {
          environment: {
            capabilities: { captainDelegatedTaskHistory: state.historySupported },
          },
        },
      ],
    ])) as never,
}));

vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: ((id: string | null) =>
    id === null ? null : (state.environments[id] ?? null)) as never,
}));

vi.mock(import("../../state/peerLinks"), async (importOriginal) => ({
  ...(await importOriginal()),
  useLinkedEnvironments: (() => state.linkedEnvironments) as never,
}));

vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: ((atom: unknown) => {
    const historyInput =
      atom !== null && typeof atom === "object" && "historyInput" in atom
        ? (
            atom as {
              historyInput: { cursor: string | null };
            }
          ).historyInput
        : null;
    if (historyInput !== null) {
      state.historyCursors.push(historyInput.cursor);
      const cacheScope =
        atom !== null && typeof atom === "object" && "historyCacheScope" in atom
          ? (atom as { historyCacheScope?: unknown }).historyCacheScope
          : undefined;
      const cacheKey = JSON.stringify([historyInput, cacheScope]);
      const cachedPage = state.historyCache.get(cacheKey);
      const page =
        cachedPage ?? state.historyPages[historyInput.cursor ?? "first"] ?? state.emptyHistoryPage;
      if (cachedPage === undefined) state.historyCache.set(cacheKey, page);
      return {
        data: state.historyPending ? null : page,
        error: state.historyError,
        failure: null,
        isPending: state.historyPending,
        refresh: () => {},
      };
    }
    return {
      data: { tasks: state.scheduledTasks, timeZone: "UTC" },
      error: null,
      failure: null,
      isPending: false,
      refresh: () => {},
    };
  }) as never,
}));

const permission = Atom.make(true);
vi.mock(import("../../state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  const command = (run: unknown) => ({
    run,
    permissionAtom: () => permission,
    label: "test command",
  });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      runScheduledTaskNow: command(state.runNow),
      setScheduledTaskEnabled: command(state.setEnabled),
      deleteScheduledTask: command(state.deleteTask),
      upsertScheduledTask: command(vi.fn()),
      captainsDelegatedTasksPage: ({ input }: { input: unknown }, scope?: unknown) => {
        state.historyInputs.push(input);
        state.historyScopes.push(scope);
        const cacheScope =
          scope !== null && typeof scope === "object" && "cacheScope" in scope
            ? (scope as { cacheScope?: unknown }).cacheScope
            : undefined;
        return { historyInput: input, historyCacheScope: cacheScope };
      },
    } as never,
  };
});

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: () => state.startTurn,
}));

vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrlState: ((_environmentId: unknown, resource: AssetResource | null) => {
    if (resource) state.assetResources.push(resource);
    return {
      _tag: "Success",
      url: "https://assets.test/preview.png",
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
  }) as never,
}));

import { PanelTabSlotsContext } from "../PanelTabBreadcrumb";
import { CaptainTasksDrawer } from "./CaptainTasksDrawer";

const environmentId = EnvironmentId.make("environment");
const captain = {
  id: CaptainId.make("maria"),
  primaryThreadId: ThreadId.make("captain:maria:0"),
  earlierThreadIds: [],
  name: "Maria",
  role: "Coordinator",
  instructions: "",
  avatar: { preset: "compass", color: "violet" },
  scopedProjectIds: [],
  reportPolicy: "context",
  coordinatorOnly: false,
  kind: "duet",
  createdAt: DateTime.formatIso(DateTime.makeUnsafe("2026-11-24")),
  updatedAt: DateTime.formatIso(DateTime.makeUnsafe("2026-11-24")),
  archivedAt: null,
} satisfies Captain;
const threadRef = { environmentId, threadId: captain.primaryThreadId };
const childThreadId = ThreadId.make("thread:fix-checkout");

function fixCheckoutThread({ needsInput = true }: { readonly needsInput?: boolean } = {}) {
  return makeThreadFixture({
    id: childThreadId,
    environmentId,
    projectId: ProjectId.make("project"),
    title: "Fix checkout",
    branch: "fix/checkout",
    worktreePath: "/workspace/fix-checkout",
    updatedAt: "2100-01-01T00:00:00.000Z",
    hasPendingUserInput: needsInput,
    lineage: {
      rootThreadId: captain.primaryThreadId,
      parentThreadId: captain.primaryThreadId,
      relationshipToParent: "subagent",
    },
  });
}

function delegatedTask(
  status: OrchestrationV2Subagent["status"],
  result: string,
): OrchestrationV2Subagent {
  const now = DateTime.makeUnsafe("2100-01-01T00:00:00.000Z");
  return {
    id: NodeId.make(`agent-${status}`),
    threadId: captain.primaryThreadId,
    runId: null,
    parentNodeId: NodeId.make("parent"),
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId,
    nativeTaskRef: null,
    prompt: "Fix checkout",
    title: "Fix checkout",
    model: null,
    status,
    result,
    startedAt: now,
    completedAt: status === "running" ? null : now,
    updatedAt: now,
  };
}

function remoteHistoryTask(
  title = "Paged remote Solo",
  remoteThreadId = ThreadId.make("remote-solo"),
): OrchestrationV2Subagent {
  const now = DateTime.makeUnsafe("2100-01-01T00:00:00.000Z");
  return {
    ...delegatedTask("completed", "Remote result"),
    id: NodeId.make(`remote-${title}`),
    childThreadId: null,
    title,
    remoteChild: {
      environmentId: EnvironmentId.make("remote-env"),
      threadId: remoteThreadId,
      label: "Remote VM",
    },
    startedAt: now,
    completedAt: now,
    updatedAt: now,
  };
}

function routine(
  id: string,
  title: string,
  enabled: boolean,
  schedule: ScheduledTask["schedule"] = { type: "interval", everyMs: 60_000 },
): ScheduledTask {
  return {
    id: ScheduledTaskId.make(id),
    title,
    prompt: `${title} prompt`,
    enabled,
    schedule,
    projectId: ProjectId.make("project"),
    threadId: captain.primaryThreadId,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z",
    nextRunAt: "2026-11-25T09:00:00.000Z",
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
}

function resetState() {
  state.duetShell = false;
  state.historySupported = true;
  state.historyPages = {};
  state.historyCursors = [];
  state.historyInputs = [];
  state.historyScopes = [];
  state.historyCache = new Map();
  state.historyPending = false;
  state.historyError = null;
  state.environments = {};
  state.linkedEnvironments = new Map();
  state.assignments = null;
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  state.captains = { captains: [captain], documents: [], memories: [] };
  state.parent = makeThreadFixture({
    id: captain.primaryThreadId,
    environmentId,
    projectId: ProjectId.make("project"),
    title: "Maria",
  });
  state.children = [fixCheckoutThread()];
  state.subagents = [];
  state.assetResources = [];
  state.scheduledTasks = [];
  state.startTurn.mockReset();
  state.startTurn.mockResolvedValue({ _tag: "Success", value: {} });
  state.runNow.mockReset().mockReturnValue(Effect.succeed({}));
  state.setEnabled.mockReset().mockReturnValue(Effect.succeed({}));
  state.deleteTask.mockReset().mockReturnValue(Effect.succeed({}));
}

it("shows Captain tasks with their status and workspace detail", async () => {
  resetState();
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
  );

  await expect.element(screen.getByText("Tasks in #Maria")).toBeVisible();
  await expect
    .element(screen.getByRole("tab", { name: "Today" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("tab", { name: "All" })).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Scheduled" })).toBeVisible();
  await expect.element(screen.getByText("Fix checkout")).toBeVisible();
  await expect.element(screen.getByText("Needs input")).toBeVisible();
  await expect.element(screen.getByText("fix/checkout")).toBeVisible();
});

it("wraps a working task's status text in the shine element under the Duet theme", async () => {
  resetState();
  state.duetShell = true;
  state.children = [
    makeThreadFixture({
      id: childThreadId,
      environmentId,
      projectId: ProjectId.make("project"),
      title: "Fix checkout",
      branch: "fix/checkout",
      updatedAt: "2100-01-01T00:00:00.000Z",
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      lineage: {
        rootThreadId: captain.primaryThreadId,
        parentThreadId: captain.primaryThreadId,
        relationshipToParent: "subagent",
      },
    }),
  ];
  {
    await using screen = await render(
      <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
    );
    await expect.element(screen.getByText("Working")).toBeVisible();
    expect(screen.container.querySelector(".working-status-shine")?.textContent).toBe("Working");
  }

  state.duetShell = false;
  state.historySupported = true;
  state.historyPages = {};
  state.historyCursors = [];
  {
    await using screen = await render(
      <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
    );
    await expect.element(screen.getByText("Working")).toBeVisible();
    expect(screen.container.querySelector(".working-status-shine")).toBeNull();
  }
});

it("shows a finished local task's result image and never shows one while it is working", async () => {
  resetState();
  state.children = [fixCheckoutThread({ needsInput: false })];
  const result = "Done.\n\n![result](screenshots/result.png)";
  state.subagents = [delegatedTask("completed", result)];
  {
    await using screen = await render(
      <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
    );
    await expect.element(screen.getByText("Fix checkout")).toBeVisible();
    await expect.element(screen.getByText("Ready for you")).toBeVisible();

    const row = screen.getByRole("button", { name: /Fix checkout/ }).query();
    expect(row?.querySelectorAll("img")).toHaveLength(1);
    expect(row?.querySelector("img")?.getAttribute("src")).toBe("https://assets.test/preview.png");
    expect(state.assetResources[0]).toEqual({
      _tag: "media-file",
      threadId: childThreadId,
      path: "/workspace/fix-checkout/screenshots/result.png",
      hostOnly: true,
    });
  }

  state.subagents = [delegatedTask("running", result)];
  state.assetResources = [];
  {
    await using screen = await render(
      <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
    );
    await expect.element(screen.getByText("Fix checkout")).toBeVisible();
    await expect.element(screen.getByText("Working")).toBeVisible();

    const row = screen.getByRole("button", { name: /Fix checkout/ }).query();
    expect(row?.querySelectorAll("img")).toHaveLength(0);
    expect(state.assetResources).toEqual([]);
  }
});

it("queues a quick task as a user turn on the Captain primary thread", async () => {
  resetState();
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
  );
  const input = screen.getByRole("textbox", { name: "Add a task..." });

  await userEvent.type(input, "Review the release{Enter}");

  expect(state.startTurn).toHaveBeenCalledWith({
    environmentId,
    input: expect.objectContaining({
      threadId: captain.primaryThreadId,
      dispatchMode: "queue",
      message: expect.objectContaining({ role: "user", text: "Review the release" }),
    }),
  });
  await expect.element(input).toHaveValue("");
});

it("runs an existing recap from the Scheduled tab", async () => {
  resetState();
  const brief = routine("captain-morning-brief:maria", "Recap for Maria", true, {
    type: "fixed_time",
    timeOfDay: "08:00",
  });
  const lastRunError = "No text generation provider is available.";
  state.scheduledTasks = [{ ...brief, lastRunStatus: "failed", lastRunError }];
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
  );

  await userEvent.click(screen.getByRole("tab", { name: "Scheduled" }));
  await expect.element(screen.getByRole("alert")).toHaveTextContent(lastRunError);
  await userEvent.click(screen.getByRole("button", { name: "Run now" }));

  await vi.waitFor(() =>
    expect(state.runNow).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      environmentId,
      input: { id: brief.id },
    }),
  );
});

it("runs, pauses and resumes routines from their row actions", async () => {
  resetState();
  const enabled = routine("routine-enabled", "Weekly review", true);
  const paused = routine("routine-paused", "Paused digest", false);
  state.scheduledTasks = [enabled, paused];
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
  );

  await userEvent.click(screen.getByRole("tab", { name: "Scheduled" }));
  await userEvent.click(screen.getByRole("button", { name: "Actions for Weekly review" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Run now" }));
  await vi.waitFor(() =>
    expect(state.runNow).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      environmentId,
      input: { id: enabled.id },
    }),
  );

  await userEvent.click(screen.getByRole("button", { name: "Actions for Weekly review" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Pause" }));
  await vi.waitFor(() =>
    expect(state.setEnabled).toHaveBeenCalledWith(expect.anything(), {
      environmentId,
      input: { id: enabled.id, enabled: false },
    }),
  );

  await userEvent.click(screen.getByRole("button", { name: "Actions for Paused digest" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Resume" }));
  await vi.waitFor(() =>
    expect(state.setEnabled).toHaveBeenCalledWith(expect.anything(), {
      environmentId,
      input: { id: paused.id, enabled: true },
    }),
  );
});

it("notes that routines do not run while the Captain is archived", async () => {
  resetState();
  state.captains = {
    captains: [{ ...captain, archivedAt: "2026-11-24T12:00:00.000Z" }],
    documents: [],
    memories: [],
  };
  state.scheduledTasks = [routine("routine-enabled", "Weekly review", true)];
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
  );

  await userEvent.click(screen.getByRole("tab", { name: "Scheduled" }));

  await expect
    .element(screen.getByText("Routines don't run while this Duet is archived."))
    .toBeVisible();
});

it("renders the right-panel add-surface button in its header when panel tabs are hidden, and hides the duplicate header when tabs show", async () => {
  resetState();
  {
    await using screen = await render(
      <PanelTabSlotsContext
        value={{
          breadcrumb: null,
          actions: null,
          registerActions: () => () => {},
          showPanelTabs: false,
          addSurfaceButton: <button type="button">Add panel</button>,
        }}
      >
        <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />
      </PanelTabSlotsContext>,
    );
    await expect.element(screen.getByText("Tasks in #Maria")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Add panel" })).toBeVisible();
  }
  {
    await using screen = await render(
      <PanelTabSlotsContext
        value={{
          breadcrumb: null,
          actions: null,
          registerActions: () => () => {},
          showPanelTabs: true,
          addSurfaceButton: null,
        }}
      >
        <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />
      </PanelTabSlotsContext>,
    );
    await expect.element(screen.getByText("Tasks in #Maria")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("tab", { name: "Today" })).toBeVisible();
  }
});

it("refreshes a fresh cached history page after reset with the stable Duet id", async () => {
  resetState();
  state.children = [];
  state.historyPages = {
    first: { subagents: [], nextCursor: null, hasMore: false },
  };
  {
    await using firstScreen = await render(
      <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
    );
    await firstScreen.getByRole("tab", { name: "All" }).click();
    await expect
      .element(firstScreen.getByText("No delegated tasks yet.", { exact: true }))
      .toBeVisible();
  }

  const currentThreadId = ThreadId.make("captain:maria:1");
  state.captains = {
    captains: [
      {
        ...captain,
        primaryThreadId: currentThreadId,
        earlierThreadIds: [captain.primaryThreadId],
      },
    ],
    documents: [],
    memories: [],
  };
  state.parent = makeThreadFixture({
    id: currentThreadId,
    environmentId,
    projectId: ProjectId.make("project"),
    title: "Maria",
  });
  state.historyPages = {
    first: {
      subagents: [{ ...remoteHistoryTask(), threadId: captain.primaryThreadId }],
      nextCursor: null,
      hasMore: false,
    },
  };

  await using screen = await render(
    <CaptainTasksDrawer
      threadRef={{ environmentId, threadId: currentThreadId }}
      onClose={() => {}}
    />,
  );
  await screen.getByRole("tab", { name: "All" }).click();
  await screen.getByRole("button", { expanded: false }).click();

  await expect.element(screen.getByText("Paged remote Solo", { exact: true })).toBeVisible();
  expect(state.historyInputs.length).toBeGreaterThan(1);
  for (const input of state.historyInputs) {
    expect(input).toMatchObject({ captainId: captain.id, cursor: null, limit: 100 });
  }
});

it("pages earlier-conversation remote delegation history into All", async () => {
  resetState();
  state.children = [];
  const currentThreadId = ThreadId.make("captain:maria:1");
  const resetCaptain = {
    ...captain,
    primaryThreadId: currentThreadId,
    earlierThreadIds: [captain.primaryThreadId],
  };
  state.captains = { captains: [resetCaptain], documents: [], memories: [] };
  state.parent = makeThreadFixture({
    id: currentThreadId,
    environmentId,
    projectId: ProjectId.make("project"),
    title: "Maria",
  });
  state.subagents = [];
  const remoteTask = {
    ...remoteHistoryTask(),
    threadId: captain.primaryThreadId,
  } satisfies OrchestrationV2Subagent;
  state.historyPages = {
    first: { subagents: [], nextCursor: "cursor-2", hasMore: true },
    "cursor-2": { subagents: [remoteTask], nextCursor: null, hasMore: false },
  };

  await using screen = await render(
    <CaptainTasksDrawer
      threadRef={{ environmentId, threadId: currentThreadId }}
      onClose={() => {}}
    />,
  );
  await screen.getByRole("tab", { name: "All" }).click();
  await expect.element(screen.getByRole("button", { name: "Load more" })).toBeVisible();
  await expect
    .element(screen.getByText("No delegated tasks yet.", { exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Load more" }).click();
  await screen.getByRole("button", { expanded: false }).click();
  await expect.element(screen.getByText("Paged remote Solo", { exact: true })).toBeVisible();
  expect(state.historyCursors).toContain(null);
  expect(state.historyCursors).toContain("cursor-2");
});

it("opens a directly paired historical linked Solo on its environment without a server link", async () => {
  resetState();
  state.children = [];
  state.environments = {
    "remote-env": { label: "Remote VM", connection: { phase: "connected" } },
  };
  state.linkedEnvironments = new Map();
  state.historyPages = {
    first: { subagents: [remoteHistoryTask()], nextCursor: null, hasMore: false },
  };
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
    { router: "/environment/captain%3Amaria%3A0" },
  );

  await screen.getByRole("tab", { name: "All" }).click();
  await screen.getByRole("button", { expanded: false }).click();
  await screen.getByRole("button", { name: /Paged remote Solo/ }).click();

  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/remote-env/remote-solo"),
  );
  expect(state.linkedEnvironments.size).toBe(0);
  expect(state.historyInputs[0]).toMatchObject({ captainId: captain.id, cursor: null });
});

it("reads a historical linked Solo through the delegating environment when there is no direct pairing", async () => {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1920, 900);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
  };
  resetState();
  state.children = [];
  state.environments = {};
  state.linkedEnvironments = new Map([["remote-env", "Remote VM"]]);
  state.historyPages = {
    first: { subagents: [remoteHistoryTask()], nextCursor: null, hasMore: false },
  };
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
  );

  await screen.getByRole("tab", { name: "All" }).click();
  await screen.getByRole("button", { expanded: false }).click();
  await screen.getByRole("button", { name: /Paged remote Solo/ }).click();

  const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
  expect(panel.surfaces[0]).toMatchObject({
    kind: "linked-thread",
    viaEnvironmentId: environmentId,
    environmentId: "remote-env",
    threadId: "remote-solo",
  });
});

it("shows first-page loading in Today instead of calling recent history empty", async () => {
  resetState();
  state.children = [];
  state.historyPending = true;
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
  );

  await screen.getByRole("tab", { name: "Today" }).click();
  await expect.element(screen.getByText("Loading delegated tasks…")).toBeVisible();
  await expect
    .element(screen.getByText("No recent tasks.", { exact: true }))
    .not.toBeInTheDocument();
});

it("shows a first-page loading state in All instead of calling history empty", async () => {
  resetState();
  state.children = [];
  state.historyPending = true;
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
  );

  await screen.getByRole("tab", { name: "All" }).click();

  await expect.element(screen.getByText("Loading delegated tasks…")).toBeVisible();
  await expect
    .element(screen.getByText("No delegated tasks yet.", { exact: true }))
    .not.toBeInTheDocument();
});

it("keeps failed partial delegated history distinct from genuine empty history", async () => {
  resetState();
  state.children = [];
  state.historyError = "The environment request failed.";
  state.historyPages = {
    first: { subagents: [remoteHistoryTask()], nextCursor: null, hasMore: false },
  };
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
  );

  await screen.getByRole("tab", { name: "All" }).click();
  await screen.getByRole("button", { expanded: false }).click();

  await expect.element(screen.getByText("Paged remote Solo", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("Some older delegated tasks are not available from this server."))
    .toBeVisible();
  await expect
    .element(screen.getByText("No delegated tasks yet.", { exact: true }))
    .not.toBeInTheDocument();
});

it("marks delegated history incomplete when the server cannot page it", async () => {
  resetState();
  state.children = [];
  state.historySupported = false;
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
  );
  await screen.getByRole("tab", { name: "All" }).click();
  await expect
    .element(screen.getByText("Some older delegated tasks are not available from this server."))
    .toBeVisible();
  await expect
    .element(screen.getByText("No delegated tasks yet.", { exact: true }))
    .not.toBeInTheDocument();
});

it("shows durable assignment states, including remote work the shells cannot see", async () => {
  resetState();
  state.children = [fixCheckoutThread({ needsInput: false })];
  const summary = {
    id: "task:fix-checkout",
    captainId: captain.id,
    ownerEnvironmentId: environmentId,
    sourceThreadId: captain.primaryThreadId,
    receiptKey: null,
    destinationProjection: false,
    environmentId,
    threadId: childThreadId,
    runId: null,
    title: "Fix checkout",
    delivery: "destination_accepted",
    execution: "completed",
    settlement: "result_produced",
    statusAvailable: true,
    pendingRequest: null,
    updatedAt: "2100-01-01T00:00:00.000Z",
  } satisfies CaptainAssignmentSummary;
  const remote = {
    ...summary,
    id: "route:deploy-docs",
    receiptKey: "route:deploy-docs",
    environmentId: EnvironmentId.make("remote-env"),
    threadId: ThreadId.make("remote-deploy"),
    title: "Deploy docs",
    execution: "running",
    settlement: "none",
    statusAvailable: false,
  } satisfies CaptainAssignmentSummary;
  const old = "2000-01-15T12:00:00.000Z";
  const unlinkedFailure = {
    ...remote,
    id: "route:rejected",
    receiptKey: "route:rejected",
    threadId: null,
    title: "Rejected remote Solo",
    delivery: "rejected",
    execution: "failed",
    updatedAt: old,
  } satisfies CaptainAssignmentSummary;
  state.subagents = [
    {
      ...delegatedTask("failed", "Could not finish"),
      title: "Old local Solo",
      childThreadId: ThreadId.make("old-local"),
      completedAt: DateTime.makeUnsafe(old),
      updatedAt: DateTime.makeUnsafe(old),
    },
  ];
  state.assignments = indexCaptainAssignments([
    {
      environmentId,
      page: { assignments: [summary, remote, unlinkedFailure], nextCursor: null },
      connected: true,
    },
  ]);
  await using screen = await render(
    <CaptainTasksDrawer threadRef={threadRef} onClose={() => {}} />,
  );
  await userEvent.click(screen.getByRole("tab", { name: "Today" }));
  await expect.element(screen.getByText("Result ready for review")).toBeVisible();
  await expect.element(screen.getByText("Deploy docs")).toBeVisible();
  // Its machine reports no live status here, so it reads as unknown, not done or idle.
  await expect.element(screen.getByText("Offline, status unknown")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Ready for you");
  expect(screen.container.textContent).not.toContain("Resolved");
  await expect.element(screen.getByText("Rejected remote Solo")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Old local Solo")).not.toBeInTheDocument();

  await screen.getByRole("tab", { name: "All" }).click();
  const historyGroup = screen.getByRole("button", { name: /2000/, expanded: false });
  await expect.element(historyGroup).toBeVisible();
  expect(historyGroup.element().textContent).toContain("·2");
  await historyGroup.click();
  await expect
    .element(screen.getByRole("button", { name: /Old local Solo.*Failed/ }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Rejected remote Solo.*Failed/ }))
    .toBeVisible();
});
