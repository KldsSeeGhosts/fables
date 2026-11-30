import { EnvironmentId } from "@t3tools/contracts";
import { injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, type Screen } from "../../../test/render";

const assetUrl = vi.hoisted(() => ({ current: "about:blank" }));

vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: () => ({
    _tag: "Success",
    url: assetUrl.current,
    expiresAt: Date.now() + 60 * 60_000,
  }),
}));
vi.mock(import("~/assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrlRefresh: () => async () => "about:blank",
}));

import { HtmlRenderFrame } from "./HtmlRenderFrame";

function setup() {
  assetUrl.current = "about:blank";
}

const sizeChanged = (height: number) => ({
  jsonrpc: "2.0",
  method: "ui/notifications/size-changed",
  params: { height },
});

describe("HtmlRenderFrame", () => {
  it("scrolls a wide page inside a narrow render and opens and closes the full-screen view", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1280, 800);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    const html = injectHtmlRenderBootstrap(`
      <div style="width:1100px;height:260px">Wide content</div>
      <script>
        parent.postMessage({ wideRenderReady: true }, "*");
        window.addEventListener("scroll", () =>
          parent.postMessage({ wideRenderScrollX: window.scrollX }, "*"));
      </script>
    `);
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    assetUrl.current = url;
    const listener = new AbortController();
    using _listener = { [Symbol.dispose]: () => listener.abort() };
    let loaded = false;
    let scrollX = 0;
    window.addEventListener(
      "message",
      (event: MessageEvent<{ wideRenderReady?: boolean; wideRenderScrollX?: number }>) => {
        if (event.data?.wideRenderReady) loaded = true;
        if (event.data?.wideRenderScrollX !== undefined) scrollX = event.data.wideRenderScrollX;
      },
      { signal: listener.signal },
    );
    await using screen = await render(
      <div className="w-[480px]">
        <HtmlRenderFrame
          environmentId={EnvironmentId.make("environment")}
          htmlRender={{ attachmentId: "wide", title: "Wide page", height: 300 }}
          threadRef={undefined}
        />
      </div>,
    );

    const frame = screen.getByTitle("Wide page").element();
    await vi.waitFor(() => expect(loaded).toBe(true));
    const bounds = frame.getBoundingClientRect();
    expect(bounds.width).toBe(480);
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: bounds.left + 50,
      y: bounds.top + 50,
      deltaX: 250,
      deltaY: 0,
    });
    await vi.waitFor(() => expect(scrollX).toBeGreaterThan(0));

    const expand = screen.getByRole("button", { name: "Open full screen" });
    expect(expand.element().parentElement).toHaveStyle({ opacity: "1" });
    await userEvent.click(expand);
    const dialog = screen.getByRole("dialog", { name: "Expanded Wide page preview" });
    await expect.element(dialog).toBeVisible();
    await vi.waitFor(() =>
      expect(
        dialog.getByTitle("Wide page").element().getBoundingClientRect().width,
      ).toBeGreaterThan(bounds.width),
    );
    await userEvent.click(dialog.getByRole("button", { name: "Close" }));
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("reports leaving full screen when it unmounts while expanded", async () => {
    setup();
    const onFullscreenChange = vi.fn();
    await using screen = await render(
      <HtmlRenderFrame
        environmentId={EnvironmentId.make("environment")}
        htmlRender={{ attachmentId: "attachment", title: "Report", height: 200 }}
        threadRef={undefined}
        onFullscreenChange={onFullscreenChange}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    await expect.element(screen.getByRole("dialog")).toBeVisible();
    expect(onFullscreenChange).toHaveBeenLastCalledWith(true);

    await screen.unmount();
    expect(onFullscreenChange).toHaveBeenLastCalledWith(false);
  });

  it("reopens at the page height it last measured", async () => {
    setup();
    using page = (() => {
      const html = `<script>parent.postMessage(${JSON.stringify(sizeChanged(1500))}, "*");</script>`;
      const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      return { url, [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    })();
    const frame = () => (
      <HtmlRenderFrame
        environmentId={EnvironmentId.make("environment")}
        htmlRender={{ attachmentId: "measured", title: "Mockup", height: 200 }}
        threadRef={undefined}
      />
    );
    const frameHeight = (screen: Screen) =>
      screen.getByTitle("Mockup").element().parentElement?.style.height;

    assetUrl.current = page.url;
    {
      await using first = await render(frame());
      await vi.waitFor(() => expect(frameHeight(first)).toBe("1500px"));
    }

    // A page that never reports its height, so only the remembered measurement can size the frame.
    assetUrl.current = "about:blank";
    await using second = await render(frame());
    expect(frameHeight(second)).toBe("1500px");
  });
});
