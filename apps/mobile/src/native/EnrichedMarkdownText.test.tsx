import { act, useLayoutEffect, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});

import type {
  LinkPillContent,
  MarkdownLinkOccurrence,
  MarkdownStyle,
  StreamingConfig,
} from "react-native-enriched-markdown";

interface CapturedCommit {
  readonly markdown: string;
  readonly streaming: boolean | undefined;
  readonly streamingConfig: StreamingConfig | undefined;
  readonly markdownStyle: MarkdownStyle;
  readonly linkPillContent: Record<string, LinkPillContent> | undefined;
  readonly linkContextMenuItems:
    | Record<string, Array<{ text: string; disabled?: boolean; onPress: () => void }>>
    | undefined;
  readonly onLinkLongPress: ((event: { url: string }) => void) | undefined;
  readonly onLinkPress: ((event: { url: string }) => void) | undefined;
}

const IS_ANDROID = process.env.T3_MOBILE_TEST_PLATFORM === "android";

const harness = vi.hoisted(() => ({
  extraNativeLinks: [] as MarkdownLinkOccurrence[],
  commits: [] as CapturedCommit[],
  menuProps: null as {
    title?: string;
    actions: Array<{ id: string; title: string; attributes?: { disabled?: boolean } }>;
    onPressAction?: (event: { nativeEvent: { event: string } }) => void;
  } | null,
  menuOpenedCount: 0,
  reset() {
    this.extraNativeLinks = [];
    this.commits = [];
    this.menuProps = null;
    this.menuOpenedCount = 0;
  },
}));

// Simulates native md4c link discovery reported via react-native-enriched-markdown's
// useLinksChange layout effect (linkOccurrences.ts:44).
function simulateNativeLinks(markdown: string): MarkdownLinkOccurrence[] {
  const occurrences: MarkdownLinkOccurrence[] = [];
  const linkPattern = /(?<!!)\[([^\]]+)\]\((?:<([^>\n]+)>|([^\s)]+))\)|<(https?:\/\/[^>\s]+)>/g;
  for (const match of markdown.matchAll(linkPattern)) {
    const rawUrl = match[2] ?? match[3] ?? match[4] ?? "";
    const url = rawUrl.replace(/\\([\\[\]&|])/g, "$1");
    const label = match[1] ?? url;
    if (url) occurrences.push({ url, label, title: "" });
  }
  const bareUrlPattern = /(?:^|[\s(])(https?:\/\/[^\s<>)]+)/g;
  for (const match of markdown.matchAll(bareUrlPattern)) {
    const url = match[1]!.replace(/[.,!?;:]+$/, "");
    if (url && !occurrences.some((entry) => entry.url === url)) {
      occurrences.push({ url, label: url, title: "" });
    }
  }
  for (const extra of harness.extraNativeLinks) {
    if (!occurrences.some((entry) => entry.url === extra.url)) {
      occurrences.push(extra);
    }
  }
  return occurrences;
}

vi.mock("react-native", () => ({
  Platform: {
    OS: process.env.T3_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios",
  },
  Image: {
    resolveAssetSource: (source: unknown) => ({
      uri: typeof source === "string" ? source : "asset://icon.png",
    }),
  },
  Share: { share: vi.fn() },
  StyleSheet: { hairlineWidth: 0.5, flatten: (style: unknown) => style },
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  View: ({ children }: { children?: ReactNode }) => children ?? null,
}));

vi.mock("react-native-enriched-markdown", () => ({
  EnrichedMarkdownText: (props: {
    markdown: string;
    streaming?: boolean;
    streamingConfig?: StreamingConfig;
    markdownStyle: MarkdownStyle;
    linkPillContent?: Record<string, LinkPillContent>;
    linkContextMenuItems?: Record<
      string,
      Array<{ text: string; disabled?: boolean; onPress: () => void }>
    >;
    onLinksChange?: (links: MarkdownLinkOccurrence[]) => void;
    onLinkLongPress?: (event: { url: string }) => void;
    onLinkPress?: (event: { url: string }) => void;
  }) => {
    const links = simulateNativeLinks(props.markdown);
    const handlerRef = useRef(props.onLinksChange);
    useLayoutEffect(() => {
      handlerRef.current = props.onLinksChange;
    });
    const reportedKeyRef = useRef<string | undefined>(undefined);
    const linksKey = links.map((link) => `${link.url}\0${link.label}\0${link.title}`).join("\n");
    useLayoutEffect(() => {
      harness.commits.push({
        markdown: props.markdown,
        streaming: props.streaming,
        streamingConfig: props.streamingConfig,
        markdownStyle: props.markdownStyle,
        linkPillContent: props.linkPillContent,
        linkContextMenuItems: props.linkContextMenuItems,
        onLinkLongPress: props.onLinkLongPress,
        onLinkPress: props.onLinkPress,
      });
    });
    useLayoutEffect(() => {
      if (!handlerRef.current) return;
      if (reportedKeyRef.current === linksKey) return;
      reportedKeyRef.current = linksKey;
      handlerRef.current(links);
    }, [linksKey]);
    return null;
  },
}));

const MOCK_APPEARANCE = {
  themeAppearance: "dark" as const,
  mathRenderingEnabled: true,
  fontFamilies: { regular: "Inter", medium: "Inter-Medium", mono: "JetBrainsMono" },
};

const MOCK_THEME = new Proxy(
  {},
  {
    get: () => "#3b82f6",
  },
);

vi.mock("../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => MOCK_APPEARANCE,
}));

vi.mock("../lib/useUniwindTheme", () => ({
  useUniwindTheme: () => MOCK_THEME,
}));

vi.mock("../components/ui/Menu", () => ({
  Menu: (props: {
    title?: string;
    actions: Array<{ id: string; title: string; attributes?: { disabled?: boolean } }>;
    onPressAction?: (event: { nativeEvent: { event: string } }) => void;
    children?: ReactNode;
  }) => {
    harness.menuProps = {
      title: props.title,
      actions: props.actions,
      onPressAction: props.onPressAction,
    };
    const child = props.children as
      | { type?: (p: Record<string, unknown>) => ReactNode; props?: Record<string, unknown> }
      | undefined;
    if (child && typeof child.type === "function") {
      return child.type({
        ...child.props,
        onLongPress: () => {
          harness.menuOpenedCount += 1;
        },
      });
    }
    return props.children ?? null;
  },
}));

vi.mock("../lib/contextChipIcons.generated", () => ({
  CONTEXT_CHIP_ICON_SOURCES: new Proxy({}, { get: (_t, key) => `chip-${String(key)}.png` }),
  PROVIDER_CHIP_ICONS: {},
}));
vi.mock("../lib/markdownFileIcons", () => ({
  markdownFileIconSource: (icon: string) => `file-${icon}.png`,
  markdownIconAssetUri: (source: unknown) => (typeof source === "string" ? source : undefined),
}));
vi.mock("../lib/markdownLinkIcons", () => ({
  markdownLinkIcon: (host: string) =>
    host === "github.com" ? { source: "github.png", tints: true } : null,
}));
vi.mock("../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));
vi.mock("../lib/composerContextClipboard", () => ({
  attachComposerContextClipboard: vi.fn(),
}));
vi.mock("./HighlightedCodeBlock", () => ({ HighlightedCodeBlock: () => null }));
vi.mock("./MermaidCodeBlock", () => ({ MermaidCodeBlock: () => null }));

import { MobileEnrichedMarkdownText } from "./EnrichedMarkdownText";
import { enrichedLinkVariantPattern } from "../lib/enrichedLinkPresentation";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

const BASE_TEXT_STYLE: NativeMarkdownTextStyle = {
  color: "#e5e7eb",
  strongColor: "#ffffff",
  mutedColor: "#9ca3af",
  linkColor: "#60a5fa",
  inlineCodeColor: "#f3f4f6",
  codeColor: "#f3f4f6",
  codeBackgroundColor: "#1f2937",
  codeBlockBackgroundColor: "#111827",
  fileTextColor: "#93c5fd",
  quoteMarkerColor: "#4b5563",
  dividerColor: "#374151",
  fontSize: 15,
  lineHeight: 22,
  fontFamily: "Inter",
  headingFontFamily: "Inter-SemiBold",
  boldFontFamily: "Inter-Bold",
  monoFontFamily: "JetBrainsMono",
};

const STREAMING_CHUNKS = [
  "Starting",
  "Starting investigation into the",
  "Starting investigation into the renderer hitch.\n\n",
  "Starting investigation into the renderer hitch.\n\nFirst, check `apps/mobile/src/native/EnrichedMarkdownText.tsx`",
  "Starting investigation into the renderer hitch.\n\nFirst, check `apps/mobile/src/native/EnrichedMarkdownText.tsx` for how links update",
  "Starting investigation into the renderer hitch.\n\nFirst, check `apps/mobile/src/native/EnrichedMarkdownText.tsx` for how links update during streaming.\n\n",
  "Starting investigation into the renderer hitch.\n\nFirst, check `apps/mobile/src/native/EnrichedMarkdownText.tsx` for how links update during streaming.\n\nAlso inspect `apps/mobile/src/lib/markdownDocument.ts` and",
  "Starting investigation into the renderer hitch.\n\nFirst, check `apps/mobile/src/native/EnrichedMarkdownText.tsx` for how links update during streaming.\n\nAlso inspect `apps/mobile/src/lib/markdownDocument.ts` and https://github.com/pingdotgg/t3code for",
  "Starting investigation into the renderer hitch.\n\nFirst, check `apps/mobile/src/native/EnrichedMarkdownText.tsx` for how links update during streaming.\n\nAlso inspect `apps/mobile/src/lib/markdownDocument.ts` and https://github.com/pingdotgg/t3code for the upstream reference.\n\n",
  "Starting investigation into the renderer hitch.\n\nFirst, check `apps/mobile/src/native/EnrichedMarkdownText.tsx` for how links update during streaming.\n\nAlso inspect `apps/mobile/src/lib/markdownDocument.ts` and https://github.com/pingdotgg/t3code for the upstream reference.\n\nSummary:\n| Check | Status |\n|---|---|\n| Streaming | Enabled |",
];

let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  harness.reset();
});

function countNativeHitchTriggers(commits: readonly CapturedCommit[]) {
  let postCommitRecreateTriggers = 0;
  let unchangedLinkStyleChurn = 0;
  for (let index = 1; index < commits.length; index += 1) {
    const prev = commits[index - 1]!;
    const next = commits[index]!;
    const markdownChanged = next.markdown !== prev.markdown;
    const styleChanged = next.markdownStyle !== prev.markdownStyle;
    const pillChanged = next.linkPillContent !== prev.linkPillContent;
    if (!markdownChanged && (styleChanged || pillChanged)) {
      postCommitRecreateTriggers += 1;
    }
    const prevUrls = simulateNativeLinks(prev.markdown)
      .map((l) => l.url)
      .join("\0");
    const nextUrls = simulateNativeLinks(next.markdown)
      .map((l) => l.url)
      .join("\0");
    if (markdownChanged && prevUrls === nextUrls && (styleChanged || pillChanged)) {
      unchangedLinkStyleChurn += 1;
    }
  }
  return { postCommitRecreateTriggers, unchangedLinkStyleChurn };
}

describe("MobileEnrichedMarkdownText streaming and link commits", () => {
  it("streams without post-commit segment recreation, preserves first/last text, and keeps link styles stable", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    const onLinkPress = vi.fn();
    const fileEmbedLabel = () => null;
    const fileContextMenu = () => undefined;

    for (const chunk of STREAMING_CHUNKS) {
      act(() => {
        root!.render(
          <MobileEnrichedMarkdownText
            markdown={chunk}
            streaming
            textStyle={BASE_TEXT_STYLE}
            onLinkPress={onLinkPress}
            fileEmbedLabel={fileEmbedLabel}
            fileContextMenu={fileContextMenu}
          />,
        );
      });
    }

    // Complete the stream with the final text.
    const finalChunk = STREAMING_CHUNKS.at(-1)!;
    act(() => {
      root!.render(
        <MobileEnrichedMarkdownText
          markdown={finalChunk}
          streaming={false}
          textStyle={BASE_TEXT_STYLE}
          onLinkPress={onLinkPress}
          fileEmbedLabel={fileEmbedLabel}
          fileContextMenu={fileContextMenu}
        />,
      );
    });

    const streamingCommits = harness.commits.slice(0, STREAMING_CHUNKS.length);
    const completionCommit = harness.commits.at(-1)!;
    const metrics = countNativeHitchTriggers(harness.commits);

    // 10 streaming renders + 1 completion transition, zero post-commit follow-up commits.
    expect(harness.commits).toHaveLength(STREAMING_CHUNKS.length + 1);
    expect(metrics).toEqual({
      postCommitRecreateTriggers: 0,
      unchangedLinkStyleChurn: 0,
    });

    // First text commits immediately with native streaming pacing enabled and no fade/tail hold.
    expect(streamingCommits[0]?.markdown).toBe("Starting");
    expect(streamingCommits[0]?.streaming).toBe(true);
    expect(streamingCommits[0]?.streamingConfig).toEqual({ animation: "none", smooth: false });

    // Chunk 4 introduces an inline file link: pill style, pill content, and platform menu
    // all land in the same commit as markdown.
    const firstFileUrl = "apps/mobile/src/native/EnrichedMarkdownText.tsx";
    const chunk4 = streamingCommits[3]!;
    expect(chunk4.markdown).toContain(`[${firstFileUrl}](<${firstFileUrl}>)`);
    expect(chunk4.markdownStyle.linkVariants?.[enrichedLinkVariantPattern(firstFileUrl)]).toEqual(
      expect.objectContaining({ pill: expect.any(Object) }),
    );
    expect(chunk4.linkPillContent?.[firstFileUrl]).toEqual(
      expect.objectContaining({ label: "EnrichedMarkdownText.tsx" }),
    );
    if (IS_ANDROID) {
      expect(chunk4.linkContextMenuItems).toBeUndefined();
      expect(chunk4.onLinkLongPress).toBeTypeOf("function");
    } else {
      expect(chunk4.linkContextMenuItems?.[enrichedLinkVariantPattern(firstFileUrl)]).toBeDefined();
    }

    // Chunk 5 adds prose without new links: style and pill objects stay referentially identical.
    const chunk5 = streamingCommits[4]!;
    expect(chunk5.markdownStyle).toBe(chunk4.markdownStyle);
    expect(chunk5.linkPillContent).toBe(chunk4.linkPillContent);

    // Chunk 8 adds an external GitHub URL: inlineIcon variant appears, linkPillContent stays clean.
    const githubUrl = "https://github.com/pingdotgg/t3code";
    const chunk8 = streamingCommits[7]!;
    expect(chunk8.markdownStyle.linkVariants?.[enrichedLinkVariantPattern(githubUrl)]).toEqual(
      expect.objectContaining({ inlineIcon: expect.any(Object) }),
    );
    expect(chunk8.linkPillContent?.[githubUrl]).toBeUndefined();

    // Completion turns streaming off, preserves final table-broken markdown, and keeps style refs.
    expect(completionCommit.streaming).toBe(false);
    expect(completionCommit.streamingConfig).toBe(streamingCommits[0]?.streamingConfig);
    expect(completionCommit.markdown).toContain("Summary:\n\n| Check | Status |");
    expect(completionCommit.markdownStyle).toBe(streamingCommits.at(-1)!.markdownStyle);
    expect(completionCommit.linkPillContent).toBe(streamingCommits.at(-1)!.linkPillContent);
  });

  it("flushes exact partial text and exits streaming cleanly on cancellation", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    const partial = "Checking `src/index.ts`:\n\n```ts\nconst pending = ";

    act(() => {
      root!.render(
        <MobileEnrichedMarkdownText markdown={partial} streaming textStyle={BASE_TEXT_STYLE} />,
      );
    });
    act(() => {
      root!.render(
        <MobileEnrichedMarkdownText
          markdown={partial}
          streaming={false}
          textStyle={BASE_TEXT_STYLE}
        />,
      );
    });

    expect(harness.commits).toHaveLength(2);
    expect(harness.commits[0]?.streaming).toBe(true);
    expect(harness.commits[1]?.streaming).toBe(false);
    expect(harness.commits[1]?.markdown).toBe(
      "Checking [src/index.ts](<src/index.ts>):\n\n```ts\nconst pending = ",
    );
    expect(countNativeHitchTriggers(harness.commits)).toEqual({
      postCommitRecreateTriggers: 0,
      unchangedLinkStyleChurn: 0,
    });
  });

  it("hides a cut-off trailing local image embed's partial path only when asked", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    const cutOff =
      "Here is the redesigned quota panel.\n\n![Redesigned quota panel](C:/Users/example/.t3/userdata/brain/97d";

    act(() => {
      root!.render(<MobileEnrichedMarkdownText markdown={cutOff} textStyle={BASE_TEXT_STYLE} />);
    });
    expect(harness.commits.at(-1)?.markdown).toContain("97d");

    act(() => {
      root!.render(
        <MobileEnrichedMarkdownText
          markdown={cutOff}
          textStyle={BASE_TEXT_STYLE}
          hideIncompleteTrailingLocalImageEmbed
        />,
      );
    });
    const hidden = harness.commits.at(-1)!;
    expect(hidden.markdown).toContain("Here is the redesigned quota panel.");
    expect(hidden.markdown).toContain("Redesigned quota panel");
    expect(hidden.markdown).not.toContain("97d");
    expect(hidden.markdown).not.toContain("C:/Users");

    act(() => {
      root!.render(
        <MobileEnrichedMarkdownText
          markdown={`${cutOff}/quota-panel.png)`}
          textStyle={BASE_TEXT_STYLE}
          hideIncompleteTrailingLocalImageEmbed
        />,
      );
    });
    expect(harness.commits.at(-1)?.markdown).toContain("![Redesigned quota panel](");
    expect(harness.commits.at(-1)?.markdown).toContain("quota-panel.png)");

    act(() => {
      root!.render(
        <MobileEnrichedMarkdownText
          markdown={"```md\n![Redesigned quota panel](C:/Users/example/.t3/userdata/brain/97d\n```"}
          textStyle={BASE_TEXT_STYLE}
          hideIncompleteTrailingLocalImageEmbed
        />,
      );
    });
    expect(harness.commits.at(-1)?.markdown).toContain("97d");
  });

  it("updates the file label and link handler when the markdown itself is unchanged", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    const markdown = "See ![attachment](files/report.pdf)";
    const oldHandler = vi.fn();
    const newHandler = vi.fn();
    act(() => {
      root!.render(
        <MobileEnrichedMarkdownText
          markdown={markdown}
          textStyle={BASE_TEXT_STYLE}
          fileEmbedLabel={() => "First label"}
          onLinkPress={oldHandler}
        />,
      );
    });
    expect(harness.commits.at(-1)?.markdown).toContain("First label");

    act(() => {
      root!.render(
        <MobileEnrichedMarkdownText
          markdown={markdown}
          textStyle={BASE_TEXT_STYLE}
          fileEmbedLabel={() => "New label"}
          onLinkPress={newHandler}
        />,
      );
    });
    const commit = harness.commits.at(-1)!;
    expect(commit.markdown).toContain("New label");
    commit.onLinkPress?.({ url: "files/report.pdf" });
    expect(newHandler).toHaveBeenCalledWith("files/report.pdf");
    expect(oldHandler).not.toHaveBeenCalled();
  });

  it("renders completed history with streaming off and zero post-commit link rebuilds", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    const historyMarkdown =
      'Updated `apps/mobile/src/native/EnrichedMarkdownText.tsx`, <a href="https://github.com/pingdotgg/t3code">repo</a>, and ![report](files/report.pdf).';

    act(() => {
      root!.render(
        <MobileEnrichedMarkdownText
          markdown={historyMarkdown}
          textStyle={BASE_TEXT_STYLE}
          onLinkPress={vi.fn()}
          fileEmbedLabel={(href) => (href.endsWith(".pdf") ? "report.pdf" : null)}
        />,
      );
    });

    expect(harness.commits).toHaveLength(1);
    const commit = harness.commits[0]!;
    expect(commit.streaming).toBeUndefined();
    expect(commit.linkPillContent?.["apps/mobile/src/native/EnrichedMarkdownText.tsx"]).toEqual(
      expect.objectContaining({ label: "EnrichedMarkdownText.tsx" }),
    );
    expect(commit.linkPillContent?.["files/report.pdf"]).toEqual(
      expect.objectContaining({ label: "report.pdf" }),
    );
    expect(
      commit.markdownStyle.linkVariants?.[
        enrichedLinkVariantPattern("https://github.com/pingdotgg/t3code")
      ],
    ).toEqual(expect.objectContaining({ inlineIcon: expect.any(Object) }));
  });

  it("preserves platform link context menu and long-press action semantics", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    const onLinkPress = vi.fn();
    const onFileContextMenuAction = vi.fn();
    const fileContextMenu = (href: string) =>
      href === "src/app.ts"
        ? {
            title: "app.ts",
            actions: [{ id: "open-file", title: "Open file" }],
          }
        : undefined;

    act(() => {
      root!.render(
        <MobileEnrichedMarkdownText
          markdown="Inspect `src/app.ts` and https://example.com"
          textStyle={BASE_TEXT_STYLE}
          onLinkPress={onLinkPress}
          fileContextMenu={fileContextMenu}
          onFileContextMenuAction={onFileContextMenuAction}
        />,
      );
    });

    const commit = harness.commits[0]!;
    if (IS_ANDROID) {
      expect(commit.linkContextMenuItems).toBeUndefined();
      expect(commit.onLinkLongPress).toBeTypeOf("function");
      act(() => {
        commit.onLinkLongPress?.({ url: "src/app.ts" });
      });
      expect(harness.menuOpenedCount).toBe(1);
      expect(harness.menuProps?.title).toBe("app.ts");
      expect(harness.menuProps?.actions.map((action) => action.id)).toEqual(["open-file"]);
      act(() => {
        harness.menuProps?.onPressAction?.({ nativeEvent: { event: "open-file" } });
      });
      expect(onFileContextMenuAction).toHaveBeenCalledWith("src/app.ts", "open-file");
      return;
    }

    expect(commit.onLinkLongPress).toBeUndefined();
    const fileMenuItems = commit.linkContextMenuItems?.[enrichedLinkVariantPattern("src/app.ts")];
    expect(fileMenuItems?.map((item) => item.text)).toEqual(["Open file"]);
    fileMenuItems?.[0]?.onPress();
    expect(onFileContextMenuAction).toHaveBeenCalledWith("src/app.ts", "open-file");

    const externalMenuItems =
      commit.linkContextMenuItems?.[enrichedLinkVariantPattern("https://example.com")];
    expect(externalMenuItems?.map((item) => item.text)).toEqual([
      "Open link",
      "Copy link",
      "Share link",
    ]);
    externalMenuItems?.[0]?.onPress();
    expect(onLinkPress).toHaveBeenCalledWith("https://example.com");
  });

  it("retains onLinksChange as a fallback for unexpected native-parsed links", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    harness.extraNativeLinks = [{ url: "src/unexpected.ts", label: "unexpected.ts", title: "" }];

    act(() => {
      root!.render(
        <MobileEnrichedMarkdownText markdown="Plain text" textStyle={BASE_TEXT_STYLE} />,
      );
    });

    const lastCommit = harness.commits.at(-1)!;
    expect(lastCommit.linkPillContent?.["src/unexpected.ts"]).toEqual(
      expect.objectContaining({ label: "unexpected.ts" }),
    );
  });
});
