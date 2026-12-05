import { describe, expect, it, vi } from "vite-plus/test";
import { unified } from "unified";

import { ENRICHED_INLINE_FILE_LINK_REGEX } from "./enrichedLinkPresentation";
import {
  extractMarkdownLinkUrls,
  markdownForNativeParsing,
  markdownWithFileEmbeds,
  markdownWithInlineFileLinks,
  markdownWithTableBreaks,
  markdownWithTextDirection,
  prepareNativeMarkdown,
} from "./markdownDocument";

function referenceMultiPass(
  markdown: string,
  fileEmbedLabel?: (href: string, standalone: boolean) => string | null,
) {
  const parsed = markdownForNativeParsing(markdown);
  if (!fileEmbedLabel) {
    return {
      markdown: markdownWithTextDirection(
        markdownWithTableBreaks(
          markdownWithInlineFileLinks(parsed, ENRICHED_INLINE_FILE_LINK_REGEX),
        ),
      ),
      fileHrefs: new Set<string>(),
    };
  }
  const content = markdownWithInlineFileLinks(parsed, ENRICHED_INLINE_FILE_LINK_REGEX);
  const files = markdownWithFileEmbeds(content, fileEmbedLabel);
  return {
    markdown: markdownWithTextDirection(markdownWithTableBreaks(files.markdown)),
    fileHrefs: files.fileHrefs,
  };
}

describe("extractMarkdownLinkUrls", () => {
  it("extracts inline, angle-bracket, nested image, autolink, bare, and reference links while skipping code and comments", () => {
    const markdown = [
      "Check [app.ts](<src/a\\&b/app.ts>) and [docs](https://example.com/docs_(v2)).",
      "Nested [![shot](images/shot.png)](https://example.com/gallery) and bare https://github.com/pingdotgg/t3code.",
      "Autolink <https://t3.codes/guide> and www.example.org/path).",
      "Reference [ref link][guide] and shortcut [short].",
      "",
      "```ts",
      "const ignored = '[not-a-link](https://ignored.example) https://also-ignored.example';",
      "```",
      "",
      "Inline `https://inline-code.example` and <!-- https://comment.example -->.",
      "",
      "[guide]: https://example.com/ref-guide",
      "[short]: <C:\\\\work\\\\notes.md>",
    ].join("\n");

    expect(extractMarkdownLinkUrls(markdown)).toEqual([
      "src/a&b/app.ts",
      "https://example.com/docs_(v2)",
      "https://example.com/gallery",
      "https://example.com/ref-guide",
      "C:\\work\\notes.md",
      "https://t3.codes/guide",
      "https://github.com/pingdotgg/t3code",
      "http://www.example.org/path",
    ]);
  });
});

describe("prepareNativeMarkdown streaming prefix cache", () => {
  const fileEmbedLabel = (href: string) => (href.endsWith(".pdf") ? "report.pdf" : null);

  it.each([
    [
      "multi-paragraph files, links, code, and table",
      [
        "Intro with `src/app.ts:12` and /tmp/notes.md.",
        "",
        "```ts",
        "const fake = `src/not-a-link.ts`;",
        "",
        "const secondLine = true;",
        "```",
        "",
        "Second paragraph with https://github.com/pingdotgg/t3code and ![doc](files/report.pdf).",
        "",
        "Results:",
        "| File | Status |",
        "|---|---|",
        "| `src/b.ts` | ok |",
      ].join("\n"),
    ],
    [
      "HTML blocks across blank lines",
      [
        "<!-- comment line 1",
        "",
        "comment line 2 -->",
        "",
        "<pre>",
        "`src/inside-pre.ts`",
        "",
        "still pre",
        "</pre>",
        "",
        'See <a href="https://example.com">link</a> and `src/after.ts`.',
      ].join("\n"),
    ],
    [
      "loose RTL lists and paragraphs",
      [
        "- **Plantur** سيروم مخصص للشعر الطويل",
        "",
        "- **Bali Curls** زيت إكليل الجبل للشعر",
        "",
        "English paragraph with `src/file.ts`",
      ].join("\n"),
    ],
    [
      "leading BOM and Windows paths",
      "\uFEFFOpen [win](C:\\work\\app.ts)\n\nNext `src/next.ts`\n\n参考链接：https://example.com/a",
    ],
    [
      "indented list continuation after blank line",
      "- Item one `src/a.ts`\n\n  Continued item `src/b.ts`\n\nAfter list `src/c.ts`",
    ],
    [
      "reference definitions resolved across paragraphs",
      "See [ref] first.\n\nMiddle `src/mid.ts`.\n\n[ref]: https://example.com/ref",
    ],
  ])("matches uncached multi-pass output at every streamed prefix: %s", (_name, fixture) => {
    for (let length = 0; length <= fixture.length; length += 1) {
      const prefix = fixture.slice(0, length);
      const expected = referenceMultiPass(prefix, fileEmbedLabel);
      const actual = prepareNativeMarkdown(prefix, ENRICHED_INLINE_FILE_LINK_REGEX, fileEmbedLabel);
      expect(actual.markdown, `prefix length ${length}`).toBe(expected.markdown);
      expect([...actual.fileHrefs], `fileHrefs length ${length}`).toEqual([...expected.fileHrefs]);
    }
  });

  it("does not reuse an unlabeled render's image output for a caller that labels file embeds", () => {
    const document = "See ![doc](files/cache-a.pdf)";
    const streamed = "![doc](files/cache-b.pdf)\n\nTail";
    prepareNativeMarkdown(document, ENRICHED_INLINE_FILE_LINK_REGEX);
    prepareNativeMarkdown(streamed, ENRICHED_INLINE_FILE_LINK_REGEX);

    for (const markdown of [document, `${streamed} more`]) {
      const actual = prepareNativeMarkdown(
        markdown,
        ENRICHED_INLINE_FILE_LINK_REGEX,
        fileEmbedLabel,
      );
      const expected = referenceMultiPass(markdown, fileEmbedLabel);
      expect(actual.markdown).toBe(expected.markdown);
      expect([...actual.fileHrefs]).toEqual([...expected.fileHrefs]);
    }
  });

  it("does not retain large documents in the exact cache", () => {
    const markdown = "Build log with no block boundaries. ".repeat(1_200);
    const first = prepareNativeMarkdown(markdown, ENRICHED_INLINE_FILE_LINK_REGEX);
    const second = prepareNativeMarkdown(markdown, ENRICHED_INLINE_FILE_LINK_REGEX);
    expect(second.markdown).toBe(first.markdown);
    expect(second).not.toBe(first);
  });

  it("cuts remark parse calls and total parsed characters across a multi-chunk stream", () => {
    const paragraphs = [
      "Opening paragraph explaining the hitch in `apps/mobile/src/native/EnrichedMarkdownText.tsx` and why streaming feels jerky on longer formatted replies.",
      "Second paragraph reviewing `apps/mobile/src/lib/markdownDocument.ts` where every chunk re-parsed the full accumulated reply with remark-parse and remark-gfm.",
      "Third paragraph with an external link https://github.com/pingdotgg/t3code and a prose path /tmp/bench-report.md plus more details on layout measurement reuse.",
      "Fourth paragraph with a code block:\n```ts\nexport function streamStep(chunk: string) {\n  return chunk.trim();\n}\n```",
      "Fifth paragraph with a table right under text:\n| Check | Before | After |\n| --- | --- | --- |\n| Segment rebuilds | 3 | 0 |\n| Streaming prop | false | true |",
    ];
    const full = paragraphs.join("\n\n");
    const step = Math.ceil(full.length / 40);
    const chunks = Array.from({ length: 40 }, (_, index) =>
      full.slice(0, Math.min(full.length, (index + 1) * step)),
    );
    const noEmbeds = () => null;

    const proto = Object.getPrototypeOf(unified()) as {
      parse: (value: unknown, ...rest: unknown[]) => unknown;
    };
    let parseCalls = 0;
    let parsedChars = 0;
    const origParse = proto.parse;
    const parseSpy = vi.spyOn(proto, "parse").mockImplementation(function (
      this: unknown,
      value: unknown,
      ...rest: unknown[]
    ) {
      parseCalls += 1;
      parsedChars += typeof value === "string" ? value.length : 0;
      return origParse.call(this, value, ...rest);
    });

    try {
      const baselineOutputs: string[] = [];
      for (const chunk of chunks) {
        baselineOutputs.push(referenceMultiPass(chunk, noEmbeds).markdown);
      }
      const baseline = { parseCalls, parsedChars };

      parseCalls = 0;
      parsedChars = 0;
      const optimizedOutputs: string[] = [];
      for (const chunk of chunks) {
        optimizedOutputs.push(
          prepareNativeMarkdown(chunk, ENRICHED_INLINE_FILE_LINK_REGEX, noEmbeds).markdown,
        );
      }
      const optimized = { parseCalls, parsedChars };

      // Exact-document hit on stream completion triggers zero parses.
      parseCalls = 0;
      parsedChars = 0;
      const finalAgain = prepareNativeMarkdown(
        chunks.at(-1)!,
        ENRICHED_INLINE_FILE_LINK_REGEX,
        noEmbeds,
      );
      const completionHit = { parseCalls, parsedChars };

      expect(optimizedOutputs).toEqual(baselineOutputs);
      expect(finalAgain.markdown).toBe(baselineOutputs.at(-1));
      expect(completionHit).toEqual({ parseCalls: 0, parsedChars: 0 });
      // Deterministic proof that streaming prefix reuse eliminates O(N^2) re-parsing.
      expect(baseline.parseCalls).toBeGreaterThan(optimized.parseCalls);
      expect(optimized.parsedChars).toBeLessThan(baseline.parsedChars / 3);
    } finally {
      parseSpy.mockRestore();
    }
  });
});
