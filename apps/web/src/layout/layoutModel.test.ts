import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  canCloseLayoutTab,
  closeLayoutTab,
  closedLayoutTabIds,
  moveLayoutTabToNewWorkspace,
  createLayoutState,
  decodePersistedLayoutState,
  findLayoutTab,
  focusLayoutTab,
  ghostLoneLayoutChats,
  isBlankLayoutWorkspace,
  keepLayoutTab,
  layoutChatSwaps,
  moveLayoutTab,
  moveLayoutTabToWorkspace,
  openLayoutGhostChat,
  openLayoutKeptTab,
  openLayoutTab,
  placeLayoutContent,
  placeLayoutTabs,
  pruneInactiveDuetPreviews,
  replaceFocusedLayoutContent,
  replaceLayoutTabContent,
  resizeLayoutColumnEdge,
  sameLayoutSpan,
  selectFocusedTab,
  selectFocusedLayoutGhostId,
  selectFocusedWorkspace,
  selectLayoutPaneSlots,
  selectLayoutStripSize,
  selectWorkspaceForDisplay,
  shareLayoutBeside,
  showLayoutContent,
  THREAD_TERMINAL_SURFACE_ID,
  type LayoutState,
  type LayoutTab,
  type LayoutTabContent,
  type LayoutTabPlacement,
} from "./layoutModel";
import type { DraftId } from "../composerDraftStore";
import type { ThreadRouteTarget } from "../threadRoutes";
import type { LayoutWhenNoRoom } from "./layoutBehavior";

const environmentId = EnvironmentId.make("local");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread"));
const chat: LayoutTabContent = { kind: "chat", target: { kind: "server", threadRef } };
const otherRef = scopeThreadRef(environmentId, ThreadId.make("other"));
const diff: LayoutTabContent = { kind: "surface", threadRef, surfaceId: "diff" };
const next: LayoutTabContent = {
  kind: "chat",
  target: { kind: "server", threadRef: scopeThreadRef(environmentId, ThreadId.make("next")) },
};

const columnsOf = (state: LayoutState) =>
  state.workspaces[0]!.columns.map((column) =>
    column.panes.flatMap((pane) => pane.tabs.map((tab) => tab.content)),
  );

/*
 * Layouts as text: workspaces of columns of panes of tabs. `A` is a kept chat of thread A, `~A`
 * its ghost, `t:A` A's terminal, `+` (or `+2`) a launcher, `+:A` one opened from A, `PR` the pull
 * requests page; `*` marks a pane's active tab and `!` the focused one.
 */
type Shape = string[][][];

const refOf = (name: string) => scopeThreadRef(environmentId, ThreadId.make(name));
const chatOf = (name: string): LayoutTabContent => ({
  kind: "chat",
  target: { kind: "server", threadRef: refOf(name) },
});
const draftOf = (name: string): LayoutTabContent => ({
  kind: "chat",
  target: { kind: "draft", draftId: name as DraftId },
});

function tabOf(label: string): LayoutTab {
  const name = label.replace(/^~/, "");
  const content: LayoutTabContent = name.startsWith("+")
    ? {
        kind: "launcher",
        id: name,
        context: name.startsWith("+:") ? { kind: "server", threadRef: refOf(name.slice(2)) } : null,
      }
    : name === "PR"
      ? { kind: "pull-requests" }
      : name.startsWith("t:")
        ? { kind: "surface", threadRef: refOf(name.slice(2)), surfaceId: "thread-terminal" }
        : chatOf(name);
  return { id: name, content, ...(label.startsWith("~") ? { ghostOf: null } : {}) };
}

function layoutOf(...shapes: Shape[]): LayoutState {
  const paneId = (w: number, c: number, p: number) => `w${w}c${c}p${p}`;
  const focus = shapes
    .flatMap((columns, w) =>
      columns.flatMap((panes, c) =>
        panes.flatMap((labels, p) =>
          labels.some((label) => label.includes("!")) ? [{ w, pane: paneId(w, c, p) }] : [],
        ),
      ),
    )
    .at(0);
  const workspaces = shapes.map((columns, w) => ({
    id: `w${w}`,
    name: null,
    cameraWidth: null,
    focusedPaneId: focus?.w === w ? focus.pane : null,
    columns: columns.map((panes, c) => ({
      id: `w${w}c${c}`,
      width: 1,
      panes: panes.map((labels, p) => {
        const tabs = labels.map((label) => tabOf(label.replace(/[*!]/g, "")));
        const active = Math.max(
          labels.findIndex((label) => /[*!]/.test(label)),
          0,
        );
        return { id: paneId(w, c, p), size: 1 / panes.length, tabs, activeTabId: tabs[active]!.id };
      }),
    })),
  }));
  return { workspaces, focusedWorkspaceId: `w${focus?.w ?? 0}` };
}

function shapeOf(state: LayoutState): Shape[] {
  const focused = selectFocusedTab(state);
  return state.workspaces
    .filter((workspace, index, all) => index < all.length - 1 || !isBlankLayoutWorkspace(workspace))
    .map((workspace) =>
      workspace.columns.map((column) =>
        column.panes.map((pane) =>
          pane.tabs.map((tab) => {
            const content = tab.content;
            const name =
              content.kind === "launcher"
                ? "+"
                : content.kind === "pull-requests"
                  ? "PR"
                  : content.kind === "surface"
                    ? `t:${content.threadRef.threadId}`
                    : content.kind === "chat"
                      ? content.target.kind === "server"
                        ? content.target.threadRef.threadId
                        : `draft:${content.target.draftId}`
                      : content.kind;
            const mark =
              tab.id === focused?.id && workspace.id === state.focusedWorkspaceId
                ? "!"
                : tab.id === pane.activeTabId && pane.tabs.length > 1
                  ? "*"
                  : "";
            return `${tab.ghostOf !== undefined ? "~" : ""}${name}${mark}`;
          }),
        ),
      ),
    );
}

const column = (id: string, width: number) => ({
  id,
  width,
  panes: [{ id: `${id}-pane`, tabs: [], activeTabId: null, size: 1 }],
});

function drawnRightEdges(
  state: LayoutState,
  viewportWidth: number,
  whenNoRoom: LayoutWhenNoRoom = "shrink-then-scroll",
): number[] {
  const { slots, stripWidth } = selectLayoutPaneSlots(state.workspaces[0]!, {
    width: viewportWidth,
    whenNoRoom,
  });
  return slots.map((slot) =>
    Math.round((slot.rect.left + slot.rect.width) * stripWidth * viewportWidth),
  );
}

function chatFor(id: string): LayoutTabContent {
  return {
    kind: "chat",
    target: { kind: "server", threadRef: scopeThreadRef(environmentId, ThreadId.make(id)) },
  };
}

function findChatTab(state: LayoutState, threadId: string) {
  return findLayoutTab(
    state,
    (candidate) =>
      candidate.content.kind === "chat" &&
      candidate.content.target.kind === "server" &&
      candidate.content.target.threadRef.threadId === threadId,
  );
}

function autoKeptDuetSourceOf(state: LayoutState, threadId: string): true | undefined {
  return findChatTab(state, threadId)?.tab.autoKeptDuetSource;
}

function tabContents(state: LayoutState) {
  return state.workspaces.map((workspace) =>
    workspace.columns
      .flatMap((column) => column.panes)
      .flatMap((pane) => pane.tabs.map((tab) => tab.content)),
  );
}

describe("showLayoutContent", () => {
  it("opens a thread in place of the ghost chat whose side panel has focus, not in the panel", () => {
    const withPanel = openLayoutTab(showLayoutContent(createLayoutState(), chat), diff, {
      placement: "new-column",
    });
    expect(selectFocusedTab(withPanel)?.content).toBe(diff);

    const shown = showLayoutContent(withPanel, next);

    expect(columnsOf(shown)).toEqual([[next], [diff]]);
    expect(selectFocusedTab(shown)?.content).toBe(next);
  });

  // A sidebar click on D, per the open rules: a ghost or launcher is replaced in place, a kept
  // tab never is, and a thread already open is focused where it is.
  it.each<{ case: string; layout: Shape[]; expected: Shape[] }>([
    {
      case: "(a) the first open in an empty window is the ghost",
      layout: [],
      expected: [[[["~D!"]]]],
    },
    {
      case: "(a) one pane, its ghost is replaced in place",
      layout: [[[["~A!"]]]],
      expected: [[[["~D!"]]]],
    },
    {
      case: "(a) one pane, a kept tab gets the ghost after it",
      layout: [[[["A!"]]]],
      expected: [[[["A", "~D!"]]]],
    },
    {
      case: "(a) a launcher is replaced in place by the ghost",
      layout: [[[["A", "+!"]]]],
      expected: [[[["A", "~D!"]]]],
    },
    {
      case: "(a) a launcher replaces the pane's previous ghost, keeping its other tabs",
      layout: [[[["~A", "B", "+!", "C"]]]],
      expected: [[[["B", "~D!", "C"]]]],
    },
    {
      case: "(b) several tabs, the focused ghost is replaced in its slot",
      layout: [[[["A", "~B!", "C"]]]],
      expected: [[[["A", "~D!", "C"]]]],
    },
    {
      case: "(b) a focused kept tab keeps its place; the pane's one ghost moves after it",
      layout: [[[["A", "~B", "C!"]]]],
      expected: [[[["A", "C", "~D!"]]]],
    },
    {
      case: "(b) a page tab is kept",
      layout: [[[["PR!"]]]],
      expected: [[[["PR", "~D!"]]]],
    },
    {
      case: "(c) split, focus left: only the left pane changes",
      layout: [[[["A!"]], [["~B"]]]],
      expected: [[[["A", "~D!"]], [["~B"]]]],
    },
    {
      case: "(c) split, focus right: only the right pane changes",
      layout: [[[["A"]], [["~B!"]]]],
      expected: [[[["A"]], [["~D!"]]]],
    },
    {
      case: "(d) already open in the other pane: focus moves there",
      layout: [[[["A!"]], [["D"]]]],
      expected: [[[["A"]], [["D!"]]]],
    },
    {
      case: "(d) already open in a background tab: it becomes active",
      layout: [[[["A!", "D"]]]],
      expected: [[[["A", "D!"]]]],
    },
    {
      case: "(d) already open in another workspace: that workspace takes focus",
      layout: [[[["A!"]]], [[["D*"]]]],
      expected: [[[["A"]]], [[["D!"]]]],
    },
    {
      case: "(e) a focused terminal hands the open to its thread's ghost chat",
      layout: [[[["~A"], ["t:A!"]]]],
      expected: [[[["~D!"], ["t:A"]]]],
    },
    {
      case: "(e) a focused terminal whose thread's chat is kept: the ghost opens after that chat",
      layout: [[[["A"], ["t:A!"]]]],
      expected: [[[["A", "~D!"], ["t:A"]]]],
    },
    {
      case: "(e) a terminal with no chat of its thread is never replaced",
      layout: [[[["B"]], [["t:A!"]]]],
      expected: [[[["B"]], [["t:A", "~D!"]]]],
    },
  ])("$case", ({ layout, expected }) => {
    const state = layout.length === 0 ? createLayoutState() : layoutOf(...layout);
    expect(shapeOf(showLayoutContent(state, chatOf("D")))).toEqual(expected);
  });
});

describe("openLayoutKeptTab", () => {
  // (f) middle click: a kept tab after the open's target, or the open one kept.
  it.each<{ case: string; layout: Shape[]; expected: Shape[] }>([
    {
      case: "a kept tab after the focused tab, the pane's ghost left alone",
      layout: [[[["~A", "B!"]]]],
      expected: [[[["~A", "B", "D!"]]]],
    },
    {
      case: "a kept tab after a focused ghost, never replacing it",
      layout: [[[["~A!"]]]],
      expected: [[[["~A", "D!"]]]],
    },
    {
      case: "a ghost already showing the thread is kept",
      layout: [[[["A!", "~D"]]]],
      expected: [[[["A", "D!"]]]],
    },
  ])("$case", ({ layout, expected }) => {
    expect(shapeOf(openLayoutKeptTab(layoutOf(...layout), chatOf("D")))).toEqual(expected);
  });
});

describe("placeLayoutContent", () => {
  it("places exact side splits before companions while commands keep their grouping", () => {
    const before = openLayoutTab(showLayoutContent(createLayoutState(), chat), diff, {
      placement: "new-column",
    });
    const paneId = before.workspaces[0]!.columns[0]!.panes[0]!.id;
    const withNext = openLayoutTab(before, next, { placement: "new-column" });
    const tabId = selectFocusedTab(withNext)!.id;
    for (const exact of [false, true]) {
      const destination = { kind: "split", paneId, side: "right", exact } as const;
      const expected = exact ? [[chat], [next], [diff]] : [[chat], [diff], [next]];
      const placed = placeLayoutContent(before, next, destination);
      const moved = moveLayoutTab(withNext, tabId, destination);
      expect(columnsOf(placed)).toEqual(expected);
      expect(columnsOf(moved)).toEqual(expected);
      expect(selectFocusedTab(placed)?.content).toBe(next);
      expect(selectFocusedTab(moved)?.content).toBe(next);
    }
  });
});

describe("placeLayoutTabs", () => {
  // An app's open (focus: false) leaves the user where they are, an empty workspace included.
  const focusOn = (state: LayoutState, workspaceId: string) => ({
    ...state,
    focusedWorkspaceId: workspaceId,
  });
  it.each<{ case: string; layout: LayoutState; placement: LayoutTabPlacement; expected: Shape[] }>([
    {
      case: "into another workspace from an empty middle one",
      layout: focusOn(layoutOf([[["A"]]], [], [[["C"]]], []), "w1"),
      placement: { kind: "after", tabId: "C" },
      expected: [[[["A"]]], [[["+!"]]], [[["C*", "X"]]]],
    },
    {
      case: "into another workspace from the empty last one",
      layout: focusOn(layoutOf([[["A"]]], [[["C"]]], []), "w2"),
      placement: { kind: "after", tabId: "C" },
      expected: [[[["A"]]], [[["C*", "X"]]]],
    },
    {
      case: "into a new workspace from an empty middle one",
      layout: focusOn(layoutOf([[["A"]]], [], [[["C"]]], []), "w1"),
      placement: { kind: "column", workspaceId: "w3", index: 0 },
      expected: [[[["A"]]], [[["+!"]]], [[["C"]]], [[["X"]]]],
    },
    {
      case: "an exact side split from an empty workspace preserves focus",
      layout: focusOn(layoutOf([[["A"]], [["t:A"]]], []), "w1"),
      placement: { kind: "split", paneId: "w0c0p0", side: "right", exact: true },
      expected: [[[["A"]], [["X"]], [["t:A"]]]],
    },
    {
      case: "into the focused workspace",
      layout: layoutOf([[["A!"]], [["B"]]], []),
      placement: { kind: "after", tabId: "B" },
      expected: [[[["A!"]], [["B*", "X"]]]],
    },
  ])("$case", ({ layout, placement, expected }) => {
    const placed = placeLayoutTabs(layout, [tabOf("X")], placement, {
      activate: null,
      focus: false,
    });
    expect(shapeOf(placed)).toEqual(expected);
    expect(placed.focusedWorkspaceId).toBe(layout.focusedWorkspaceId);
  });
});

describe("ghost tabs", () => {
  it("stay ghosts when a sent first message promotes their draft", () => {
    const state = showLayoutContent(createLayoutState(), draftOf("draft"));
    const promoted = replaceLayoutTabContent(state, selectFocusedTab(state)!.id, chatOf("D"));
    expect(shapeOf(promoted)).toEqual([[[["~D!"]]]]);
  });

  it("keep a plain ghost parent when its lineage child opens beside it", () => {
    const opened = openLayoutGhostChat(layoutOf([[["~A!"]]]), refOf("A"), {
      kind: "server",
      threadRef: refOf("child"),
    });
    expect(opened && shapeOf(opened)).toEqual([[[["A", "~child!"]]]]);
  });

  it("are kept by opening them again while focused, even as a lone tab", () => {
    const ghostOfD = (layout: LayoutState) => selectFocusedLayoutGhostId(layout, chatOf("D"));
    expect(ghostOfD(layoutOf([[["A", "~D!"]]]))).toBe("D");
    expect(ghostOfD(layoutOf([[["~D"]], [["A!"]]]))).toBeNull();
    expect(ghostOfD(layoutOf([[["A", "D!"]]]))).toBeNull();
    expect(ghostOfD(layoutOf([[["~D!"]]]))).toBe("D");
    const lineage = openLayoutGhostChat(layoutOf([[["A!"]]]), refOf("A"), {
      kind: "server",
      threadRef: refOf("D"),
    })!;
    expect(ghostOfD(lineage)).toBe(selectFocusedTab(lineage)!.id);
  });

  it("start as the lone chat of a layout saved before ghosts", () => {
    expect(shapeOf(ghostLoneLayoutChats(layoutOf([[["A!"]]])))).toEqual([[[["~A!"]]]]);
    expect(shapeOf(ghostLoneLayoutChats(layoutOf([[["A!", "B"]]])))).toEqual([[[["A!", "B"]]]]);
  });
});

describe("blank workspaces", () => {
  const launcher: LayoutTabContent = { kind: "launcher", id: "new", context: null };
  it.each<{ case: string; open: (state: LayoutState) => LayoutState; expected: Shape[] }>([
    {
      case: "a thread opened as a new tab takes the blank tab's place",
      open: (state) => openLayoutTab(state, chatOf("D"), { placement: "active-pane" }),
      expected: [[[["D!"]]]],
    },
    {
      case: "a thread opened in a new column takes the blank tab's place",
      open: (state) => openLayoutTab(state, chatOf("D"), { placement: "new-column" }),
      expected: [[[["D!"]]]],
    },
    {
      case: "a thread split below takes the blank tab's place",
      open: (state) => openLayoutTab(state, chatOf("D"), { placement: "split-down" }),
      expected: [[[["D!"]]]],
    },
    {
      case: "a surface placed in the background takes the blank tab's place",
      open: (state) =>
        placeLayoutTabs(
          state,
          [tabOf("t:A")],
          { kind: "column", workspaceId: "w0", index: 1 },
          { activate: null, focus: false },
        ),
      expected: [[[["t:A!"]]]],
    },
    {
      case: "another blank tab sits beside it",
      open: (state) => openLayoutTab(state, launcher, { placement: "active-pane" }),
      expected: [[[["+", "+!"]]]],
    },
  ])("$case", ({ open, expected }) => {
    expect(shapeOf(open(layoutOf([[["+!"]]])))).toEqual(expected);
  });

  it("gives up the spare's blank tab to a tab moved down into it", () => {
    const moved = moveLayoutTabToWorkspace(layoutOf([[["A!"], ["B"]]], [[["+"]]]), 1);
    expect(shapeOf(moved)).toEqual([[[["B"]]], [[["A!"]]]]);
    expect(moved.workspaces.map(isBlankLayoutWorkspace)).toEqual([false, false, true]);
  });

  it("gives Duets the full strip on repeat visits and restores Details with its chat", () => {
    const duet = "captain:ye:0";
    const details = {
      kind: "surface",
      threadRef: refOf(duet),
      surfaceId: "captain-brief",
    } as const;
    const overview = { kind: "captains", href: "/captains" } as const;
    let state = replaceLayoutTabContent(
      layoutOf([[["~captain:ye:0!"]], [["panel"]]]),
      "panel",
      details,
    );
    const shown = (layout: LayoutState) =>
      selectWorkspaceForDisplay(selectFocusedWorkspace(layout));
    for (let visit = 0; visit < 2; visit++) {
      state = replaceFocusedLayoutContent(state, overview);
      const { slots } = selectLayoutPaneSlots(shown(state), {
        width: 1200,
        whenNoRoom: "always-shrink",
      });
      expect(slots.map((slot) => slot.rect.width)).toEqual([1]);
      const task = placeLayoutContent(state, chatOf("task"), {
        kind: "split",
        paneId: "w0c0p0",
        side: "right",
      });
      expect(shown(task).columns.map((column) => column.panes[0]!.tabs[0]!.content)).toEqual([
        overview,
        chatOf("task"),
      ]);
      state = replaceFocusedLayoutContent(state, chatOf(duet));
      expect(shown(state).columns).toHaveLength(2);
      expect(columnsOf(state)).toEqual([[chatOf(duet)], [details]]);
    }
    const split = openLayoutTab(state, overview, { placement: "new-column" });
    expect(shown(split).columns).toHaveLength(3);
    const withDiff = replaceLayoutTabContent(state, "panel", diff);
    expect(shown(replaceFocusedLayoutContent(withDiff, overview)).columns).toHaveLength(2);
    const shared = replaceLayoutTabContent(
      layoutOf([[["~captain:ye:0!"]], [["panel*", "t:other"]]]),
      "panel",
      details,
    );
    expect(shown(replaceFocusedLayoutContent(shared, overview)).columns).toHaveLength(2);
  });

  it("restores a split Captains page with its deep link", () => {
    const content = {
      kind: "captains",
      href: "/captains?env=local&captain=maria&view=tasks",
    } as const;
    const layout = openLayoutTab(layoutOf([[["A!"]]]), content, { placement: "new-column" });
    const saved: unknown = JSON.parse(JSON.stringify(layout));
    const restored = decodePersistedLayoutState(saved);
    expect(columnsOf(restored)).toEqual([[chatOf("A")], [content]]);
    expect(selectFocusedTab(restored)?.content).toEqual(content);
  });

  it("loads a layout saved with tabless empty workspaces as blank tabs", () => {
    const saved = JSON.parse(
      JSON.stringify({ ...layoutOf([[["A"]]], [], []), focusedWorkspaceId: "w1" }),
    );
    const loaded = decodePersistedLayoutState(saved);
    expect(tabContents(loaded)).toEqual([
      [chatOf("A")],
      [{ kind: "launcher", id: expect.any(String), context: null }],
    ]);
    expect(selectFocusedTab(loaded)?.content.kind).toBe("launcher");
  });
});

describe("closeLayoutTab", () => {
  it.each<{ case: string; layout: Shape[]; close: string; expected: Shape[] }>([
    {
      case: "a workspace's last thread gives way to a blank tab",
      layout: [[[["A!"]]], [[["B"]]], [[["+"]]]],
      close: "A",
      expected: [[[["+!"]]], [[["B"]]]],
    },
    {
      case: "a workspace's last surface gives way to a blank tab",
      layout: [[[["t:A!"]]], [[["B"]]], [[["+"]]]],
      close: "t:A",
      expected: [[[["+!"]]], [[["B"]]]],
    },
    {
      case: "a blank tab beside other tabs closes like any tab",
      layout: [[[["A", "+!"]]], [[["+2"]]]],
      close: "+",
      expected: [[[["A!"]]]],
    },
    {
      case: "a workspace's last blank tab closes it and lands in the one above",
      layout: [[[["A"]]], [[["+!"]]], [[["B"]]], [[["+2"]]]],
      close: "+",
      expected: [[[["A!"]]], [[["B"]]]],
    },
    {
      case: "the top workspace's last blank tab closes it and lands in the one below",
      layout: [[[["+!"]]], [[["A"]]], [[["+2"]]]],
      close: "+",
      expected: [[[["A!"]]]],
    },
    {
      case: "the spare's blank tab goes back up and the spare stays",
      layout: [[[["A"]]], [[["+!"]]]],
      close: "+",
      expected: [[[["A!"]]]],
    },
  ])("$case", ({ layout, close, expected }) => {
    const state = layoutOf(...layout);
    const closed = closeLayoutTab(state, close);
    expect(shapeOf(closed)).toEqual(expected);
    expect(closed.workspaces.map(isBlankLayoutWorkspace).at(-1)).toBe(true);
    expect(closed.workspaces).toHaveLength(expected.length + 1);
    expect(canCloseLayoutTab(state, close)).toBe(true);
  });

  it.each<{ case: string; after: (state: LayoutState) => LayoutState; thread: string | null }>([
    {
      case: "a blank tab loses its thread once the thread's chat closes",
      after: (state) => closeLayoutTab(state, "A"),
      thread: null,
    },
    {
      case: "a blank tab loses its thread once the thread's chat moves to another workspace",
      after: (state) => moveLayoutTabToWorkspace(focusLayoutTab(state, "A"), 1),
      thread: null,
    },
    {
      case: "a blank tab keeps its thread while one of the thread's surfaces stays",
      after: (state) =>
        closeLayoutTab(
          placeLayoutTabs(
            state,
            [tabOf("t:A")],
            { kind: "after", tabId: "A" },
            {
              activate: null,
              focus: false,
            },
          ),
          "A",
        ),
      thread: "A",
    },
  ])("$case", ({ after, thread }) => {
    const state = after(layoutOf([[["A", "C", "+:A!"]]], [[["B"]]]));
    const blank = findLayoutTab(state, (tab) => tab.id === "+:A")?.tab.content;
    expect(blank?.kind === "launcher" ? blank.context : undefined).toEqual(
      thread === null ? null : { kind: "server", threadRef: refOf(thread) },
    );
  });

  it("keeps a blank tab's thread when the draft it was opened from becomes a thread", () => {
    const drafted = showLayoutContent(createLayoutState(), draftOf("draft"));
    const draftTab = selectFocusedTab(drafted)!;
    const withBlank = openLayoutTab(drafted, {
      kind: "launcher",
      id: "blank",
      context: { kind: "draft", draftId: "draft" as DraftId },
    });
    const promoted = replaceLayoutTabContent(withBlank, draftTab.id, chatOf("D"));
    const blank = findLayoutTab(promoted, (tab) => tab.content.kind === "launcher")?.tab.content;
    expect(blank?.kind === "launcher" ? blank.context : undefined).toEqual({
      kind: "server",
      threadRef: refOf("D"),
    });
  });

  it("leaves the window's last blank tab, which has no close", () => {
    const state = layoutOf([[["+!"]]]);
    expect(closeLayoutTab(state, "+")).toBe(state);
    expect(canCloseLayoutTab(state, "+")).toBe(false);
  });
});

describe("layoutChatSwaps", () => {
  // Companions follow the chat: the thread swapped off a pane hides its terminal and side panes.
  it.each<{ case: string; before: Shape[]; after: Shape[]; swaps: string[] }>([
    {
      case: "a ghost replaced in place",
      before: [[[["~A!"]]]],
      after: [[[["~D!"]]]],
      swaps: ["A>D"],
    },
    {
      case: "a kept chat with a ghost opened after it",
      before: [[[["A!"]]]],
      after: [[[["A", "~D!"]]]],
      swaps: ["A>D"],
    },
    {
      case: "focus moving to a thread open in the other pane",
      before: [[[["A!"]], [["D"]]]],
      after: [[[["A"]], [["D!"]]]],
      swaps: [],
    },
    {
      case: "focus moving to a thread already open in the same pane",
      before: [[[["A!", "~D"]]]],
      after: [[[["A", "~D!"]]]],
      swaps: ["A>D focus only"],
    },
    {
      case: "a ghost opening beside a terminal with no chat",
      before: [[[["t:A!"]]]],
      after: [[[["t:A", "~D!"]]]],
      swaps: [],
    },
  ])("$case", ({ before, after, swaps }) => {
    const name = (target: ThreadRouteTarget) =>
      target.kind === "server" ? target.threadRef.threadId : target.kind;
    expect(
      layoutChatSwaps(layoutOf(...before), layoutOf(...after)).map(
        ({ from, to, focusOnly }) => `${name(from)}>${name(to)}${focusOnly ? " focus only" : ""}`,
      ),
    ).toEqual(swaps);
  });
});

describe("placeLayoutTabs", () => {
  it("gives an empty workspace a focused pane when a surface arrives in the background", () => {
    const before = createLayoutState();
    const tab: LayoutTab = { id: "diff", content: diff };
    const after = placeLayoutTabs(
      before,
      [tab],
      { kind: "column", workspaceId: before.focusedWorkspaceId, index: 0 },
      { activate: null, focus: false },
    );
    expect(selectFocusedTab(after)).toBe(tab);
  });

  it("keeps the current chat focused when a surface arrives in the background", () => {
    const before = layoutOf([[["A!"]]]);
    const after = placeLayoutTabs(
      before,
      [{ id: "diff", content: diff }],
      { kind: "column", workspaceId: before.focusedWorkspaceId, index: 1 },
      { activate: null, focus: false },
    );
    expect(selectFocusedTab(after)).toBe(selectFocusedTab(before));
  });
});

describe("replaceLayoutTabContent", () => {
  it("leaves an open thread alone when the tab to replace has already closed", () => {
    const before = openLayoutTab(createLayoutState(), chat);
    expect(replaceLayoutTabContent(before, "closed-tab", chat)).toBe(before);
  });
});

describe("resizeLayoutColumnEdge", () => {
  it("keeps the dragged edge under the pointer when the strip was arranged wider than the window", () => {
    const viewportWidth = 1000;
    const base: LayoutState = {
      focusedWorkspaceId: "workspace",
      workspaces: [
        {
          id: "workspace",
          name: null,
          focusedPaneId: null,
          cameraWidth: 1200,
          columns: [column("chat", 0.5), column("terminal", 0.55)],
        },
      ],
    };
    const { unitWidth } = selectLayoutPaneSlots(base.workspaces[0]!, {
      width: viewportWidth,
      whenNoRoom: "shrink-then-scroll",
    });
    expect(drawnRightEdges(base, viewportWidth)).toEqual([600, 1260]);

    const pointers = Array.from({ length: 41 }, (_, index) => 300 + index * 10);
    const drawn = pointers.map((pointer) =>
      drawnRightEdges(
        resizeLayoutColumnEdge(
          base,
          "chat",
          pointer / viewportWidth,
          "shrink-then-scroll",
          viewportWidth,
          unitWidth,
        ),
        viewportWidth,
      ),
    );
    expect(drawn).toEqual(pointers.map((pointer) => [pointer, pointer + 660]));
  });

  it("lands the dragged edge where it is released when columns always shrink to fit", () => {
    const viewportWidth = 1000;
    const base: LayoutState = {
      focusedWorkspaceId: "workspace",
      workspaces: [
        {
          id: "workspace",
          name: null,
          focusedPaneId: null,
          cameraWidth: viewportWidth,
          columns: [column("chat", 0.4), column("diff", 0.4), column("terminal", 0.4)],
        },
      ],
    };
    const { unitWidth } = selectLayoutPaneSlots(base.workspaces[0]!, {
      width: viewportWidth,
      whenNoRoom: "always-shrink",
    });
    expect(drawnRightEdges(base, viewportWidth, "always-shrink")).toEqual([333, 667, 1000]);

    const released = resizeLayoutColumnEdge(
      base,
      "diff",
      (600 - 1000 / 3) / viewportWidth,
      "always-shrink",
      viewportWidth,
      unitWidth,
    );
    expect(drawnRightEdges(released, viewportWidth, "always-shrink")).toEqual([333, 600, 1000]);
  });
});

describe("selectLayoutStripSize", () => {
  it("gives the strip width the slots are drawn at, for any viewport width", () => {
    const workspaces = [
      { cameraWidth: null, widths: [1] },
      { cameraWidth: null, widths: [0.66, 0.34] },
      { cameraWidth: null, widths: [0.5, 0.5, 0.5] },
      { cameraWidth: 1650, widths: [0.66, 0.34] },
      { cameraWidth: 1490, widths: [0.4, 0.3, 0.3] },
      { cameraWidth: 1200, widths: [0.5, 0.55] },
      { cameraWidth: 1400, widths: [0.4, 0.4] },
      { cameraWidth: 900, widths: [1] },
    ];
    const modes: LayoutWhenNoRoom[] = ["shrink-then-scroll", "always-scroll", "always-shrink"];
    for (const { cameraWidth, widths } of workspaces) {
      const workspace = {
        id: "workspace",
        name: null,
        focusedPaneId: null,
        cameraWidth,
        columns: widths.map((width, index) => column(`c${index}`, width)),
      };
      for (const whenNoRoom of modes) {
        const { share, minPx } = selectLayoutStripSize(workspace, whenNoRoom);
        for (let width = 700; width <= 2200; width += 25) {
          const { stripWidth } = selectLayoutPaneSlots(workspace, { width, whenNoRoom });
          expect(Math.max(share * width, minPx)).toBeCloseTo(stripWidth * width, 6);
        }
      }
    }
  });
});

describe("sameLayoutSpan", () => {
  const workspace = {
    id: "workspace",
    name: null,
    focusedPaneId: "chat-pane",
    cameraWidth: 1094,
    columns: [column("chat", 0.75), column("pulls", 0.75)],
  };
  const spanAt = (width: number, at = workspace, index = 0) => {
    const { slots, stripWidth } = selectLayoutPaneSlots(at, {
      width,
      whenNoRoom: "shrink-then-scroll",
    });
    const slot = slots[index]!;
    return {
      paneId: slot.paneId,
      left: slot.rect.left,
      width: slot.rect.width,
      px: Math.round(slot.rect.width * stripWidth * width),
    };
  };

  it("keeps the focused pane's span at every strip width, where its pixel width rounds either way", () => {
    const widths = Array.from({ length: 532 }, (_, index) => 900 + index);
    const resting = spanAt(1174);
    expect(widths.filter((width) => spanAt(width).px !== resting.px).length).toBeGreaterThan(0);
    for (const width of widths) expect(sameLayoutSpan(spanAt(width), resting)).toBe(true);
  });

  it("tells a resized column and another pane apart", () => {
    const resized = { ...workspace, columns: [column("chat", 0.76), column("pulls", 0.74)] };
    expect(sameLayoutSpan(spanAt(1174, resized), spanAt(1174))).toBe(false);
    expect(sameLayoutSpan(spanAt(1174, workspace, 1), spanAt(1174))).toBe(false);
  });
});

describe("moveLayoutTabToWorkspace", () => {
  it("moves the top workspace's tab into a new workspace above it", () => {
    const first = chatFor("first");
    const second = chatFor("second");
    const state = [first, second].reduce(
      (layout, content) =>
        openLayoutTab(layout, content, { placement: "active-pane", position: "end" }),
      createLayoutState(),
    );

    const moved = moveLayoutTabToWorkspace(state, -1);

    expect(tabContents(moved).slice(0, 2)).toEqual([[second], [first]]);
    expect(moved.workspaces.map(isBlankLayoutWorkspace)).toEqual([false, false, true]);
    expect(selectFocusedWorkspace(moved)).toBe(moved.workspaces[0]);
    expect(selectFocusedTab(moved)?.content).toBe(second);
  });
});

describe("replaceFocusedLayoutContent", () => {
  const legacyAutoKept = (): LayoutState => {
    const state = layoutOf([[["captain:alpha:0", "captain:beta:0", "~storage!"]]]);
    const pane = state.workspaces[0]!.columns[0]!.panes[0]!;
    pane.tabs[1] = { ...pane.tabs[1]!, autoKeptDuetSource: true };
    return state;
  };
  const browse = (state: LayoutState, names: readonly string[]) =>
    names.reduce(
      (current, name) =>
        pruneInactiveDuetPreviews(replaceFocusedLayoutContent(current, chatOf(name))),
      state,
    );

  it("replaces a passive chat in place instead of accumulating a sibling", () => {
    const replaced = replaceFocusedLayoutContent(layoutOf([[["~A!"]]]), chatOf("B"));

    expect(shapeOf(replaced)).toEqual([[[["~B!"]]]]);
  });

  it("opens beside a kept chat instead of replacing it", () => {
    const replaced = replaceFocusedLayoutContent(layoutOf([[["A!"]]]), chatOf("B"));

    expect(shapeOf(replaced)).toEqual([[[["A", "~B!"]]]]);
  });

  it("browses Duets and regular threads through one passive tab", () => {
    const state = browse(layoutOf([[["~captain:ye:0!"]]]), [
      "storage",
      "captain:zina:0",
      "captain:ye:0",
    ]);

    expect(shapeOf(state)).toEqual([[[["~captain:ye:0!"]]]]);
  });

  it("leaves a deliberately kept tab alone while browsing beside it", () => {
    const state = browse(layoutOf([[["captain:alpha:0!"]]]), [
      "captain:ye:0",
      "storage",
      "captain:zina:0",
      "captain:ye:0",
    ]);

    expect(shapeOf(state)).toEqual([[[["captain:alpha:0", "~captain:ye:0!"]]]]);
    expect(shapeOf(browse(state, ["captain:alpha:0"]))).toEqual([[[["captain:alpha:0!"]]]]);
  });

  it("shows a page in the passive tab without keeping it or overwriting a kept tab", () => {
    const pages = replaceFocusedLayoutContent(layoutOf([[["A!"]]]), { kind: "pull-requests" });
    const back = replaceFocusedLayoutContent(pages, chatOf("B"));

    expect(shapeOf(pages)).toEqual([[[["A", "~PR!"]]]]);
    expect(shapeOf(back)).toEqual([[[["A", "~B!"]]]]);
  });

  it("updates an open page's href when it takes focus", () => {
    const base = layoutOf([[["PR", "~A!"]]]);
    const filtered = { kind: "pull-requests", href: "/pull-requests?state=closed" } as const;

    const shown = replaceFocusedLayoutContent(base, filtered);

    expect(selectFocusedTab(shown)?.content).toEqual(filtered);
    expect(shapeOf(shown)).toEqual([[[["PR!", "~A"]]]]);
  });

  it("closes a tab the retired automatic detour keep saved once it is out of view", () => {
    const restored = decodePersistedLayoutState(JSON.parse(JSON.stringify(legacyAutoKept())));

    expect(autoKeptDuetSourceOf(restored, "captain:beta:0")).toBe(true);
    expect(shapeOf(browse(restored, ["fleet-review"]))).toEqual([
      [[["captain:alpha:0", "~fleet-review!"]]],
    ]);
  });

  it("keeps a restored automatic tab while it is the one shown", () => {
    const state = legacyAutoKept();
    const beta = findChatTab(state, "captain:beta:0")!.tab;
    const focused = focusLayoutTab(state, beta.id);

    expect(shapeOf(pruneInactiveDuetPreviews(focused))).toEqual([
      [[["captain:alpha:0", "captain:beta:0!"]]],
    ]);
  });

  it("clears automatic source provenance when the Duet is deliberately kept", () => {
    const state = legacyAutoKept();
    const beta = findChatTab(state, "captain:beta:0")!.tab;

    const kept = keepLayoutTab(state, beta.id);

    expect(autoKeptDuetSourceOf(kept, "captain:beta:0")).toBeUndefined();
    expect(shapeOf(browse(kept, ["fleet-review"]))).toEqual([
      [[["captain:alpha:0", "captain:beta:0", "~fleet-review!"]]],
    ]);
  });

  it("does not carry automatic source provenance across tab content replacement", () => {
    const state = legacyAutoKept();
    const beta = findChatTab(state, "captain:beta:0")!.tab;

    const replaced = replaceLayoutTabContent(state, beta.id, chatOf("captain:delta:0"));

    expect(findChatTab(replaced, "captain:delta:0")).not.toBeNull();
    expect(autoKeptDuetSourceOf(replaced, "captain:delta:0")).toBeUndefined();
  });

  it("restores only valid automatic provenance and keeps opaque saved fields", () => {
    const saved = JSON.parse(JSON.stringify(legacyAutoKept())) as LayoutState;
    const alpha = saved.workspaces[0]!.columns[0]!.panes[0]!.tabs[0]! as LayoutTab & {
      opaqueSavedValue?: { owner: string };
    };
    alpha.opaqueSavedValue = { owner: "test" };

    const restored = decodePersistedLayoutState(saved);

    expect(autoKeptDuetSourceOf(restored, "captain:alpha:0")).toBeUndefined();
    expect(
      (findChatTab(restored, "captain:alpha:0")!.tab as LayoutTab & { opaqueSavedValue?: unknown })
        .opaqueSavedValue,
    ).toEqual({ owner: "test" });
  });

  it("drops source provenance saved on a ghost without rejecting the tab", () => {
    const saved = JSON.parse(JSON.stringify(layoutOf([[["~captain:alpha:0!"]]]))) as LayoutState;
    saved.workspaces[0]!.columns[0]!.panes[0]!.tabs[0]!.autoKeptDuetSource = true;

    const restored = decodePersistedLayoutState(saved);

    expect(findChatTab(restored, "captain:alpha:0")).not.toBeNull();
    expect(autoKeptDuetSourceOf(restored, "captain:alpha:0")).toBeUndefined();
  });

  it("focuses content already open elsewhere instead of duplicating it", () => {
    const base = layoutOf([[["A!"], ["B"]]]);
    const replaced = replaceFocusedLayoutContent(base, chatOf("B"));

    expect(selectFocusedTab(replaced)?.content).toEqual(chatOf("B"));
    expect(shapeOf(replaced)).toEqual([[[["A"], ["B!"]]]]);
  });
});

describe("pruneInactiveDuetPreviews", () => {
  it("drops only inactive regular previews in the Duet pane", () => {
    const state = layoutOf([
      [["captain:ye:0!", "~storage", "kept"]],
      [["t:captain:ye:0"]],
      [["visible"]],
    ]);

    expect(shapeOf(pruneInactiveDuetPreviews(state))).toEqual([
      [[["captain:ye:0!", "kept"]], [["t:captain:ye:0"]], [["visible"]]],
    ]);
  });

  it("drops a passive Duet when focus returns to a deliberately kept Duet", () => {
    let state = layoutOf([[["captain:alpha:0!"]]]);
    for (const content of [chatOf("captain:beta:0"), chatOf("captain:alpha:0")]) {
      state = pruneInactiveDuetPreviews(replaceFocusedLayoutContent(state, content));
    }

    expect(shapeOf(state)).toEqual([[[["captain:alpha:0!"]]]]);
  });

  it("keeps kept Duets, lineage previews and the active preview", () => {
    const state = layoutOf([[["captain:alpha:0", "captain:ye:0", "~captain:zina:0!", "~solo"]]]);
    const pane = state.workspaces[0]!.columns[0]!.panes[0]!;
    pane.tabs[3] = { ...pane.tabs[3]!, ghostOf: refOf("captain:zina:0") };

    expect(pruneInactiveDuetPreviews(state)).toBe(state);
  });
});

describe("moveLayoutTab", () => {
  it("gives a pane's height back to the pane in its column it moves into", () => {
    const base: LayoutState = {
      focusedWorkspaceId: "workspace",
      workspaces: [
        {
          id: "workspace",
          name: null,
          focusedPaneId: "chat-pane",
          cameraWidth: 1200,
          columns: [
            {
              id: "column",
              width: 1,
              panes: [
                {
                  id: "chat-pane",
                  size: 0.55,
                  activeTabId: "chat",
                  tabs: [
                    {
                      id: "chat",
                      content: { kind: "chat", target: { kind: "server", threadRef } },
                    },
                    {
                      id: "terminal",
                      content: {
                        kind: "surface",
                        threadRef,
                        surfaceId: THREAD_TERMINAL_SURFACE_ID,
                      },
                    },
                  ],
                },
                {
                  id: "other-pane",
                  size: 0.45,
                  activeTabId: "other-terminal",
                  tabs: [
                    {
                      id: "other-terminal",
                      content: {
                        kind: "surface",
                        threadRef: otherRef,
                        surfaceId: THREAD_TERMINAL_SURFACE_ID,
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const shown = shareLayoutBeside(
      moveLayoutTab(base, "terminal", { kind: "split", paneId: "chat-pane", side: "down" }),
      "terminal",
      "chat",
      "terminal",
      1 / 3,
      "shrink-then-scroll",
      0,
    );
    const hidden = moveLayoutTab(shown, "terminal", {
      kind: "pane",
      paneId: "chat-pane",
      index: 1,
    });
    const sizes = hidden.workspaces[0]!.columns[0]!.panes.map((pane) => [pane.id, pane.size]);
    expect(sizes).toEqual([
      ["chat-pane", expect.closeTo(0.55)],
      ["other-pane", expect.closeTo(0.45)],
    ]);
  });
});

describe("closedLayoutTabIds", () => {
  it("lists a tab that left the layout, not one that moved to another workspace", () => {
    const layout = openLayoutTab(openLayoutTab(createLayoutState(), chat), diff, {
      placement: "new-column",
    });
    const diffTabId = selectFocusedTab(layout)!.id;

    expect(closedLayoutTabIds(layout, closeLayoutTab(layout, diffTabId))).toEqual([diffTabId]);
    expect(closedLayoutTabIds(layout, moveLayoutTabToNewWorkspace(layout, diffTabId, 1))).toEqual(
      [],
    );
  });
});
