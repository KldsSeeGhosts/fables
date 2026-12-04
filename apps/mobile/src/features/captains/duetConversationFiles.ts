import type { CaptainDocumentName } from "@t3tools/contracts";
import { decodeHtmlEntities, splitLeadingBom } from "../../lib/markdownDocument";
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

interface MarkdownLine {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface MarkdownParagraph {
  readonly start: number;
  readonly end: number;
  readonly invalid: boolean;
}

interface MarkdownFence {
  readonly marker: string;
  readonly length: number;
}

function markdownLines(source: string): MarkdownLine[] {
  const lines: MarkdownLine[] = [];
  let start = 0;
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char !== "\n" && char !== "\r") {
      index += 1;
      continue;
    }
    lines.push({ start, end: index, text: source.slice(start, index) });
    index += char === "\r" && source[index + 1] === "\n" ? 2 : 1;
    start = index;
  }
  if (start < source.length) {
    lines.push({ start, end: source.length, text: source.slice(start) });
  }
  return lines;
}

function leadingSpaces(line: string): number {
  let count = 0;
  while (line[count] === " ") count += 1;
  return count;
}

function openingFence(line: string): MarkdownFence | null {
  const match = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
  const markerRun = match?.[1];
  if (!match || !markerRun) return null;
  if (markerRun[0] === "`" && match[2]!.includes("`")) return null;
  return { marker: markerRun[0]!, length: markerRun.length };
}

function closingFence(line: string, fence: MarkdownFence): boolean {
  const spaces = leadingSpaces(line);
  if (spaces > 3) return false;
  let index = spaces;
  while (line[index] === fence.marker) index += 1;
  return index - spaces >= fence.length && line.slice(index).trim() === "";
}

function isAtxHeading(line: string): boolean {
  return /^ {0,3}#{1,6}(?:[\t ]|$)/.test(line);
}

/** Root-ish paragraphs split by blank lines, ATX headings, and fenced code blocks. */
function scanMarkdownParagraphs(source: string): MarkdownParagraph[] {
  const paragraphs: MarkdownParagraph[] = [];
  let paragraphStart = -1;
  let paragraphEnd = -1;
  let invalid = false;
  let fence: MarkdownFence | null = null;
  let listIndent: number | null = null;
  let listCanEnd = false;
  const finish = () => {
    if (paragraphStart === -1) return;
    paragraphs.push({ start: paragraphStart, end: paragraphEnd, invalid });
    paragraphStart = -1;
    paragraphEnd = -1;
    invalid = false;
  };

  for (const line of markdownLines(source)) {
    if (fence !== null) {
      if (closingFence(line.text, fence)) fence = null;
      continue;
    }
    const opened = openingFence(line.text);
    if (opened !== null) {
      finish();
      fence = opened;
      continue;
    }
    if (isAtxHeading(line.text)) {
      finish();
      continue;
    }
    if (line.text.trim() === "") {
      finish();
      if (listIndent !== null) listCanEnd = true;
      continue;
    }
    const spaces = leadingSpaces(line.text);
    const listMarker = /^ {0,3}(?:[-+*]|\d+[.)])[\t ]/.exec(line.text);
    if (listMarker !== null) {
      finish();
      listIndent = spaces + listMarker[0].length;
      listCanEnd = false;
      continue;
    }
    if (listIndent !== null) {
      if (listCanEnd && spaces < listIndent) {
        listIndent = null;
        listCanEnd = false;
      } else {
        finish();
        continue;
      }
    }
    if (paragraphStart === -1) {
      paragraphStart = line.start + Math.min(spaces, 3);
      invalid = spaces > 3 || line.text[spaces] === "\t";
    }
    paragraphEnd = line.end;
  }
  finish();
  return paragraphs;
}

const MARKDOWN_ESCAPABLE = new Set("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~");

function decodeMarkdownString(value: string): string {
  return decodeHtmlEntities(
    value.replace(/\\([\s\S])/g, (escape, char: string) =>
      MARKDOWN_ESCAPABLE.has(char) ? char : escape,
    ),
  );
}

function skipLinkWhitespace(text: string, start: number): number | null {
  let index = start;
  let lineEndings = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === " " || char === "\t") {
      index += 1;
      continue;
    }
    if (char === "\n" || char === "\r") {
      index += char === "\r" && text[index + 1] === "\n" ? 2 : 1;
      lineEndings += 1;
      if (lineEndings > 1) return null;
      continue;
    }
    break;
  }
  return index;
}

function scanLinkLabelEnd(text: string): number | null {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "[") depth += 1;
    if (char !== "]") continue;
    depth -= 1;
    if (depth === 0) return index;
    if (depth < 0) return null;
  }
  return null;
}

function scanQuoted(text: string, start: number, closer: string): number | null {
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "\n" || char === "\r") return null;
    if (char === closer) return index + 1;
  }
  return null;
}

/** Parses one inline link when it is the paragraph's only content, and returns its destination. */
function standaloneMarkdownLinkHref(text: string): string | null {
  if (!text.startsWith("[")) return null;
  const labelEnd = scanLinkLabelEnd(text);
  if (labelEnd === null || text[labelEnd + 1] !== "(") return null;
  let index = skipLinkWhitespace(text, labelEnd + 2);
  if (index === null) return null;

  let destination: string;
  if (text[index] === "<") {
    let end = index + 1;
    let closed = false;
    while (end < text.length) {
      const char = text[end];
      if (char === "\\") {
        end += 2;
        continue;
      }
      if (char === "\n" || char === "\r" || char === "<") return null;
      if (char === ">") {
        closed = true;
        break;
      }
      end += 1;
    }
    if (!closed) return null;
    destination = text.slice(index + 1, end);
    index = end + 1;
  } else {
    const start = index;
    let parens = 0;
    while (index < text.length) {
      const char = text[index];
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === " " || char === "\t" || char === "\n" || char === "\r") break;
      if (char === "(") parens += 1;
      if (char === ")") {
        if (parens === 0) break;
        parens -= 1;
      }
      index += 1;
    }
    destination = text.slice(start, index);
  }

  index = skipLinkWhitespace(text, index);
  if (index === null) return null;
  if (text[index] !== ")") {
    const opener = text[index];
    const closer = opener === "(" ? ")" : opener === "'" ? "'" : opener === '"' ? '"' : null;
    if (closer === null) return null;
    const titleEnd = scanQuoted(text, index, closer);
    if (titleEnd === null) return null;
    index = skipLinkWhitespace(text, titleEnd);
    if (index === null || text[index] !== ")") return null;
  }
  index += 1;
  return /^[ \t\r\n]*$/.test(text.slice(index)) ? decodeMarkdownString(destination) : null;
}

function standaloneBareFileHref(text: string): string | null {
  const token = decodeMarkdownString(text.trimEnd());
  return /^\S+$/.test(token) ? token : null;
}

function standaloneFileHref(text: string): string | null {
  return standaloneMarkdownLinkHref(text) ?? standaloneBareFileHref(text);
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
  for (const paragraph of scanMarkdownParagraphs(source)) {
    if (paragraph.invalid) continue;
    const href = standaloneFileHref(source.slice(paragraph.start, paragraph.end));
    if (href === null) continue;
    const link = resolveMarkdownLinkPresentation(href);
    if (link.kind !== "file") continue;
    const name = link.path.replaceAll("\\", "/").split("/").at(-1) ?? link.label;
    const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
    if (!/^(?:md|html?|pdf|png|jpe?g|webp|gif|txt|csv|zip)$/.test(extension)) continue;
    if (!seen.has(href)) {
      files.push({ href, name, extension, document: captainDocument(name) });
      seen.add(href);
    }
    kept.push(source.slice(offset, paragraph.start));
    offset = paragraph.end;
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
  const result = extractDuetConversationFilesUncached(markdown);
  if (extractionCache.size >= EXTRACTION_CACHE_LIMIT) {
    const oldest = extractionCache.keys().next().value;
    if (oldest !== undefined) extractionCache.delete(oldest);
  }
  extractionCache.set(markdown, result);
  return result;
}
