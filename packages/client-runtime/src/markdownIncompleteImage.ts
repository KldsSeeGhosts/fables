import type { Image, Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

import { isWindowsAbsolutePath } from "@t3tools/shared/path";

const parser = unified().use(remarkParse).use(remarkGfm).freeze();

const isWhitespace = (char: string) =>
  char === " " || char === "\t" || char === "\r" || char === "\n";

function isEscaped(source: string, index: number): boolean {
  let backslashes = 0;
  while (source[index - 1 - backslashes] === "\\") backslashes += 1;
  return backslashes % 2 === 1;
}

function isLocalImageDestination(destination: string): boolean {
  if (destination === "") return true;
  const value = destination.trim();
  if (/^file:/i.test(value)) return true;
  if (isWindowsAbsolutePath(value) || /^[A-Za-z]:/.test(value)) return true;
  if (value.startsWith("/") || value.startsWith("\\")) return true;
  if (/^~[/\\]/.test(value)) return true;
  if (value.startsWith("./") || value.startsWith("../")) return true;
  if (value.startsWith(".\\") || value.startsWith("..\\")) return true;
  // A scheme is a web destination; a relative path keeps a separator.
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return false;
  return value.includes("/") || value.includes("\\");
}

// Parses only the probe text, iteratively, so a long final line cannot overflow the stack.
function collectImages(root: Root): Image[] {
  const images: Image[] = [];
  const stack: Array<Root | RootContent> = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "image") images.push(node);
    if ("children" in node) {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push(node.children[index]!);
      }
    }
  }
  return images;
}

const PHRASING_CONTAINERS = new Set(["paragraph", "heading", "tableCell"]);

// The phrasing block ending last, so a cut-off embed only hides inside trailing prose.
function lastPhrasingContainer(root: Root): Root | RootContent | null {
  let best: Root | RootContent | null = null;
  let bestEnd = -1;
  const stack: Array<Root | RootContent> = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const end = node.position?.end.offset;
    if (PHRASING_CONTAINERS.has(node.type) && end !== undefined && end > bestEnd) {
      best = node;
      bestEnd = end;
    }
    if ("children" in node) {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push(node.children[index]!);
      }
    }
  }
  return best;
}

function insideInlineCode(container: Root | RootContent, offset: number): boolean {
  const stack: Array<Root | RootContent> = [container];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const { start, end } = node.position ?? {};
    if (
      node.type === "inlineCode" &&
      start?.offset !== undefined &&
      end?.offset !== undefined &&
      offset >= start.offset &&
      offset < end.offset
    )
      return true;
    if ("children" in node) {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push(node.children[index]!);
      }
    }
  }
  return false;
}

// Closing suffixes that can complete an embed cut off at the end of the final line.
const CLOSERS = [")", ">)", '")', "')", "))"] as const;

// The parser's alt is already plain text; escape the characters that would reopen markup
// (or a table cell, or a block at line start) when it is spliced back as prose.
function plainAlt(alt: string): string {
  const trimmed = alt.trim();
  if (trimmed === "") return "";
  let result = trimmed.replace(/[\\`*[\]<|]/g, "\\$&");
  if (/^[#>\-+]/.test(result)) result = `\\${result}`;
  result = result.replace(/^(\d+)([.)])(\s)/, "$1\\$2$3");
  return result;
}

/**
 * Replaces a trailing `![alt](local/path` with no closing paren by its alt text, so a reply cut
 * off mid-embed shows the alt instead of the partial path. Only the final line is probed.
 * Complete embeds, code, and non-local destinations keep the text unchanged.
 */
export function hideIncompleteTrailingLocalImageEmbed(markdown: string): string {
  if (!markdown.includes("![")) return markdown;
  const bom = markdown.startsWith("\uFEFF") ? "\uFEFF" : "";
  const source = bom ? markdown.slice(1) : markdown;

  let contentEnd = source.length;
  while (contentEnd > 0 && isWhitespace(source[contentEnd - 1]!)) contentEnd -= 1;
  const content = source.slice(0, contentEnd);
  if (content === "") return markdown;

  const lineStart = Math.max(content.lastIndexOf("\n"), content.lastIndexOf("\r")) + 1;
  const line = content.slice(lineStart);
  if (!line.includes("![") || !line.includes("](")) return markdown;

  let image: Image | null = null;
  for (const closer of CLOSERS) {
    const probe = line + closer;
    const images = collectImages(parser.parse(probe));
    image = images.find((candidate) => candidate.position?.end.offset === probe.length) ?? null;
    if (image !== null) break;
    // An image already ending at the line end is complete; the appended closer is just text.
    if (images.some((candidate) => candidate.position?.end.offset === line.length)) {
      return markdown;
    }
  }
  if (image === null) return markdown;
  if (!isLocalImageDestination(image.url)) return markdown;

  const imageStartInLine = image.position?.start.offset;
  if (imageStartInLine === undefined) return markdown;
  const imageStart = lineStart + imageStartInLine;

  // The probe saw the final line alone, so confirm in context that it is trailing prose,
  // not code the surrounding lines opened (an unclosed fence or code span).
  const container = lastPhrasingContainer(parser.parse(source));
  const containerStart = container?.position?.start.offset;
  const containerEnd = container?.position?.end.offset;
  if (
    container === null ||
    containerStart === undefined ||
    containerEnd === undefined ||
    imageStart < containerStart ||
    imageStart >= containerEnd ||
    source.slice(containerEnd).trim() !== "" ||
    insideInlineCode(container, imageStart)
  )
    return markdown;

  // A `[` right before it opened a link around the image, whose label is now plain text.
  const start =
    imageStartInLine > 0 &&
    line[imageStartInLine - 1] === "[" &&
    !isEscaped(line, imageStartInLine - 1)
      ? imageStart - 1
      : imageStart;
  return `${bom}${source.slice(0, start)}${plainAlt(image.alt ?? "")}${source.slice(contentEnd)}`;
}
