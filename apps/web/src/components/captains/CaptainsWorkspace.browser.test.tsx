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
import { userEvent, type Locator } from "vite-plus/test/browser";

import {
  selectCaptainAssignments,
  type CaptainAssignmentIndex,
} from "@t3tools/client-runtime/state/captains";

import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";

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
  ({ captainId: captain.id, name, content, revision: 2, updatedAt: at }) satisfies CaptainDocument;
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
const fixture = vi.hoisted(() => ({
  captains: [] as Captain[],
  fleetStatus: null as FleetChorusStatus | null,
  snapshots: new Map<string, CaptainSnapshot>(),
  shells: null as ReadonlyArray<unknown> | null,
  assignments: null as CaptainAssignmentIndex | null,
  duetNavigation: false,
}));
const openLinked = vi.hoisted(() => vi.fn());
vi.mock(import("../../hooks/useDuetNavigation"), () => ({
  useDuetNavigation: () => fixture.duetNavigation,
}));
vi.mock(import("../../state/linkedThreadView"), async (importOriginal) => ({
  ...(await importOriginal()),
  useLinkedThreadOpener: (_panel: unknown, thread: unknown) =>
    thread === undefined ? null : { mode: "linked" as const, open: openLinked },
}));
vi.mock(import("./captainNavigation"), () => ({ useOpenCaptainThread: () => openThread }));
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
  useQuietThreadProjection: () => ({ projection: { subagents: [] } }) as never,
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

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { duetSidebarViewAtom } from "./captainBriefTab";
import { CaptainsWorkspace } from "./CaptainsWorkspace";

const threadRef = { environmentId, threadId: captain.primaryThreadId };

function useFixture(captains: Captain[], snapshots: Map<string, CaptainSnapshot>) {
  fixture.captains = captains;
  fixture.snapshots = snapshots;
  openThread.mockClear();
  return {
    [Symbol.dispose]() {
      fixture.captains = [];
      fixture.fleetStatus = null;
      fixture.snapshots = new Map();
      fixture.shells = null;
      fixture.assignments = null;
      fixture.duetNavigation = false;
      openLinked.mockClear();
    },
  };
}

async function activate(locator: Locator) {
  (locator.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
}

it("lays out Duets, active work and a markdown brief, and opens cards in the conversation", async () => {
  using _fixture = useFixture([captain], new Map([[captain.id, snapshot]]));
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect
    .element(screen.getByRole("heading", { name: /^Good (morning|afternoon|evening)$/ }))
    .toBeVisible();
  await expect.element(screen.getByText("1 Duet")).toBeVisible();
  await expect.element(screen.getByText("1 needs you")).toBeVisible();
  await expect.element(screen.getByText("Review release").nth(1)).toBeVisible();
  await expect.element(screen.getByText("Working").nth(1)).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Today" })).toBeVisible();
  await expect.element(screen.getByText(/Shipped the release candidate\./)).toBeVisible();

  await activate(screen.getByRole("button", { name: "Open Maria" }));
  expect(openThread).toHaveBeenLastCalledWith(threadRef);
  expect(appAtomRegistry.get(duetSidebarViewAtom(threadRef))).toBe("now");

  openThread.mockClear();
  await activate(screen.getByRole("button", { name: "Review" }));
  expect(openThread).toHaveBeenLastCalledWith(threadRef, approvalId);

  openThread.mockClear();
  await activate(screen.getByRole("button", { name: "Open Maria's conversation" }));
  expect(openThread).toHaveBeenCalledWith(threadRef);
  expect(appAtomRegistry.get(duetSidebarViewAtom(threadRef))).toBe("now");
});

it("shows long briefs three items at a time and collects Duets without a brief", async () => {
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
  await expect.element(screen.getByText("Item 3")).toBeVisible();
  await expect.element(screen.getByText("Item 4")).not.toBeInTheDocument();
  const more = screen.getByRole("button", { name: "Show 2 more" });
  await expect.element(more).toHaveAttribute("aria-expanded", "false");

  await activate(more);
  await expect.element(screen.getByText("Item 4")).toBeVisible();
  await expect.element(screen.getByText("Item 5")).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "PR #15" })).toBeVisible();
  const fewer = screen.getByRole("button", { name: "Show fewer" });
  await expect.element(fewer).toHaveAttribute("aria-expanded", "true");
  await activate(fewer);
  await expect.element(screen.getByText("Item 4")).not.toBeInTheDocument();

  await expect.element(screen.getByRole("article", { name: "Iris" })).not.toBeInTheDocument();
  await expect.element(screen.getByText("No recap yet")).toBeVisible();
  // The recap lives in the profile's Activity tab, so setting it up leaves any other tab.
  appAtomRegistry.set(duetSidebarViewAtom(irisRef), "workspace");
  await activate(screen.getByRole("button", { name: "Set up the recap for Iris" }));
  expect(openThread).toHaveBeenLastCalledWith(irisRef);
  expect(appAtomRegistry.get(duetSidebarViewAtom(irisRef))).toBe("now");
});

it("shows a brief with four items in full and keeps 3+ references under the text", async () => {
  using _fixture = useFixture(
    [captain],
    new Map([
      [
        captain.id,
        {
          ...snapshot,
          documents: [
            document(
              "DIGEST.md",
              "## New\n- One\n- Two\n- Three\n- Four with refs [A](https://x/a) [B](https://x/b) [C](https://x/c)",
            ),
          ],
        },
      ],
    ]),
  );
  await using screen = await render(<CaptainsWorkspace />, { router: "/captains" });

  await expect.element(screen.getByText("Four with refs")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^Show / })).not.toBeInTheDocument();
  const item = (screen.getByText("Four with refs").element() as HTMLElement).closest(
    "[data-duet-brief-item]",
  ) as HTMLElement;
  expect(getComputedStyle(item).gridTemplateColumns.split(" ")).toHaveLength(1);
  const links = item.querySelectorAll("a");
  expect(links).toHaveLength(3);
  const textBox = item.firstElementChild!.getBoundingClientRect();
  for (const link of links)
    expect(link.getBoundingClientRect().top).toBeGreaterThanOrEqual(textBox.bottom - 1);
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

it("marks a Duet card Done while its latest reply is unseen", async () => {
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
  await expect.element(screen.getByText("Finished a reply you haven't seen")).toBeVisible();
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
