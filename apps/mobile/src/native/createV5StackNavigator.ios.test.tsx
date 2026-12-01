import { useAtomValue } from "@effect/atom-react";
import type { ParamListBase, StackNavigationState } from "@react-navigation/native";
import { Atom } from "effect/reactivity";
import {
  act,
  createContext,
  use,
  useMemo,
  type ComponentProps,
  type ContextType,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import type { Stack as NativeStack } from "react-native-screens";
import { expect, it, vi } from "vite-plus/test";

type ScreenProps = ComponentProps<typeof NativeStack.Screen>;
const screens = vi.hoisted(() => new Map<string, ScreenProps>());

vi.mock("react-native", () => ({
  StyleSheet: { flatten: (style: unknown) => style },
  View: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("react-native-screens", () => ({
  Tabs: {
    Host: ({ children }: { children?: ReactNode }) => children,
    Screen: ({ children }: { children?: ReactNode }) => children,
  },
  Stack: {
    Host: ({ children }: { children?: ReactNode }) => children,
    Screen: (props: ScreenProps) => {
      screens.set(props.screenKey, props);
      return props.children;
    },
  },
}));
vi.mock("@react-navigation/native", () => ({
  NavigationContext: createContext(undefined),
  NavigationRouteContext: createContext(undefined),
  usePreventRemoveContext: () => ({ preventedRoutes: {} }),
}));
vi.mock("@react-navigation/native-stack", () => ({ NativeStackView: () => null }));
vi.mock("gt-react-native", () => ({
  msg: (copy: string) => copy,
  useGT: () => (copy: string) => copy,
  useMessages: () => (copy: unknown) => String(copy),
}));
vi.mock("./V5StackHeader.ios", () => ({ V5StackHeader: () => null }));
vi.mock("./NativeColumnContent.ios", () => ({
  NativeColumnContent: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("./NativeScrollViewMarker", () => ({
  NativeScrollEdgeEffectsContext: createContext(undefined),
}));
vi.mock("../features/captains/duetShell", () => ({
  get duetShellEnabled() {
    return false;
  },
}));
vi.mock("../features/captains/useDuetTokens", () => ({
  useDuetTokens: () => ({ foreground: "#fff" }),
}));
vi.mock("../features/layout/workspace/navigation-tabs", () => ({
  WORKSPACE_TAB_LABELS: { threads: "Chats" },
  NAVIGATION_TAB_ICONS: { threads: "text.bubble" },
  useEnabledNavigationTabs: () => ["threads"],
}));
vi.mock("../features/layout/workspace/useSystemWorkspaceTabBar", () => ({
  useCompactWorkspaceTabs: () => false,
  useSystemWorkspaceTabBar: () => true,
}));
vi.mock("../components/ui/useControlTheme", () => ({
  useControlTheme: () => ({ colors: { "--color-primary": "#fff" } }),
}));
vi.mock("./native-layout-metrics", () => ({ useDeviceType: () => "phone" }));
vi.mock("../features/layout/workspace/WorkspaceTabDock", () => ({ WorkspaceTabDock: () => null }));
vi.mock("../features/layout/workspace/WorkspaceTabDock.ios", () => ({
  WorkspaceTabDock: () => null,
}));
vi.mock("../features/layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: false, variant: "expanded" } }),
  useWorkspacePaneState: () => ({ panes: { primarySidebarVisible: true } }),
}));
vi.mock("../features/layout/workspace/useSelectWorkspaceTab", () => ({
  useSelectWorkspaceTab: () => () => undefined,
}));
vi.mock("../features/layout/workspace/WorkspaceTabsContext", () => {
  const context = createContext<ContextType<typeof WorkspaceTabsContext>>(null);
  const empty = Atom.make(null);
  return {
    WorkspaceTabsContext: context,
    useWorkspaceTabs: () => {
      const controls = use(context);
      const state = useAtomValue(controls?.stateAtom ?? empty);
      return useMemo(() => (controls && state ? { ...controls, state } : null), [controls, state]);
    },
  };
});

import { V5CardStackView, type V5StackViewProps } from "./createV5StackNavigator.ios";
import { NativeStackScreenOptions } from "./StackHeader";
import { WorkspaceSlotOptionsContext, type WorkspaceSlotOptions } from "./v5-workspace-context";
import { WorkspaceNativeTabs } from "../features/layout/workspace/WorkspaceNativeTabs.ios";
import { WorkspaceTabsContext } from "../features/layout/workspace/WorkspaceTabsContext";
import { initialWorkspaceTabsState } from "../features/layout/workspace/workspace-tabs-state";
import { NativeWorkspaceTabActivityContext } from "./v5-workspace-context";

const home = { key: "home", name: "Home" };
const thread = { key: "thread", name: "Thread" };

function fire(
  key: string,
  event: "onWillAppear" | "onWillDisappear" | "onDidAppear" | "onDidDisappear" | "onDismiss",
) {
  const handler = screens.get(key)?.[event] as (() => void) | undefined;
  if (!handler) throw new Error(`No ${event} for ${key}`);
  act(() => (handler as (key: string) => void)(key));
}

function renderThreadStack(tabActive?: boolean) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  screens.clear();
  const state: StackNavigationState<ParamListBase> = {
    key: "stack",
    type: "stack",
    stale: false,
    index: 1,
    routeNames: ["Home", "Thread"],
    routes: [home, thread],
    preloadedRoutes: [],
  };
  const navigation = { getState: () => state, emit: vi.fn(), dispatch: vi.fn() };
  const descriptor = (route: typeof home) => ({
    route,
    navigation,
    options: {},
    render: () => null,
  });
  const onRootVisibilityChange = vi.fn();
  const onNativePopChange = vi.fn();
  const stack = (
    <V5CardStackView
      {...({
        state,
        navigation,
        descriptors: { home: descriptor(home), thread: descriptor(thread) },
        describe: () => descriptor(home),
      } as unknown as V5StackViewProps)}
      onRootVisibilityChange={onRootVisibilityChange}
      onNativePopChange={onNativePopChange}
    />
  );
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      tabActive === undefined ? (
        stack
      ) : (
        <NativeWorkspaceTabActivityContext value={{ active: tabActive, isActive: () => tabActive }}>
          {stack}
        </NativeWorkspaceTabActivityContext>
      ),
    ),
  );
  return {
    onRootVisibilityChange,
    onNativePopChange,
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it("forgets native Back when a full-screen presentation covers the top card", () => {
  using stack = renderThreadStack();

  // A presentation covers the thread: nothing in the stack appears beneath it.
  fire("thread", "onWillDisappear");
  fire("thread", "onDidDisappear");
  expect(stack.onNativePopChange).toHaveBeenLastCalledWith(null);

  // Native Back reveals Home, so the thread stays the card being popped.
  fire("thread", "onWillDisappear");
  fire("home", "onWillAppear");
  fire("thread", "onDidDisappear");
  expect(stack.onNativePopChange).toHaveBeenLastCalledWith("thread");
});

it("hides the root when a detail card appears, including after a cancelled back swipe", () => {
  using stack = renderThreadStack(true);

  // Cold-start deep link: Home's initial willAppear arrives before the thread's.
  fire("home", "onWillAppear");
  fire("thread", "onWillAppear");
  expect(stack.onRootVisibilityChange).toHaveBeenLastCalledWith(false);

  fire("home", "onWillAppear");
  fire("thread", "onDidAppear");
  expect(stack.onRootVisibilityChange).toHaveBeenLastCalledWith(false);
});

it("ignores card events from an inactive workspace tab", () => {
  using stack = renderThreadStack(false);

  fire("home", "onWillAppear");
  fire("thread", "onWillDisappear");
  expect(stack.onRootVisibilityChange).not.toHaveBeenCalled();
  expect(stack.onNativePopChange).not.toHaveBeenCalled();
});

type Route = StackNavigationState<ParamListBase>["routes"][number];
type Descriptors = V5StackViewProps["descriptors"];

function makeState(routes: readonly Route[]): StackNavigationState<ParamListBase> {
  return {
    key: "stack",
    type: "stack",
    stale: false,
    index: routes.length - 1,
    routeNames: ["Home", "Thread"],
    routes: [...routes],
    preloadedRoutes: [],
  };
}

it("releases thread route options after popped routes leave a retained tab", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  screens.clear();
  const latest: { slot: WorkspaceSlotOptions | null } = { slot: null };
  let routes: Route[] = [home];
  let state = makeState(routes);
  const navigation = { getState: () => state, emit: vi.fn(), dispatch: vi.fn() };
  const descriptorFor = (route: Route) => ({
    route,
    navigation,
    options: {},
    render: () =>
      route.name === "Thread" ? <NativeStackScreenOptions options={{ title: route.key }} /> : null,
  });
  const descriptorsFor = (current: readonly Route[]) =>
    Object.fromEntries(
      current.map((route) => [route.key, descriptorFor(route)]),
    ) as unknown as Descriptors;
  let descriptors = descriptorsFor(routes);

  function Harness() {
    latest.slot = use(WorkspaceSlotOptionsContext);
    return (
      <V5CardStackView
        {...({
          state,
          navigation,
          descriptors,
          describe: () => descriptorFor(home),
        } as unknown as V5StackViewProps)}
      />
    );
  }

  const workspace = {
    stateAtom: Atom.make(initialWorkspaceTabsState("threads")),
    dispatch: vi.fn(),
    isTabActive: () => true,
    bottomClearance: 0,
    settingsOpen: false,
    getScrollOffset: () => 0,
    recordScrollOffset: () => undefined,
    cancelSearch: () => undefined,
  };
  const root = createRoot(document.createElement("div"));
  const render = () => {
    const children = () => <Harness />;
    act(() =>
      root.render(
        <WorkspaceTabsContext value={workspace}>
          <WorkspaceNativeTabs hidden={false}>{children}</WorkspaceNativeTabs>
        </WorkspaceTabsContext>,
      ),
    );
  };

  try {
    render();
    const threadKeys: string[] = [];
    for (let index = 1; index <= 5; index += 1) {
      const key = `thread-${index}`;
      threadKeys.push(key);
      routes.push({ key, name: "Thread" });
      state = makeState(routes);
      descriptors = descriptorsFor(routes);
      render();
      expect(latest.slot?.byRoute.has(key)).toBe(true);
    }
    expect(latest.slot?.byRoute.size).toBe(5);

    const top = threadKeys[4]!;
    const previous = threadKeys[3]!;
    fire(top, "onWillDisappear");
    fire(previous, "onWillAppear");
    expect(latest.slot?.byRoute.size).toBe(5);
    fire(top, "onWillAppear");
    fire(top, "onDidAppear");
    expect(latest.slot?.byRoute.size).toBe(5);
    expect(navigation.dispatch).not.toHaveBeenCalled();

    for (const key of threadKeys.toReversed()) {
      routes = routes.filter((route) => route.key !== key);
      state = makeState(routes);
      descriptors = descriptorsFor(routes);
      render();
      expect(latest.slot?.byRoute.has(key)).toBe(true);
      fire(key, "onDismiss");
      expect(latest.slot?.byRoute.has(key)).toBe(false);
    }
    expect(latest.slot?.byRoute.size).toBe(0);

    routes = [home, { key: top, name: "Thread" }];
    state = makeState(routes);
    descriptors = descriptorsFor(routes);
    render();
    fire(top, "onDismiss");
    expect(latest.slot?.byRoute.get(top)).toMatchObject({ title: top });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
