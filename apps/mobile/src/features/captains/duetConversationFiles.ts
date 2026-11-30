import type { CaptainDocumentName } from "@t3tools/contracts";
import { parseMarkdownDocument, splitLeadingBom } from "../../lib/markdownDocument";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";

export interface DuetConversationFile {
  readonly href: string;
  readonly name: string;
  readonly extension: string;
  readonly document: CaptainDocumentName | null;
}

function captainDocument(name: string): CaptainDocumentName | null {
  switch (name) {
    case "AGENTS.md":
    case "CREW.md":
    case "NOTES.md":
    case "DIGEST.md":
      return name;
    default:
      return null;
  }
}

/** Only standalone file paragraphs become cards. Inline links and fenced examples stay in prose. */
export function extractDuetConversationFiles(markdown: string): {
  readonly text: string;
  readonly files: ReadonlyArray<DuetConversationFile>;
} {
  if (!/\.(?:md|html?|pdf|png|jpe?g|webp|gif|txt|csv|zip)(?:\b|$)/i.test(markdown)) {
    return { text: markdown, files: [] };
  }
  const [bom, source] = splitLeadingBom(markdown);
  const files: DuetConversationFile[] = [];
  const kept: string[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (const paragraph of parseMarkdownDocument(source).children) {
    if (paragraph.type !== "paragraph" || paragraph.children.length !== 1) continue;
    const child = paragraph.children[0];
    if (!child) continue;
    const href =
      child.type === "link"
        ? child.url
        : child.type === "text" && /^\S+$/.test(child.value)
          ? child.value
          : null;
    if (href === null) continue;
    const link = resolveMarkdownLinkPresentation(href);
    if (link.kind !== "file") continue;
    const name = link.path.replaceAll("\\", "/").split("/").at(-1) ?? link.label;
    const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
    if (!/^(?:md|html?|pdf|png|jpe?g|webp|gif|txt|csv|zip)$/.test(extension)) continue;
    const start = paragraph.position?.start.offset;
    const end = paragraph.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    if (!seen.has(href)) {
      files.push({ href, name, extension, document: captainDocument(name) });
      seen.add(href);
    }
    kept.push(source.slice(offset, start));
    offset = end;
  }
  if (files.length === 0) return { text: markdown, files };
  kept.push(source.slice(offset));
  return {
    text:
      bom +
      kept
        .join("")
        .replace(/\n{3,}/g, "\n\n")
        .trim(),
    files,
  };
}
