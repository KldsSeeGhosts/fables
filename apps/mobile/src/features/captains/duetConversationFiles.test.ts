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

  it("keeps file paths inside backtick and tilde fences, including across blank lines", () => {
    const source = [
      "```md",
      "[Example](./example.md)",
      "",
      "AGENTS.md",
      "```",
      "[Download](./report.pdf)",
      "~~~~txt",
      "notes.txt",
      "~~~~",
    ].join("\n");
    const { text, files } = extractDuetConversationFiles(source);

    expect(files).toEqual([
      { href: "./report.pdf", name: "report.pdf", extension: "pdf", document: null },
    ]);
    expect(text).toBe(
      [
        "```md",
        "[Example](./example.md)",
        "",
        "AGENTS.md",
        "```",
        "",
        "~~~~txt",
        "notes.txt",
        "~~~~",
      ].join("\n"),
    );
  });

  it("does not extract inline links or bare paths in prose", () => {
    const source = [
      "Read [the notes](./NOTES.md) before continuing.",
      "The AGENTS.md file explains the repository.",
    ].join("\n\n");

    expect(extractDuetConversationFiles(source)).toEqual({ text: source, files: [] });
  });

  it("extracts after a leading BOM and preserves it in the remaining text", () => {
    const source = "\uFEFFIntro\n\nAGENTS.md";
    const { text, files } = extractDuetConversationFiles(source);

    expect(files).toEqual([
      { href: "AGENTS.md", name: "AGENTS.md", extension: "md", document: "AGENTS.md" },
    ]);
    expect(text).toBe("\uFEFFIntro");
  });

  it("removes repeated standalone references but reports each href once", () => {
    const source = ["[Notes](./NOTES.md)", "[The same notes](./NOTES.md)", "NOTES.md", "Done"].join(
      "\n\n",
    );
    const { text, files } = extractDuetConversationFiles(source);

    expect(files).toEqual([
      { href: "./NOTES.md", name: "NOTES.md", extension: "md", document: "NOTES.md" },
      { href: "NOTES.md", name: "NOTES.md", extension: "md", document: "NOTES.md" },
    ]);
    expect(text).toBe("Done");
  });

  it("extracts angle-bracket destinations, including destinations with spaces", () => {
    const source = "[Notes](<./notes final.md>)\n\n[Report](<report.pdf>)";
    const { text, files } = extractDuetConversationFiles(source);

    expect(files).toEqual([
      { href: "./notes final.md", name: "notes final.md", extension: "md", document: null },
      { href: "report.pdf", name: "report.pdf", extension: "pdf", document: null },
    ]);
    expect(text).toBe("");
  });

  it("trims trailing blank lines left by removed paragraphs", () => {
    const source = "Summary\n\n[Download](./report.pdf)\n\n\n";
    const { text, files } = extractDuetConversationFiles(source);

    expect(files).toEqual([
      { href: "./report.pdf", name: "report.pdf", extension: "pdf", document: null },
    ]);
    expect(text).toBe("Summary");
  });

  it("extracts a standalone link directly after a heading", () => {
    const { text, files } = extractDuetConversationFiles("## Files\n[Notes](./NOTES.md)");

    expect(files).toEqual([
      { href: "./NOTES.md", name: "NOTES.md", extension: "md", document: "NOTES.md" },
    ]);
    expect(text).toBe("## Files");
  });

  it("does not extract file paragraphs nested in list items", () => {
    const source = "- item\n\n  AGENTS.md\n\n[Download](./report.pdf)";
    const { text, files } = extractDuetConversationFiles(source);

    expect(files).toEqual([
      { href: "./report.pdf", name: "report.pdf", extension: "pdf", document: null },
    ]);
    expect(text).toBe("- item\n\n  AGENTS.md");
  });

  it("returns the cached result object for repeated markdown", () => {
    const markdown = "[Download](./report.pdf)";
    const first = extractDuetConversationFiles(markdown);

    expect(extractDuetConversationFiles(markdown)).toBe(first);
  });
});
