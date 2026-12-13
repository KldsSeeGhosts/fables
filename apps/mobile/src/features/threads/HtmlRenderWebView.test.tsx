import type { EnvironmentId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  openedLinks: [] as string[],
  openWindow: null as ((event: { nativeEvent: { targetUrl: string } }) => void) | null,
  message: null as ((event: { nativeEvent: { data: string } }) => void) | null,
  injectedJavaScript: "",
  uri: "",
  appearance: "light" as "light" | "dark",
  preview: null as unknown,
}));

type Children = { children?: ReactNode; className?: string };

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children, className }: Children) => <div className={className}>{children}</div>,
  Pressable: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("react-native-webview", () => ({
  WebView: (props: {
    onOpenWindow: typeof harness.openWindow;
    onMessage: typeof harness.message;
    injectedJavaScript: string;
    source: { uri: string };
  }) => {
    harness.openWindow = props.onOpenWindow;
    harness.message = props.onMessage;
    harness.uri = props.source.uri;
    harness.injectedJavaScript = props.injectedJavaScript;
    return null;
  },
}));
vi.mock("../../components/ui/FilePreviewModal", () => ({
  FilePreviewModal: (props: { source: unknown }) => {
    harness.preview = props.source;
    return null;
  },
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    themeId: "ksg-salon",
    themeAppearance: harness.appearance,
    themeVariables: getMobileThemeVariables("ksg-salon", harness.appearance),
    systemColorsActive: false,
  }),
}));
vi.mock("../../state/assets", () => ({
  useAssetUrlState: () => ({ _tag: "Success", url: "https://assets.test/render.html" }),
  useRefreshAssetUrl: () => async () => null,
}));
vi.mock("../../native/useOpenPullRequest", () => ({
  useOpenPullRequest: () => async (url: string) => {
    harness.openedLinks.push(url);
    return true;
  },
}));
vi.mock("gt-react-native", () => ({
  T: ({ children }: Children) => children,
  useGT: () => (text: string) => text,
}));

import { HTML_RENDER_CONTRAST_SCRIPT } from "../../lib/htmlRenderWebViewScripts";
import { getMobileThemeColors, getMobileThemeVariables } from "../../lib/mobileTheme";
import { HtmlRenderWebView, ThreadHtmlRender } from "./HtmlRenderWebView";

it("opens a render's issue link the way the thread's own links open", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(<HtmlRenderWebView uri="https://assets.test/render.html" title="Links" nested />),
  );

  const issueUrl = "https://github.com/pingdotgg/t3code/issues/41939";
  await act(async () => harness.openWindow?.({ nativeEvent: { targetUrl: issueUrl } }));

  expect(harness.openedLinks).toEqual([issueUrl]);
  await act(async () => root.unmount());
});

it("opens a tapped render image in the image viewer with the page's other images", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <HtmlRenderWebView uri="https://assets.test/render.html" title="Gallery" nested={false} />,
    ),
  );

  expect(harness.injectedJavaScript).toContain("t3/notifications/open-image");
  const images = [
    { src: "data:image/png;base64,AAAA", name: "settings.png" },
    { src: "https://assets.test/profile.png", name: "profile.png" },
  ];
  await act(async () =>
    harness.message?.({
      nativeEvent: {
        data: JSON.stringify({
          jsonrpc: "2.0",
          method: "t3/notifications/open-image",
          params: { src: images[1]!.src, name: images[1]!.name, images, index: 1 },
        }),
      },
    }),
  );

  const gallery = images.map((image) => ({ kind: "image", uri: image.src, name: image.name }));
  expect(harness.preview).toEqual({ ...gallery[1], gallery });
  await act(async () => root.unmount());
});

it.each(["light", "dark"] as const)(
  "uses the %s Fables palette on a transparent thread frame",
  async (appearance) => {
    harness.appearance = appearance;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <ThreadHtmlRender
          environmentId={"env" as EnvironmentId}
          render={{ attachmentId: "att-1", title: "Comparison", height: 320 }}
          frameWidth={360}
        />,
      ),
    );

    const palette = getMobileThemeVariables("ksg-salon", appearance);
    const fragment = new URLSearchParams(new URL(harness.uri).hash.slice(1));
    expect(JSON.parse(fragment.get("t3-theme")!)).toMatchObject({
      appearance,
      variables: {
        "--background": "transparent",
        "--t3-canvas": palette["--color-screen"],
        "--foreground": palette["--color-foreground"],
        "--chart-1": getMobileThemeColors("ksg-salon", appearance).accent,
      },
    });
    expect(harness.injectedJavaScript).toContain("t3-html-render-layout");
    expect(container.querySelector("[class*='bg-card'], [class*='border']")).toBeNull();
    await act(async () => root.unmount());
  },
);

afterEach(() => {
  document.getElementById("t3-theme")?.remove();
  document.documentElement.style.removeProperty("--background");
  document.body.removeAttribute("style");
  vi.restoreAllMocks();
});

const render = new Function("addEventListener", HTML_RENDER_CONTRAST_SCRIPT);

function themeRule(background: string) {
  const style = document.createElement("style");
  style.id = "t3-theme";
  style.textContent = "html{background:var(--background);color:var(--foreground)}";
  document.head.append(style);
  document.documentElement.style.setProperty("--background", background);
  const sheet = style.sheet!;
  const rule = sheet.cssRules[0] as CSSStyleRule;
  let paint = "transparent";
  let pixel = [0, 0, 0, 0];
  const context = {
    get fillStyle() {
      return paint;
    },
    set fillStyle(color: string) {
      paint = color;
    },
    clearRect: () => {
      pixel = [0, 0, 0, 0];
    },
    fillRect: () => {
      const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(paint);
      if (channels) pixel = [...channels.slice(1).map(Number), 255];
    },
    getImageData: () => ({ data: pixel }),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => context as unknown as CanvasRenderingContext2D,
  );
  return rule;
}

describe("mobile HTML contrast", () => {
  it.each([
    ["rgb(25, 25, 25)", "rgb(244, 244, 245)", "rgb(0, 0, 0)"],
    ["rgb(244, 244, 245)", "rgb(25, 25, 25)", "rgb(255, 255, 255)"],
  ])("chooses readable fallback text over a custom body background", (theme, body, color) => {
    const rule = themeRule(theme);
    document.body.style.background = body;

    render(vi.fn());

    expect(rule.style.color).toBe(color);
  });

  it("leaves the saved page's transparent root alone after layout", () => {
    const rule = themeRule("transparent");
    rule.style.background = "transparent";
    render(vi.fn());
    expect(rule.style.background).toBe("transparent");
    expect(rule.style.color).toBe("var(--foreground)");
  });

  it("keeps the theme foreground when the page uses the theme background", () => {
    const rule = themeRule("rgb(25, 25, 25)");
    document.body.style.background = "rgb(25, 25, 25)";

    render(vi.fn());

    expect(rule.style.color).toBe("var(--foreground)");
  });

  it("preserves author text color on a custom background", () => {
    const rule = themeRule("rgb(25, 25, 25)");
    document.body.style.cssText = "background: rgb(244, 244, 245); color: rgb(29, 54, 77)";

    render(vi.fn());

    expect(rule.style.color).toBe("rgb(0, 0, 0)");
    expect(getComputedStyle(document.body).color).toBe("rgb(29, 54, 77)");
  });
});
