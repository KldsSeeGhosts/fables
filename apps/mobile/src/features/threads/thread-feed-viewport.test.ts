import { describe, expect, it } from "vite-plus/test";

import { initialThreadFeedViewport, rememberThreadFeedViewport } from "./thread-feed-viewport";

describe("thread feed viewport cache", () => {
  const compact = {
    layout: "compact",
    windowWidth: 834,
    windowHeight: 1194,
    paneWidth: null,
  } as const;
  const split = { ...compact, layout: "expanded", paneWidth: 522 } as const;

  it("uses the window as the first compact estimate before measurement", () => {
    const initial = initialThreadFeedViewport({ ...compact, windowWidth: 412, windowHeight: 873 });
    expect(initial).toEqual({ width: 412, height: 0 });
  });

  it("keeps split viewports separate from compact viewports", () => {
    rememberThreadFeedViewport(split, { width: 522, height: 1010 });
    rememberThreadFeedViewport(compact, { width: 834, height: 1100 });

    expect(initialThreadFeedViewport(split)).toEqual({ width: 522, height: 1010 });
    expect(initialThreadFeedViewport(compact)).toEqual({ width: 834, height: 1100 });
    expect(initialThreadFeedViewport({ ...split, layout: "medium" })).toEqual({
      width: 522,
      height: 0,
    });
  });

  it("does not reuse a viewport after rotation or a pane resize at the same window size", () => {
    rememberThreadFeedViewport(split, { width: 522, height: 900 });
    expect(initialThreadFeedViewport({ ...split, windowWidth: 1194, windowHeight: 834 })).toEqual({
      width: 522,
      height: 0,
    });
    expect(initialThreadFeedViewport({ ...split, paneWidth: 410 })).toEqual({
      width: 410,
      height: 0,
    });
  });

  it("does not reuse measurements when the split pane's width is unknown", () => {
    const unknown = { ...split, paneWidth: null };
    rememberThreadFeedViewport(unknown, { width: 522, height: 900 });
    expect(initialThreadFeedViewport(unknown)).toEqual({ width: 0, height: 0 });
  });
});
