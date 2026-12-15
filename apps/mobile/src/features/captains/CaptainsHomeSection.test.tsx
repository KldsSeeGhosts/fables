import { RegistryContext } from "@effect/atom-react";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  CaptainId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  type Captain,
} from "@t3tools/contracts";
import { markdownToPreview } from "@t3tools/shared/markdownPreview";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act, createElement, Profiler, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { LayoutChangeEvent } from "react-native";
import { expect, it, vi } from "vite-plus/test";

import { v2Projection } from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import { createScrollVisibility } from "../../lib/scroll-visibility";
import { makeThreadShellFixture } from "../../test-fixtures";
import { CaptainsHomeSection } from "./CaptainsHomeSection";
import { DuetEmblemMotion } from "./DuetEmblemMotion";
import { SoloMoon } from "./SoloMoon";
import {
  DuetHomeSection,
  duetWaitingKey,
  type DuetHomeRow,
  type DuetRowWaiting,
} from "./DuetHomeSection";
import { resolveHomeFleetChorus } from "./fleetChorusHome";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { nativeMotion, activeNativeLoops, workingClock, withTiming, cancelAnimation, svg } =
  vi.hoisted(() => ({
    nativeMotion: { app: new EventTarget(), accessibility: new EventTarget(), active: true },
    activeNativeLoops: new Set<object>(),
    workingClock: { running: false },
    withTiming: vi.fn((value: number, _config: { duration: number }) => value),
    cancelAnimation: vi.fn(),
    svg:
      (tag: string) =>
      ({ children }: { children?: ReactNode }) =>
        createElement(tag, {}, children),
  }));
const { formatPreview, selectDetail, quietThreadReads, warmDuetThread } = vi.hoisted(() => ({
  formatPreview: vi.fn<(markdown: string) => string>(),
  selectDetail: vi.fn(),
  quietThreadReads: { value: 0 },
  warmDuetThread: vi.fn(),
}));
const { platform, windowWidth } = vi.hoisted(() => ({
  platform: { current: "ios" as "ios" | "android" },
  windowWidth: { current: 390 },
}));

vi.mock("@t3tools/client-runtime/markdown-preview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@t3tools/client-runtime/markdown-preview")>();
  formatPreview.mockImplementation(actual.markdownToPreview);
  return { markdownToPreview: formatPreview };
});

function value<T>(initial: T) {
  let current = initial;
  return {
    get: () => current,
    set: (next: T) => {
      current = next;
    },
  };
}

vi.mock("react-native", () => ({
  Animated: {
    View: svg("div"),
    timing: () => ({}),
    loop: () => {
      const loop = {
        start: () => activeNativeLoops.add(loop),
        stop: () => activeNativeLoops.delete(loop),
      };
      return loop;
    },
  },
  Easing: { linear: (t: number) => t },
  Platform: {
    get OS() {
      return platform.current;
    },
  },
  useAnimatedValue: () => useState(() => ({ interpolate: () => 0, setValue() {} }))[0],
  useWindowDimensions: () => ({ width: windowWidth.current, height: 844, scale: 3 }),
  View: ({
    children,
    onLayout,
  }: {
    children?: ReactNode;
    onLayout?: (event: LayoutChangeEvent) => void;
  }) => (
    <div
      ref={(node) => {
        if (!node || !onLayout) return;
        const layout = (event: Event) => onLayout((event as CustomEvent<LayoutChangeEvent>).detail);
        node.addEventListener("layout", layout);
        return () => node.removeEventListener("layout", layout);
      }}
    >
      {children}
    </div>
  ),
  Pressable: ({
    children,
    accessible,
    accessibilityLabel,
    disabled,
    onPress,
    onPressIn,
  }: {
    children: ReactNode;
    accessible?: boolean;
    accessibilityLabel: string;
    disabled?: boolean;
    onPress?: () => void;
    onPressIn?: () => void;
  }) =>
    accessible === false ? (
      <span>{children}</span>
    ) : (
      <button
        aria-label={accessibilityLabel}
        disabled={disabled}
        onClick={onPress}
        onMouseDown={onPressIn}
      >
        {children}
      </button>
    ),
  AppState: {
    get currentState() {
      return nativeMotion.active ? "active" : "background";
    },
    addEventListener: (name: string, handler: EventListener) => {
      nativeMotion.app.addEventListener(name, handler);
      return { remove: () => nativeMotion.app.removeEventListener(name, handler) };
    },
  },
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => false,
    addEventListener: (name: string, handler: (enabled: boolean) => void) => {
      const change = (event: Event) => handler((event as CustomEvent<boolean>).detail);
      nativeMotion.accessibility.addEventListener(name, change);
      return { remove: () => nativeMotion.accessibility.removeEventListener(name, change) };
    },
  },
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: svg("div") },
  makeMutable: value,
  useSharedValue: <T,>(initial: T) => useState(() => value(initial))[0],
  useAnimatedStyle: () => ({}),
  useDerivedValue: (compute: () => number) => ({ get: compute }),
  useReducedMotion: () => false,
  interpolate: () => 0,
  Easing: { linear: (t: number) => t, bezier: () => ({ factory: () => (t: number) => t }) },
  ReduceMotion: { Never: "never" },
  withTiming,
  cancelAnimation,
}));
vi.mock("react-native-worklets", () => ({
  scheduleOnUI: (worklet: () => void) => {
    workingClock.running = worklet.name === "startWorkingClock";
  },
}));
vi.mock("react-native-svg", () => ({
  default: svg("svg"),
  SvgXml: svg("svgXml"),
  ...Object.fromEntries(
    [
      "Circle",
      "ClipPath",
      "Defs",
      "Ellipse",
      "G",
      "LinearGradient",
      "Mask",
      "Path",
      "RadialGradient",
      "Rect",
      "Stop",
    ].map((name) => [name, svg(name[0]!.toLowerCase() + name.slice(1))]),
  ),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../components/WorkingStatusShine", () => ({ WorkingStatusShine: () => null }));
const threadSnapshots = Atom.family((_threadId: ThreadId) =>
  Atom.make<EnvironmentThreadStructure | null>(null).pipe(Atom.keepAlive),
);
const quietThread = Atom.family((threadId: ThreadId) =>
  Atom.map(threadSnapshots(threadId), (snapshot) => snapshot).pipe(Atom.setIdleTTL(0)),
);
vi.mock("../../state/duet-warm-cache", () => ({ warmDuetThread }));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: {
    quietThreadAtom: ({ threadId }: { threadId: ThreadId }) => {
      quietThreadReads.value += 1;
      return quietThread(threadId);
    },
  },
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ presentationById: new Map() }),
}));
vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
  useNavigation: () => ({}),
}));
vi.mock("../home/home-route-visibility", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../home/home-route-visibility")>()),
  useHomeRouteVisible: () => true,
}));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => selectDetail,
}));
vi.mock("../threads/thread-list-v2-items", () => ({
  ThreadStatusPill: () => null,
  threadStatusPillLabel: (kind: string) => kind,
}));
vi.mock("../threads/useOpenLinkedThread", () => ({ useOpenLinkedThreadRead: () => vi.fn() }));
vi.mock("./CaptainOrb", () => ({ CaptainOrb: () => null }));
vi.mock("./CaptainTaskRing", () => ({ CaptainTaskRing: () => null }));
vi.mock("./DuetNeedsYouSection", () => ({ useOpenDuetNeedsYouEntry: () => vi.fn() }));
vi.mock("./useDuetNavigation", () => ({ useDuetNavigation: () => true }));
vi.mock("./duetShell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./duetShell")>()),
  get duetShellEnabled() {
    return true;
  },
}));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}), useDuetSkyTokens: () => ({}) }));
vi.mock("./useCaptainsDirectory", () => ({
  useSoloInbox: () => [],
  useCaptainsDirectory: () => ({ environments: [{ environmentId, captains }], shells: [] }),
  useCaptainAssignments: () => null,
}));

const environmentId = EnvironmentId.make("home");
const captains = Array.from({ length: 8 }, (_, index): Captain => {
  const id = String(index + 1);
  return {
    id: CaptainId.make(id),
    name: `Duet ${id}`,
    role: "",
    instructions: "",
    avatar: { preset: "circle", color: "blue" },
    scopedProjectIds: [],
    reportPolicy: "react",
    coordinatorOnly: false,
    kind: "duet",
    primaryThreadId: ThreadId.make(`captain:${id}:1`),
    earlierThreadIds: [],
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    archivedAt: null,
  };
});

it("renders every active Duet directly on Home in roster order", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <CaptainsHomeSection
          fleet={null}
          hidden={false}
          viewport={createScrollVisibility()}
          environmentId={null}
          projects={[]}
          selectedThreadKey={null}
        />,
      ),
    );
    const buttons = [...container.querySelectorAll("button")].map((button) => button.ariaLabel);
    expect(buttons.filter((label) => label?.startsWith("Duet ") && label.includes(","))).toEqual(
      captains.map(({ name }) => `${name}, Offline, All projects`),
    );
    expect(buttons.some((label) => label?.startsWith("All Duets"))).toBe(false);
  } finally {
    await act(() => root.unmount());
  }
});

it("renders a cached Chorus as offline and disabled before any server answers", async () => {
  const { fleet } = resolveHomeFleetChorus({
    candidates: [{ environmentId, enabled: true, fleetChorusCapability: undefined }],
    cached: new Map([
      [
        environmentId,
        { environmentId, label: "Home", threadId: ThreadId.make("captain:chorus:0") },
      ],
    ]),
    denied: new Set(),
    live: [],
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <CaptainsHomeSection
          fleet={fleet}
          hidden={false}
          viewport={createScrollVisibility()}
          environmentId={null}
          projects={[]}
          selectedThreadKey={null}
        />,
      ),
    );
    expect(
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Chorus, Home machine offline"]',
      )?.disabled,
    ).toBe(true);
  } finally {
    await act(() => root.unmount());
  }
});

it("paints no wash of its own under Chorus, so it scrolls in the surface's one sky", async () => {
  const { fleet } = resolveHomeFleetChorus({
    candidates: [{ environmentId, enabled: true, fleetChorusCapability: undefined }],
    cached: new Map([
      [
        environmentId,
        { environmentId, label: "Home", threadId: ThreadId.make("captain:chorus:0") },
      ],
    ]),
    denied: new Set(),
    live: [],
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(() =>
    root.render(
      <CaptainsHomeSection
        fleet={fleet}
        hidden={false}
        viewport={createScrollVisibility()}
        environmentId={null}
        projects={[]}
        selectedThreadKey={null}
      />,
    ),
  );
  try {
    expect(
      container.querySelector('button[aria-label="Chorus, Home machine offline"]'),
    ).not.toBeNull();
    // A band wash would draw a gradient here; the surface's pinned sky carries the color.
    expect(container.innerHTML).not.toMatch(/<(linear|radial)gradient/i);
  } finally {
    await act(() => root.unmount());
  }
});

function rosterRow(captain: Captain, working = false): DuetHomeRow {
  return {
    captain,
    environment: { environmentId, label: "Home" },
    activity: { primary: undefined, children: [], attention: 0, working },
  };
}

function mountRoster() {
  const container = document.createElement("div");
  const root = createRoot(container);
  const registry = AtomRegistry.make();
  const viewport = createScrollVisibility();
  const render = (
    rows: ReadonlyArray<DuetHomeRow>,
    visible = true,
    onRender?: () => void,
    byDuet: ReadonlyMap<string, DuetRowWaiting> = new Map(),
  ) =>
    act(() =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <Profiler id="roster" onRender={onRender ?? (() => {})}>
            <DuetHomeSection
              rows={rows}
              visible={visible}
              viewport={viewport}
              hasCachedDuets={false}
              navigation={{ byDuet }}
              showsEnvironment={false}
              projects={[]}
              selectedThreadKey={null}
              onOpenFleet={() => {}}
            />
          </Profiler>
        </RegistryContext.Provider>,
      ),
    );
  const place = (element: Element, y: number, height: number) =>
    element.dispatchEvent(
      new CustomEvent("layout", { detail: { nativeEvent: { layout: { y, height } } } }),
    );
  const button = (name: string) => container.querySelector(`button[aria-label^="${name},"]`)!;
  withTiming.mockClear();
  cancelAnimation.mockClear();
  quietThreadReads.value = 0;
  return {
    registry,
    viewport,
    render,
    button,
    layoutSection: (y: number, height: number) => place(container.firstElementChild!, y, height),
    labels: () => [...container.querySelectorAll("button")].map((row) => row.ariaLabel),
    text: (name: string) => button(name).textContent,
    open: (name: string) => button(name).dispatchEvent(new MouseEvent("click", { bubbles: true })),
    layoutRow: (name: string, y: number, height: number) =>
      place(button(name).parentElement!, y, height),
    press: (name: string) =>
      button(name).dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
    async [Symbol.asyncDispose]() {
      await act(() => root.unmount());
      registry.dispose();
    },
  };
}

it("keeps the desktop roster order and row identity as Duet activity changes", async () => {
  await using roster = mountRoster();
  const first = rosterRow(captains[0]!);
  const second = rosterRow(captains[1]!);
  const names = () => roster.labels().map((label) => label?.split(",")[0]);
  const rosterOrder = [first.captain.name, second.captain.name];
  await roster.render([first, second]);
  expect(names()).toEqual(rosterOrder);
  const secondButton = roster.button(second.captain.name);

  const updatedAt = "2026-11-02T00:00:00.000Z";
  const updated = {
    ...second,
    activity: { ...second.activity, primary: makeThreadShellFixture({ updatedAt }) },
  };
  await roster.render([first, updated]);
  expect.soft(names()).toEqual(rosterOrder);

  const working = { ...updated, activity: { ...updated.activity, working: true } };
  await roster.render([first, working]);
  expect.soft(names()).toEqual(rosterOrder);
  expect(roster.button(second.captain.name).getAttribute("aria-label")).toContain("Working");

  const waiting = new Map<string, DuetRowWaiting>([
    [
      duetWaitingKey(environmentId, second.captain.id),
      {
        oldest: {
          kind: "input",
          key: "remote-question",
          title: "Remote question",
          environmentId,
          captainId: second.captain.id,
          threadRef: {
            environmentId: EnvironmentId.make("worker"),
            threadId: ThreadId.make("solo"),
          },
          requestId: "request",
          updatedAt,
        },
        count: 1,
        requests: 1,
      },
    ],
  ]);
  await roster.render([first, working], true, undefined, waiting);
  expect.soft(names()).toEqual(rosterOrder);
  expect.soft(roster.button(second.captain.name)).toBe(secondButton);
  expect(roster.button(second.captain.name).getAttribute("aria-label")).toContain("Needs you");

  await roster.render([first, updated]);
  expect.soft(names()).toEqual(rosterOrder);
  expect(roster.button(second.captain.name)).toBe(secondButton);
});

function threadSnapshot(captain: Captain, text: string): EnvironmentThreadStructure {
  const { updatedAt } = v2Projection;
  const threadId = captain.primaryThreadId;
  return {
    environmentId,
    projection: {
      ...v2Projection,
      thread: { ...v2Projection.thread, id: threadId },
      messages: [
        {
          id: MessageId.make("reply"),
          threadId,
          runId: null,
          nodeId: null,
          role: "assistant",
          createdBy: "agent",
          creationSource: "provider",
          text,
          attachments: [],
          streaming: false,
          createdAt: updatedAt,
          updatedAt,
        },
      ],
    },
  };
}

it("warms a Home Duet on press-in before opening it", async () => {
  await using roster = mountRoster();
  warmDuetThread.mockClear();
  selectDetail.mockClear();
  const captain = captains[0]!;

  await roster.render([rosterRow(captain)]);
  await act(() => roster.press(captain.name));
  expect(warmDuetThread).toHaveBeenCalledExactlyOnceWith(roster.registry, {
    environmentId,
    threadId: captain.primaryThreadId,
  });
  expect(selectDetail).not.toHaveBeenCalled();

  await act(() => roster.open(captain.name));
  expect(selectDetail).toHaveBeenCalledExactlyOnceWith({
    name: "Thread",
    params: { environmentId, threadId: captain.primaryThreadId },
  });
});

it("uses a server assistant excerpt without subscribing to the thread detail", async () => {
  await using roster = mountRoster();
  formatPreview.mockClear();
  const captain = { ...captains[0]!, lastAssistantExcerpt: "Server excerpt" };
  const row = {
    ...rosterRow(captain),
    activity: {
      ...rosterRow(captain).activity,
      primary: makeThreadShellFixture({
        id: captain.primaryThreadId,
        environmentId,
        visibleItemCount: 1,
      }),
    },
  };

  await roster.render([row]);
  await act(() => {
    roster.layoutSection(0, 480);
    roster.layoutRow(captain.name, 0, 60);
    roster.viewport.layout(480, 0);
  });

  expect(roster.text(captain.name)).toContain("Server excerpt");
  expect(quietThreadReads.value).toBe(0);
  expect(formatPreview).toHaveBeenCalledTimes(0);
});

it.each(["server", "fallback"])(
  "hides an interrupted local image path in the %s Duet preview and accessibility label",
  async (source) => {
    await using roster = mountRoster();
    const reply =
      "The updated quota panel is ready.\n\n![Redesigned quota panel](C:/Users/example/brain/97d";
    const captain = captains[0]!;
    const row = rosterRow(
      source === "server"
        ? { ...captain, lastAssistantExcerpt: markdownToPreview(reply) }
        : captain,
    );
    const threadId = captain.primaryThreadId;
    const primary = makeThreadShellFixture({ id: threadId, environmentId, visibleItemCount: 1 });
    if (source === "fallback") {
      roster.registry.set(threadSnapshots(threadId), threadSnapshot(captain, reply));
    }
    await roster.render([{ ...row, activity: { ...row.activity, primary } }]);
    await act(() => {
      roster.layoutSection(0, 480);
      roster.layoutRow(captain.name, 0, 60);
      roster.viewport.layout(480, 0);
    });

    const preview = "The updated quota panel is ready. Redesigned quota panel";
    expect.soft(roster.text(captain.name)).toContain(preview);
    expect.soft(roster.text(captain.name)).not.toContain("C:/Users");
    expect(roster.button(captain.name).ariaLabel).toBe(
      `${captain.name}, Ready, All projects, ${preview}`,
    );
  },
);

it("keeps warm excerpts in the first Home commit and formats only replies changed while covered", async () => {
  await using roster = mountRoster();
  formatPreview.mockClear();
  selectDetail.mockClear();
  const rows = captains.map((captain) => {
    const row = rosterRow(captain);
    const threadId = captain.primaryThreadId;
    roster.registry.set(
      threadSnapshots(threadId),
      threadSnapshot(captain, `**Reply for ${captain.name}**`),
    );
    return {
      ...row,
      activity: {
        ...row.activity,
        primary: makeThreadShellFixture({ id: threadId, environmentId, visibleItemCount: 1 }),
      },
    };
  });
  const populated = () => roster.labels().filter((label) => label?.includes("Reply")).length;
  await roster.render(rows);
  expect(populated()).toBe(0);
  expect(formatPreview).toHaveBeenCalledTimes(0);
  await act(() => {
    roster.layoutSection(0, 480);
    rows.forEach(({ captain }, index) => roster.layoutRow(captain.name, index * 60, 60));
    roster.viewport.layout(480, 0);
  });
  expect(populated()).toBe(8);
  expect(formatPreview).toHaveBeenCalledTimes(8);

  const updated = captains[0]!;
  await roster.render(rows, false);
  const covered = populated();
  await act(() => {
    roster.registry.set(
      threadSnapshots(updated.primaryThreadId),
      threadSnapshot(updated, "**Reply received in chat**"),
    );
  });
  expect(formatPreview).toHaveBeenCalledTimes(8);
  const commits: Array<{ count: number; updated: string | null }> = [];
  await roster.render(rows, true, () => {
    commits.push({ count: populated(), updated: roster.text(updated.name) });
  });
  expect(covered).toBe(8);
  expect(commits[0]).toEqual({
    count: 8,
    updated: expect.stringContaining("Reply received in chat"),
  });
  expect(formatPreview).toHaveBeenCalledTimes(9);
  await act(() => roster.open(updated.name));
  expect(selectDetail).toHaveBeenCalledExactlyOnceWith({
    name: "Thread",
    params: { environmentId, threadId: updated.primaryThreadId },
  });

  await roster.render(rows.map((row) => ({ ...row, activityUnknown: true })));
  expect(populated()).toBe(0);
  expect(roster.labels()).toContain(`${updated.name}, Offline, All projects`);
  await act(() => {
    roster.registry.set(
      threadSnapshots(updated.primaryThreadId),
      threadSnapshot(updated, "**Reply received during reconnect**"),
    );
  });
  expect(formatPreview).toHaveBeenCalledTimes(9);
  await roster.render(rows);
  expect(populated()).toBe(8);
  expect(roster.text(updated.name)).toContain("Reply received during reconnect");
  expect(formatPreview).toHaveBeenCalledTimes(10);
});

it("shows the Done status on the row until the reply is visited", async () => {
  await using roster = mountRoster();
  const captain = captains[0]!;
  const row = rosterRow(captain);
  const completedAt = "2026-11-01T00:00:00.000Z";
  const latestRun = {
    runId: RunId.make("duet-reply"),
    status: "completed" as const,
    requestedAt: null,
    startedAt: null,
    assistantMessageId: null,
    completedAt,
  };
  await roster.render([
    {
      ...row,
      activity: {
        ...row.activity,
        primary: makeThreadShellFixture({
          latestRun,
          lastVisitedAt: "2026-10-31T00:00:00.000Z",
        }),
      },
    },
  ]);
  expect(roster.text(captain.name)).toContain("Done");

  await roster.render([
    {
      ...row,
      activity: {
        ...row.activity,
        primary: makeThreadShellFixture({ latestRun, lastVisitedAt: completedAt }),
      },
    },
  ]);
  expect(roster.text(captain.name)).not.toContain("Done");
});

const setAppActive = (active: boolean) => {
  nativeMotion.active = active;
  nativeMotion.app.dispatchEvent(new Event("change"));
};
const setReduceMotion = (reduced: boolean) =>
  nativeMotion.accessibility.dispatchEvent(
    new CustomEvent("reduceMotionChanged", { detail: reduced }),
  );

it("animates only visible working Home Duets and plays the idle emblem signature once per press", async () => {
  await using roster = mountRoster();
  const [idle, working, offline] = captains;
  const rows = [
    rosterRow(idle!),
    rosterRow(working!, true),
    { ...rosterRow(offline!, true), activityUnknown: true },
  ];
  try {
    await roster.render(rows);
    expect(workingClock.running).toBe(false);
    await act(() => {
      roster.layoutSection(20, 300);
      roster.layoutRow(working!.name, 0, 60);
      roster.layoutRow(idle!.name, 60, 60);
      roster.layoutRow(offline!.name, 120, 60);
      roster.viewport.layout(120, 0);
    });
    expect(workingClock.running).toBe(true);
    expect(withTiming).toHaveBeenCalledExactlyOnceWith(
      1,
      expect.objectContaining({ duration: 600 }),
    );

    await act(() => roster.press(idle!.name));
    expect(withTiming).toHaveBeenLastCalledWith(1800, expect.objectContaining({ duration: 1800 }));
    await act(() => roster.press(offline!.name));
    expect(withTiming).toHaveBeenCalledTimes(2);

    await act(() => roster.viewport.update(200, 120));
    expect(workingClock.running).toBe(false);
    await act(() => roster.viewport.update(0, 120));
    expect(workingClock.running).toBe(true);
    await roster.render(rows, false);
    expect(workingClock.running).toBe(false);
    await roster.render(rows);
    expect(workingClock.running).toBe(true);

    await act(() => setAppActive(false));
    expect(workingClock.running).toBe(false);
    await act(() => setReduceMotion(true));
    await act(() => setAppActive(true));
    expect(workingClock.running).toBe(false);
    withTiming.mockClear();
    await act(() => roster.press(idle!.name));
    expect(withTiming).not.toHaveBeenCalled();
    await act(() => setReduceMotion(false));
    expect(workingClock.running).toBe(true);
  } finally {
    await act(() => setAppActive(true));
  }
});

it("lets a Home Duet's hover land when its turn ends, then stops the clock", async () => {
  vi.useFakeTimers();
  try {
    await using roster = mountRoster();
    const captain = captains[0]!;
    await roster.render([rosterRow(captain, true)]);
    await act(() => {
      roster.layoutSection(0, 300);
      roster.layoutRow(captain.name, 0, 60);
      roster.viewport.layout(120, 0);
    });
    expect(workingClock.running).toBe(true);

    await roster.render([rosterRow(captain)]);
    expect(withTiming).toHaveBeenLastCalledWith(0, expect.objectContaining({ duration: 420 }));
    expect(workingClock.running).toBe(true);
    await act(() => vi.advanceTimersByTime(420));
    expect(workingClock.running).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("lifts the conversation emblem on each entry and holds it still under Reduce Motion", async () => {
  const root = createRoot(document.createElement("div"));
  withTiming.mockClear();
  cancelAnimation.mockClear();
  const render = (active: boolean, state: "idle" | "working" | "offline" = "idle") =>
    act(() =>
      root.render(
        <DuetEmblemMotion active={active} state={state} size={32} glanceOnEnter>
          <span />
        </DuetEmblemMotion>,
      ),
    );
  try {
    await render(false);
    expect(withTiming).not.toHaveBeenCalled();
    await render(true);
    expect(withTiming).toHaveBeenCalledExactlyOnceWith(
      1,
      expect.objectContaining({ duration: 520 }),
    );
    await render(true);
    expect(withTiming).toHaveBeenCalledTimes(1);
    await render(true, "working");
    await render(true);
    expect(withTiming.mock.calls.map(([to, { duration }]) => [to, duration])).toEqual([
      [1, 520],
      [1, 600],
      [0, 420],
    ]);
    withTiming.mockClear();

    await act(() => setReduceMotion(true));
    expect(cancelAnimation).toHaveBeenCalled();
    await render(false);
    await render(true, "working");
    expect(withTiming).not.toHaveBeenCalled();
    expect(workingClock.running).toBe(false);

    await act(() => setReduceMotion(false));
    expect(workingClock.running).toBe(true);
    expect(withTiming).toHaveBeenLastCalledWith(1, expect.objectContaining({ duration: 600 }));
    await render(true, "offline");
    expect(workingClock.running).toBe(false);
  } finally {
    await act(() => root.unmount());
  }
});

it("shares the native clock across visible working and waiting Solo moons", async () => {
  const root = createRoot(document.createElement("div"));
  const render = (status: "working" | "needs-input" | "stopped", visible: boolean) =>
    act(() =>
      root.render(
        <>
          <SoloMoon driver="codex" state={soloMoonState(status)} size={28} active={visible} disc />
          <SoloMoon driver="pi" state={soloMoonState(status)} size={16} active={visible} />
        </>,
      ),
    );
  try {
    await render("working", false);
    expect(workingClock.running).toBe(false);
    await render("working", true);
    expect(workingClock.running).toBe(true);
    expect(withTiming).toHaveBeenCalledWith(700, expect.objectContaining({ duration: 700 }));
    await render("needs-input", true);
    expect(workingClock.running).toBe(true);
    await render("stopped", true);
    expect(workingClock.running).toBe(false);
    expect(withTiming).toHaveBeenCalledWith(300, expect.objectContaining({ duration: 300 }));
    await render("needs-input", true);
    await act(() => setReduceMotion(true));
    expect(workingClock.running).toBe(false);
    await act(() => setReduceMotion(false));
    expect(workingClock.running).toBe(true);
    await render("needs-input", false);
    expect(workingClock.running).toBe(false);
  } finally {
    await act(() => root.unmount());
  }
});
