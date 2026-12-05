import type { LayoutVariant } from "../../lib/layout";

const VIEWPORT_CACHE_LIMIT = 8;

export interface ThreadFeedViewport {
  readonly width: number;
  readonly height: number;
}

interface ThreadFeedViewportContext {
  readonly layout: LayoutVariant;
  readonly windowWidth: number;
  readonly windowHeight: number;
  readonly paneWidth: number | null;
}

export function threadFeedViewportKey(context: ThreadFeedViewportContext): string {
  return `${context.layout}:${context.windowWidth}x${context.windowHeight}:${context.paneWidth ?? ""}`;
}

const viewportCache = new Map<string, ThreadFeedViewport>();

function canCache(context: ThreadFeedViewportContext): boolean {
  return context.layout === "compact" || context.paneWidth !== null;
}

function touch(key: string, viewport: ThreadFeedViewport): void {
  if (viewportCache.has(key)) viewportCache.delete(key);
  viewportCache.set(key, viewport);
  if (viewportCache.size > VIEWPORT_CACHE_LIMIT) {
    const oldest = viewportCache.keys().next().value;
    if (oldest !== undefined) viewportCache.delete(oldest);
  }
}

export function rememberThreadFeedViewport(
  context: ThreadFeedViewportContext,
  viewport: ThreadFeedViewport,
): void {
  if (
    !canCache(context) ||
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  )
    return;
  touch(threadFeedViewportKey(context), viewport);
}

export function initialThreadFeedViewport(context: ThreadFeedViewportContext): ThreadFeedViewport {
  const cached = canCache(context) ? viewportCache.get(threadFeedViewportKey(context)) : undefined;
  return (
    cached ?? {
      width: Math.round(
        context.paneWidth ?? (context.layout === "compact" ? context.windowWidth : 0),
      ),
      height: 0,
    }
  );
}
