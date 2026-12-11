import { describe, expect, it } from "vite-plus/test";

import {
  classifyMarkdownImageSource,
  hideIncompleteTrailingLocalImageEmbed,
} from "./markdownImages.js";

describe("classifyMarkdownImageSource", () => {
  it.each([
    ["images/result.png", "/workspace/project", "/workspace/project/images/result.png"],
    [
      "images\\result.png",
      "C:\\Users\\dara\\project",
      "C:\\Users\\dara\\project\\images\\result.png",
    ],
    ["file:///workspace/project/image%20one.png", null, "/workspace/project/image one.png"],
  ])("maps %s to a workspace file", (source, workspaceRoot, path) => {
    expect(classifyMarkdownImageSource(source, workspaceRoot)).toEqual({
      _tag: "WorkspaceFile",
      path,
      ...(source.startsWith("file:") ? {} : { relative: true }),
    });
  });

  it.each(["image.png", "javascript:alert(1)"])(
    "blocks unsupported or unresolved source %s",
    (source) => {
      expect(classifyMarkdownImageSource(source)).toEqual({ _tag: "Blocked" });
    },
  );

  // Loading these makes Windows send the user's NTLM credentials to the named host.
  it.each([
    "file://attacker.test/share/cat.jpg",
    "\\\\attacker.test\\share\\cat.jpg",
    "\\\\server\\other\\cat.jpg",
  ])("blocks network path %s outside the project", (source) => {
    expect(classifyMarkdownImageSource(source, "\\\\server\\share\\project")).toEqual({
      _tag: "Blocked",
    });
  });
});

describe("hideIncompleteTrailingLocalImageEmbed", () => {
  it("keeps the prose and alt of a reply cut off mid-embed after steering", () => {
    const markdown = [
      "Here is the redesigned quota panel.",
      "",
      "![Redesigned quota panel](C:/Users/example/.t3/userdata/providers/antigravity/example/antigravity-acp/brain/97d",
    ].join("\n");
    const result = hideIncompleteTrailingLocalImageEmbed(markdown);
    expect(result).toBe("Here is the redesigned quota panel.\n\nRedesigned quota panel");
    expect(result).not.toContain("97d");
    expect(result).not.toContain("![");
  });

  it.each([
    {
      name: "POSIX path",
      text: "Shot:\n\n![Panel](/home/example/.t3/brain/97d",
      expected: "Shot:\n\nPanel",
    },
    {
      name: "angle-bracket destination",
      text: "Shot:\n\n![Panel](<C:/Users/example/my shot.png",
      expected: "Shot:\n\nPanel",
    },
    {
      name: "UNC path",
      text: String.raw`Shot:

![Panel](\\host\share\brain\97d`,
      expected: "Shot:\n\nPanel",
    },
    {
      name: "empty destination",
      text: "Shot:\n\n![Panel](",
      expected: "Shot:\n\nPanel",
    },
    {
      name: "empty alt",
      text: "Shot:\n\n![](/home/example/brain/97d",
      expected: "Shot:\n\n",
    },
    {
      name: "link-wrapped image",
      text: "Shot:\n\n[![Panel](/home/example/brain/97d",
      expected: "Shot:\n\nPanel",
    },
    {
      name: "balanced parens in the path",
      text: "Shot:\n\n![Panel](/home/example/a(1)/97d",
      expected: "Shot:\n\nPanel",
    },
    {
      name: "trailing whitespace",
      text: "Shot:\n\n![Panel](/home/example/brain/97d\n",
      expected: "Shot:\n\nPanel\n",
    },
    {
      name: "angle destination with an unclosed title",
      text: 'Shot:\n\n![Panel](</work/my shot.png> "titl',
      expected: "Shot:\n\nPanel",
    },
    {
      name: "complete embed before a cut-off one",
      text: "![Done](/work/a.png) ![Panel](/home/example/brain/97d",
      expected: "![Done](/work/a.png) Panel",
    },
    {
      name: "nested image markup in the alt",
      text: "Shot:\n\n![![inner](/inner.png)](/home/example/brain/97d",
      expected: "Shot:\n\ninner",
    },
    {
      name: "formatted alt shown as plain text",
      text: "Shot:\n\n![**Panel**](/home/example/brain/97d",
      expected: "Shot:\n\nPanel",
    },
    {
      name: "CRLF line endings",
      text: "Shot:\r\n\r\n![Panel](/home/example/brain/97d",
      expected: "Shot:\r\n\r\nPanel",
    },
    {
      name: "alt brackets escaped",
      text: String.raw`Shot:

![a [b] c](/home/example/brain/97d`,
      expected: String.raw`Shot:

a \[b\] c`,
    },
  ])("hides a cut-off $name embed", ({ text, expected }) => {
    expect(hideIncompleteTrailingLocalImageEmbed(text)).toBe(expected);
  });

  it.each([
    {
      name: "complete Windows embed",
      text: "Shot:\n\n![Panel](C:/Users/example/a.png)",
    },
    { name: "complete angle embed", text: "![Panel](</work/my shot.png>)" },
    {
      name: "complete embed before prose",
      text: "![Panel](/work/a.png) and this note.",
    },
    {
      name: "fenced code example",
      text: "Example:\n\n```md\n![Panel](C:/Users/example/brain/97d\n```",
    },
    {
      name: "inline code example",
      text: "Write `![Panel](/home/example/brain/97d` like this.",
    },
    {
      name: "escaped bang",
      text: String.raw`Literal \![Panel](/home/example/brain/97d in prose.`,
    },
    {
      name: "cut-off web destination",
      text: "Shot:\n\n![Panel](https://example.com/images/97d",
    },
    {
      name: "alt without a destination yet",
      text: "Shot:\n\n![Redesigned quota panel",
    },
    {
      name: "reference-style image",
      text: "Shot:\n\n![Panel][quota]\n\n[quota]: /work/a.png",
    },
    {
      name: "cut-off embed followed by prose on the next line",
      text: "![x](/abc(\nHere is more text",
    },
    {
      name: "unclosed title followed by prose on the next line",
      text: '![x](/abc "unclosed\nLater words',
    },
    {
      name: "prose after an incomplete destination on the same line",
      text: "![x](/abc and more prose",
    },
    {
      name: "cut-off embed inside an unclosed fence",
      text: "```md\n![Panel](/home/example/brain/97d",
    },
    {
      name: "cut-off embed inside a code span opened on an earlier line",
      text: "`code\n![Panel](/home/example/brain/97d`",
    },
  ])("leaves a $name unchanged", ({ text }) => {
    expect(hideIncompleteTrailingLocalImageEmbed(text)).toBe(text);
  });

  it("does not throw on a long run of quoted titles", () => {
    const text = `![x](/abc ${'"x" '.repeat(12000)}`;
    expect(hideIncompleteTrailingLocalImageEmbed(text)).toBe(text);
  });
});
