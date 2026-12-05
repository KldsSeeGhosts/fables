import { describe, expect, it } from "vite-plus/test";

import {
  cachedThreadFeedViewport,
  initialThreadFeedViewport,
  rememberThreadFeedViewport,
} from "./thread-feed-viewport";

describe("thread feed viewport cache", () => {
  it("uses the window as the first compact estimate before measurement", () => {
    const initial = initialThreadFeedViewport(false, 412, 873);
    expect(initial).toEqual({ width: 412, height: 873, measured: false });
  });

  it("keeps split viewports separate from compact viewports", () => {
    rememberThreadFeedViewport(true, 834, 1194, { width: 522, height: 1010 });
    rememberThreadFeedViewport(false, 834, 1194, { width: 834, height: 1100 });

    expect(cachedThreadFeedViewport(true, 834, 1194)).toEqual({ width: 522, height: 1010 });
    expect(cachedThreadFeedViewport(false, 834, 1194)).toEqual({ width: 834, height: 1100 });
    expect(initialThreadFeedViewport(true, 834, 1194)).toEqual({
      width: 522,
      height: 1010,
      measured: true,
    });
  });

  it("invalidates entries when the window size changes", () => {
    rememberThreadFeedViewport(false, 413, 892, { width: 413, height: 700 });
    expect(initialThreadFeedViewport(false, 892, 413)).toEqual({
      width: 892,
      height: 413,
      measured: false,
    });
  });
});
