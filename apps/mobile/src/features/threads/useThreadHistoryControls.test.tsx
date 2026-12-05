import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ThreadHistoryMeta } from "@t3tools/client-runtime/state/thread-history-merge";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ThreadFeedHistoryControls } from "./ThreadFeedPlaceholder";
import { useThreadHistoryControls } from "./useThreadHistoryControls";

const messages = {};
vi.mock("gt-react-native", () => ({
  useMessages: () => messages,
  useLocale: () => "en",
  useGT: () => (strings: TemplateStringsArray) => strings.join(""),
}));

const environmentId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-1");

function historyMeta(overrides: Partial<ThreadHistoryMeta> = {}): ThreadHistoryMeta {
  return {
    historyCursor: null,
    hasMoreHistory: true,
    loading: false,
    error: null,
    expanded: false,
    latestLocalTurnOrdinal: null,
    ...overrides,
  };
}

describe("useThreadHistoryControls", () => {
  it("keeps the controls identity stable across re-renders with unchanged history inputs", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };

    const history = historyMeta();
    const earlier = { failed: false, unexpandedCount: 0, loading: false };
    const seen: Array<ThreadFeedHistoryControls | undefined> = [];
    function Probe(props: { history: ThreadHistoryMeta }) {
      // The route screen rebuilds these objects and closures on every render; only the
      // scalar history inputs decide whether the controls object may change.
      const controls = useThreadHistoryControls({
        threadRef: { environmentId, threadId },
        isCaptain: false,
        history: props.history,
        oldestExpanded: null,
        earlier: { ...earlier },
        loadEarlierHistory: () => Promise.resolve(null),
        earlierConversationAction: () => {},
      });
      useLayoutEffect(() => {
        seen.push(controls);
      });
      return null;
    }

    const root = createRoot(document.createElement("div"));
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const render = (history: ThreadHistoryMeta) =>
      act(async () => {
        root.render(<Probe history={history} />);
      });

    await render(history);
    await render(history);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBeDefined();
    expect(seen[1]).toBe(seen[0]);

    // A history flag change rebuilds the controls.
    await render(historyMeta({ loading: true }));
    expect(seen).toHaveLength(3);
    expect(seen[2]).not.toBe(seen[0]);
    expect(seen[2]?.loading).toBe(true);
  });

  it("ignores a retained history action after switching threads and uses the current captain mode", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };

    const history = historyMeta();
    const loadEarlierHistory = vi.fn(async () => null);
    const nextEnvironmentId = EnvironmentId.make("env-2");
    const nextThreadId = ThreadId.make("thread-2");
    const seen: Array<ThreadFeedHistoryControls | undefined> = [];
    function Probe(props: { switched: boolean }) {
      const controls = useThreadHistoryControls({
        threadRef: props.switched
          ? { environmentId: nextEnvironmentId, threadId: nextThreadId }
          : { environmentId, threadId },
        isCaptain: props.switched,
        history,
        oldestExpanded: null,
        earlier: { failed: false, unexpandedCount: 0, loading: false },
        loadEarlierHistory,
        earlierConversationAction: () => {},
      });
      useLayoutEffect(() => {
        seen.push(controls);
      });
      return null;
    }

    const root = createRoot(document.createElement("div"));
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const render = (switched: boolean) =>
      act(async () => root.render(<Probe switched={switched} />));

    await render(false);
    seen[0]?.onLoadThrough("first");
    await render(true);
    seen[0]?.onLoadThrough("stale");
    seen[1]?.onLoadThrough("second");
    await act(async () => root.render(null));
    seen[1]?.onLoadThrough("unmounted");
    expect(loadEarlierHistory.mock.calls).toEqual([
      [{ environmentId, input: { threadId, throughEntryId: "first", detach: true } }],
      [
        {
          environmentId: nextEnvironmentId,
          input: { threadId: nextThreadId, throughEntryId: "second" },
        },
      ],
    ]);
  });

  it("returns undefined when nothing earlier can be loaded", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };

    const seen: Array<ThreadFeedHistoryControls | undefined> = [];
    function Probe() {
      const controls = useThreadHistoryControls({
        threadRef: { environmentId, threadId },
        isCaptain: false,
        history: historyMeta({ hasMoreHistory: false }),
        oldestExpanded: null,
        earlier: { failed: false, unexpandedCount: 0, loading: false },
        loadEarlierHistory: () => Promise.resolve(null),
        earlierConversationAction: () => {},
      });
      useLayoutEffect(() => {
        seen.push(controls);
      });
      return null;
    }

    const root = createRoot(document.createElement("div"));
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    await act(async () => {
      root.render(<Probe />);
    });
    expect(seen).toEqual([undefined]);
  });
});
