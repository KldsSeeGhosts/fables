import { CaptainId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  isDuet: false,
  attention: 0,
  navigate: vi.fn(),
  lookups: [] as Array<{ kind: "current" | "earlier"; threadId: string | null }>,
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (_atom: unknown, select: (shells: ReadonlyArray<unknown>) => unknown) => select([]),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: state.navigate }),
}));
vi.mock("@t3tools/client-runtime/state/captains", () => ({
  captainThreadActivity: () => ({ attention: state.attention }),
}));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: { threadShellsAtom: "shells" },
}));
vi.mock("./duetShell", () => ({
  get duetShellEnabled() {
    return state.isDuet;
  },
}));
// The real lookups are the client runtime's exact ownership selectors over the Captains snapshot.
vi.mock("./useCaptainsDirectory", async () => {
  const { captainForThread, captainForEarlierConversation } = await vi.importActual<
    typeof import("@t3tools/client-runtime/state/captains")
  >("@t3tools/client-runtime/state/captains");
  const snapshot = {
    captains: [
      {
        id: CaptainId.make("duet"),
        name: "Duet",
        primaryThreadId: ThreadId.make("captain:duet:1"),
        earlierThreadIds: [ThreadId.make("captain:duet:0")],
        archivedAt: null,
      },
    ],
  } as never;
  return {
    useCaptainOfThread: (_environmentId: unknown, threadId: ThreadId | null) => {
      state.lookups.push({ kind: "current", threadId });
      return threadId === null ? null : (captainForThread(snapshot, threadId) ?? null);
    },
    useCaptainOfEarlierConversation: (_environmentId: unknown, threadId: ThreadId | null) => {
      state.lookups.push({ kind: "earlier", threadId });
      return threadId === null ? null : (captainForEarlierConversation(snapshot, threadId) ?? null);
    },
  };
});

import { useCaptainHeaderActions } from "./useCaptainHeaderActions";

const environmentId = EnvironmentId.make("environment");
type Result = ReturnType<typeof useCaptainHeaderActions>;

function Harness(props: { threadId: string; onResult: (result: Result) => void }) {
  props.onResult(
    useCaptainHeaderActions({ environmentId, threadId: ThreadId.make(props.threadId) }),
  );
  return null;
}

async function render(threadId: string) {
  const container = document.createElement("div");
  const root = createRoot(container);
  let result: Result | undefined;
  const draw = (id: string) =>
    act(() => root.render(<Harness threadId={id} onResult={(next) => (result = next)} />));
  await draw(threadId);
  return {
    get result() {
      return result!;
    },
    labels: () => result!.actions.map((action) => action.accessibilityLabel),
    rerender: draw,
    [Symbol.asyncDispose]: async () => {
      await act(() => root.unmount());
    },
  };
}

function setup(isDuet: boolean) {
  state.isDuet = isDuet;
  state.attention = 0;
  state.navigate.mockReset();
  state.lookups = [];
}

describe.each([
  { shell: "classic", isDuet: false, current: ["Duet brief", "Duet tasks"] },
  { shell: "Duet", isDuet: true, current: ["Duet profile", "Duet tasks"] },
])("in the $shell shell", ({ isDuet, current }) => {
  it("keeps Brief, Tasks and the attention count on the current conversation", async () => {
    setup(isDuet);
    state.attention = 2;
    await using view = await render("captain:duet:1");
    expect(view.result.current).toBe(true);
    expect(view.labels()).toEqual(
      current.map((label) => (label === "Duet tasks" ? "Tasks, 2 waiting on you" : label)),
    );
    // The current conversation never subscribes for an earlier-conversation lookup.
    expect(state.lookups).not.toContainEqual({ kind: "earlier", threadId: "captain:duet:1" });
    view.result.actions[0]!.onPress();
    expect(state.navigate).toHaveBeenCalledWith("CaptainBrief", {
      environmentId: "environment",
      captainId: "duet",
    });
    view.result.actions.find(({ icon }) => icon === "bell.badge")!.onPress();
    expect(state.navigate).toHaveBeenCalledWith("CaptainTasks", {
      environmentId: "environment",
      captainId: "duet",
      conversationThreadId: "captain:duet:1",
    });
  });

  it("opens Tasks for an earlier conversation's own Scratch work after a reset", async () => {
    setup(isDuet);
    state.attention = 2;
    await using view = await render("captain:duet:0");
    expect(view.result.current).toBe(false);
    expect(view.labels()).toEqual(["Duet tasks"]);
    view.result.actions[0]!.onPress();
    expect(state.navigate).toHaveBeenCalledWith("CaptainTasks", {
      environmentId: "environment",
      captainId: "duet",
      conversationThreadId: "captain:duet:0",
    });
  });

  it("follows the displayed conversation when switching between earlier and current", async () => {
    setup(isDuet);
    await using view = await render("captain:duet:0");
    await view.rerender("captain:duet:1");
    expect(view.result.current).toBe(true);
    expect(view.labels()).toEqual(current);
    await view.rerender("captain:duet:0");
    view.result.actions[0]!.onPress();
    expect(state.navigate).toHaveBeenLastCalledWith(
      "CaptainTasks",
      expect.objectContaining({ conversationThreadId: "captain:duet:0" }),
    );
  });

  it("adds nothing to a thread no Captain owns", async () => {
    setup(isDuet);
    await using view = await render("captain:other:0");
    expect(view.result).toEqual({ actions: [], current: false });
  });
});
