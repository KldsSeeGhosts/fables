import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  attachTimelineViewport,
  FOLLOWING,
  navigationReleasesFollow,
  transitionTimelineFollow,
  type TimelineNavigation,
} from "./timelineViewport";

describe("attachTimelineViewport", () => {
  it("reports a scrollbar press but not a click on the scroller's empty padding", async () => {
    await using screen = await render(
      <div
        data-testid="timeline"
        style={{ height: 300, width: 400, overflowY: "auto", padding: "0 42px" }}
      >
        <div style={{ height: 1200 }} />
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const viewport = attachTimelineViewport(timeline);
    const navigations: unknown[] = [];
    viewport.subscribe((navigation) => navigations.push(navigation));

    await userEvent.click(screen.getByTestId("timeline"), { position: { x: 10, y: 150 } });
    await userEvent.click(screen.getByTestId("timeline"), {
      position: { x: timeline.offsetWidth - 2, y: 150 },
    });

    expect(navigations).toEqual([
      { source: "pointer", onScrollbar: false },
      { source: "pointer", onScrollbar: true },
    ]);
    viewport.dispose();
  });

  it("reports Shift+Space as upward key navigation without firing on space-activated controls", async () => {
    await using screen = await render(
      <div data-testid="timeline" style={{ height: 300, width: 400, overflowY: "auto" }}>
        <div style={{ height: 900 }} />
        <a href="https://example.com" data-testid="link">
          Example
        </a>
        <button type="button" data-testid="button">
          Action
        </button>
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const link = screen.getByTestId("link").element() as HTMLAnchorElement;
    const button = screen.getByTestId("button").element() as HTMLButtonElement;
    const viewport = attachTimelineViewport(timeline);
    const navigations: unknown[] = [];
    viewport.subscribe((navigation) => navigations.push(navigation));

    timeline.scrollTop = timeline.scrollHeight;
    link.focus();
    await userEvent.keyboard("{Shift>} {/Shift}");
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
    await userEvent.keyboard("{Control>}{Shift>} {/Shift}{/Control}");

    button.focus();
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{Shift>} {/Shift}");

    expect(navigations).toEqual([
      { source: "key", key: " ", direction: "up" },
      { source: "key", key: " ", direction: "down" },
    ]);
    viewport.dispose();
  });

  it("releases follow on a single upward scroll from a same-height late-mounted frame without mouseHeld", async () => {
    function LateFrameTimeline() {
      const [showFrame, setShowFrame] = useState(false);
      return (
        <div>
          <button type="button" data-testid="mount-frame" onClick={() => setShowFrame(true)}>
            Mount frame
          </button>
          <div data-testid="timeline" style={{ height: 300, width: 400, overflowY: "auto" }}>
            <div style={{ height: 940 }} />
            {showFrame ? (
              <iframe
                data-testid="late-frame"
                title="Late preview"
                sandbox=""
                srcDoc="<p>Rendered</p>"
                style={{ display: "block", width: "100%", height: 260, border: 0 }}
              />
            ) : (
              <div data-testid="placeholder" style={{ height: 260 }} />
            )}
          </div>
        </div>
      );
    }

    await using screen = await render(<LateFrameTimeline />, { router: false });
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;

    const initialScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop = timeline.scrollHeight - timeline.clientHeight;
    await initialScroll;
    const heightBeforeMount = timeline.scrollHeight;
    const endScrollTop = timeline.scrollTop;

    const viewport = attachTimelineViewport(timeline);
    const navigations: TimelineNavigation[] = [];
    let follow = FOLLOWING;
    viewport.subscribe((navigation) => {
      navigations.push(navigation);
      if (
        navigationReleasesFollow(navigation, {
          contentScrollsUp: () => true,
          awayFromEnd: () => true,
        })
      ) {
        follow = transitionTimelineFollow(follow, { type: "navigated" });
      }
    });

    await userEvent.click(screen.getByTestId("mount-frame"));
    const frameLocator = screen.getByTestId("late-frame");
    await expect.element(frameLocator).toBeVisible();
    const frame = frameLocator.element() as HTMLIFrameElement;

    // Same-height late mount: scrollHeight and scrollTop are unchanged, no mouseHeld on timeline.
    expect(timeline.scrollHeight).toBe(heightBeforeMount);
    expect(timeline.scrollTop).toBe(endScrollTop);

    frame.focus();
    expect(document.activeElement).toBe(frame);

    const upwardScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop = endScrollTop - 100;
    await upwardScroll;

    expect(navigations).toEqual([{ source: "scroll" }]);
    expect(follow).toEqual({ mode: "released", atEnd: true });
    viewport.dispose();
  });

  it("releases follow on a single upward scroll from a hovered late-mounted frame after earlier no-frame scrolling", async () => {
    function LateHoveredFrameTimeline() {
      const [showFrame, setShowFrame] = useState(false);
      return (
        <div>
          <button type="button" data-testid="mount-frame" onClick={() => setShowFrame(true)}>
            Mount frame
          </button>
          <div data-testid="timeline" style={{ height: 300, width: 400, overflowY: "auto" }}>
            <div style={{ height: 940 }} />
            {showFrame ? (
              <iframe
                data-testid="late-frame"
                title="Late hovered preview"
                sandbox=""
                srcDoc="<p>Hovered</p>"
                style={{ display: "block", width: "100%", height: 260, border: 0 }}
              />
            ) : (
              <div style={{ height: 260 }} />
            )}
          </div>
        </div>
      );
    }

    await using screen = await render(<LateHoveredFrameTimeline />, { router: false });
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const viewport = attachTimelineViewport(timeline);
    const navigations: TimelineNavigation[] = [];
    viewport.subscribe((navigation) => navigations.push(navigation));

    // Ordinary no-frame scroll after attach (nulls scrolledUp while no frames exist).
    const noFrameScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop = timeline.scrollHeight - timeline.clientHeight;
    await noFrameScroll;
    const endScrollTop = timeline.scrollTop;

    await userEvent.click(screen.getByTestId("mount-frame"));
    const frameLocator = screen.getByTestId("late-frame");
    await expect.element(frameLocator).toBeVisible();
    await userEvent.hover(frameLocator);

    const upwardScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop = endScrollTop - 100;
    await upwardScroll;

    expect(navigations).toEqual([{ source: "scroll" }]);
    viewport.dispose();
  });

  it("ignores content shrink, programmatic scrolling, and downward scrolls on a late-mounted frame", async () => {
    function GuardedFrameTimeline() {
      const [showLateFrame, setShowLateFrame] = useState(false);
      return (
        <div>
          <button type="button" data-testid="mount-late" onClick={() => setShowLateFrame(true)}>
            Mount late
          </button>
          <div data-testid="timeline" style={{ height: 300, width: 400, overflowY: "auto" }}>
            <div data-testid="spacer" style={{ height: 940 }} />
            {showLateFrame ? (
              <iframe
                data-testid="late-frame"
                title="Guarded preview"
                sandbox=""
                srcDoc="<p>Guarded</p>"
                style={{ display: "block", width: "100%", height: 260, border: 0 }}
              />
            ) : (
              <div style={{ height: 260 }} />
            )}
          </div>
        </div>
      );
    }

    await using screen = await render(<GuardedFrameTimeline />, { router: false });
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const spacer = screen.getByTestId("spacer").element() as HTMLElement;

    const initialScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop = timeline.scrollHeight - timeline.clientHeight;
    await initialScroll;

    const viewport = attachTimelineViewport(timeline);
    const navigations: TimelineNavigation[] = [];
    viewport.subscribe((navigation) => navigations.push(navigation));

    await userEvent.click(screen.getByTestId("mount-late"));
    const frame = screen.getByTestId("late-frame").element() as HTMLIFrameElement;
    frame.focus();
    expect(document.activeElement).toBe(frame);

    // 1. Programmatic upward scroll must not release follow.
    const releaseHold = viewport.holdProgrammaticScroll();
    const progScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop -= 200;
    await progScroll;
    releaseHold();
    expect(navigations).toEqual([]);

    // 2. Downward scroll while still away from end must not release follow.
    const downScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop += 60;
    await downScroll;
    expect(navigations).toEqual([]);

    // 3. Content shrink lowering scrollTop while frame stays focused must not release follow.
    spacer.style.height = "700px";
    expect(timeline.scrollHeight).toBe(960);
    expect(document.activeElement).toBe(frame);
    const shrinkScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop = 500;
    await shrinkScroll;
    expect(navigations).toEqual([]);

    // 4. Real user upward scroll after shrink/programmatic moves still emits scroll.
    const userUpScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop = 400;
    await userUpScroll;
    expect(navigations).toEqual([{ source: "scroll" }]);
    viewport.dispose();
  });

  it("releases follow on a single real mouseWheel chained from a same-height late-mounted iframe", async () => {
    function WheelChainedLateFrameTimeline() {
      const [showFrame, setShowFrame] = useState(false);
      return (
        <div>
          <button type="button" data-testid="mount-frame" onClick={() => setShowFrame(true)}>
            Mount frame
          </button>
          <div data-testid="timeline" style={{ height: 300, width: 400, overflowY: "auto" }}>
            <div style={{ height: 940 }} />
            {showFrame ? (
              <iframe
                data-testid="late-frame"
                title="Wheel preview"
                sandbox=""
                srcDoc="<style>html,body{margin:0;height:260px;overflow:hidden}</style><p>Chart</p>"
                style={{ display: "block", width: "100%", height: 260, border: 0 }}
              />
            ) : (
              <div style={{ height: 260 }} />
            )}
          </div>
        </div>
      );
    }

    await using screen = await render(<WheelChainedLateFrameTimeline />, { router: false });
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;

    const initialScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop = timeline.scrollHeight - timeline.clientHeight;
    await initialScroll;
    const heightBeforeMount = timeline.scrollHeight;
    const endScrollTop = timeline.scrollTop;

    const viewport = attachTimelineViewport(timeline);
    const navigations: TimelineNavigation[] = [];
    viewport.subscribe((navigation) => navigations.push(navigation));

    await userEvent.click(screen.getByTestId("mount-frame"));
    const frameLocator = screen.getByTestId("late-frame");
    await expect.element(frameLocator).toBeVisible();
    const frame = frameLocator.element() as HTMLIFrameElement;
    expect(timeline.scrollHeight).toBe(heightBeforeMount);
    expect(timeline.scrollTop).toBe(endScrollTop);

    const box = frame.getBoundingClientRect();
    const x = Math.round(box.left + box.width / 2);
    const y = Math.round(box.top + box.height / 2);
    await cdp().send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX: 0,
      deltaY: -120,
    });

    await vi.waitFor(() => {
      expect(timeline.scrollTop).toBeLessThan(endScrollTop - 40);
      expect(navigations).toEqual([{ source: "scroll" }]);
    });
    viewport.dispose();
  });

  it("still detects upward scroll on a frame already mounted before attach", async () => {
    await using screen = await render(
      <div data-testid="timeline" style={{ height: 300, width: 400, overflowY: "auto" }}>
        <div style={{ height: 940 }} />
        <iframe
          data-testid="existing-frame"
          title="Existing preview"
          sandbox=""
          srcDoc="<p>Existing</p>"
          style={{ display: "block", width: "100%", height: 260, border: 0 }}
        />
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const frame = screen.getByTestId("existing-frame").element() as HTMLIFrameElement;

    const initialScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop = timeline.scrollHeight - timeline.clientHeight;
    await initialScroll;
    const endScrollTop = timeline.scrollTop;

    const viewport = attachTimelineViewport(timeline);
    const navigations: TimelineNavigation[] = [];
    viewport.subscribe((navigation) => navigations.push(navigation));

    frame.focus();
    const upwardScroll = new Promise<void>((resolve) =>
      timeline.addEventListener("scroll", () => resolve(), { once: true }),
    );
    timeline.scrollTop = endScrollTop - 100;
    await upwardScroll;

    expect(navigations).toEqual([{ source: "scroll" }]);
    viewport.dispose();
  });

  it("avoids layout reads during ordinary no-frame wheel scrolling", async () => {
    await using screen = await render(
      <div data-testid="timeline" style={{ height: 300, width: 400, overflowY: "auto" }}>
        <div data-testid="content" style={{ height: 1200 }} />
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const content = screen.getByTestId("content").element() as HTMLElement;
    const viewport = attachTimelineViewport(timeline);

    const scrollTopDesc = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")!;
    const clientHeightDesc = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")!;
    let layoutReads = 0;

    Object.defineProperties(timeline, {
      scrollTop: {
        configurable: true,
        get() {
          layoutReads += 1;
          return scrollTopDesc.get!.call(this);
        },
        set(value: number) {
          scrollTopDesc.set!.call(this, value);
        },
      },
      scrollHeight: {
        configurable: true,
        get() {
          layoutReads += 1;
          return scrollHeightDesc.get!.call(this);
        },
      },
      clientHeight: {
        configurable: true,
        get() {
          layoutReads += 1;
          return clientHeightDesc.get!.call(this);
        },
      },
    });
    const querySpy = vi.spyOn(timeline, "querySelector");

    for (let i = 0; i < 5; i += 1) {
      content.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -40 }));
      timeline.dispatchEvent(new Event("scroll"));
    }

    expect(layoutReads).toBe(0);
    expect(querySpy).not.toHaveBeenCalled();
    viewport.dispose();
  });
});
