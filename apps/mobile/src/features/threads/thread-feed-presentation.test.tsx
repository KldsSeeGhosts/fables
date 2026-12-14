import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import type { RunId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { useThreadFeedPresentation } from "./thread-feed-presentation";

vi.mock("gt-react-native", () => ({
  useMessages: () => undefined,
  useLocale: () => "en",
}));

describe("useThreadFeedPresentation", () => {
  it("omits the standalone Duet roster and keeps rows stable across layout changes", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };

    const feed: ReadonlyArray<ThreadFeedEntry> = [];
    const queuedMessages: ReadonlyArray<never> = [];
    const expandedTurnIds = new Set<RunId>();
    const expandedWorkGroups: Record<string, boolean> = {};
    const seen: Array<ReadonlyArray<unknown>> = [];
    function Probe(props: { expandedWorkGroups: Record<string, boolean>; layoutOnlyTick: number }) {
      const rows = useThreadFeedPresentation(
        feed,
        null,
        null,
        false,
        undefined,
        queuedMessages,
        expandedTurnIds,
        props.expandedWorkGroups,
        null,
        "solo",
        true,
      );
      useLayoutEffect(() => {
        seen.push(rows);
      });
      return null;
    }

    const root = createRoot(document.createElement("div"));
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const render = (expandedWorkGroups: Record<string, boolean>, layoutOnlyTick: number) =>
      act(async () =>
        root.render(
          <Probe expandedWorkGroups={expandedWorkGroups} layoutOnlyTick={layoutOnlyTick} />,
        ),
      );

    // The layoutOnlyTick prop stands in for layout-only ThreadFeed props (insets, offsets,
    // overlap): re-rendering with it must not invalidate the presentation derivation.
    await render(expandedWorkGroups, 0);
    await render(expandedWorkGroups, 1);
    await render(expandedWorkGroups, 2);
    expect(seen[0]).toEqual([]);
    expect(seen).toHaveLength(3);
    expect(seen[1]).toBe(seen[0]);
    expect(seen[2]).toBe(seen[0]);

    // A real data change still rederives.
    await render({ "group-1": true }, 3);
    expect(seen).toHaveLength(4);
    expect(seen[3]).not.toBe(seen[0]);
  });
});
