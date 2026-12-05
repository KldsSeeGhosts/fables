const VIEWPORT_CACHE_LIMIT = 8;

export interface ThreadFeedViewport {
  readonly width: number;
  readonly height: number;
}

export interface InitialThreadFeedViewport extends ThreadFeedViewport {
  /** True only when both dimensions came from a measured viewport at this window size. */
  readonly measured: boolean;
}

function viewportKey(splitLayout: boolean, windowWidth: number, windowHeight: number): string {
  return `${splitLayout ? "split" : "compact"}:${Math.round(windowWidth)}x${Math.round(windowHeight)}`;
}

const viewportCache = new Map<string, ThreadFeedViewport>();

function touch(key: string, viewport: ThreadFeedViewport): void {
  if (viewportCache.has(key)) viewportCache.delete(key);
  viewportCache.set(key, viewport);
  if (viewportCache.size > VIEWPORT_CACHE_LIMIT) {
    const oldest = viewportCache.keys().next().value;
    if (oldest !== undefined) viewportCache.delete(oldest);
  }
}

export function cachedThreadFeedViewport(
  splitLayout: boolean,
  windowWidth: number,
  windowHeight: number,
): ThreadFeedViewport | null {
  const key = viewportKey(splitLayout, windowWidth, windowHeight);
  const cached = viewportCache.get(key);
  if (!cached) return null;
  touch(key, cached);
  return cached;
}

export function rememberThreadFeedViewport(
  splitLayout: boolean,
  windowWidth: number,
  windowHeight: number,
  viewport: ThreadFeedViewport,
): void {
  if (viewport.width <= 0 || viewport.height <= 0) return;
  touch(viewportKey(splitLayout, windowWidth, windowHeight), viewport);
}

export function initialThreadFeedViewport(
  splitLayout: boolean,
  windowWidth: number,
  windowHeight: number,
): InitialThreadFeedViewport {
  const cached = cachedThreadFeedViewport(splitLayout, windowWidth, windowHeight);
  if (cached) return { ...cached, measured: true };
  return splitLayout
    ? { width: 0, height: 0, measured: false }
    : {
        width: Math.round(windowWidth),
        height: Math.round(windowHeight),
        measured: false,
      };
}
