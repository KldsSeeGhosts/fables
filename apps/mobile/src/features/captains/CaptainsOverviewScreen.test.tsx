import { selectCaptainAssignments } from "@t3tools/client-runtime/state/captains";
import {
  CaptainId,
  EnvironmentId,
  NodeId,
  RunId,
  ThreadId,
  type Captain,
  type CaptainAssignmentSummary,
  type FleetChorusStatus,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fixture = vi.hoisted(() => ({
  environments: [] as unknown[],
  shells: [] as unknown[],
  assignments: null as unknown,
  fleet: null as unknown,
  subagents: new Map<string, unknown[]>(),
  dispatch: vi.fn(),
  openLinked: vi.fn(),
  confirm: vi.fn(),
  command: vi.fn(),
  canOperate: true,
}));

vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button aria-label={props.accessibilityLabel} disabled={props.disabled} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: (props: {
    data: ReadonlyArray<{ key: string }>;
    ListHeaderComponent: ReactNode;
    renderItem: (input: { item: unknown }) => ReactNode;
  }) => (
    <div>
      {props.ListHeaderComponent}
      {props.data.map((item) => (
        <section key={item.key} data-entry={item.key}>
          {props.renderItem({ item })}
        </section>
      ))}
    </div>
  ),
  useViewabilityAmount: () => {},
}));
vi.mock("@react-navigation/native", () => ({
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
  useIsFocused: () => true,
  useNavigation: () => ({ dispatch: fixture.dispatch, navigate: vi.fn(), goBack: vi.fn() }),
}));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { children?: ReactNode; accessibilityLabel?: string }) => (
    <span aria-label={props.accessibilityLabel}>{props.children}</span>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      aria-label={props.accessibilityLabel ?? props.label}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({
  confirm: (request: { onConfirm: () => void }) => fixture.confirm(request),
  alert: vi.fn(),
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: (props: { children?: ReactNode }) => <main>{props.children}</main>,
}));
vi.mock("../../components/ui/useBarInset", () => ({ useUnadjustedBottomInset: () => 0 }));
vi.mock("../../lib/clock", () => ({
  useNowAfter: () => Date.parse("2026-11-25T10:00:00.000Z"),
  useNowMinuteMs: () => Date.parse("2026-11-25T10:00:00.000Z"),
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return { connectedEnvironmentIdsAtom: Atom.make(["home"]) };
});
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => null,
  useQuietThreadShell: () => null,
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { captainPeerDismiss: { label: "test captain peer dismiss" } },
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => fixture.canOperate }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async (value: unknown) => {
    fixture.command(value);
    return { _tag: "Success", value: undefined };
  },
}));
vi.mock("../../state/linkedThread", () => ({
  useLinkedThreadReach: () => ({ ownConnection: () => undefined, isLinked: () => true }),
}));
vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentThreadDetails: {
      quietThreadAtom: (ref: { threadId: string }) =>
        Atom.make({ projection: { subagents: fixture.subagents.get(ref.threadId) ?? [] } }),
    },
  };
});
vi.mock("../threads/thread-list-v2-items", () => ({
  ThreadStatusPill: (props: { kind: string }) => <span>{props.kind}</span>,
  threadStatusPillLabel: (kind: string) => kind,
}));
vi.mock("../threads/useOpenLinkedThread", () => ({
  useOpenLinkedThreadRead: () => fixture.openLinked,
}));
vi.mock("./CaptainCreateSheet", () => ({ useCaptainCreateDestinations: () => [] }));
vi.mock("./CaptainOverviewRecap", () => ({ CaptainOverviewRecap: () => null }));
vi.mock("./captainSheetSupport", () => ({ CaptainEnvironmentNotices: () => null }));
vi.mock("./DuetCreature", () => ({ DuetCreature: () => null }));
vi.mock("./SoloMoon", () => ({ SoloMoon: () => null }));
vi.mock("./DuetNeedsYouSection", () => ({
  DuetNeedsYouSection: (props: { entries: ReadonlyArray<unknown> }) => (
    <p>{`${props.entries.length} requests`}</p>
  ),
  LaterNeedsYou: () => <p>Later requests</p>,
}));
vi.mock("./useAssignmentThreadTargets", () => ({
  useAssignmentThreadTargets: () => (thread: { environmentId: string; threadId: string } | null) =>
    thread,
}));
vi.mock("./useCaptainsDirectory", () => ({
  useSoloInbox: () => [],
  useCaptainsDirectory: () => ({
    environments: fixture.environments,
    shells: fixture.shells,
    showsEnvironment: false,
  }),
  useFleetChorus: () => fixture.fleet,
  useCaptainAssignments: () => fixture.assignments,
}));

import { CaptainsOverviewScreen } from "./CaptainsOverviewScreen";

const home = EnvironmentId.make("home");
const windowsBox = EnvironmentId.make("windows-box");
const at = "2026-11-24T10:00:00.000Z";
const duet = (name: string, kind: Captain["kind"] = "duet") =>
  ({
    id: CaptainId.make(name.toLowerCase()),
    primaryThreadId: ThreadId.make(`captain:${name.toLowerCase()}:0`),
    earlierThreadIds: [],
    name,
    role: "",
    instructions: "",
    avatar: { preset: "compass", color: "violet" },
    scopedProjectIds: [],
    reportPolicy: "context",
    coordinatorOnly: false,
    kind,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
  }) satisfies Captain;
const running = (owner: Captain, title: string) =>
  makeThreadShellFixture({
    environmentId: home,
    id: ThreadId.make(title),
    title,
    lineage: {
      rootThreadId: owner.primaryThreadId,
      parentThreadId: owner.primaryThreadId,
      relationshipToParent: "subagent",
    },
    runtime: {
      status: "running",
      activeRunId: RunId.make(`${title}-run`),
      providerInstanceId: null,
      providerName: null,
      lastError: null,
      updatedAt: "2026-11-25T09:00:00.000Z",
    },
    updatedAt: "2026-11-25T09:00:00.000Z",
  } as never);
const assignment = (
  owner: Captain,
  title: string,
  execution: CaptainAssignmentSummary["execution"],
  updatedAt = "2026-11-25T09:30:00.000Z",
) =>
  ({
    id: title,
    captainId: owner.id,
    ownerEnvironmentId: home,
    sourceThreadId: owner.primaryThreadId,
    receiptKey: null,
    destinationProjection: false,
    environmentId: home,
    threadId: ThreadId.make(title),
    runId: null,
    title,
    delivery: "destination_accepted",
    execution,
    settlement: "none",
    statusAvailable: true,
    pendingRequest: null,
    updatedAt,
  }) satisfies CaptainAssignmentSummary;
const linkedTask = (title: string) => ({
  id: NodeId.make(title),
  origin: "app_owned",
  status: "running",
  title,
  driver: "codex",
  result: null,
  childThreadId: null,
  remoteChild: { environmentId: windowsBox, threadId: ThreadId.make(title), label: "Windows box" },
  startedAt: DateTime.makeUnsafe("2026-11-25T09:00:00.000Z"),
  completedAt: null,
  updatedAt: DateTime.makeUnsafe("2026-11-25T09:00:00.000Z"),
});

async function renderScreen() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<CaptainsOverviewScreen />));
  return {
    container,
    button: (name: string) =>
      [...container.querySelectorAll("button")].find((button) =>
        button.getAttribute("aria-label")?.startsWith(name),
      ),
    entries: () =>
      [...container.querySelectorAll("[data-entry]")].map((entry) =>
        entry.getAttribute("data-entry"),
      ),
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
      container.remove();
      fixture.dispatch.mockClear();
      fixture.openLinked.mockClear();
      fixture.confirm.mockClear();
      fixture.command.mockClear();
    },
  };
}

it("summarizes running work by Duet, keeps accepted Chorus work waiting and leaves idle Duets compact", async () => {
  const ye = duet("Ye");
  const comfy = duet("Comfy");
  const caelestia = duet("Caelestia");
  const zina = duet("Zina");
  const windows = duet("Windows");
  const fleet = duet("Fleet", "chorus");
  fixture.environments = [
    {
      environmentId: home,
      label: "Studio",
      status: "ready",
      captains: [ye, comfy, caelestia, zina, windows, fleet],
    },
  ];
  fixture.fleet = {
    viaEnvironmentId: home,
    status: {
      state: "ready",
      home: { environmentId: home, label: "Studio", threadId: fleet.primaryThreadId },
      localHome: true,
      conflictingHomes: [],
      updatedAt: at,
    } satisfies FleetChorusStatus,
  };
  fixture.shells = [
    { ...running(comfy, "Comfy one"), updatedAt: "2026-11-25T09:58:00.000Z" },
    { ...running(comfy, "Comfy two"), updatedAt: "2026-11-25T09:58:00.001Z" },
    running(comfy, "Comfy three"),
    running(caelestia, "Caelestia local"),
  ];
  fixture.subagents = new Map([
    [caelestia.primaryThreadId, [linkedTask("Port build"), linkedTask("Port tests")]],
  ]);
  fixture.assignments = selectCaptainAssignments([
    {
      environmentId: home,
      connected: true,
      page: {
        assignments: [
          assignment(ye, "Ye release", "running"),
          assignment(fleet, "Fleet sync", "queued", "2026-11-18T10:00:00.000Z"),
          assignment(fleet, "Fleet audit", "queued", "2026-11-18T10:00:00.000Z"),
        ],
        nextCursor: null,
      },
    },
  ]);
  await using screen = await renderScreen();

  expect(
    screen.container.querySelector('[aria-label="3 Duets working, 7 tasks running, 0 need you"]'),
  ).not.toBeNull();
  const entries = screen.entries();
  expect(entries).not.toContain("needs-you");
  const groups = (lane: string) =>
    entries.filter((key) => key?.startsWith(`${lane}:`) && key.endsWith("]"));
  expect(groups("in-flight").toSorted()).toEqual(
    ['["home","caelestia"]', '["home","comfy"]', '["home","ye"]'].map((key) => `in-flight:${key}`),
  );
  expect(groups("waiting")).toEqual(['waiting:["home","fleet"]']);
  // Each running task renders once under its Duet.
  expect(entries.filter((key) => key?.startsWith("in-flight:") && !key.endsWith("]"))).toHaveLength(
    7,
  );
  expect(screen.button("Ye, 1 running")).toBeDefined();
  expect(screen.button("Comfy, 3 running")).toBeDefined();
  expect(screen.button("Caelestia, 3 running")).toBeDefined();
  expect(screen.button("Fleet, 2 waiting to start")).toBeDefined();
  const fleetRows = ["Fleet sync", "Fleet audit"].map((title) => screen.button(title));
  for (const row of fleetRows) expect(row?.getAttribute("aria-label")).toContain("Accepted");
  expect(entries.indexOf("waiting")).toBeGreaterThan(entries.indexOf("in-flight"));
  expect(entries.indexOf("idle")).toBeGreaterThan(entries.indexOf("waiting"));
  expect(entries.filter((key) => key?.startsWith("idle:"))).toEqual([
    expect.stringContaining('"zina"]'),
    expect.stringContaining('"windows"]'),
  ]);
  expect(screen.button("Comfy one")?.getAttribute("aria-label")).toContain("Studio");
  expect(screen.button("Comfy one")?.textContent).toContain("Working 2m");
  expect(screen.button("Comfy two")?.getAttribute("aria-label")).toContain(", Working,");
  expect(screen.button("Port build")?.textContent).not.toContain("Windows box");
  expect(screen.button("Port build")?.getAttribute("aria-label")).toContain("Windows box");

  await act(async () => screen.button("Ye release")?.click());
  expect(fixture.dispatch).toHaveBeenLastCalledWith({
    name: "Thread",
    params: { environmentId: home, threadId: ThreadId.make("Ye release") },
  });
  await act(async () => screen.button("Port build")?.click());
  expect(fixture.openLinked).toHaveBeenCalledTimes(1);
  await act(async () => screen.button("Comfy, 3 running")?.click());
  expect(fixture.dispatch).toHaveBeenLastCalledWith({
    name: "Thread",
    params: { environmentId: home, threadId: comfy.primaryThreadId },
  });
});

it("orders and labels finished assignments by terminal time across Duets", async () => {
  const maria = duet("Maria");
  const iris = duet("Iris");
  fixture.environments = [
    { environmentId: home, label: "Studio", status: "ready", captains: [maria, iris] },
  ];
  fixture.fleet = null;
  fixture.shells = [];
  fixture.subagents = new Map();
  const finished = (
    owner: Captain,
    title: string,
    updatedAt: string,
    terminalAt: string,
  ): CaptainAssignmentSummary => ({
    ...assignment(owner, title, "completed", updatedAt),
    terminalAt,
  });
  fixture.assignments = selectCaptainAssignments([
    {
      environmentId: home,
      connected: true,
      page: {
        assignments: [
          finished(
            maria,
            "Refreshed old scratch",
            "2026-11-25T09:59:00.000Z",
            "2026-11-01T10:00:00.000Z",
          ),
          finished(iris, "True recent fix", "2026-11-25T09:30:00.000Z", "2026-11-25T09:30:00.000Z"),
        ],
        nextCursor: null,
      },
    },
  ]);

  await using screen = await renderScreen();
  const labels = [...screen.container.querySelectorAll("button")].map((button) =>
    button.getAttribute("aria-label"),
  );
  const staleIndex = labels.findIndex((label) => label?.startsWith("Refreshed old scratch"));
  const recentIndex = labels.findIndex((label) => label?.startsWith("True recent fix"));
  expect(recentIndex).toBeGreaterThanOrEqual(0);
  expect(staleIndex).toBeGreaterThanOrEqual(0);
  expect(recentIndex).toBeLessThan(staleIndex);
  expect(labels[recentIndex]).toContain("30m");
  expect(labels[staleIndex]).toContain("24d");
  expect(labels[staleIndex]).not.toContain("<1m");
});

it("shows Needs you first only when something waits, and a Duet working alone in its conversation", async () => {
  const maria = duet("Maria");
  fixture.environments = [
    { environmentId: home, label: "Studio", status: "ready", captains: [maria] },
  ];
  fixture.fleet = null;
  fixture.assignments = null;
  fixture.subagents = new Map();
  fixture.shells = [
    makeThreadShellFixture({
      environmentId: home,
      id: maria.primaryThreadId,
      title: "Maria",
      runtime: {
        status: "running",
        activeRunId: RunId.make("maria-run"),
        providerInstanceId: null,
        providerName: null,
        lastError: null,
        updatedAt: "2026-11-25T09:00:00.000Z",
      },
    } as never),
  ];
  {
    await using screen = await renderScreen();
    expect(
      screen.container.querySelector('[aria-label="1 Duet working, 0 tasks running, 0 need you"]'),
    ).not.toBeNull();
    expect(screen.button("Maria, Working in conversation")).toBeDefined();
    expect(screen.entries()).not.toContain("needs-you");
    expect(screen.entries()).not.toContain("idle");
  }

  fixture.shells = [
    makeThreadShellFixture({
      environmentId: home,
      id: maria.primaryThreadId,
      title: "Maria",
      hasPendingUserInput: true,
    } as never),
  ];
  await using screen = await renderScreen();
  expect(screen.entries().slice(0, 2)).toEqual(["needs-you-heading", "needs-you"]);
  expect(screen.container.textContent).toContain("1 requests");
  expect(screen.container.textContent).toContain("No Duet is working right now.");
  expect(screen.entries()).toContain("idle");
});

it("keeps a cached Duet accessible offline and counts only the connected conversation", async () => {
  const live = duet("Marigold");
  const cached = duet("Fleet test");
  fixture.environments = [
    { environmentId: home, label: "Studio", status: "ready", captains: [live] },
    { environmentId: windowsBox, label: "Windows", status: "ready", captains: [cached] },
  ];
  fixture.fleet = null;
  fixture.assignments = null;
  fixture.subagents = new Map([[cached.primaryThreadId, [linkedTask("Stale delegation")]]]);
  const child = running(cached, "Cached Solo");
  const primary = makeThreadShellFixture({ environmentId: home, id: live.primaryThreadId });
  fixture.shells = [
    { ...primary, runtime: child.runtime },
    {
      ...primary,
      environmentId: windowsBox,
      id: cached.primaryThreadId,
      runtime: child.runtime,
      pendingBackgroundTasks: [{ taskId: "cached", kind: "command", description: "Old build" }],
    },
    { ...child, environmentId: windowsBox },
  ];
  await using screen = await renderScreen();
  expect(
    screen.container.querySelector('[aria-label="1 Duet working, 0 tasks running, 0 need you"]'),
  ).not.toBeNull();
  expect(screen.button("Marigold, Working in conversation")).toBeDefined();
  const offline = screen.button("Fleet test, Offline");
  expect(offline?.textContent).toContain("Offline");
  expect(screen.entries()).toContain('idle:["windows-box","fleet test"]');
  await act(async () => offline?.click());
  expect(fixture.dispatch).toHaveBeenCalledWith({
    name: "Thread",
    params: { environmentId: windowsBox, threadId: cached.primaryThreadId },
  });
});

it("shows a queued conversation in Waiting to start without counting it working or as a task", async () => {
  const maria = duet("Maria");
  fixture.environments = [
    { environmentId: home, label: "Studio", status: "ready", captains: [maria] },
  ];
  fixture.fleet = null;
  fixture.assignments = null;
  fixture.subagents = new Map();
  fixture.shells = [
    makeThreadShellFixture({
      environmentId: home,
      id: maria.primaryThreadId,
      title: "Maria",
      runtime: {
        status: "queued",
        activeRunId: RunId.make("maria-queued-run"),
        providerInstanceId: null,
        providerName: null,
        lastError: null,
        updatedAt: "2026-11-25T09:00:00.000Z",
      },
    } as never),
  ];
  await using screen = await renderScreen();
  expect(
    screen.container.querySelector('[aria-label="0 Duets working, 0 tasks running, 0 need you"]'),
  ).not.toBeNull();
  expect(screen.button("Maria, Queued")).toBeDefined();
  expect(screen.entries()).toContain("waiting");
  expect(
    screen.entries().filter((key) => key?.startsWith("waiting:") && !key.endsWith("]")),
  ).toEqual([]);
  expect(screen.entries().filter((key) => key?.startsWith("idle:"))).toEqual([]);
  expect(screen.container.textContent).not.toContain("Working in conversation");
});

it("offers Clear on stale accepted peer handoffs and sends the source-owned dismissal", async () => {
  const fleet = duet("Fleet", "chorus");
  fixture.environments = [
    { environmentId: home, label: "Studio", status: "ready", captains: [fleet] },
  ];
  fixture.fleet = {
    viaEnvironmentId: home,
    status: {
      state: "ready",
      home: { environmentId: home, label: "Studio", threadId: fleet.primaryThreadId },
      localHome: true,
      conflictingHomes: [],
      updatedAt: at,
    } satisfies FleetChorusStatus,
  };
  fixture.shells = [];
  fixture.subagents = new Map();
  const stale = (
    title: string,
    messageId: string,
    updatedAt: string,
  ): CaptainAssignmentSummary => ({
    ...assignment(fleet, title, "queued", updatedAt),
    id: `peer:${messageId}`,
    receiptKey: `peer:${messageId}`,
    threadId: null,
  });
  fixture.assignments = selectCaptainAssignments([
    {
      environmentId: home,
      connected: true,
      page: {
        assignments: [
          stale("Fleet sync", "handoff-one", "2026-11-18T10:00:00.000Z"),
          stale("Fleet audit", "handoff-two", "2026-11-18T09:00:00.000Z"),
        ],
        nextCursor: null,
      },
    },
  ]);

  await using screen = await renderScreen();
  const clearButtons = [...screen.container.querySelectorAll("button")].filter(
    (button) => button.getAttribute("aria-label") === "Clear handoff",
  );
  expect(clearButtons).toHaveLength(2);
  await act(async () => clearButtons[0]?.click());
  expect(fixture.confirm).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      title: "Clear this handoff?",
      message:
        "This removes the handoff from task views and cancels it if it is still queued. Work that already started is not cancelled. The handoff stays in history.",
      confirmText: "Clear handoff",
    }),
  );
  const request = fixture.confirm.mock.calls[0]?.[0] as { onConfirm: () => void };
  await act(async () => request.onConfirm());
  expect(fixture.command).toHaveBeenCalledExactlyOnceWith({
    environmentId: home,
    input: { threadId: fleet.primaryThreadId, id: "handoff-one" },
  });
});
