import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
const duetShell = vi.hoisted(() => ({ enabled: false }));
const captainState = vi.hoisted(() => ({ enabled: false }));
const captainConnection = vi.hoisted(() => ({ disconnected: false }));
const workingThreads = vi.hoisted(() => new Set<string>());
const readingThreads = vi.hoisted(() => new Set<string>());
const resetConversation = vi.hoisted(() => vi.fn());
vi.mock(import("../../hooks/duetShell"), () => ({
  isDuetShellEnabled: () => duetShell.enabled,
}));
vi.mock(import("../../state/environments"), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    useEnvironment: (id) => {
      const environment = original.useEnvironment(id);
      return id !== null && captainConnection.disconnected
        ? ({ connection: { phase: "offline" } } as ReturnType<typeof original.useEnvironment>)
        : environment;
    },
  };
});
vi.mock(import("../captains/useCaptain"), async (importOriginal) => ({
  ...(await importOriginal()),
  useCaptain: ((ref: { threadId: string } | null) =>
    captainState.enabled && ref?.threadId.startsWith("captain:")
      ? {
          id: "maria",
          primaryThreadId: ref.threadId,
          earlierThreadIds: [],
          name: "Maria",
          role: "Coordinator",
          instructions: "",
          avatar: { preset: "compass", color: "violet" },
          scopedProjectIds: [],
          reportPolicy: "context",
          coordinatorOnly: false,
          createdAt: "2026-11-24T00:00:00.000Z",
          updatedAt: "2026-11-24T00:00:00.000Z",
          archivedAt: null,
        }
      : null) as never,
}));
vi.mock(import("../../state/entities"), async (importOriginal) => {
  const { makeStreamingWorkTimelineFixture, makeThreadProjectionFixture } =
    await import("../../test-fixtures");
  return {
    ...(await importOriginal()),
    useQuietThreadShell: ((ref: { threadId: string } | null) =>
      ref !== null && workingThreads.has(ref.threadId)
        ? {
            hasPendingApprovals: false,
            hasPendingUserInput: false,
            pendingSubagentRequest: null,
            pendingBackgroundTasks: [{ kind: "command" }],
            runtime: { status: "running" },
          }
        : null) as never,
    useQuietThreadProjection: ((ref: { threadId: string } | null) =>
      ref !== null && readingThreads.has(ref.threadId)
        ? {
            projection: {
              ...makeThreadProjectionFixture(),
              turnItems: makeStreamingWorkTimelineFixture("reasoning").visibleTurnItems.flatMap(
                ({ item }) =>
                  item.type === "reasoning"
                    ? [
                        {
                          ...item,
                          type: "dynamic_tool",
                          toolName: "Read",
                          input: { path: "src/a.ts" },
                        },
                      ]
                    : [],
              ),
            },
          }
        : null) as never,
  };
});
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({ openMenu, closeMenu: () => {}, readMenu: () => null }),
}));
vi.mock(import("../captains/CaptainResetButton"), async () => {
  const { createElement } = await import("react");
  return {
    CaptainResetDialog: ({ onReset, onClose }) =>
      createElement(
        "button",
        {
          type: "button",
          onClick: () => {
            void resetConversation().then((threadId: ThreadId) => {
              onClose();
              onReset(threadId);
            });
          },
        },
        "Confirm reset",
      ),
  };
});

import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { showLayoutTabMenu } from "../../layout/PaneTabs";
import { LayoutPaneContext, useLayoutPane } from "../../layout/layoutPaneContext";
import {
  createLayoutState,
  findLayoutTab,
  findLayoutTabByContent,
  selectFocusedChatTab,
  showLayoutContent,
  type LayoutState,
  type LayoutTab,
} from "../../layout/layoutModel";
import { useLayoutStore } from "../../layout/layoutStore";
import { ensureLocalApi } from "../../localApi";
import { ChatPaneHeader, ChatPaneHeaderControls, useHeaderControlsInset } from "./ChatPaneHeader";
import { ChatHeader } from "./ChatHeader";
import { PanelLayoutControls } from "./PanelLayoutControls";

function header(title: string) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        parentThreadLink={null}
        onOpenThread={() => {}}
        rightPanelOpen={false}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

function duetHeader(threadId: string, title: string, onOpenThread = (_threadId: ThreadId) => {}) {
  return (
    <div data-chat-column className="w-full max-w-[900px]">
      <ChatPaneHeader reserveNativeControlsInset={false}>
        <ChatHeader
          activeThreadEnvironmentId={EnvironmentId.make("environment")}
          activeThreadId={ThreadId.make(threadId)}
          activeThreadTitle={title}
          isServerThread
          activeProject={null}
          parentThreadLink={null}
          onOpenThread={onOpenThread}
          rightPanelOpen={false}
        />
      </ChatPaneHeader>
      <div className="h-40">
        <div data-assistant-citation-viewport="true">
          <div className="h-full overflow-auto">
            <div style={{ blockSize: "var(--timeline-top-inset, 0px)" }} />
            <p>First message</p>
          </div>
        </div>
      </div>
    </div>
  );
}

async function desktopViewport() {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1200, 800);
  return {
    [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
  };
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

it("preserves a concurrent title update when an untouched tab menu rename ends", async () => {
  persisted.title = "New thread";
  const content = { kind: "launcher", id: "rename-target", context: null } as const;
  useLayoutStore.getState().openTab(content, { placement: "active-pane", position: "end" });
  const tabId = findLayoutTab(useLayoutStore.getState().layout, (tab) => tab.content === content)!
    .tab.id;
  function TabHeader({ title }: { title: string }) {
    return (
      <LayoutPaneContext value={{ ...useLayoutPane(), tabId }}>{header(title)}</LayoutPaneContext>
    );
  }
  await using screen = await render(<TabHeader title={persisted.title} />);
  using _menu = vi.spyOn(ensureLocalApi().contextMenu, "show").mockResolvedValue("rename");
  await showLayoutTabMenu(tabId, { x: 0, y: 0 }, []);
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await expect.element(input).toHaveValue("New thread");

  persisted.title = "Fix login redirect";
  await screen.rerender(<TabHeader title={persisted.title} />);
  await userEvent.keyboard("{Enter}");

  await expect.element(input).not.toBeInTheDocument();
  expect(persisted.title).toBe("Fix login redirect");
});

it("opens the thread menu on a desktop title click without waiting", async () => {
  openMenu.mockClear();
  using _bridge = stubGlobal("desktopBridge", {});
  await using screen = await render(header("New thread"));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).click();
  expect(openMenu).toHaveBeenCalledOnce();
});

it("keeps the Escape that cancels a rename from also reaching window shortcuts", async () => {
  persisted.title = "New thread";
  await using screen = await render(header(persisted.title));
  const titleButton = screen.getByRole("button", { name: "Thread actions for New thread" });
  await titleButton.dblClick();
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await input.fill("Unsaved title");

  // The thread find bar closes from a window keydown listener that skips handled events.
  const windowEscapes: boolean[] = [];
  const recordEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") windowEscapes.push(event.defaultPrevented);
  };
  window.addEventListener("keydown", recordEscape);
  using _listener = {
    [Symbol.dispose]: () => window.removeEventListener("keydown", recordEscape),
  };
  await userEvent.keyboard("{Escape}");

  await expect.element(input).not.toBeInTheDocument();
  await expect.element(titleButton).toHaveFocus();
  expect(persisted.title).toBe("New thread");
  expect(windowEscapes).not.toContain(false);
});

it("uses the always-tabless Duet header and keeps the hidden terminal chip", async () => {
  duetShell.enabled = true;
  try {
    await using screen = await render(
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle="New thread"
        isServerThread
        activeProject={null}
        parentThreadLink={null}
        onOpenThread={() => {}}
        rightPanelOpen={false}
        hiddenTerminal={{ shortcutLabel: null, running: false, onShow: () => {} }}
      />,
    );

    await expect
      .element(screen.getByRole("button", { name: "Thread actions for New thread" }))
      .toBeVisible();
    expect(screen.container.querySelector("[data-pane-notch]")).toBeNull();
    expect(screen.container.querySelector("[data-captain-header-hero]")).toBeNull();
    expect(screen.container.querySelector("[data-hidden-terminal-chip]")).not.toBeNull();
    expect(screen.container.querySelector('[aria-label="Status: Idle"]')).toBeNull();
  } finally {
    duetShell.enabled = false;
  }
});

it("renders no sibling tabs beside a Duet with saved kept tabs and lists them in the standard shell", async () => {
  duetShell.enabled = true;
  captainState.enabled = true;
  const originalLayout = useLayoutStore.getState().layout;
  const environmentId = EnvironmentId.make("environment");
  const duetId = ThreadId.make("captain:ye:0");
  const keep = (threadId: string) =>
    useLayoutStore.getState().openKeptTab({
      kind: "chat",
      target: { kind: "server", threadRef: scopeThreadRef(environmentId, ThreadId.make(threadId)) },
    });
  useLayoutStore.getState().reset();
  // The v0.2.15 screen: Ye beside saved kept chats and a page, none marked automatic.
  keep(duetId);
  keep("storage");
  keep("fleet");
  keep("nuvio");
  useLayoutStore.getState().openKeptTab({ kind: "settings", href: "/settings" });
  useLayoutStore
    .getState()
    .focusChat({ kind: "server", threadRef: scopeThreadRef(environmentId, duetId) });

  function FocusedHeader() {
    const layout = useLayoutStore((state) => state.layout);
    const focused = selectFocusedChatTab(layout);
    const paneContext = useLayoutPane();
    const content = focused?.tab.content;
    if (!focused || content?.kind !== "chat" || content.target.kind !== "server") return null;
    return (
      <LayoutPaneContext value={{ ...paneContext, paneId: focused.pane.id, tabId: focused.tab.id }}>
        <ChatPaneHeader reserveNativeControlsInset={false}>
          <ChatHeader
            activeThreadEnvironmentId={environmentId}
            activeThreadId={content.target.threadRef.threadId}
            activeThreadTitle="Ye"
            isServerThread
            activeProject={null}
            parentThreadLink={{ threadId: ThreadId.make("parent"), title: "Parent" }}
            onOpenThread={() => {}}
            rightPanelOpen={false}
          />
        </ChatPaneHeader>
      </LayoutPaneContext>
    );
  }
  const siblingTabs = (container: HTMLElement) => {
    const activeId = selectFocusedChatTab(useLayoutStore.getState().layout)!.tab.id;
    return [...container.querySelectorAll<HTMLElement>("[data-layout-pane-tab]")].filter(
      (element) => element.dataset.layoutPaneTab !== activeId,
    );
  };

  try {
    await using screen = await render(<FocusedHeader />);
    await expect.element(screen.getByRole("button", { name: "Duet menu for Maria" })).toBeVisible();
    await expect.element(screen.getByText("Parent")).toBeVisible();
    const pane = selectFocusedChatTab(useLayoutStore.getState().layout)!.pane;
    expect(pane.tabs).toHaveLength(5);
    expect(siblingTabs(screen.container)).toHaveLength(0);
    expect(screen.container.querySelector("[data-layout-new-tab]")).toBeNull();

    duetShell.enabled = false;
    // The mocked shell flag has no subscription, so remount to read it.
    await screen.rerender(<FocusedHeader key="standard" />);
    await expect.poll(() => siblingTabs(screen.container).length).toBe(4);
  } finally {
    useLayoutStore.setState({ layout: originalLayout });
    duetShell.enabled = false;
    captainState.enabled = false;
  }
});

it("centers the animated Duet hero and keeps its title menu at the header start", async () => {
  await using _viewport = await desktopViewport();
  duetShell.enabled = true;
  captainState.enabled = true;
  openMenu.mockClear();
  try {
    await using screen = await render(
      <header data-chat-header className="relative flex h-12 w-full max-w-[900px]">
        <ChatHeader
          activeThreadEnvironmentId={EnvironmentId.make("environment")}
          activeThreadId={ThreadId.make("captain:maria:0")}
          activeThreadTitle="Maria"
          isServerThread
          activeProject={null}
          parentThreadLink={null}
          onOpenThread={() => {}}
          rightPanelOpen={false}
        />
      </header>,
    );

    expect(screen.container.querySelector('[aria-label="Thread actions for Maria"]')).toBeNull();
    expect(screen.container.querySelector("[data-pane-notch]")).toBeNull();
    expect(screen.container.querySelector("[data-captain-hero-live]")).toBeNull();
    // Handoffs live in the Duet sidebar, not the header.
    expect(screen.container.querySelector('button[aria-label="Inbox"]')).toBeNull();

    const hero = screen.container.querySelector<HTMLElement>("[data-captain-header-hero]")!;
    expect(hero).not.toBeNull();
    expect(getComputedStyle(hero).display).toBe("flex");
    expect(getComputedStyle(hero).pointerEvents).toBe("none");
    expect(hero.querySelector("button, a, [role='button']")).toBeNull();

    const menuButton = screen.getByRole("button", { name: "Duet menu for Maria" });
    await expect.element(menuButton).toBeVisible();
    const heroAvatar = hero.querySelector("[data-captain-avatar]")!;
    const titleAvatar = menuButton.element().querySelector("[data-captain-avatar]")!;
    expect(heroAvatar.getAttribute("data-captain-emblem")).toBeTruthy();
    expect(titleAvatar.getBoundingClientRect().width).toBe(16);
    const avatarBox = heroAvatar.getBoundingClientRect();
    const headerBox = screen.container.querySelector("header")!.getBoundingClientRect();
    const menuBox = menuButton.element().getBoundingClientRect();
    const circle = hero.querySelector<HTMLElement>("[data-captain-hero-circle]")!;
    const circleBox = circle.getBoundingClientRect();
    expect(circleBox.width).toBe(44);
    expect(circleBox.height).toBe(44);
    expect(getComputedStyle(circle).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(avatarBox.width).toBe(32);
    expect(avatarBox.left + avatarBox.width / 2).toBeCloseTo(
      circleBox.left + circleBox.width / 2,
      0,
    );
    expect(avatarBox.top + avatarBox.height / 2).toBeCloseTo(
      circleBox.top + circleBox.height / 2,
      0,
    );
    expect(circleBox.left + circleBox.width / 2).toBeCloseTo(
      headerBox.left + headerBox.width / 2,
      0,
    );
    expect(menuBox.left - headerBox.left).toBeCloseTo(12, 0);

    await userEvent.click(menuButton);
    await vi.waitFor(() => {
      const items = Array.from(
        document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ).map((element) => element.textContent);
      expect(items).toEqual(
        expect.arrayContaining([
          "Customize Duet",
          "Rename",
          "Memory",
          "Change emblem",
          "New conversation",
          "Archive",
        ]),
      );
    });
    await userEvent.keyboard("{Escape}");

    await vi.waitFor(() => {
      expect(hero.querySelector('[aria-live="polite"]')?.textContent).toBe("Idle");
    });
    expect(openMenu).not.toHaveBeenCalled();

    await page.viewport(560, 800);
    await expect.element(menuButton).toBeVisible();
  } finally {
    duetShell.enabled = false;
    captainState.enabled = false;
  }
});

it("shows offline in the standard header even when the cached Duet was working", async () => {
  const threadId = "captain:maria:0";
  captainState.enabled = true;
  workingThreads.add(threadId);
  try {
    await using screen = await render(duetHeader(threadId, "Maria"));
    const state = () =>
      screen.container.querySelector("[data-captain-avatar]")?.getAttribute("data-captain-state");
    expect(state()).toBe("working");
    captainConnection.disconnected = true;
    await screen.rerender(<div key="offline">{duetHeader(threadId, "Maria")}</div>);
    expect(state()).toBe("offline");
  } finally {
    workingThreads.delete(threadId);
    captainConnection.disconnected = false;
    captainState.enabled = false;
  }
});

it("truncates a split Duet title before the compact controls", async () => {
  duetShell.enabled = true;
  captainState.enabled = false;
  const longTitle =
    "A very long split pane thread title that must truncate before the compact header controls";
  function SplitHeader() {
    const [controlsInset, measureControls] = useHeaderControlsInset();
    return (
      <LayoutPaneContext value={{ ...useLayoutPane(), split: true, tabId: "duet-tab" }}>
        <div style={{ width: 360 }}>
          <ChatPaneHeader reserveNativeControlsInset={false}>
            <ChatPaneHeaderControls measureRef={measureControls}>
              <PanelLayoutControls
                details={{ open: false, shortcutLabel: null, onToggle: () => {} }}
              />
            </ChatPaneHeaderControls>
            <ChatHeader
              activeThreadEnvironmentId={EnvironmentId.make("environment")}
              activeThreadId={ThreadId.make("thread")}
              activeThreadTitle={longTitle}
              isServerThread
              activeProject={null}
              parentThreadLink={null}
              onOpenThread={() => {}}
              rightPanelOpen={false}
              trailingInset={controlsInset}
            />
          </ChatPaneHeader>
        </div>
      </LayoutPaneContext>
    );
  }
  try {
    await using screen = await render(<SplitHeader />);
    await vi.waitFor(() => {
      const cluster = screen.container.querySelector<HTMLElement>("[data-panel-layout-controls]")!;
      const title = screen.container.querySelector<HTMLElement>("[data-duet-header-title]")!;
      expect(cluster).not.toBeNull();
      expect(title).not.toBeNull();
      expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(
        cluster.getBoundingClientRect().left,
      );
    });
  } finally {
    duetShell.enabled = false;
  }
});

it("includes layout tab actions in a split Duet title menu", async () => {
  duetShell.enabled = true;
  captainState.enabled = true;
  const originalLayout = useLayoutStore.getState().layout;
  useLayoutStore.setState({ layout: createLayoutState() });
  const environmentId = EnvironmentId.make("environment");
  const threadRef = scopeThreadRef(environmentId, ThreadId.make("captain:maria:0"));
  const content = { kind: "chat", target: { kind: "server", threadRef } } as const;
  const neighborRef = scopeThreadRef(environmentId, ThreadId.make("thread:neighbor"));
  useLayoutStore
    .getState()
    .openTab(
      { kind: "chat", target: { kind: "server", threadRef: neighborRef } },
      { placement: "active-pane", position: "end" },
    );
  useLayoutStore.getState().openTab(content, { placement: "active-pane", position: "end" });
  const tabId = findLayoutTab(useLayoutStore.getState().layout, (tab) => tab.content === content)!
    .tab.id;
  function SplitDuetHeader() {
    return (
      <LayoutPaneContext value={{ ...useLayoutPane(), split: true, tabId }}>
        <ChatHeader
          activeThreadEnvironmentId={environmentId}
          activeThreadId={threadRef.threadId}
          activeThreadTitle="Maria"
          isServerThread
          activeProject={null}
          parentThreadLink={null}
          onOpenThread={() => {}}
          rightPanelOpen={false}
        />
      </LayoutPaneContext>
    );
  }
  try {
    await using screen = await render(<SplitDuetHeader />);
    await userEvent.click(screen.getByRole("button", { name: "Duet menu for Maria" }));

    await vi.waitFor(() => {
      const items = Array.from(
        document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ).map((element) => element.textContent);
      for (const label of ["Split right", "Split down", "Close"]) {
        expect(items.some((item) => item?.startsWith(label))).toBe(true);
      }
    });
    await userEvent.keyboard("{Escape}");
  } finally {
    useLayoutStore.setState({ layout: originalLayout });
    duetShell.enabled = false;
    captainState.enabled = false;
  }
});

it("leaves Close out of the title menu when the Duet's only neighbor is its own Tasks panel", async () => {
  duetShell.enabled = true;
  captainState.enabled = true;
  const originalLayout = useLayoutStore.getState().layout;
  const environmentId = EnvironmentId.make("environment");
  const threadRef = scopeThreadRef(environmentId, ThreadId.make("captain:maria:0"));
  const pane = (id: string, tab: LayoutTab) => ({ id, tabs: [tab], activeTabId: tab.id, size: 1 });
  const layout: LayoutState = {
    focusedWorkspaceId: "workspace",
    workspaces: [
      {
        id: "workspace",
        name: null,
        focusedPaneId: "duet-pane",
        cameraWidth: null,
        columns: [
          {
            id: "left",
            width: 0.5,
            panes: [
              pane("duet-pane", {
                id: "duet-tab",
                content: { kind: "chat", target: { kind: "server", threadRef } },
              }),
            ],
          },
          {
            id: "right",
            width: 0.5,
            panes: [
              pane("tasks-pane", {
                id: "tasks-tab",
                content: { kind: "surface", threadRef, surfaceId: "duet-tasks" },
              }),
            ],
          },
        ],
      },
    ],
  };
  useLayoutStore.setState({ layout });
  function DuetBesideTasksHeader() {
    return (
      <LayoutPaneContext value={{ ...useLayoutPane(), split: true, tabId: "duet-tab" }}>
        <ChatHeader
          activeThreadEnvironmentId={environmentId}
          activeThreadId={threadRef.threadId}
          activeThreadTitle="Maria"
          isServerThread
          activeProject={null}
          parentThreadLink={null}
          onOpenThread={() => {}}
          rightPanelOpen={false}
        />
      </LayoutPaneContext>
    );
  }
  try {
    await using screen = await render(<DuetBesideTasksHeader />);
    await userEvent.click(screen.getByRole("button", { name: "Duet menu for Maria" }));

    await vi.waitFor(() => {
      const items = Array.from(
        document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ).map((element) => element.textContent ?? "");
      expect(items.some((item) => item.startsWith("Split right"))).toBe(true);
      expect(items.some((item) => item.startsWith("Close"))).toBe(false);
    });
    await userEvent.keyboard("{Escape}");
  } finally {
    useLayoutStore.setState({ layout: originalLayout });
    duetShell.enabled = false;
    captainState.enabled = false;
  }
});

it("keeps the activity pill centered and the same size through a step crossfade", async () => {
  await using _viewport = await desktopViewport();
  duetShell.enabled = true;
  captainState.enabled = true;
  workingThreads.clear();
  workingThreads.add("captain:maria:0");
  readingThreads.clear();
  document.documentElement.dataset.appShell = "duet";
  try {
    using _timers = fakeTimers();
    vi.setSystemTime(0);
    await using screen = await render(duetHeader("captain:maria:0", "Maria"));
    const hero = screen.container.querySelector<HTMLElement>("[data-captain-header-hero]")!;
    const pill = (layer: "current" | "outgoing") =>
      hero.querySelector<HTMLElement>(`[data-captain-hero-live-label="${layer}"]`);

    expect(pill("outgoing")).toBeNull();
    expect(pill("current")?.textContent).toBe("Running a command");
    const button = screen.getByRole("button", { name: "Maria Running a command" }).element();
    const pillBox = button.getBoundingClientRect();
    const heroBox = hero.getBoundingClientRect();
    expect(pillBox.left + pillBox.width / 2).toBeCloseTo(heroBox.left + heroBox.width / 2, 0);
    // Measures the glyphs, not the box, so start-aligned text fails; clipped glyphs don't count.
    const textCenter = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const glyphs = range.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      const left = Math.max(glyphs.left, box.left);
      const right = Math.min(glyphs.right, box.right);
      return (left + right) / 2;
    };
    const assertTextCentered = () => {
      const pillCenter = button.getBoundingClientRect().left + pillBox.width / 2;
      expect(button.querySelectorAll("svg")).toHaveLength(2);
      expect(textCenter(button.querySelector(".font-semibold")!)).toBeCloseTo(pillCenter, 0);
      expect(textCenter(pill("current")!)).toBeCloseTo(pillCenter, 0);
    };
    assertTextCentered();
    const circle = hero.querySelector<HTMLElement>("[data-captain-hero-circle]")!;
    // The circle wears the pill's surface, so transcript text never shows through either.
    expect(getComputedStyle(circle).backgroundColor).toBe(getComputedStyle(button).backgroundColor);
    expect(getComputedStyle(circle).borderTopColor).toBe(getComputedStyle(button).borderTopColor);
    expect(getComputedStyle(circle).boxShadow).toBe(getComputedStyle(button).boxShadow);
    const assertClearance = () => {
      const circleBox = circle.getBoundingClientRect();
      const status = button.getBoundingClientRect();
      const firstMessage = screen.getByText("First message").element().getBoundingClientRect();
      expect(status.top - circleBox.bottom).toBeGreaterThanOrEqual(6);
      expect(status.top - circleBox.bottom).toBeLessThanOrEqual(8);
      expect(circleBox.left + circleBox.width / 2).toBeCloseTo(status.left + status.width / 2, 0);
      expect(firstMessage.top - status.bottom).toBeGreaterThanOrEqual(8);
      const viewport = screen.container
        .querySelector("[data-assistant-citation-viewport]")!
        .getBoundingClientRect();
      // Messages scroll on under the floating status instead of clipping above it.
      expect(viewport.top).toBeLessThan(status.top);
    };
    assertClearance();
    await page.viewport(560, 800);
    assertClearance();
    expect(hero.getBoundingClientRect().top).toBeGreaterThan(
      hero.closest("[data-chat-header]")!.getBoundingClientRect().bottom,
    );
    expect(hero.querySelector(".working-status-shine")).toBeNull();

    readingThreads.add("captain:maria:0");
    vi.setSystemTime(1_000);
    await screen.rerender(duetHeader("captain:maria:0", "Maria"));

    const outgoing = pill("outgoing");
    const current = pill("current");
    expect(hero.querySelectorAll("[data-captain-hero-live-label]")).toHaveLength(2);
    expect(outgoing?.textContent).toBe("Running a command");
    expect(current?.textContent).toBe("Reading a.ts");
    expect(button.getBoundingClientRect().width).toBe(pillBox.width);
    expect(textCenter(outgoing!)).toBeCloseTo(textCenter(current!), 0);

    await act(() => vi.advanceTimersByTimeAsync(220));

    expect(hero.querySelectorAll("[data-captain-hero-live-label]")).toHaveLength(1);
    expect(pill("outgoing")).toBeNull();
    expect(pill("current")?.textContent).toBe("Reading a.ts");
    expect(button.getBoundingClientRect().width).toBe(pillBox.width);
    expect(button.getBoundingClientRect().height).toBe(pillBox.height);
    assertTextCentered();
  } finally {
    delete document.documentElement.dataset.appShell;
    duetShell.enabled = false;
    captainState.enabled = false;
    workingThreads.clear();
    readingThreads.clear();
  }
});

it("resets a Duet's live status when switching to another Duet", async () => {
  await using _viewport = await desktopViewport();
  duetShell.enabled = true;
  captainState.enabled = true;
  workingThreads.clear();
  workingThreads.add("captain:maria:0");
  try {
    await using screen = await render(duetHeader("captain:maria:0", "Maria"));
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-captain-hero-live]")?.textContent).toContain(
        "Running a command",
      );
    });
    const current = screen.container.querySelector('[data-captain-hero-live-label="current"]');
    expect(current?.textContent).toBe("Running a command");
    expect(current?.querySelector(".working-status-shine")).toBeNull();

    await screen.rerender(duetHeader("captain:james:0", "James"));

    const hero = screen.container.querySelector<HTMLElement>("[data-captain-header-hero]")!;
    expect(hero.querySelector("[data-captain-hero-live]")).toBeNull();
    expect(hero.textContent).not.toContain("Running a command");
    expect(hero.querySelector('[aria-live="polite"]')?.textContent).toBe("Idle");
  } finally {
    duetShell.enabled = false;
    captainState.enabled = false;
    workingThreads.clear();
  }
});

it("ignores a reset that completes after switching away and back", async () => {
  duetShell.enabled = true;
  captainState.enabled = true;
  const opened = vi.fn();
  const reset = Promise.withResolvers<ThreadId>();
  resetConversation.mockReturnValueOnce(reset.promise);
  const maria = () => duetHeader("captain:maria:0", "Maria", opened);
  try {
    await using screen = await render(maria());
    await screen.getByRole("button", { name: "Duet menu for Maria" }).click();
    await page.getByRole("menuitem", { name: "New conversation" }).click();
    await screen.getByRole("button", { name: "Confirm reset" }).click();
    await screen.rerender(duetHeader("captain:james:0", "James", opened));
    await expect
      .element(screen.getByRole("button", { name: "Confirm reset" }))
      .not.toBeInTheDocument();
    await screen.rerender(maria());

    await act(() => reset.resolve(ThreadId.make("captain:maria:1")));
    expect(opened).not.toHaveBeenCalled();
  } finally {
    resetConversation.mockReset();
    duetShell.enabled = false;
    captainState.enabled = false;
  }
});

it("renames a passive Duet tab on the first title double-click instead of keeping a hidden tab", async () => {
  duetShell.enabled = true;
  const originalLayout = useLayoutStore.getState().layout;
  const threadRef = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"));
  const content = { kind: "chat", target: { kind: "server", threadRef } } as const;
  useLayoutStore.setState({ layout: createLayoutState() });
  useLayoutStore.getState().openKeptTab({
    kind: "chat",
    target: {
      kind: "server",
      threadRef: scopeThreadRef(threadRef.environmentId, ThreadId.make("kept")),
    },
  });
  useLayoutStore.setState({ layout: showLayoutContent(useLayoutStore.getState().layout, content) });
  const tabId = findLayoutTabByContent(useLayoutStore.getState().layout, content)!.tab.id;
  function PassiveHeader() {
    return (
      <LayoutPaneContext value={{ ...useLayoutPane(), tabId }}>
        {header("New thread")}
      </LayoutPaneContext>
    );
  }
  try {
    await using screen = await render(<PassiveHeader />);
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    await expect.element(screen.getByRole("textbox", { name: "Thread title" })).toBeVisible();
    expect(findLayoutTabByContent(useLayoutStore.getState().layout, content)!.tab.ghostOf).toBe(
      null,
    );
    await userEvent.keyboard("{Escape}");
  } finally {
    useLayoutStore.setState({ layout: originalLayout });
    duetShell.enabled = false;
  }
});
