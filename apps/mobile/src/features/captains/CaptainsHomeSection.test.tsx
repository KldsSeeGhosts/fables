import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  CaptainId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  type Captain,
} from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act, createElement, Profiler, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { LayoutChangeEvent } from "react-native";
import { expect, it, vi } from "vite-plus/test";

import { v2Projection } from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import { createScrollVisibility } from "../../lib/scroll-visibility";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { makeThreadShellFixture } from "../../test-fixtures";
import { CaptainsHomeSection } from "./CaptainsHomeSection";
import { DuetProfilePortrait } from "./DuetCreature";
import { DuetHomeSection, type DuetHomeRow } from "./DuetHomeSection";
import { resolveHomeFleetChorus } from "./fleetChorusHome";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { nativeMotion, activeNativeLoops, withTiming, cancelAnimation, svg } = vi.hoisted(() => ({
  nativeMotion: { app: new EventTarget(), accessibility: new EventTarget(), active: true },
  activeNativeLoops: new Set<object>(),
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
  useAnimatedValue: () => useState(() => ({ interpolate: () => 0, setValue() {} }))[0],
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
  useReducedMotion: () => false,
  interpolate: () => 0,
  Easing: { linear: (t: number) => t, bezier: () => ({ factory: () => (t: number) => t }) },
  ReduceMotion: { Never: "never" },
  withTiming,
  cancelAnimation,
}));
vi.mock("react-native-worklets", () => ({ scheduleOnUI: vi.fn() }));
vi.mock("react-native-svg", () => ({
  default: svg("svg"),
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
vi.mock("./duetShell", () => ({
  get duetShellEnabled() {
    return true;
  },
}));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}) }));
vi.mock("./useCaptainsDirectory", () => ({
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
  const render = (rows: ReadonlyArray<DuetHomeRow>, visible = true, onRender?: () => void) =>
    act(() =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <Profiler id="roster" onRender={onRender ?? (() => {})}>
            <DuetHomeSection
              rows={rows}
              visible={visible}
              viewport={viewport}
              hasCachedDuets={false}
              navigation={{ byDuet: new Map() }}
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

it("warms a connected Home Duet on press-in before opening it", async () => {
  await using roster = mountRoster();
  warmDuetThread.mockClear();
  selectDetail.mockClear();
  const captain = captains[0]!;

  await roster.render([{ ...rosterRow(captain), environmentConnected: false }]);
  await act(() => roster.press(captain.name));
  expect(warmDuetThread).not.toHaveBeenCalled();

  await roster.render([{ ...rosterRow(captain), environmentConnected: true }]);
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

it("animates eligible Home Duets and cancels motion when the row or app stops being visible", async () => {
  await using roster = mountRoster();
  const [idle, working, archived, offline] = captains;
  const rows = [
    rosterRow(idle!),
    rosterRow(working!, true),
    rosterRow({ ...archived!, archivedAt: archived!.updatedAt }),
    { ...rosterRow(offline!, true), activityUnknown: true },
  ];
  const setActive = (active: boolean) => {
    nativeMotion.active = active;
    nativeMotion.app.dispatchEvent(new Event("change"));
  };
  const setReduced = (reduced: boolean) =>
    nativeMotion.accessibility.dispatchEvent(
      new CustomEvent("reduceMotionChanged", { detail: reduced }),
    );
  try {
    await roster.render(rows);
    expect(roster.labels()).toEqual([
      expect.stringMatching(new RegExp(`^${working!.name}, Working`)),
      expect.stringMatching(new RegExp(`^${idle!.name}, Ready`)),
      expect.stringMatching(new RegExp(`^${offline!.name}, Offline`)),
    ]);
    expect(withTiming).not.toHaveBeenCalled();
    await act(() => {
      roster.layoutSection(20, 300);
      roster.layoutRow(idle!.name, 44, 60);
      roster.layoutRow(working!.name, 104, 60);
      roster.layoutRow(offline!.name, 164, 60);
      roster.viewport.layout(120, 0);
    });
    expect(withTiming).not.toHaveBeenCalled();
    expect(activeNativeLoops.size).toBe(0);
    await act(() => roster.press(idle!.name));
    expect(withTiming).toHaveBeenCalledTimes(1);
    await act(() => roster.viewport.update(124, 180));
    expect(cancelAnimation).toHaveBeenCalled();
    expect(activeNativeLoops.size).toBe(2);
    expect(withTiming).toHaveBeenCalledTimes(1);
    await act(() => roster.viewport.update(184, 120));
    expect(activeNativeLoops.size).toBe(0);
    await act(() => roster.viewport.update(0, 120));
    expect(activeNativeLoops.size).toBe(0);
    expect(withTiming).toHaveBeenCalledTimes(1);

    await act(() => roster.viewport.update(124, 180));
    expect(activeNativeLoops.size).toBeGreaterThan(0);
    await roster.render(rows, false);
    expect(activeNativeLoops.size).toBe(0);
    await roster.render(rows);
    expect(activeNativeLoops.size).toBeGreaterThan(0);

    await act(() => setActive(false));
    expect(activeNativeLoops.size).toBe(0);
    await act(() => setReduced(true));
    await act(() => setActive(true));
    expect(activeNativeLoops.size).toBe(0);
    await act(() => setReduced(false));
    expect(activeNativeLoops.size).toBeGreaterThan(0);

    await act(() => setReduced(true));
    expect(activeNativeLoops.size).toBe(0);
  } finally {
    await act(() => setActive(true));
  }
});

it("loops while Chorus works, reacts once to other states, and holds still offline", async () => {
  await using roster = mountRoster();
  const captain = { ...captains[0]!, kind: "chorus" as const, name: "Chorus" };
  const ready = { ...rosterRow(captain), fleetState: "ready" as const };
  await roster.render([ready]);
  await act(() => {
    roster.layoutSection(0, 160);
    roster.layoutRow(captain.name, 0, 100);
    roster.viewport.update(100, 120);
  });
  expect(withTiming).not.toHaveBeenCalled();
  await act(() => roster.viewport.update(0, 120));
  await act(() => roster.press(captain.name));
  expect(withTiming).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ duration: 520 }));

  await roster.render([{ ...ready, activity: { ...ready.activity, working: true } }]);
  expect(activeNativeLoops.size).toBeGreaterThan(0);
  const reply = {
    runId: RunId.make("chorus-reply"),
    requestedAt: null,
    startedAt: null,
    assistantMessageId: null,
    completedAt: "2026-11-01T00:00:00.000Z",
  };
  const primary = makeThreadShellFixture({ latestRun: { ...reply, status: "completed" } });
  const completed = { ...ready, activity: { ...ready.activity, primary } };
  await roster.render([completed]);
  expect(activeNativeLoops.size).toBe(0);
  expect(withTiming).toHaveBeenLastCalledWith(1, expect.objectContaining({ duration: 620 }));
  await roster.render([completed]);
  expect(withTiming).toHaveBeenCalledTimes(2);

  await roster.render([{ ...ready, activity: { ...ready.activity, attention: 1 } }]);
  expect(withTiming).toHaveBeenLastCalledWith(1, expect.objectContaining({ duration: 1600 }));
  await roster.render([
    {
      ...ready,
      activity: {
        ...ready.activity,
        primary: makeThreadShellFixture({ latestRun: { ...reply, status: "failed" } }),
      },
    },
  ]);
  expect(withTiming).toHaveBeenLastCalledWith(1, expect.objectContaining({ duration: 420 }));

  await roster.render([{ ...ready, fleetState: "offline" }]);
  await act(() => roster.press(captain.name));
  expect(withTiming).toHaveBeenCalledTimes(4);
});

it("lifts the idle conversation creature on entry and stops when Reduce Motion is enabled", async () => {
  const root = createRoot(document.createElement("div"));
  withTiming.mockClear();
  cancelAnimation.mockClear();
  const captain = captains[0]!;
  const render = (active: boolean) =>
    act(async () => {
      root.render(
        <NativeWorkspaceTabActivityContext value={{ active, isActive: () => active }}>
          <DuetProfilePortrait captain={captain} state="idle" animateOnEnter />
        </NativeWorkspaceTabActivityContext>,
      );
    });
  const reduceMotion = (enabled: boolean) =>
    nativeMotion.accessibility.dispatchEvent(
      new CustomEvent("reduceMotionChanged", { detail: enabled }),
    );
  try {
    await render(false);
    expect(withTiming).not.toHaveBeenCalled();
    await render(true);
    expect(withTiming).toHaveBeenCalledExactlyOnceWith(
      1,
      expect.objectContaining({ duration: 520 }),
    );
    await act(() => reduceMotion(true));
    expect(cancelAnimation).toHaveBeenCalledTimes(1);
    await render(false);
    await render(true);
    expect(withTiming).toHaveBeenCalledTimes(1);
    await act(() => reduceMotion(false));
    expect(withTiming).toHaveBeenCalledTimes(2);
    await render(false);
    expect(cancelAnimation).toHaveBeenCalledTimes(2);
  } finally {
    await act(() => root.unmount());
  }
});
