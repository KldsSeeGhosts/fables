import { CaptainId, EnvironmentId, ThreadId, type Captain } from "@t3tools/contracts";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { LayoutChangeEvent } from "react-native";
import { expect, it, vi } from "vite-plus/test";

import { createScrollVisibility } from "../../lib/scroll-visibility";
import { CaptainsHomeSection } from "./CaptainsHomeSection";
import { DuetHomeSection, type DuetHomeRow } from "./DuetHomeSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { nativeMotion, withTiming, cancelAnimation, svg } = vi.hoisted(() => ({
  nativeMotion: { app: new EventTarget(), accessibility: new EventTarget(), active: true },
  withTiming: vi.fn((value: number) => value),
  cancelAnimation: vi.fn(),
  svg:
    (tag: string) =>
    ({ children }: { children?: ReactNode }) =>
      createElement(tag, {}, children),
}));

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
    accessibilityLabel,
    onPressIn,
  }: {
    children: ReactNode;
    accessibilityLabel: string;
    onPressIn?: () => void;
  }) => (
    <button aria-label={accessibilityLabel} onMouseDown={onPressIn}>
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
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ presentationById: new Map() }),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../home/home-route-visibility", () => ({ useHomeRouteVisible: () => true }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => vi.fn(),
}));
vi.mock("../threads/thread-list-v2-items", () => ({ ThreadStatusPill: () => null }));
vi.mock("../threads/useOpenLinkedThread", () => ({ useOpenLinkedThreadRead: () => vi.fn() }));
vi.mock("./CaptainOrb", () => ({ CaptainOrb: () => null }));
vi.mock("./CaptainTaskRing", () => ({ CaptainTaskRing: () => null }));
vi.mock("./DuetNeedsYouSection", () => ({ useOpenDuetNeedsYouEntry: () => vi.fn() }));
vi.mock("./useDuetNavigation", () => ({ useDuetNavigation: () => true }));
vi.mock("./useDuetShell", () => ({ useDuetShell: () => true }));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}) }));
vi.mock("./useCaptainsDirectory", () => ({
  useCaptainsDirectory: () => ({ environments: [{ environmentId, captains }], shells: [] }),
  useFleetChorus: () => null,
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

it("animates eligible Home Duets and cancels motion when the row or app stops being visible", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const viewport = createScrollVisibility();
  const row = (captain: Captain, working: boolean): DuetHomeRow => ({
    captain,
    environment: { environmentId, label: "Home" },
    activity: { primary: undefined, children: [], attention: 0, working },
  });
  const [idle, working, archived, offline] = captains;
  const rows = [
    row(idle!, false),
    row(working!, true),
    row({ ...archived!, archivedAt: archived!.updatedAt }, false),
    { ...row(offline!, false), activityUnknown: true },
  ];
  const render = (visible: boolean) =>
    act(() =>
      root.render(
        <DuetHomeSection
          rows={rows}
          visible={visible}
          viewport={viewport}
          hasCachedDuets={false}
          waiting={0}
          showsEnvironment={false}
          projects={[]}
          selectedThreadKey={null}
          onOpenFleet={() => {}}
          onOpenOverview={() => {}}
        />,
      ),
    );
  const place = (element: Element, y: number, height: number) =>
    element.dispatchEvent(
      new CustomEvent("layout", { detail: { nativeEvent: { layout: { y, height } } } }),
    );
  const button = (name: string) => container.querySelector(`button[aria-label^="${name},"]`)!;
  const press = (name: string) =>
    button(name).dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  const setActive = (active: boolean) => {
    nativeMotion.active = active;
    nativeMotion.app.dispatchEvent(new Event("change"));
  };
  const setReduced = (reduced: boolean) =>
    nativeMotion.accessibility.dispatchEvent(
      new CustomEvent("reduceMotionChanged", { detail: reduced }),
    );
  withTiming.mockClear();
  cancelAnimation.mockClear();
  try {
    await render(true);
    expect(withTiming).not.toHaveBeenCalled();
    await act(() => {
      place(container.firstElementChild!, 20, 300);
      for (const [index, { captain }] of rows.entries()) {
        place(button(captain.name).parentElement!, 44 + 60 * index, 60);
      }
      viewport.layout(120, 0);
    });
    expect(withTiming).toHaveBeenCalledTimes(1); // idle row comes into view
    await act(() => press(idle!.name));
    expect(withTiming).toHaveBeenCalledTimes(2); // idle creature responds to touch
    await act(() => viewport.update(124, 180));
    expect(cancelAnimation).toHaveBeenCalled();
    expect(withTiming).toHaveBeenCalledTimes(3); // working creature reacts, archived and offline hold

    cancelAnimation.mockClear();
    await render(false);
    expect(cancelAnimation).toHaveBeenCalledTimes(1);
    await act(() => viewport.update(0, 120));
    expect(withTiming).toHaveBeenCalledTimes(3);
    await render(true);
    expect(withTiming).toHaveBeenCalledTimes(4);

    cancelAnimation.mockClear();
    await act(() => setActive(false));
    expect(cancelAnimation).toHaveBeenCalledTimes(1);
    await act(() => {
      press(idle!.name);
      viewport.update(124, 180);
      setReduced(true);
    });
    await act(() => setActive(true));
    expect(withTiming).toHaveBeenCalledTimes(4);
    await act(() => setReduced(false));
    expect(withTiming).toHaveBeenCalledTimes(5);
  } finally {
    await act(() => root.unmount());
    nativeMotion.active = true;
  }
});
