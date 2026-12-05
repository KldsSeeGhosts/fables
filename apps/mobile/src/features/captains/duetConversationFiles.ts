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

interface FileCandidate {
  readonly start: number;
  readonly end: number;
  readonly href: string;
}

const SIMPLE_PATH = /^[a-z0-9./-]+(?::\d+(?::\d+)?)?$/i;
const SIMPLE_LINK = /^\[([a-z0-9 .,'!?/-]*)\]\(([a-z0-9./-]+(?::\d+(?::\d+)?)?)\)$/i;
const SIMPLE_PROSE = /^[a-z0-9][a-z0-9 .,!?';/-]*$/i;

// Lists, HTML, escapes and other block or inline syntax can change the meaning of
// surrounding lines. Only skip the full parser when every block is unambiguous.
function scanSimpleFileCandidates(source: string): FileCandidate[] | null {
  if (/[<\\]|www\./i.test(source)) return null;
  const candidates: FileCandidate[] = [];
  let paragraphOpen = false;
  let candidate: FileCandidate | null = null;
  let fence: string | undefined;
  const finishParagraph = () => {
    if (candidate !== null) candidates.push(candidate);
    paragraphOpen = false;
    candidate = null;
  };

  for (const line of source.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    const raw = line[1]!;
    if (fence !== undefined) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(raw)?.[1];
      if (close !== undefined && close[0] === fence[0] && close.length >= fence.length)
        fence = undefined;
      continue;
    }
    if (/^[ \t]*$/.test(raw)) {
      finishParagraph();
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (open && (open[1]![0] === "~" || !open[2]!.includes("`"))) {
      finishParagraph();
      fence = open[1];
      continue;
    }
    if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(raw)) {
      finishParagraph();
      continue;
    }

    const indent = /^ {0,3}/.exec(raw)![0].length;
    const content = raw.slice(indent);
    if (content.startsWith("-") || /^\d{1,9}\.(?: |$)/.test(content)) return null;
    const href = SIMPLE_LINK.exec(content)?.[2] ?? (SIMPLE_PATH.test(content) ? content : null);
    if (href === null && !SIMPLE_PROSE.test(content)) return null;
    candidate =
      !paragraphOpen && href !== null
        ? { href, start: line.index + indent, end: line.index + raw.length }
        : null;
    paragraphOpen = true;
  }
  finishParagraph();
  return candidates;
}

function* parsedFileCandidates(source: string): Iterable<FileCandidate> {
  for (const paragraph of parseMarkdownDocument(source).children) {
    if (paragraph.type !== "paragraph" || paragraph.children.length !== 1) continue;
    const child = paragraph.children[0];
    const href =
      child?.type === "link"
        ? child.url
        : child?.type === "text" && /^\S+$/.test(child.value)
          ? child.value
          : null;
    const start = paragraph.position?.start.offset;
    const end = paragraph.position?.end.offset;
    if (href !== null && start !== undefined && end !== undefined) yield { href, start, end };
  }
}

interface ExtractionResult {
  readonly text: string;
  readonly files: ReadonlyArray<DuetConversationFile>;
}

const EXTRACTION_CACHE_LIMIT = 256;
const extractionCache = new Map<string, ExtractionResult>();

function extractDuetConversationFilesUncached(markdown: string): ExtractionResult {
  if (!/\.(?:md|html?|pdf|png|jpe?g|webp|gif|txt|csv|zip)(?:\b|$)/i.test(markdown)) {
    return { text: markdown, files: [] };
  }
  const [bom, source] = splitLeadingBom(markdown);
  const files: DuetConversationFile[] = [];
  const kept: string[] = [];
  const seen = new Set<string>();
  let offset = 0;
  const candidates = scanSimpleFileCandidates(source) ?? parsedFileCandidates(source);
  for (const { start, end, href } of candidates) {
    const link = resolveMarkdownLinkPresentation(href);
    if (link.kind !== "file") continue;
    const name = link.path.replaceAll("\\", "/").split("/").at(-1) ?? link.label;
    const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
    if (!/^(?:md|html?|pdf|png|jpe?g|webp|gif|txt|csv|zip)$/.test(extension)) continue;
    if (!seen.has(href)) {
      files.push(Object.freeze({ href, name, extension, document: captainDocument(name) }));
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

/** Only standalone file paragraphs become cards. Inline links and fenced examples stay in prose. */
export function extractDuetConversationFiles(markdown: string): ExtractionResult {
  const cached = extractionCache.get(markdown);
  if (cached !== undefined) {
    extractionCache.delete(markdown);
    extractionCache.set(markdown, cached);
    return cached;
  }
  const extraction = extractDuetConversationFilesUncached(markdown);
  const result = Object.freeze({ text: extraction.text, files: Object.freeze(extraction.files) });
  if (extractionCache.size >= EXTRACTION_CACHE_LIMIT) {
    const oldest = extractionCache.keys().next().value;
    if (oldest !== undefined) extractionCache.delete(oldest);
  }
  extractionCache.set(markdown, result);
  return result;
}
