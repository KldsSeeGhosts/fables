import { describe, expect, it } from "vite-plus/test";
import { extractDuetConversationFiles } from "./duetConversationFiles";

describe("extractDuetConversationFiles", () => {
  it("extracts workspace files without removing inline links, external links, or fenced examples", () => {
    const source = [
      "See [the notes](./NOTES.md) for context.",
      "[Download](./report.pdf)",
      "AGENTS.md",
      "[Remote](https://example.com/report.pdf)",
      "```md\n[Example](./example.md)\n```",
    ].join("\n\n");
    const { text, files } = extractDuetConversationFiles(source);

    expect(files).toEqual([
      { href: "./report.pdf", name: "report.pdf", extension: "pdf", document: null },
      { href: "AGENTS.md", name: "AGENTS.md", extension: "md", document: "AGENTS.md" },
    ]);
    expect(text).toBe(
      [
        "See [the notes](./NOTES.md) for context.",
        "[Remote](https://example.com/report.pdf)",
        "```md\n[Example](./example.md)\n```",
      ].join("\n\n"),
    );
  });
});
