import "~/index.css";
import {
  CaptainId,
  CaptainMemoryId,
  EnvironmentId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  type Captain,
  type CaptainDocument,
  type CaptainSnapshot,
  type FleetChorusStatus,
  type ScheduledTask,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import {
  selectCaptainAssignments,
  type CaptainAssignmentIndex,
} from "@t3tools/client-runtime/state/captains";

import { act, render } from "../../../test/render";
import { setDuetShellForTest } from "../../../test/duetShell";
import { makeThreadFixture } from "../../test-fixtures";
import { setAppearanceMode, setTheme } from "../../hooks/useTheme";

const environmentId = EnvironmentId.make("environment");
const at = DateTime.formatIso(DateTime.makeUnsafe("2026-11-24"));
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
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
} satisfies Captain;
const document = (name: CaptainDocument["name"], content: string) =>
  ({
    captainId: captain.id,
    name,
    content,
    revision: 2,
    updatedAt: "2026-11-25T10:30:00.000Z",
  }) satisfies CaptainDocument;
const snapshot = {
  captains: [captain],
  documents: [
    document("NOTES.md", "Check the release."),
    document("DIGEST.md", "# Today\n\nShipped the release candidate."),
  ],
  memories: [
    {
      captainId: captain.id,
      id: CaptainMemoryId.make("small"),
      text: "Keep the patch small.",
      essential: false,
      userControlled: true,
      createdAt: at,
      updatedAt: at,
    },
  ],
} satisfies CaptainSnapshot;
const childThreadId = ThreadId.make("review-release");
const approvalId = RuntimeRequestId.make("maria-approval");
const primaryShell = {
  ...makeThreadFixture({ environmentId, id: captain.primaryThreadId, title: "Maria" }),
  hasPendingApprovals: true,
  pendingRequestId: approvalId,
};
const shells = [
  primaryShell,
  {
    ...makeThreadFixture({
      environmentId,
      id: childThreadId,
      title: "Review release",
      lineage: {
        rootThreadId: captain.primaryThreadId,
        parentThreadId: captain.primaryThreadId,
        relationshipToParent: "subagent",
      },
      updatedAt: "2026-11-25T09:00:00.000Z",
    }),
    runtime: {
      status: "running" as const,
      activeRunId: RunId.make("review-release-run"),
      providerInstanceId: primaryShell.providerInstanceId,
      providerName: null,
      lastError: null,
      updatedAt: "2026-11-25T09:00:00.000Z",
    },
  },
];
const scheduledTask = {
  id: ScheduledTaskId.make("weekly-review"),
  title: "Weekly review",
  prompt: "Review the week.",
  enabled: false,
  schedule: { type: "fixed_time", timeOfDay: "09:00" },
  projectId: shells[0]!.projectId,
  threadId: captain.primaryThreadId,
  workspaceStrategy: { type: "root" },
  modelSelection: shells[0]!.modelSelection,
  runtimeMode: shells[0]!.runtimeMode,
  interactionMode: shells[0]!.interactionMode,
  createdBy: { type: "user" },
  creationSource: "web",
  createdAt: at,
  updatedAt: at,
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: null,
  lastRunError: null,
  runCount: 0,
} as unknown as ScheduledTask;

const openThread = vi.hoisted(() => vi.fn());
const atomCommand = vi.hoisted(() => ({
  calls: vi.fn(),
  result: { _tag: "Success" as const, value: undefined },
}));
const fixture = vi.hoisted(() => ({
  connected: true,
  canOperate: true,
  captains: [] as Captain[],
  fleetStatus: null as FleetChorusStatus | null,
  snapshots: new Map<string, CaptainSnapshot>(),
  shells: null as ReadonlyArray<unknown> | null,
  assignments: null as CaptainAssignmentIndex | null,
  duetNavigation: false,
  subagents: new Map<string, ReadonlyArray<unknown>>(),
}));
vi.mock(import("../../hooks/useNowMinute"), () => ({
  useNowMinute: () => "2026-11-25T11:00",
}));
vi.mock(import("../../hooks/useDeadline"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNowAfter: () => Date.parse("2026-11-25T11:00:00Z"),
}));
const openLinked = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: ((id: string | null) =>
    id === environmentId
      ? {
          connection: { phase: "connected" },
          label: "Build team's Mac Studio",
          serverConfig: { environment: { platform: { os: "darwin", machine: "mac-studio" } } },
        }
      : null) as typeof import("../../state/environments").useEnvironment,
  useConnectedEnvironmentIds: () => (fixture.connected ? [environmentId, studio] : [studio]),
}));
vi.mock(import("../../hooks/useDuetNavigation"), () => ({
  useDuetNavigation: () => fixture.duetNavigation,
}));
vi.mock(import("../../state/linkedThreadView"), async (importOriginal) => ({
  ...(await importOriginal()),
  useLinkedThreadOpener: (panel, thread, title, options) =>
    thread === undefined
      ? null
      : {
          mode: "linked" as const,
          open: openLinked,
          ...(options?.offerLinkedPanel
            ? { panelTarget: { ...thread, viaEnvironmentId: panel.environmentId, title } }
            : {}),
        },
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => fixture.canOperate,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: { readonly label: string }) => async (value: unknown) => {
    atomCommand.calls({ label: command.label, value });
    return atomCommand.result;
  }) as never,
}));
vi.mock(import("./captainNavigation"), async (original) => {
  const actual = await original();
  return {
    useOpenCaptainThread: (placement) => {
      const navigate = actual.useOpenCaptainThread(placement);
      return useLayoutPane().paneId === null ? openThread : navigate;
    },
  };
});
vi.mock(import("./captainsDirectory"), () => ({
  useCaptainEnvironments: () => ({ supporting: [], key: "", results: [] }),
  useFleetChorus: () =>
    fixture.fleetStatus === null
      ? null
      : { viaEnvironmentId: environmentId, status: fixture.fleetStatus },
  useCaptainDestinations: () => ({ destinations: [], destination: undefined }),
  useCaptainAssignments: () => fixture.assignments,
  useCaptainsDirectory: () => ({
    environments: [{ environmentId, label: "Local", loading: false, captains: fixture.captains }],
    shells: (fixture.shells ?? shells) as typeof shells,
  }),
}));
vi.mock(import("./useCaptain"), async (importOriginal) => ({
  ...(await importOriginal()),
  useCaptains: (_environmentId: unknown, captainId?: string) => ({
    data: (captainId === undefined ? undefined : fixture.snapshots.get(captainId)) ?? null,
    dataUpdatedAt: 0,
    error: null,
    failure: null,
    isPending: true,
    isSuccess: true,
    refresh: () => {},
  }),
}));
vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useQuietThreadProjection: (ref: { threadId: string } | null) =>
    ({
      projection: { subagents: ref === null ? [] : (fixture.subagents.get(ref.threadId) ?? []) },
    }) as never,
}));
vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: () =>
    ({
      data: { tasks: [scheduledTask] },
      dataUpdatedAt: 0,
      error: null,
      failure: null,
      isPending: false,
      isSuccess: true,
      refresh: () => {},
    }) as never,
}));

import { selectFocusedWorkspace, selectFocusedPane } from "../../layout/layoutModel";
import { useLayoutPane, LayoutPaneContext } from "../../layout/layoutPaneContext";
import { useLayoutSurfaceSync } from "../../layout/surfaceSync";
import { setLayoutStripViewportWidth, useLayoutStore } from "../../layout/layoutStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { CaptainsWorkspace } from "./CaptainsWorkspace";

const threadRef = { environmentId, threadId: captain.primaryThreadId };

function useFixture(captains: Captain[], snapshots: Map<string, CaptainSnapshot>) {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  setLayoutStripViewportWidth(1100);
  fixture.captains = captains;
  fixture.snapshots = snapshots;
  fixture.canOperate = true;
  atomCommand.calls.mockClear();
  atomCommand.result = { _tag: "Success", value: undefined };
  openThread.mockClear();
  return {
    [Symbol.dispose]() {
      setLayoutStripViewportWidth(0);
      fixture.connected = true;
      fixture.canOperate = true;
      fixture.captains = [];
      fixture.fleetStatus = null;
      fixture.snapshots = new Map();
      fixture.shells = null;
      fixture.assignments = null;
      fixture.duetNavigation = false;
      fixture.subagents = new Map();
      openLinked.mockClear();
    },
  };
}

async function activate(locator: Locator) {
  (locator.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
}

function expectSolo(owner: Captain, threadId: string, host = environmentId) {
  const parent = { environmentId, threadId: owner.primaryThreadId };
  expect(openThread).toHaveBeenLastCalledWith(parent);
  const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, parent);
  expect(panel.isOpen).toBe(true);
  expect(panel.surfaces).toMatchObject([
    host === environmentId
      ? { kind: "thread", threadId }
      : { kind: "linked-thread", viaEnvironmentId: environmentId, environmentId: host, threadId },
  ]);
  expect(panel.activeSurfaceId).toBe(panel.surfaces[0]!.id);
  expect(panel.lineageThreadSurfaceId).toBe(panel.activeSurfaceId);
}

const detailsOpen = (ref: typeof threadRef) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).activeSurfaceId ===
  "captain-brief";

it("lays out Duets, active work and a markdown brief, and opens cards in the conversation", async () => {
  using _fixture = useFixture([captain], new Map([[captain.id, snapshot]]));
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect
    .element(screen.getByRole("heading", { name: /^Good (morning|afternoon|evening)$/ }))
    .toBeVisible();
  await expect.element(screen.getByText("1 Duet working")).toBeVisible();
  await expect.element(screen.getByText("1 task running")).toBeVisible();
  await expect.element(screen.getByText("1 needs you")).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Needs you" })).toBeVisible();
  await expect.element(screen.getByText("Review release")).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Today" })).toBeVisible();
  await expect.element(screen.getByText(/Shipped the release candidate\./)).toBeVisible();

  await activate(screen.getByRole("button", { name: "Open Maria, 1 running" }));
  expect(openThread).toHaveBeenLastCalledWith(threadRef);

  openThread.mockClear();
  await activate(screen.getByRole("button", { name: /^Review release/ }));
  expectSolo(captain, childThreadId);

  openThread.mockClear();
  await activate(screen.getByRole("button", { name: "Review" }));
  expect(openThread).toHaveBeenLastCalledWith(threadRef, approvalId);

  openThread.mockClear();
  await activate(screen.getByRole("button", { name: "Open Maria's conversation" }));
  expect(openThread).toHaveBeenCalledWith(threadRef);
});

it("previews two brief items and collects Duets without a brief", async () => {
  const iris = {
    ...captain,
    id: CaptainId.make("iris"),
    primaryThreadId: ThreadId.make("captain:iris:0"),
    name: "Iris",
    role: "",
  } satisfies Captain;
  const irisRef = { environmentId, threadId: iris.primaryThreadId };
  const withDigest = (owner: Captain, digest: string): CaptainSnapshot => ({
    captains: [owner],
    documents: [{ ...document("DIGEST.md", digest), captainId: owner.id }],
    memories: [],
  });
  using _fixture = useFixture(
    [captain, iris],
    new Map([
      [
        captain.id,
        withDigest(
          captain,
          "## New\n- Item 1\n- Item 2\n- Item 3\n- Item 4\n- Item 5 [PR #15](https://github.com/o/r/pull/15)",
        ),
      ],
      [iris.id, withDigest(iris, "")],
    ]),
  );
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect.element(screen.getByText("Item 1")).toBeVisible();
  await expect.element(screen.getByText("Item 2")).toBeVisible();
  await expect.element(screen.getByText("Item 4")).not.toBeInTheDocument();
  const more = screen.getByRole("button", { name: "Show 3 more" });
  await expect.element(more).toHaveAttribute("aria-expanded", "false");

  await activate(more);
  await expect.element(screen.getByText("Item 4")).toBeVisible();
  await expect.element(screen.getByText(/Item 5/)).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "PR #15" })).toBeVisible();
  const fewer = screen.getByRole("button", { name: "Show fewer" });
  await expect.element(fewer).toHaveAttribute("aria-expanded", "true");
  await activate(fewer);
  await expect.element(screen.getByText("Item 4")).not.toBeInTheDocument();

  await expect.element(screen.getByRole("article", { name: "Iris" })).not.toBeInTheDocument();
  await expect.element(screen.getByText("No recap yet")).toBeVisible();
  // The recap lives in the Duet's details, so setting it up opens them.
  await activate(screen.getByRole("button", { name: "Set up the recap for Iris" }));
  expect(openThread).toHaveBeenLastCalledWith(irisRef);
  expect(detailsOpen(irisRef)).toBe(true);
});

it("folds older recaps into a pill and keeps links in their sentence", async () => {
  using _fixture = useFixture(
    [captain],
    new Map([
      [
        captain.id,
        {
          ...snapshot,
          documents: [
            {
              ...document(
                "DIGEST.md",
                "## New\n- One\n- Two\n- Three\n- Four with refs [A](https://x/a) [B](https://x/b) [C](https://x/c)",
              ),
              updatedAt: "2026-10-01T00:00:00.000Z",
            },
          ],
        },
      ],
    ]),
  );
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect.element(screen.getByText("One")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Earlier")).toBeVisible();
  const older = screen.getByRole("button", { name: /^Maria\s*(Sep 30|Oct 1)$/ });
  await expect.element(older).toHaveAttribute("aria-expanded", "false");
  await activate(older);
  await expect.element(older).toHaveAttribute("aria-expanded", "true");
  await activate(screen.getByRole("button", { name: "Show 2 more" }));
  await expect.element(screen.getByText(/Four with refs/)).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "C" }))
    .toHaveAttribute("href", "https://x/c");
  // The links stay in the sentence they end, not in a column beside it.
  const sentence = (screen.getByText(/Four with refs/).element() as HTMLElement).closest("p")!;
  expect(sentence.querySelectorAll("a")).toHaveLength(3);
  await activate(screen.getByRole("button", { name: "Open Maria's conversation" }));
  expect(openThread).toHaveBeenLastCalledWith(threadRef);
});

it("labels machine and Duet groups in a Chorus recap", async () => {
  const chorus = {
    ...captain,
    id: CaptainId.make("chorus"),
    primaryThreadId: ThreadId.make("captain:chorus:0"),
    name: "Chorus",
    kind: "chorus" as const,
  } satisfies Captain;
  const chorusSnapshot = {
    ...snapshot,
    captains: [chorus],
    documents: [
      {
        ...document(
          "DIGEST.md",
          "## New\n\n**Mac Studio**\n\n**Maria**\n- Review the release.\n\n**Build box**\n- Machine unreachable: offline",
        ),
        captainId: chorus.id,
      },
    ],
  } satisfies CaptainSnapshot;
  using _fixture = useFixture([chorus], new Map([[chorus.id, chorusSnapshot]]));
  fixture.fleetStatus = {
    state: "ready",
    home: { environmentId, threadId: chorus.primaryThreadId, label: "Local" },
    localHome: true,
    conflictingHomes: [],
    updatedAt: at,
  };
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect.element(screen.getByText("Mac Studio")).toBeVisible();
  await expect.element(screen.getByText("Maria")).toBeVisible();
  await expect.element(screen.getByText(/Review the release/)).toBeVisible();
  await expect.element(screen.getByText(/Machine unreachable: offline/)).toBeVisible();
});

it("marks an idle Duet Done while its latest reply is unseen", async () => {
  using _fixture = useFixture([captain], new Map([[captain.id, snapshot]]));
  fixture.shells = [
    {
      ...primaryShell,
      hasPendingApprovals: false,
      lastVisitedAt: "2026-11-25T08:00:00.000Z",
      latestRun: {
        runId: RunId.make("maria-run"),
        status: "completed" as const,
        requestedAt: null,
        startedAt: null,
        completedAt: "2026-11-25T09:00:00.000Z",
        assistantMessageId: null,
      },
    },
  ];
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });
  const card = screen.getByRole("button", { name: "Open Maria, Done" });
  await expect.element(card).toBeVisible();
  await expect.element(card.getByText("Done", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("list", { name: "Idle Duets" }))
    .toContainElement(card.element() as HTMLElement);
  await expect.element(screen.getByText("No Duet is working right now.")).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Needs you" })).not.toBeInTheDocument();
});

const studio = EnvironmentId.make("studio");
const assignment = (id: string, settlement: "none" | "result_produced") => ({
  id,
  captainId: captain.id,
  ownerEnvironmentId: environmentId,
  sourceThreadId: captain.primaryThreadId,
  receiptKey: null,
  destinationProjection: false,
  environmentId: settlement === "none" ? studio : environmentId,
  threadId: ThreadId.make(`worker-${id}`),
  runId: RunId.make(`run-${id}`),
  title: settlement === "none" ? "Patch on the Studio" : `Result ${id}`,
  delivery: "destination_accepted" as const,
  execution: settlement === "none" ? ("blocked" as const) : ("completed" as const),
  settlement,
  statusAvailable: true,
  pendingRequest:
    settlement === "none"
      ? { id: RuntimeRequestId.make("studio-approval"), kind: "command" as const }
      : null,
  updatedAt: "2026-11-25T10:00:00.000Z",
});

it("opens a linked-only worker's request through the Duet host and marks a partial count", async () => {
  using _fixture = useFixture([captain], new Map([[captain.id, snapshot]]));
  fixture.duetNavigation = true;
  fixture.shells = [{ ...primaryShell, hasPendingApprovals: false, pendingRequestId: null }];
  fixture.assignments = selectCaptainAssignments([
    {
      environmentId,
      connected: true,
      page: {
        assignments: [assignment("remote", "none"), assignment("one", "result_produced")],
        nextCursor: { open: true, updatedAt: "2026-11-25T10:00:00.000Z", id: "one" },
        attentionTruncated: true,
      },
    },
  ]);
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect.element(screen.getByText("2+ need you")).toBeVisible();
  await expect.element(screen.getByText("Result one").first()).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Show older results" })).toBeVisible();
  await activate(screen.getByRole("button", { name: "Review" }));
  expect(openLinked).toHaveBeenCalledWith("main");
  expect(openThread).not.toHaveBeenCalled();
});

const duet = (name: string, kind: Captain["kind"] = "duet") =>
  ({
    ...captain,
    id: CaptainId.make(name.toLowerCase()),
    primaryThreadId: ThreadId.make(`captain:${name.toLowerCase()}:0`),
    name,
    role: "",
    kind,
  }) satisfies Captain;
const runningChild = (
  owner: Captain,
  id: string,
  overrides: Partial<ReturnType<typeof makeThreadFixture>> = {},
) => ({
  ...makeThreadFixture({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    lineage: {
      rootThreadId: owner.primaryThreadId,
      parentThreadId: owner.primaryThreadId,
      relationshipToParent: "subagent",
    },
    updatedAt: "2026-11-25T09:00:00.000Z",
  }),
  runtime: {
    status: "running" as const,
    activeRunId: RunId.make(`${id}-run`),
    providerInstanceId: primaryShell.providerInstanceId,
    providerName: null,
    lastError: null,
    updatedAt: "2026-11-25T09:00:00.000Z",
  },
  ...overrides,
});
const workAssignment = (
  owner: Captain,
  id: string,
  execution: "running" | "queued",
  updatedAt = "2026-11-25T10:00:00.000Z",
) => ({
  ...assignment(id, "none"),
  captainId: owner.id,
  sourceThreadId: owner.primaryThreadId,
  environmentId,
  title: id,
  execution,
  pendingRequest: null,
  updatedAt,
});
it("replaces the overview and stale Details with the owner and the finished Solo transcript", async () => {
  using _fixture = useFixture([captain], new Map());
  fixture.shells = [];
  fixture.assignments = selectCaptainAssignments([
    {
      environmentId,
      connected: true,
      page: {
        nextCursor: null,
        assignments: [
          {
            ...workAssignment(captain, "Linked fix", "running"),
            environmentId: studio,
            execution: "completed",
          },
          { ...workAssignment(captain, "Local check", "running"), execution: "completed" },
        ],
      },
    },
  ]);
  const store = useLayoutStore.getState();
  using _layout = {
    [Symbol.dispose]() {
      useLayoutStore.setState({ layout: store.layout, singleViewPanes: store.singleViewPanes });
    },
  };
  store.reset();
  useLayoutStore.setState({ singleViewPanes: true });
  store.openTab({ kind: "captains", href: "/captains" });
  const paneId = selectFocusedPane(useLayoutStore.getState().layout)!.id;
  function Overview() {
    useLayoutSurfaceSync();
    const pane = useLayoutPane();
    return (
      <LayoutPaneContext value={{ ...pane, paneId }}>
        <CaptainsWorkspace />
      </LayoutPaneContext>
    );
  }
  await using screen = await render(<Overview />, { router: "/captains" });
  const previous = { environmentId, threadId: ThreadId.make("captain:previous:0") };
  await act(() => useRightPanelStore.getState().open(previous, "captain-brief"));
  store.focusPane(paneId);
  const columns = () => selectFocusedWorkspace(useLayoutStore.getState().layout).columns;
  await screen.getByRole("button", { name: /^Linked fix/ }).click();
  const active = () =>
    columns().map(
      ({ panes }) => panes[0]!.tabs.find(({ id }) => id === panes[0]!.activeTabId)?.content,
    );
  expect(active()).toMatchObject([
    { kind: "chat", target: { threadRef } },
    { kind: "surface", threadRef, surfaceId: expect.stringContaining("linked-thread:") },
  ]);
  const split = columns()[1]!.id;
  await screen.getByRole("button", { name: /^Local check/ }).click();
  expect(active()).toMatchObject([
    { kind: "chat", target: { threadRef } },
    { kind: "surface", threadRef, surfaceId: "thread:worker-Local check" },
  ]);
  expect(columns()[1]!.id).toBe(split);
});

it("orders finished work across Duets and opens each result on its own host", async () => {
  const iris = {
    ...captain,
    id: CaptainId.make("iris"),
    name: "Iris",
    primaryThreadId: ThreadId.make("captain:iris:0"),
  };
  const staleRefreshes = Array.from({ length: 5 }, (_, index) => {
    const owner = index < 3 ? captain : iris;
    return {
      ...workAssignment(
        owner,
        `Refreshed scratch ${index + 1}`,
        "running",
        `2026-11-25T10:5${index}:00.000Z`,
      ),
      execution: "completed" as const,
      terminalAt: "2026-11-01T11:00:00.000Z",
    };
  });
  using _fixture = useFixture([captain, iris], new Map([[captain.id, snapshot]]));
  fixture.shells = [];
  fixture.assignments = selectCaptainAssignments([
    {
      environmentId,
      connected: true,
      page: {
        nextCursor: null,
        assignments: [
          ...staleRefreshes,
          { ...workAssignment(captain, "Local check", "running"), execution: "completed" },
          {
            ...workAssignment(iris, "Linked fix", "running", "2026-11-25T10:30:00.000Z"),
            environmentId: studio,
            execution: "completed",
            resultPreview: "**Fixed** the login redirect.",
          },
          {
            ...workAssignment(captain, "Old build", "running", "2026-10-01T10:00:00.000Z"),
            execution: "failed",
          },
          {
            ...workAssignment(iris, "Stopped build", "running", "2026-11-24T10:00:00.000Z"),
            execution: "cancelled",
          },
        ],
      },
    },
  ]);
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });
  await expect.element(screen.getByText(/Fixed the login redirect\./)).toBeVisible();
  const rows = screen.container.querySelectorAll("[data-duet-finished-row]");
  expect(rows).toHaveLength(3);
  expect(rows[0]?.textContent).toContain("Linked fix");
  expect(rows[0]?.textContent).toContain("Iris");
  // A finished task without a summary says only whose it was, not that it finished.
  expect(rows[1]?.querySelector("[data-duet-finished-meta]")?.textContent).toBe("Maria");
  expect(rows[1]?.querySelector("[data-duet-task-status]")).toBeNull();
  expect(rows[2]?.querySelector("[data-duet-task-status]")?.textContent).toBe("Cancelled");
  expect(screen.container.textContent).not.toContain("Refreshed scratch");
  useRightPanelStore
    .getState()
    .open({ environmentId, threadId: iris.primaryThreadId }, "captain-brief");
  await activate(screen.getByRole("button", { name: /^Linked fix/ }));
  expectSolo(iris, "worker-Linked fix", studio);
  await activate(screen.getByRole("button", { name: /^Local check/ }));
  expectSolo(captain, "worker-Local check");
  await activate(screen.getByRole("button", { name: "Show older tasks" }));
  await expect.element(screen.getByRole("button", { name: /Old build.*Failed/ })).toBeVisible();
  const stale = screen.getByRole("button", { name: /Refreshed scratch 1/ });
  await expect.element(stale).toBeVisible();
  expect(stale.element().textContent).toContain("24d");
  expect(stale.element().textContent).not.toContain("just now");
});

const linkedTask = (id: string, threadId: string) => ({
  id,
  origin: "app_owned",
  status: "running",
  title: id,
  driver: "codex",
  progress: undefined,
  result: null,
  childThreadId: null,
  remoteChild: { environmentId: studio, threadId: ThreadId.make(threadId), label: "Windows box" },
  startedAt: DateTime.makeUnsafe("2026-11-25T09:00:00.000Z"),
  completedAt: null,
  updatedAt: DateTime.makeUnsafe("2026-11-25T09:00:00.000Z"),
});

it("counts Duets working and tasks running once, keeps accepted work waiting and lists idle Duets", async () => {
  const ye = duet("Ye");
  const comfy = duet("Comfy");
  const caelestia = duet("Caelestia");
  const fleet = duet("Fleet", "chorus");
  const zina = duet("Zina");
  const windows = duet("Windows");
  using _fixture = useFixture([ye, comfy, caelestia, fleet, zina, windows], new Map());
  fixture.fleetStatus = {
    state: "ready",
    home: { environmentId, threadId: fleet.primaryThreadId, label: "Local" },
    localHome: true,
    conflictingHomes: [],
    updatedAt: at,
  };
  const linkedShell = runningChild(caelestia, "Linked port", {
    environmentId: studio,
    lineage: {
      rootThreadId: ThreadId.make("Linked port"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    delegatedFrom: { environmentId, threadId: caelestia.primaryThreadId, title: "Caelestia" },
  });
  fixture.shells = [
    runningChild(comfy, "Comfy one"),
    runningChild(comfy, "Comfy two"),
    runningChild(comfy, "Comfy three"),
    runningChild(caelestia, "Caelestia local"),
    linkedShell,
  ];
  // The linked Solo appears both as its own shell and as a delegation; it counts once.
  fixture.subagents = new Map([
    [
      caelestia.primaryThreadId,
      [linkedTask("Linked port", "Linked port"), linkedTask("Remote build", "remote-build")],
    ],
  ]);
  fixture.assignments = selectCaptainAssignments([
    {
      environmentId,
      connected: true,
      page: {
        assignments: [
          workAssignment(ye, "Ye release", "running"),
          workAssignment(fleet, "Fleet sync", "queued", "2026-11-18T10:00:00.000Z"),
          workAssignment(fleet, "Fleet audit", "queued", "2026-11-18T10:00:00.000Z"),
        ],
        nextCursor: null,
      },
    },
  ]);
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect.element(screen.getByText("3 Duets working")).toBeVisible();
  await expect.element(screen.getByText("7 tasks running")).toBeVisible();
  await expect.element(screen.getByText("0 need you")).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Needs you" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Open Ye, 1 running" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open Comfy, 3 running" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open Caelestia, 3 running" }))
    .toBeVisible();
  expect(screen.container.querySelectorAll('[data-duet-overview-group="in-flight"]')).toHaveLength(
    3,
  );
  expect(screen.getByText("Linked port").elements()).toHaveLength(1);

  await expect.element(screen.getByRole("heading", { name: "Waiting to start" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open Fleet, 2 waiting to start" }))
    .toBeVisible();
  const accepted = screen.container.querySelectorAll(
    '[data-duet-overview-group="waiting"] [data-duet-overview-task-row]',
  );
  expect([...accepted].map((row) => row.textContent)).toEqual([
    expect.stringContaining("Accepted"),
    expect.stringContaining("Accepted"),
  ]);

  const idle = screen.getByRole("list", { name: "Idle Duets" });
  await expect.element(idle.getByRole("button", { name: "Open Zina" })).toBeVisible();
  await expect.element(idle.getByRole("button", { name: "Open Windows" })).toBeVisible();
  await expect.element(idle.getByRole("button", { name: /^Open Fleet/ })).not.toBeInTheDocument();

  await activate(screen.getByRole("button", { name: /^Ye release/ }));
  expectSolo(ye, "worker-Ye release");
  await activate(screen.getByRole("button", { name: /^Remote build/ }));
  expectSolo(caelestia, "remote-build", studio);
  await activate(screen.getByRole("button", { name: /^Caelestia local/ }));
  expectSolo(caelestia, "Caelestia local");
  await expect.element(screen.getByRole("img", { name: "Windows box" })).toBeVisible();
  await activate(screen.getByRole("button", { name: "Open Comfy, 3 running" }));
  expect(openThread).toHaveBeenLastCalledWith({
    environmentId,
    threadId: comfy.primaryThreadId,
  });
});

it("offers Clear on stale accepted peer handoffs and sends the source-owned dismissal", async () => {
  const fleet = duet("Fleet");
  const chorus = duet("Chorus");
  using _fixture = useFixture([fleet, chorus], new Map());
  fixture.shells = [];
  const firstId = "11111111-1111-4111-8111-111111111111";
  const secondId = "22222222-2222-4222-8222-222222222222";
  const runningId = "33333333-3333-4333-8333-333333333333";
  const peerHandoff = (id: string, execution: "queued" | "running", updatedAt: string) => ({
    id: `peer:${id}`,
    captainId: fleet.id,
    ownerEnvironmentId: environmentId,
    sourceThreadId: fleet.primaryThreadId,
    receiptKey: `peer:${id}`,
    destinationProjection: false,
    environmentId,
    threadId: chorus.primaryThreadId,
    runId: execution === "queued" ? null : RunId.make(`run-${id}`),
    title: "To Chorus",
    delivery: "destination_accepted" as const,
    execution,
    settlement: "none" as const,
    statusAvailable: true,
    pendingRequest: null,
    updatedAt,
  });
  const assignmentsFor = (waiting: readonly string[]) =>
    selectCaptainAssignments([
      {
        environmentId,
        connected: true,
        page: {
          assignments: [
            ...waiting.map((id) => peerHandoff(id, "queued", "2026-11-17T10:00:00.000Z")),
            peerHandoff(runningId, "running", "2026-11-25T10:00:00.000Z"),
          ],
          nextCursor: null,
        },
      },
    ]);

  const ids = [firstId, secondId];
  for (const [index, id] of ids.entries()) {
    const waiting = ids.slice(index);
    fixture.assignments = assignmentsFor(waiting);
    await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });
    await expect
      .element(
        screen.getByRole("button", { name: `Open Fleet, ${waiting.length} waiting to start` }),
      )
      .toBeVisible();
    const waitingRows = screen.container.querySelectorAll(
      '[data-duet-overview-group="waiting"] [data-duet-overview-task-row]',
    );
    expect(waitingRows).toHaveLength(waiting.length);
    for (const row of waitingRows) expect(row.textContent).toContain("Accepted");
    expect(screen.getByRole("button", { name: "Clear", exact: true }).elements()).toHaveLength(
      waiting.length,
    );
    openThread.mockClear();

    await userEvent.click(screen.getByRole("button", { name: "Clear", exact: true }).first());
    expect(openThread).not.toHaveBeenCalled();
    await expect
      .element(page.getByRole("alertdialog", { name: "Clear this handoff?" }))
      .toBeVisible();
    await expect.element(page.getByText(/This removes the handoff from task views/)).toBeVisible();
    const dialog = globalThis.document.querySelector('[role="alertdialog"]')!;
    await act(async () => {
      [...dialog.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Clear handoff")!
        .click();
    });
    expect(atomCommand.calls).toHaveBeenNthCalledWith(index + 1, {
      label: "environment-data:server:captain-peer:dismiss",
      value: {
        environmentId,
        input: { threadId: fleet.primaryThreadId, id },
      },
    });
  }

  fixture.assignments = assignmentsFor([]);
  {
    await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });
    await expect
      .element(screen.getByRole("heading", { name: "Waiting to start" }))
      .not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear", exact: true }).elements()).toHaveLength(0);
  }

  fixture.assignments = assignmentsFor(ids);
  fixture.canOperate = false;
  {
    await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });
    await expect.element(screen.getByRole("heading", { name: "Waiting to start" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Clear", exact: true }).elements()).toHaveLength(0);
  }
});

it("shows a Duet working in its own conversation without counting a task", async () => {
  using _fixture = useFixture([captain], new Map());
  fixture.shells = [
    {
      ...primaryShell,
      hasPendingApprovals: false,
      pendingRequestId: null,
      runtime: { ...shells[1]!.runtime, activeRunId: RunId.make("maria-run") },
    },
  ];
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect.element(screen.getByText("1 Duet working")).toBeVisible();
  await expect.element(screen.getByText("0 tasks running")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open Maria" })).toBeVisible();
  await expect.element(screen.getByText("Working in conversation")).toBeVisible();
  await expect
    .element(screen.getByRole("heading", { name: "Waiting to start" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("list", { name: "Idle Duets" })).not.toBeInTheDocument();
});

it("opens an offline Duet without counting cached tasks or requests", async () => {
  using _fixture = useFixture([captain], new Map());
  fixture.connected = false;
  fixture.subagents.set(captain.primaryThreadId, [linkedTask("Old build", "old-build")]);
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });
  await expect.element(screen.getByText("0 Duets working")).toBeVisible();
  await expect.element(screen.getByText("0 tasks running")).toBeVisible();
  await expect.element(screen.getByText("0 need you")).toBeVisible();
  const offline = screen.getByRole("button", { name: "Open Maria, Offline" });
  await expect.element(offline.getByText("Offline")).toBeVisible();
  await activate(offline);
  expect(openThread).toHaveBeenCalledWith(threadRef);
});

it("shows a queued conversation waiting to start without counting it working or as a task", async () => {
  using _fixture = useFixture([captain], new Map());
  const queuedRuntime = {
    status: "queued" as const,
    activeRunId: RunId.make("maria-queued-run"),
    providerInstanceId: primaryShell.providerInstanceId,
    providerName: null,
    lastError: null,
    updatedAt: "2026-11-25T09:00:00.000Z",
  };
  fixture.shells = [
    { ...primaryShell, hasPendingApprovals: false, pendingRequestId: null, runtime: queuedRuntime },
  ];
  {
    await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });
    await expect.element(screen.getByText("0 Duets working")).toBeVisible();
    await expect.element(screen.getByText("0 tasks running")).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Waiting to start" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Open Maria" })).toBeVisible();
    await expect.element(screen.getByText("Queued", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Working in conversation")).not.toBeInTheDocument();
    expect(
      screen.container.querySelectorAll(
        '[data-duet-overview-group="waiting"] [data-duet-overview-task-row]',
      ),
    ).toHaveLength(0);
    await expect.element(screen.getByRole("list", { name: "Idle Duets" })).not.toBeInTheDocument();
  }

  // A queued Solo in the local fallback view waits with the same Queued word.
  fixture.shells = [
    { ...primaryShell, hasPendingApprovals: false, pendingRequestId: null },
    runningChild(captain, "Queued solo", { runtime: queuedRuntime }),
  ];
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });
  await expect.element(screen.getByText("0 Duets working")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open Maria, 1 waiting to start" }))
    .toBeVisible();
  const waitingRows = screen.container.querySelectorAll(
    '[data-duet-overview-group="waiting"] [data-duet-overview-task-row]',
  );
  expect(waitingRows).toHaveLength(1);
  expect(waitingRows[0]?.textContent).toContain("Queued solo");
  expect(waitingRows[0]?.textContent).toContain("Queued");
});

const backgroundCommand = (taskId: string) => ({
  kind: "command" as const,
  taskId,
  description: `/bin/zsh -lc 'env PATH="/Users/kidsseemac/.vite-plus/js_runtime/node/24.22.3/bin:$PATH" MARINARA_ENV_FILE=.env.mado VITE_PORT=15488 pnpm --dir packages/client exec vite --strictPort'`,
});

it("counts a Duet's background work without quoting the commands it ran", async () => {
  using _fixture = useFixture([captain], new Map());
  fixture.shells = [
    {
      ...primaryShell,
      hasPendingApprovals: false,
      pendingRequestId: null,
      pendingBackgroundTasks: [backgroundCommand("vite"), backgroundCommand("tunnel")],
    },
  ];
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect.element(screen.getByText("2 background jobs")).toBeVisible();
  const text = screen.container.textContent ?? "";
  expect(text).not.toContain("/bin/zsh");
  expect(text).not.toContain("PATH=");
});

it("keeps a working conversation's background work beside its word", async () => {
  using _fixture = useFixture([captain], new Map());
  fixture.shells = [
    {
      ...primaryShell,
      hasPendingApprovals: false,
      pendingRequestId: null,
      runtime: { ...shells[1]!.runtime, activeRunId: RunId.make("maria-run") },
      pendingBackgroundTasks: [backgroundCommand("vite"), backgroundCommand("tunnel")],
    },
  ];
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  const header = screen.getByRole("button", { name: /^Open Maria/ });
  await expect.element(header.getByText("Working in conversation")).toBeVisible();
  await expect.element(header.getByText("2 background jobs")).toBeVisible();
  const text = screen.container.textContent ?? "";
  expect(text).not.toContain("/bin/zsh");
  expect(text).not.toContain("PATH=");
});

it("names each Solo's model and folds its open progress behind the row's own control", async () => {
  const ye = duet("Ye");
  using _fixture = useFixture([ye], new Map());
  fixture.shells = [
    runningChild(ye, "Ship the release", {
      branch: "ksg/overview-solo-details",
      updatedAt: "2026-11-25T10:58:00.000Z",
      modelSelection: {
        instanceId: primaryShell.providerInstanceId,
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
    }),
    runningChild(ye, "Quiet solo", { updatedAt: "2026-11-25T10:58:00.001Z" }),
  ];
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect.element(screen.getByText("GPT-5.4").first()).toBeVisible();
  // Nothing reports a branch for the second Solo, so its row says nothing about one.
  expect(screen.container.querySelectorAll("[data-duet-overview-detail-toggle]")).toHaveLength(1);
  await expect.element(screen.getByText("ksg/overview-solo-details")).not.toBeInTheDocument();

  const row = screen.getByRole("button", { name: /^Ship the release/ });
  const icon = row.getByRole("img", { name: "Build team's Mac Studio" });
  await expect.element(icon).toBeVisible();
  await expect.element(row.getByText("high")).toBeVisible();
  const status = row.getByText("Working 2m").element().getBoundingClientRect();
  const bounds = icon.element().getBoundingClientRect();
  expect(bounds.right).toBeCloseTo(status.right, 0);
  expect(bounds.top).toBeGreaterThanOrEqual(status.bottom);
  await expect
    .element(
      screen.getByRole("button", { name: /^Quiet solo/ }).getByText("Working", { exact: true }),
    )
    .toBeVisible();
  const show = screen.getByRole("button", { name: "Show details for Ship the release" });
  await expect.element(show).toHaveAttribute("aria-expanded", "false");

  // The row stays one click to the chat, by keyboard and by pointer.
  await activate(row);
  expectSolo(ye, "Ship the release");
  openThread.mockClear();
  await row.click();
  expectSolo(ye, "Ship the release");

  await activate(show);
  const hide = screen.getByRole("button", { name: "Hide details for Ship the release" });
  await expect.element(hide).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("ksg/overview-solo-details")).toBeVisible();
  // The fold is its own control: opening it leaves the chat alone.
  expect(openThread).toHaveBeenCalledTimes(1);

  await hide.click();
  await expect
    .element(screen.getByRole("button", { name: "Show details for Ship the release" }))
    .toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("ksg/overview-solo-details")).not.toBeInTheDocument();
});

it("names a linked Solo's machine and stays silent about a model nothing reports", async () => {
  const caelestia = duet("Caelestia");
  using _fixture = useFixture([caelestia], new Map());
  fixture.shells = [];
  fixture.subagents = new Map([
    [
      caelestia.primaryThreadId,
      [
        {
          ...linkedTask("Remote build", "remote-build"),
          model: "claude-sonnet-4-5",
          progress: "Waiting on the fullscreen bounds pass",
        },
        linkedTask("Silent build", "silent-build"),
      ],
    ],
  ]);
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect.element(screen.getByText("Claude Sonnet 4.5")).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "Windows box" }).first()).toBeVisible();
  const silent = screen.getByRole("button", { name: /^Silent build/ });
  await expect.element(silent).toBeVisible();
  expect(silent.element().textContent).not.toContain("Not reported");
  await silent.hover();
  await vi.waitFor(() =>
    expect(window.document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
      "Windows box",
    ),
  );

  const fold = screen.getByRole("button", { name: "Show details for Remote build" });
  await activate(fold);
  await expect.element(screen.getByText("Waiting on the fullscreen bounds pass")).toBeVisible();
});

it("folds a busy Duet's tasks behind a row that opens them in place", async () => {
  const ye = duet("Ye");
  using _fixture = useFixture([ye], new Map());
  fixture.shells = Array.from({ length: 8 }, (_, index) => runningChild(ye, `Task ${index + 1}`));
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect.element(screen.getByText("Task 6")).toBeVisible();
  await expect.element(screen.getByText("Task 7")).not.toBeInTheDocument();
  const more = screen.getByRole("button", { name: "Show 2 more" });
  await expect.element(more).toHaveAttribute("aria-expanded", "false");
  await activate(more);
  await expect.element(screen.getByText("Task 8")).toBeVisible();
  const fewer = screen.getByRole("button", { name: "Show fewer" });
  await expect.element(fewer).toHaveAttribute("aria-expanded", "true");
  await activate(fewer);
  await expect.element(screen.getByText("Task 7")).not.toBeInTheDocument();
});

it("opens a Duet and its task by keyboard and by click", async () => {
  const ye = duet("Ye");
  using _fixture = useFixture([ye], new Map());
  fixture.shells = [runningChild(ye, "Ship the release")];
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  const header = screen.getByRole("button", { name: "Open Ye, 1 running" });
  const task = screen.getByRole("button", { name: /^Ship the release/ });

  await activate(header);
  expect(openThread).toHaveBeenLastCalledWith({ environmentId, threadId: ye.primaryThreadId });
  openThread.mockClear();
  await header.click();
  expect(openThread).toHaveBeenLastCalledWith({ environmentId, threadId: ye.primaryThreadId });

  openThread.mockClear();
  await activate(task);
  expectSolo(ye, "Ship the release");
  openThread.mockClear();
  await task.click();
  expectSolo(ye, "Ship the release");
});

it("keeps every Duet and its open tasks in a laptop pane, in both themes, and stacks on a phone", async () => {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1100, 850);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
  };
  const crew = [
    duet("Ye"),
    duet("Caelestia"),
    duet("Mado"),
    duet("Fleet"),
    duet("Zina"),
    duet("Windows"),
    duet("Comfy"),
    duet("Chorus", "chorus"),
  ];
  const [ye, caelestia, mado, fleet, , , , chorus] = crew;
  using _fixture = useFixture(crew, new Map());
  fixture.fleetStatus = {
    state: "ready",
    home: { environmentId, threadId: chorus!.primaryThreadId, label: "Local" },
    localHome: true,
    conflictingHomes: [],
    updatedAt: at,
  };
  const queuedRuntime = {
    status: "queued" as const,
    activeRunId: RunId.make("fleet-queued-run"),
    providerInstanceId: primaryShell.providerInstanceId,
    providerName: null,
    lastError: null,
    updatedAt: "2026-11-25T09:00:00.000Z",
  };
  fixture.shells = [
    ...crew.map((owner) => ({
      ...makeThreadFixture({ environmentId, id: owner.primaryThreadId, title: owner.name }),
      hasPendingApprovals: false,
      pendingRequestId: null,
    })),
    runningChild(ye!, "Stop sidebar dragging during Duet customization", {
      updatedAt: "2026-11-25T10:58:00.000Z",
      modelSelection: {
        instanceId: primaryShell.providerInstanceId,
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
    }),
    runningChild(mado!, "Integrate and verify the Mado desktop scene", {
      updatedAt: "2026-11-25T10:59:00.000Z",
    }),
    ...[1, 2, 3, 4, 5].map((index) =>
      runningChild(caelestia!, `Caelestia task ${index} with a long descriptive title`),
    ),
    runningChild(fleet!, "Route the performance investigation", { runtime: queuedRuntime }),
    runningChild(fleet!, "Route the Fables owner request", { runtime: queuedRuntime }),
  ];

  const measure = (container: HTMLElement) => {
    const scroller = container.querySelector<HTMLElement>('[class*="@container/duets-page"]')!;
    const cards = [
      ...scroller.querySelectorAll("[data-duet-overview-group], [data-duet-overview-idle]"),
    ];
    for (const row of scroller.querySelectorAll("[data-duet-overview-task-row]")) {
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    }
    const top = scroller.getBoundingClientRect().top;
    return {
      cards: cards.length,
      bottom: Math.max(...cards.map((card) => card.getBoundingClientRect().bottom)) - top,
      sideways: scroller.scrollWidth - scroller.clientWidth,
      height: scroller.clientHeight,
    };
  };

  for (const mode of ["light", "dark"] as const) {
    setDuetShellForTest(true);
    setTheme("ksg-salon");
    setAppearanceMode(mode);
    const container = window.document.createElement("div");
    container.style.cssText = "width: 1024px; height: 676px;";
    await using screen = await render(<CaptainsWorkspace />, { router: "/captains", container });
    await expect.element(screen.getByText("7 tasks running")).toBeVisible();
    const laptop = measure(screen.container);
    expect(laptop.cards).toBe(8);
    expect(laptop.sideways).toBe(0);
    expect(Math.round(laptop.bottom)).toBeLessThanOrEqual(laptop.height);
  }

  const phone = window.document.createElement("div");
  phone.style.cssText = "width: 390px; height: 792px;";
  await using screen = await render(<CaptainsWorkspace />, {
    router: "/captains",
    container: phone,
  });
  const narrow = measure(screen.container);
  expect(narrow.cards).toBe(8);
  expect(narrow.sideways).toBe(0);

  setDuetShellForTest(false);
  setAppearanceMode("system");
  setTheme("system");
});
