import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import type { ThreadRouteTarget } from "../threadRoutes";
import {
  findLayoutTab,
  findLayoutTabByContent,
  findLayoutSurfaceTabs,
  isLayoutGhostTab,
  openLayoutGhostChat,
  selectFocusedTab,
  showLayoutContent,
  type LayoutState,
  type LayoutTabContent,
} from "./layoutModel";
import { saveLayoutNow, useLayoutStore } from "./layoutStore";
import { usePaneSiblingTabs } from "./PaneTabs";
import { useLayoutRouteSync } from "./useLayoutRouteSync";
import { useLayoutSurfaceSync } from "./surfaceSync";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";

const duetShell = vi.hoisted(() => ({ enabled: true }));
vi.mock(import("../hooks/duetShell"), () => ({
  isDuetShellEnabled: () => duetShell.enabled,
}));

const storageKey = "t3code:layout-state:v2";
const environmentId = EnvironmentId.make("local");
const target = (id: string) =>
  ({
    kind: "server",
    threadRef: scopeThreadRef(environmentId, ThreadId.make(id)),
  }) as const;
const chat = (id: string) => ({ kind: "chat", target: target(id) }) as const;
const duet = chat("captain:ye:0");
const unrelated = chat("publisher");
const kept = chat("kept");

function setup() {
  const store = useLayoutStore.getState();
  saveLayoutNow();
  const saved = localStorage.getItem(storageKey);
  store.reset();
  // Tabs opened before the routed pane mounts are saved standard-shell data; it mirrors Duet.
  useLayoutStore.setState({ singleViewPanes: false });
  return {
    [Symbol.dispose]() {
      useLayoutStore.setState({ layout: store.layout, singleViewPanes: false });
      saveLayoutNow();
      if (saved === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, saved);
    },
  };
}

const labelOf = (content: LayoutTabContent) =>
  content.kind === "chat" && content.target.kind === "server"
    ? content.target.threadRef.threadId
    : content.kind;

/** The tabs the header lists beside the focused title, from the hook every header renders them with. */
function HeaderTabs({ state }: { state: LayoutState }) {
  const focused = selectFocusedTab(state);
  const location = focused ? findLayoutTab(state, (tab) => tab.id === focused.id) : null;
  const { before, after } = usePaneSiblingTabs(location?.pane.id ?? null, focused?.id ?? null);
  return (
    <ul aria-label="Header tabs">
      {[...before, ...after].map((tab) => (
        <li key={tab.id}>{labelOf(tab.content)}</li>
      ))}
    </ul>
  );
}

function RoutedPane({ thread }: { thread: ThreadRouteTarget | null }) {
  const state = useLayoutRouteSync(thread);
  const focused = selectFocusedTab(state)?.content;
  return (
    <>
      <output>{focused ? labelOf(focused) : null}</output>
      <HeaderTabs state={state} />
    </>
  );
}

const headerTabs = (screen: Awaited<ReturnType<typeof render>>) =>
  screen.getByRole("list", { name: "Header tabs" }).elements()[0]!.querySelectorAll("li");
const headerTabLabels = (screen: Awaited<ReturnType<typeof render>>) =>
  [...headerTabs(screen)].map((item) => item.textContent);
/** The kept tabs beside the focused one in the layout model, which Duet's header no longer lists. */
const keptSiblingLabels = (state: LayoutState = useLayoutStore.getState().layout) => {
  const focused = selectFocusedTab(state);
  const location = focused ? findLayoutTab(state, (tab) => tab.id === focused.id) : null;
  return (location?.pane.tabs ?? [])
    .filter((tab) => tab.id !== focused?.id && !isLayoutGhostTab(tab))
    .map((tab) => labelOf(tab.content));
};
function expectTablessDuet(screen: Awaited<ReturnType<typeof render>>, kept: readonly string[]) {
  expect(headerTabLabels(screen)).toEqual([]);
  expect(keptSiblingLabels()).toEqual(kept);
}

const ye = chat("captain:ye:0");
const zina = chat("captain:zina:0");
const storage = chat("storage");

const layout = () => useLayoutStore.getState().layout;
const tab = (content: LayoutTabContent, state: LayoutState = layout()) =>
  findLayoutTabByContent(state, content);

it("retargets the same brief tab over a hidden brief and stops following when closed", async () => {
  using _store = setup();
  const alpha = chat("captain:brief-alpha:0");
  const beta = chat("captain:brief-beta:0");
  const from = alpha.target.threadRef;
  const to = beta.target.threadRef;
  const store = useRightPanelStore.getState();
  const getPanel = (ref: typeof from) =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
  const briefTabs = (ref: typeof from) =>
    findLayoutSurfaceTabs(layout(), ref).filter(
      ({ tab }) => tab.content.kind === "surface" && tab.content.surfaceId === "captain-brief",
    );
  function RoutedWithSurfaceSync({ thread }: { thread: ThreadRouteTarget }) {
    useLayoutSurfaceSync();
    return <RoutedPane thread={thread} />;
  }
  useLayoutStore.getState().openTab(beta);
  await using screen = await render(<RoutedWithSurfaceSync thread={beta.target} />);
  await act(() => store.open(to, "captain-brief"));
  expect(briefTabs(to)).toHaveLength(1);

  await screen.rerender(<RoutedWithSurfaceSync thread={storage.target} />);
  expect(briefTabs(to)).toHaveLength(0);
  expect(getPanel(to)).toMatchObject({ isOpen: false, surfaces: [{ id: "captain-brief" }] });

  await screen.rerender(<RoutedWithSurfaceSync thread={alpha.target} />);
  await act(() => store.open(from, "captain-brief"));
  const reusedId = briefTabs(from)[0]?.tab.id;
  expect(reusedId).toBeDefined();

  await screen.rerender(<RoutedWithSurfaceSync thread={beta.target} />);
  expect(briefTabs(to).map(({ tab }) => tab.id)).toEqual([reusedId]);
  expect(briefTabs(from)).toHaveLength(0);
  expect(getPanel(to)).toMatchObject({ isOpen: true, surfaces: [{ id: "captain-brief" }] });

  await screen.rerender(<RoutedWithSurfaceSync thread={alpha.target} />);
  expect(briefTabs(from).map(({ tab }) => tab.id)).toEqual([reusedId]);
  await act(() => store.closeSurface(from, "captain-brief"));
  await screen.rerender(<RoutedWithSurfaceSync thread={beta.target} />);
  expect(briefTabs(to)).toHaveLength(0);
  await act(() => store.open(to, "captain-brief"));
  expect(briefTabs(to)).toHaveLength(1);
  await act(() => store.closeSurface(to, "captain-brief"));
});

it("drops the temporary tab when an unrelated sidebar thread opened from a Duet task returns to the Duet", async () => {
  using _store = setup();
  useLayoutStore.getState().openTab(duet);
  const task = chat("duet-task");
  useLayoutStore.setState({
    layout: openLayoutGhostChat(layout(), duet.target.threadRef, task.target)!,
  });
  await using screen = await render(<RoutedPane thread={task.target} />);
  await expect.element(screen.getByText("duet-task")).toBeVisible();

  await screen.rerender(<RoutedPane thread={unrelated.target} />);
  await expect.element(screen.getByText("publisher")).toBeVisible();

  await act(() => useLayoutStore.getState().focusChat(duet.target));
  await screen.rerender(<RoutedPane thread={duet.target} />);
  await expect.element(screen.getByText("captain:ye:0")).toBeVisible();
  expect(tab(unrelated)).toBeNull();

  await screen.rerender(<RoutedPane thread={unrelated.target} />);
  await expect.element(screen.getByText("publisher")).toBeVisible();
  expect(tab(duet)?.pane.id).toBe(tab(unrelated)?.pane.id);
  expect(tab(duet)).not.toBeNull();
});

it("does not keep the passive Duet a regular route detour leaves", async () => {
  using _store = setup();
  const alpha = chat("captain:alpha:0");
  const beta = chat("captain:beta:0");
  useLayoutStore.getState().openTab(alpha);
  await using screen = await render(<RoutedPane thread={alpha.target} />);
  await expect.element(screen.getByText("captain:alpha:0")).toBeVisible();

  await screen.rerender(<RoutedPane thread={beta.target} />);
  await expect.element(screen.getByText("captain:beta:0")).toBeVisible();
  await screen.rerender(<RoutedPane thread={storage.target} />);
  await expect.element(screen.getByText("storage", { exact: true }).first()).toBeVisible();

  expect(tab(beta)).toBeNull();
  expect(tab(storage)?.tab.ghostOf).toBeNull();
  expectTablessDuet(screen, ["captain:alpha:0"]);
});

it("repairs a saved Duet pane on load and keeps intentional tabs and visible previews", async () => {
  using _store = setup();
  const store = useLayoutStore.getState();
  store.openTab(duet);
  store.openKeptTab(kept);
  const withPreview = showLayoutContent(layout(), unrelated);
  useLayoutStore.setState({ layout: withPreview });
  store.focusChat(duet.target);
  const visible = chat("visible");
  store.openTab(chat("other"), { placement: "new-column" });
  useLayoutStore.setState({ layout: showLayoutContent(layout(), visible) });
  store.focusChat(duet.target);
  saveLayoutNow();
  await useLayoutStore.persist.rehydrate();

  await using screen = await render(<RoutedPane thread={duet.target} />);
  await expect.element(screen.getByText("captain:ye:0")).toBeVisible();
  expect(tab(unrelated)).toBeNull();
  expect(tab(kept)?.pane.id).toBe(tab(duet)?.pane.id);
  expect(tab(visible)?.pane.activeTabId).toBe(tab(visible)?.tab.id);
  saveLayoutNow();
  expect(localStorage.getItem(storageKey)).not.toContain("publisher");
});

it.each(["sidebar", "back"] as const)(
  "leaves no abandoned passive Duet when the %s returns to the source Duet",
  async (way) => {
    using _store = setup();
    const regular = storage;
    useLayoutStore.setState({ layout: showLayoutContent(layout(), duet) });
    expect(tab(duet)?.tab.ghostOf).toBeNull();
    await using screen = await render(<RoutedPane thread={duet.target} />);
    await expect.element(screen.getByText("captain:ye:0")).toBeVisible();

    await screen.rerender(<RoutedPane thread={regular.target} />);
    await expect.element(screen.getByText("storage")).toBeVisible();
    await screen.rerender(<RoutedPane thread={zina.target} />);
    await expect.element(screen.getByText("captain:zina:0")).toBeVisible();

    if (way === "sidebar") await act(() => useLayoutStore.getState().focusChat(duet.target));
    await screen.rerender(<RoutedPane thread={duet.target} />);
    await expect.element(screen.getByText("captain:ye:0")).toBeVisible();

    expect(tab(zina)).toBeNull();
    expect(tab(duet)?.tab.ghostOf).toBeNull();
    expect(tab(duet)?.pane.tabs).toHaveLength(1);
  },
);

it("drops a passive Duet when the route returns to a deliberately kept Duet", async () => {
  using _store = setup();
  const alpha = chat("captain:alpha:0");
  const beta = chat("captain:beta:0");
  useLayoutStore.getState().openKeptTab(alpha);
  await using screen = await render(<RoutedPane thread={alpha.target} />);
  await expect.element(screen.getByText("captain:alpha:0")).toBeVisible();

  await screen.rerender(<RoutedPane thread={beta.target} />);
  await expect.element(screen.getByText("captain:beta:0")).toBeVisible();
  await screen.rerender(<RoutedPane thread={alpha.target} />);
  await expect.element(screen.getByText("captain:alpha:0")).toBeVisible();

  expect(tab(beta)).toBeNull();
  expect(tab(alpha)?.tab.ghostOf).toBeUndefined();
});

it.each([
  { name: "no explicit tabs", explicit: [] as string[] },
  { name: "an explicitly kept tab", explicit: ["kept"] },
  { name: "a side split", explicit: [] as string[], split: true },
])(
  "keeps the header tabs fixed through Ye, a thread, Zina and Ye clicks with $name",
  async ({ explicit, split }) => {
    using _store = setup();
    const store = useLayoutStore.getState();
    if (explicit.length > 0) store.openTab(kept);
    await using screen = await render(<RoutedPane thread={ye.target} />);
    await expect.element(screen.getByRole("status")).toHaveTextContent("captain:ye:0");
    const yePane = tab(ye)!.pane.id;
    if (split) {
      // A Solo opened from its Duet shows as the Duet's side surface.
      const solo = {
        kind: "surface" as const,
        threadRef: ye.target.threadRef,
        surfaceId: "thread:solo",
      };
      await act(() => {
        store.placeContent(solo, { kind: "split", paneId: yePane, side: "right" });
        store.focusPane(yePane);
      });
    }
    const splitTabs = () => layout().workspaces[0]!.columns.slice(1);
    const splitBefore = JSON.stringify(splitTabs());
    if (split) expect(splitTabs()).toHaveLength(1);

    for (const step of [ye, storage, zina, ye, storage, ye]) {
      if (findLayoutTabByContent(layout(), step)) {
        await act(() => useLayoutStore.getState().focusChat(step.target));
      }
      await screen.rerender(<RoutedPane thread={step.target} />);
      await expect.element(screen.getByRole("status")).toHaveTextContent(labelOf(step));
      expectTablessDuet(screen, explicit);
      expect(JSON.stringify(splitTabs())).toBe(splitBefore);
    }
    expect(tab(zina)).toBeNull();
    expect(tab(storage)).toBeNull();
    if (explicit.length > 0) expect(tab(kept)?.tab.ghostOf).toBeUndefined();
  },
);

it("keeps the header tabs fixed through Back and Forward", async () => {
  using _store = setup();
  useLayoutStore.getState().openTab(kept);
  await using screen = await render(<RoutedPane thread={ye.target} />);
  for (const step of [storage, zina, storage, ye, zina]) {
    await screen.rerender(<RoutedPane thread={step.target} />);
    await expect.element(screen.getByRole("status")).toHaveTextContent(labelOf(step));
    expectTablessDuet(screen, ["kept"]);
  }
});

it("opens a child from its Duet in place instead of beside it", async () => {
  using _store = setup();
  const child = chat("duet-child");
  await using screen = await render(<RoutedPane thread={ye.target} />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("captain:ye:0");

  await act(() => useLayoutStore.getState().requestNewTab({ ghostOf: ye.target.threadRef }));
  await screen.rerender(<RoutedPane thread={child.target} />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("duet-child");

  expect(tab(ye)).toBeNull();
  expect(tab(child)?.pane.tabs).toHaveLength(1);
  expectTablessDuet(screen, []);
});

it.each([
  ["a new-tab request (cmd+N)", () => void useLayoutStore.getState().requestNewTab("active-pane")],
  ["a kept open (sidebar middle-click)", () => useLayoutStore.getState().openKeptTab(storage)],
  ["an active-pane open (palette, reopen)", () => useLayoutStore.getState().openTab(storage)],
] satisfies ReadonlyArray<readonly [string, () => void]>)(
  "reuses the Duet pane's one view for %s",
  async (_name, open) => {
    using _store = setup();
    await using screen = await render(<RoutedPane thread={ye.target} />);
    await expect.element(screen.getByRole("status")).toHaveTextContent("captain:ye:0");
    const pane = tab(ye)!.pane.id;

    await act(open);
    await screen.rerender(<RoutedPane thread={storage.target} />);
    await expect.element(screen.getByRole("status")).toHaveTextContent("storage");
    expect(tab(storage)?.pane.id).toBe(pane);
    expect(tab(storage)?.tab.ghostOf).toBeNull();
    expect(tab(storage)?.pane.tabs).toHaveLength(1);
    expectTablessDuet(screen, []);
  },
);

it("keeps no tab and cycles no tab in a Duet pane", async () => {
  using _store = setup();
  useLayoutStore.getState().openTab(kept);
  await using screen = await render(<RoutedPane thread={ye.target} />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("captain:ye:0");
  const passive = tab(ye)!.tab;
  expect(passive.ghostOf).toBeNull();

  await act(() => {
    useLayoutStore.getState().keepTab(passive.id);
    useLayoutStore.getState().focusAdjacentTab(1);
    useLayoutStore.getState().openTab({ kind: "launcher", id: "duet-new-tab", context: null });
  });
  // The launcher takes the passive tab's place; the saved kept tab is untouched.
  expect(tab(ye)).toBeNull();
  const launcher = findLayoutTab(layout(), (candidate) => candidate.id === passive.id)!;
  expect(launcher.tab.content.kind).toBe("launcher");
  expect(launcher.tab.ghostOf).toBeNull();
  expect(launcher.pane.activeTabId).toBe(passive.id);
  expect(keptSiblingLabels()).toEqual(["kept"]);
});

it("still splits a Duet pane into its own pane", async () => {
  using _store = setup();
  await using screen = await render(<RoutedPane thread={ye.target} />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("captain:ye:0");
  await act(() => useLayoutStore.getState().openTab(storage, { placement: "new-column" }));
  expect(tab(storage)?.pane.id).not.toBe(tab(ye)?.pane.id);
  expect(tab(storage)?.pane.tabs).toHaveLength(1);
  expect(tab(ye)?.pane.tabs).toHaveLength(1);
});

it("opens requested and kept tabs beside the focused one in the standard shell", async () => {
  using _store = setup();
  duetShell.enabled = false;
  try {
    await using screen = await render(<RoutedPane thread={ye.target} />);
    await expect.element(screen.getByRole("status")).toHaveTextContent("captain:ye:0");
    await act(() => useLayoutStore.getState().openKeptTab(storage));
    await expect.poll(() => headerTabLabels(screen)).toHaveLength(1);
    expect(tab(storage)?.pane.id).toBe(tab(ye)?.pane.id);
    expect(tab(storage)?.tab.ghostOf).toBeUndefined();
  } finally {
    duetShell.enabled = true;
  }
});

it("closes a tab the retired automatic keep saved once a reload browses away from it", async () => {
  using _store = setup();
  const beta = chat("captain:beta:0");
  const store = useLayoutStore.getState();
  store.openTab(kept);
  store.openTab(beta);
  useLayoutStore.setState({ layout: showLayoutContent(layout(), storage) });
  const saved = JSON.parse(JSON.stringify(layout())) as LayoutState;
  const pane = saved.workspaces[0]!.columns[0]!.panes[0]!;
  pane.tabs = pane.tabs.map((candidate) =>
    candidate.id === tab(beta)!.tab.id ? { ...candidate, autoKeptDuetSource: true } : candidate,
  );
  useLayoutStore.setState({ layout: saved });
  saveLayoutNow();
  await useLayoutStore.persist.rehydrate();
  expect(tab(beta)?.tab.autoKeptDuetSource).toBe(true);

  await using screen = await render(<RoutedPane thread={storage.target} />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("storage");
  await screen.rerender(<RoutedPane thread={zina.target} />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("captain:zina:0");

  expect(tab(beta)).toBeNull();
  expect(tab(kept)).not.toBeNull();
  expectTablessDuet(screen, ["kept"]);
});

const fleet = chat("fleet");
const nuvio = chat("nuvio");

/** The v0.2.15 screen: Ye active beside three saved kept tabs with no automatic marker. */
async function savedScreenshotLayout() {
  const store = useLayoutStore.getState();
  for (const content of [ye, storage, fleet, nuvio]) store.openKeptTab(content);
  store.focusChat(ye.target);
  saveLayoutNow();
  await useLayoutStore.persist.rehydrate();
  expect(tab(storage)?.tab.autoKeptDuetSource).toBeUndefined();
}

it("lists no saved kept siblings beside an active Duet across navigation, Back/Forward and reload", async () => {
  using _store = setup();
  await savedScreenshotLayout();
  const saved = ["storage", "fleet", "nuvio"];

  await using screen = await render(<RoutedPane thread={ye.target} />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("captain:ye:0");
  expectTablessDuet(screen, saved);

  const regular = chat("regular");
  // Sidebar opens, then Back and Forward, through kept and unkept threads.
  for (const step of [fleet, regular, zina, ye, regular, nuvio, ye]) {
    if (findLayoutTabByContent(layout(), step)) {
      await act(() => useLayoutStore.getState().focusChat(step.target));
    }
    await screen.rerender(<RoutedPane thread={step.target} />);
    await expect.element(screen.getByRole("status")).toHaveTextContent(labelOf(step));
    expect(headerTabLabels(screen)).toEqual([]);
  }

  saveLayoutNow();
  await useLayoutStore.persist.rehydrate();
  await screen.rerender(<RoutedPane thread={ye.target} />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("captain:ye:0");
  expectTablessDuet(screen, saved);
});

it("lists the saved kept tabs again when the standard shell returns", async () => {
  using _store = setup();
  await savedScreenshotLayout();
  await using screen = await render(<RoutedPane thread={ye.target} />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("captain:ye:0");
  await screen.rerender(<RoutedPane thread={chat("regular").target} />);
  await screen.rerender(<RoutedPane thread={ye.target} />);
  expectTablessDuet(screen, ["storage", "fleet", "nuvio"]);

  duetShell.enabled = false;
  try {
    // The mocked shell flag has no subscription, so remount to read it.
    await screen.rerender(<RoutedPane key="standard" thread={ye.target} />);
    await expect.poll(() => headerTabLabels(screen)).toEqual(["storage", "fleet", "nuvio"]);
  } finally {
    duetShell.enabled = true;
  }
});

it("hides the saved thread's side panes when a URL opens another thread on load", async () => {
  using _store = setup();
  const before = chat("saved-thread");
  const opened = chat("opened-by-url");
  const savedRef = before.target.threadRef;
  const sideTabs = () => findLayoutSurfaceTabs(layout(), savedRef);
  // As in WorkspacePlane, the surface host that runs the sync renders inside the routed plane.
  function SurfaceSync() {
    useLayoutSurfaceSync();
    return null;
  }
  function App({ thread }: { thread: ThreadRouteTarget }) {
    const focused = selectFocusedTab(useLayoutRouteSync(thread))?.content;
    return (
      <>
        <output>{focused ? labelOf(focused) : null}</output>
        <SurfaceSync />
      </>
    );
  }
  useLayoutStore.getState().openTab(before);
  {
    await using screen = await render(<App thread={before.target} />);
    await act(() => useRightPanelStore.getState().open(savedRef, "captain-brief"));
    await act(() => useRightPanelStore.getState().open(savedRef, "diff"));
    expect(sideTabs()).toHaveLength(2);
    void screen;
  }
  saveLayoutNow();
  await useLayoutStore.persist.rehydrate();

  await using screen = await render(<App thread={opened.target} />);
  await expect.element(screen.getByText("opened-by-url")).toBeVisible();
  expect(sideTabs()).toHaveLength(0);
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, savedRef),
  ).toMatchObject({ isOpen: false });
  await act(() => useRightPanelStore.getState().closeAllSurfaces(savedRef));
});
