import { CaptainId, EnvironmentId, ThreadId, type Captain } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  subagents: [] as Array<{
    status: "pending" | "running" | "waiting" | "completed";
    childThreadId: string | null;
  }>,
  connectedShells: [] as Array<{ environmentId: string; id: string }>,
  archivedEnvironmentIds: [] as Array<readonly string[]>,
}));

vi.mock(import("@t3tools/client-runtime/state/captain-tasks"), () => ({
  selectDuetSolos: () => ({
    rows: [],
    visible: [],
    total: 0,
    active: 0,
    working: 0,
    needsInput: 0,
  }),
}));
vi.mock(import("../../lib/archivedThreadsState"), () => ({
  useArchivedThreadSnapshots: (environmentIds: readonly string[]) => {
    state.archivedEnvironmentIds.push(environmentIds);
    return { snapshots: [], error: null, isLoading: false, refresh: () => {} };
  },
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadProjection: () => ({ projection: { subagents: state.subagents } }) as never,
  useQuietThreadShellsWhen: () => state.connectedShells,
  useReopenedRemoteTasks: () => new Set(),
}));
vi.mock(import("./captainsDirectory"), () => ({ useCaptainAssignments: () => null }));

import { render } from "../../../test/render";
import { useDuetSolos } from "./useDuetSolos";

const environmentId = EnvironmentId.make("environment");
const captain = {
  id: CaptainId.make("maria"),
  primaryThreadId: ThreadId.make("captain:maria:0"),
  earlierThreadIds: [],
  name: "Maria",
  role: "",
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
const threadRef = { environmentId, threadId: captain.primaryThreadId } as const;

function Probe() {
  useDuetSolos(threadRef, captain, { activeOnly: true });
  return null;
}

function setup() {
  state.subagents = [];
  state.connectedShells = [];
  state.archivedEnvironmentIds = [];
}

it("does not fetch archived shells when every active child is live", async () => {
  setup();
  state.subagents = [{ status: "running", childThreadId: "child-live" }];
  state.connectedShells = [{ environmentId, id: "child-live" }];

  await using _screen = await render(<Probe />);

  expect(state.archivedEnvironmentIds.at(-1)).toEqual([]);
});

it("fetches archived shells when an active child is missing from live shells", async () => {
  setup();
  state.subagents = [{ status: "waiting", childThreadId: "child-archived" }];
  state.connectedShells = [];

  await using _screen = await render(<Probe />);

  expect(state.archivedEnvironmentIds.at(-1)).toEqual([environmentId]);
});

it("does not fetch archived shells for settled children", async () => {
  setup();
  state.subagents = [{ status: "completed", childThreadId: "child-archived" }];

  await using _screen = await render(<Probe />);

  expect(state.archivedEnvironmentIds.at(-1)).toEqual([]);
});
