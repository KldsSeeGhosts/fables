import type { Root, RootContent } from "mdast";
import { unified, type Processor } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { remarkKeepWindowsProsePaths } from "@t3tools/shared/markdownWindowsPaths";
import {
  isBareLink,
  remarkEndAutolinksAtScriptPunctuation,
} from "@t3tools/shared/markdownScriptPunctuationAutolinks";
import {
  absoluteFilePathMatches,
  inlineCodeFilePathCandidate,
  parseMarkdownFileLink,
} from "@t3tools/shared/markdownLinks";
import { isWindowsAbsolutePath } from "@t3tools/shared/path";
import { mathKind, mayContainMath, parseMarkdownWithMath } from "@t3tools/shared/markdownMath";
import { hasRightToLeftLetter, textDirection } from "@t3tools/shared/textDirection";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkKeepWindowsProsePaths);
export type MarkdownNode = Root | RootContent;

// A message usually reaches native unchanged by the HTML pass, so the file link pass after it
// would parse the same text again (~20 ms for a long reply on Android). These passes only read
// the tree; parseMarkdownDocument hands its tree out, so it parses its own.
let lastParse: { readonly markdown: string; readonly root: Root } | null = null;
function parse(markdown: string): Root {
  if (lastParse?.markdown !== markdown) lastParse = { markdown, root: parser.parse(markdown) };
  return lastParse.root;
}

interface MarkdownEdit {
  readonly start: number;
  readonly end: number;
  readonly content: string;
}

/** remark-parse omits one initial BOM from its source offsets, so they index the text after it. */
export function splitLeadingBom(markdown: string): readonly [bom: string, source: string] {
  return markdown.startsWith("\uFEFF") ? ["\uFEFF", markdown.slice(1)] : ["", markdown];
}

function applyMarkdownEdits(markdown: string, edits: MarkdownEdit[]): string {
  if (edits.length === 0) return markdown;
  const [bom, source] = splitLeadingBom(markdown);
  const parts: string[] = [bom];
  let offset = 0;
  // AST traversal emits disjoint edits in source order.
  for (const edit of edits) {
    parts.push(source.slice(offset, edit.start), edit.content);
    offset = edit.end;
  }
  parts.push(source.slice(offset));
  return parts.join("");
}

function decodeCodePoint(codePoint: number, entity: string): string {
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
    return entity;
  }
  return String.fromCodePoint(codePoint);
}

export function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|amp|apos|gt|lt|nbsp|quot);/gi,
    (entity, decimal: string | undefined, hexadecimal: string | undefined) => {
      if (decimal) {
        return decodeCodePoint(Number.parseInt(decimal, 10), entity);
      }
      if (hexadecimal) {
        return decodeCodePoint(Number.parseInt(hexadecimal, 16), entity);
      }
      switch (entity.toLowerCase()) {
        case "&amp;":
          return "&";
        case "&apos;":
          return "'";
        case "&gt;":
          return ">";
        case "&lt;":
          return "<";
        case "&nbsp;":
          return "\u00a0";
        case "&quot;":
          return '"';
        default:
          return entity;
      }
    },
  );
}

const HTML_TAG = /<!--[\s\S]*?-->|<\/?[a-z](?:[^>"']|"[^"]*"|'[^']*')*>/gi;

function attribute(tag: string, name: string): string | null {
  const attributes = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  for (const match of tag.matchAll(attributes)) {
    if (match[1]?.toLowerCase() === name) {
      return decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? "");
    }
  }
  return null;
}

function markdownDestination(url: string): string {
  const normalized = url.replace(/[\r\n]/g, "");
  const escaped = normalized.replace(/&/g, isWindowsAbsolutePath(normalized) ? "&amp;" : "\\&");
  return `<${escaped.replace(/</g, "%3C").replace(/>/g, "%3E").replace(/\|/g, "%7C")}>`;
}

const ANCHOR_TAG = /^<\/?a[\s/>]/i;

/** Replacements for the anchor tags still ahead, and how many emitted links are open. */
type AnchorState = { readonly pending: string[]; open: number };

// Code spans keep their text; an odd trailing backslash would escape the closing "]".
function escapeLinkLabel(text: string): string {
  return text
    .replace(/(`+)[\s\S]*?\1|\\*[[\]]/g, (match) =>
      match.startsWith("`") || match.length % 2 === 0
        ? match
        : `${match.slice(0, -1)}\\${match.slice(-1)}`,
    )
    .replace(/\\+$/, (slashes) => (slashes.length % 2 ? `${slashes}\\` : slashes));
}

// An unescaped "!" before the inserted "[" would turn the link into an image.
function bangBefore(text: string, index: number): boolean {
  if (text[index - 1] !== "!") return false;
  let backslashes = 0;
  while (text[index - 2 - backslashes] === "\\") backslashes += 1;
  return backslashes % 2 === 0;
}

/**
 * Pairs `<a>` tags in order. Only a closed anchor with an http(s) or mailto href becomes a
 * Markdown link; any other anchor keeps its text unlinked.
 */
function anchorMarkdown(tags: readonly string[]): AnchorState {
  const replacements = tags.map(() => "");
  const open: Array<{ index: number; href: string | undefined }> = [];
  tags.forEach((tag, index) => {
    if (tag[1] !== "/") {
      const href = attribute(tag, "href")?.trim();
      open.push({ index, href: href && /^(?:https?|mailto):/i.test(href) ? href : undefined });
      return;
    }
    const opening = open.pop();
    if (!opening?.href) return;
    replacements[opening.index] = "[";
    replacements[index] = `](${markdownDestination(opening.href)})`;
  });
  return { pending: replacements, open: 0 };
}

const REST_OF_LINE_BLANK = /[^\S\r\n]*(?:\r|\n|$)/y;
const BACKTICK_FENCE_INFO = /[^`\r\n]*(?:\r|\n|$)/y;

function isLineStart(content: string, index: number): boolean {
  let pos = index;
  while (pos > 0 && content[pos - 1] === " " && index - pos < 3) pos -= 1;
  return pos === 0 || content[pos - 1] === "\n" || content[pos - 1] === "\r";
}

function isEscaped(content: string, index: number): boolean {
  let backslashes = 0;
  while (content[index - 1 - backslashes] === "\\") backslashes += 1;
  return backslashes % 2 === 1;
}

function isFenceOpening(content: string, opening: RegExpExecArray): boolean {
  if (opening[0].length < 3 || !isLineStart(content, opening.index)) return false;
  if (opening[0][0] === "~") return true;
  BACKTICK_FENCE_INFO.lastIndex = opening.index + opening[0].length;
  return BACKTICK_FENCE_INFO.test(content);
}

export function markdownHtmlTags(content: string): RegExpExecArray[] {
  // An HTML block such as <details> can also contain Markdown fences and code spans.
  const codeRanges: Array<{ start: number; end: number }> = [];
  const tags = [...content.matchAll(HTML_TAG)];
  const delimiters = [...content.matchAll(/`+|~{3,}/g)];
  let tagIndex = 0;
  let lastCodeEnd = 0;
  for (let index = 0; index < delimiters.length; index += 1) {
    const opening = delimiters[index]!;
    while (
      tags[tagIndex] &&
      (tags[tagIndex]!.index + tags[tagIndex]![0].length <= opening.index ||
        tags[tagIndex]!.index < lastCodeEnd)
    ) {
      tagIndex += 1;
    }
    if (tags[tagIndex] && opening.index >= tags[tagIndex]!.index) continue;
    const fenced = isFenceOpening(content, opening);
    if (opening[0][0] === "~" && !fenced) continue;
    const escaped = !fenced && isEscaped(content, opening.index);
    const opener = escaped ? opening[0].slice(1) : opening[0];
    if (!opener) continue;
    const openerStart = opening.index + (escaped ? 1 : 0);
    let closingIndex = -1;
    for (let candidate = index + 1; candidate < delimiters.length; candidate += 1) {
      const closing = delimiters[candidate]!;
      if (!fenced && isFenceOpening(content, closing)) break;
      if (!fenced && closing[0] === opener) {
        closingIndex = candidate;
        break;
      }
      if (!fenced || closing[0][0] !== opener[0] || closing[0].length < opener.length) continue;
      REST_OF_LINE_BLANK.lastIndex = closing.index + closing[0].length;
      if (isLineStart(content, closing.index) && REST_OF_LINE_BLANK.test(content)) {
        closingIndex = candidate;
        break;
      }
    }
    if (closingIndex === -1) {
      if (!fenced) continue;
      // An unclosed fence runs to the end of the content, so no later opener matters.
      codeRanges.push({ start: opening.index, end: content.length });
      break;
    }
    const closing = delimiters[closingIndex]!;
    lastCodeEnd = closing.index + closing[0].length;
    codeRanges.push({ start: openerStart, end: lastCodeEnd });
    index = closingIndex;
  }
  return tags.filter(
    (tag) => !codeRanges.some((range) => tag.index >= range.start && tag.index < range.end),
  );
}

/**
 * Called only for parsed HTML nodes, so Markdown code examples keep their literal tags.
 * `anchors` is shared across sibling inline HTML nodes because each of those carries a single tag.
 */
export function markdownHtmlContent(
  content: string,
  options: { readonly anchors?: AnchorState; readonly inTableCell?: boolean } = {},
): string {
  const tags = markdownHtmlTags(content);
  const anchors =
    options.anchors ??
    anchorMarkdown(tags.map((tag) => tag[0]).filter((tag) => ANCHOR_TAG.test(tag)));
  let result = "";
  let end = 0;
  for (const match of tags) {
    const text = content.slice(end, match.index);
    result += anchors.open > 0 ? escapeLinkLabel(text) : text;
    const replacement = htmlTagMarkdown(match[0], anchors, options);
    if (replacement === "[" && bangBefore(result, result.length))
      result = `${result.slice(0, -1)}\\!`;
    result +=
      anchors.open > 0 && /[\s[]/.test(result.at(-1) ?? "")
        ? replacement.replace(/^ /, "")
        : replacement;
    end = match.index + match[0].length;
  }
  const text = content.slice(end);
  return result + (anchors.open > 0 ? escapeLinkLabel(text) : text);
}

function htmlTagMarkdown(
  tag: string,
  anchors: AnchorState,
  options: { readonly inTableCell?: boolean },
): string {
  if (tag.startsWith("<!--")) return "";
  if (ANCHOR_TAG.test(tag)) {
    const replacement = anchors.pending.shift() ?? "";
    if (replacement === "[") anchors.open += 1;
    else if (replacement) anchors.open -= 1;
    return replacement;
  }
  if (/^<img\b/i.test(tag)) {
    const src = attribute(tag, "src");
    if (!src) return "";
    const alt = (attribute(tag, "alt") ?? "").replace(/[\\[\]&]/g, "\\$&");
    return `![${alt}](${markdownDestination(src)})`;
  }
  // A raw newline would end the table row; both parsers decode this reference to one inside the cell.
  const cellBreak = "&#10;";
  // A blank line inside an open link label would end the paragraph before its "]".
  const blockBreak = anchors.open > 0 ? " " : options.inTableCell ? cellBreak : "\n\n";
  if (/^<summary\b/i.test(tag)) return `${blockBreak}**`;
  if (/^<\/summary\s*>/i.test(tag)) return `**${blockBreak}`;
  if (/^<br\b/i.test(tag)) return options.inTableCell ? cellBreak : "  \n";
  if (/^<\/?(?:p|div|details)\b/i.test(tag)) return blockBreak;
  return "";
}

export function markdownWithHtml(markdown: string): string {
  if (!/<(?:!--|\/?[a-z])/i.test(markdown)) return markdown;
  const [, source] = splitLeadingBom(markdown);
  const edits: Array<{ start: number; end: number; content: string }> = [];
  const visit = (node: MarkdownNode, inTableCell: boolean, inLink: boolean) => {
    if (!("children" in node)) return;
    inTableCell ||= node.type === "tableCell";
    const children: readonly MarkdownNode[] = node.children;
    // Inline HTML arrives one tag per node, so anchors pair across phrasing siblings.
    const anchors =
      node.type === "root" || node.type === "blockquote" || node.type === "listItem"
        ? undefined
        : anchorMarkdown(
            children.flatMap((child) =>
              child.type === "html"
                ? markdownHtmlTags(child.value)
                    .map((tag) => tag[0])
                    .filter((tag) => ANCHOR_TAG.test(tag))
                : [],
            ),
          );
    for (const child of children) {
      const start = child.position?.start.offset;
      const end = child.position?.end.offset;
      const linkLabel = inLink || (anchors?.open ?? 0) > 0;
      if (child.type === "text") {
        if (linkLabel && start !== undefined && end !== undefined) {
          const content = escapeLinkLabel(source.slice(start, end));
          if (content !== source.slice(start, end)) edits.push({ start, end, content });
        }
        continue;
      }
      if (child.type !== "html") {
        visit(child, inTableCell, linkLabel);
        continue;
      }
      const content = markdownHtmlContent(child.value, { anchors, inTableCell });
      if (start === undefined || end === undefined) continue;
      // Text before an outermost link is never edited, so this edit cannot overlap another.
      if (content.startsWith("[") && !linkLabel && bangBefore(source, start))
        edits.push({ start: start - 1, end: start, content: "\\!" });
      edits.push({ start, end, content });
    }
  };
  visit(parse(markdown), false, false);
  return applyMarkdownEdits(markdown, edits);
}

/** Reference definitions as authored, one line each, so a Windows destination keeps its backslashes. */
export function markdownReferenceDefinitions(markdown: string): string[] {
  if (!markdown.includes("]:")) return [];
  // Flattened as the renderer does it: a raw HTML block hides the definitions inside it.
  const flattened = markdownWithHtml(markdown);
  const [, source] = splitLeadingBom(flattened);
  const definitions: string[] = [];
  const visit = (node: MarkdownNode, quotes: number) => {
    if (node.type === "definition") {
      // A wrapped definition drops its indent and the enclosing quotes' markers, not a literal ">".
      const wrap = new RegExp(`(?:\\r\\n|\\r|\\n)(?:[ \\t]*>){0,${quotes}}[ \\t]*`, "g");
      definitions.push(
        source.slice(node.position?.start.offset, node.position?.end.offset).replace(wrap, " "),
      );
    }
    if (!("children" in node)) return;
    for (const child of node.children) visit(child, quotes + (node.type === "blockquote" ? 1 : 0));
  };
  visit(parse(flattened), 0);
  return definitions;
}

/**
 * A reply split into folds and cards renders each fragment as its own document, so each one
 * carries the reply's definitions. The first definition of a label wins, so the fragment's own
 * lead: the renderer then prefers them by its own label matching, with none reimplemented here.
 */
export function withReferenceDefinitions(
  fragment: string,
  replyDefinitions: ReadonlyArray<string>,
): string {
  if (replyDefinitions.length === 0 || !fragment.includes("[")) return fragment;
  const definitions = new Set([...markdownReferenceDefinitions(fragment), ...replyDefinitions]);
  return `${[...definitions].join("\n")}\n\n${fragment}`;
}

// Start only at the beginning of a backtick run to avoid retrying every suffix.
const INLINE_CODE_SPAN = /(?<!`)`+([^`]+)(?=`)/g;
const INLINE_CODE_LINE_ENDING = /\r\n|[\r\n]/g;
const INLINE_CODE_SOURCE_CONTINUATION = /(?:\r\n|[\r\n])(?:[ \t]*>[ \t]?)*/g;

// The native regex stops at whitespace; the shared classifier decides paths with spaces.
function isInlineCodeFileLink(code: string, fileLink: RegExp): boolean {
  return fileLink.test(code) || (/\s/.test(code) && inlineCodeFilePathCandidate(code) !== null);
}

export function markdownWithInlineFileLinks(markdown: string, fileLink: RegExp): string {
  return transformNativeMarkdown(markdown, fileLink, false);
}

function transformNativeMarkdown(
  markdown: string,
  fileLink: RegExp | undefined,
  tableBreaks: boolean,
): string {
  const breakTables = tableBreaks && mayHaveTableUnderText(markdown);
  let linkFiles = false;
  if (fileLink) {
    for (const [, code] of markdown.matchAll(INLINE_CODE_SPAN)) {
      if (
        isInlineCodeFileLink(code!.replace(INLINE_CODE_SOURCE_CONTINUATION, " ").trim(), fileLink)
      ) {
        linkFiles = true;
        break;
      }
    }
  }
  const linkProseFiles = fileLink !== undefined && absoluteFilePathMatches(markdown).length > 0;
  if (!linkFiles && !linkProseFiles && !breakTables) return markdown;
  const [, source] = splitLeadingBom(markdown);
  const edits: MarkdownEdit[] = [];
  const fileEdits: MarkdownEdit[] = [];
  let rewritesPipe = false;
  const visit = (node: MarkdownNode) => {
    if (linkFiles && node.type === "inlineCode") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      const code = node.value.replace(INLINE_CODE_LINE_ENDING, " ");
      const escaped = code.replace(/[\\[\]&|]/g, "\\$&");
      if (
        start !== undefined &&
        end !== undefined &&
        fileLink !== undefined &&
        isInlineCodeFileLink(code, fileLink) &&
        parseMarkdownFileLink(code) !== null &&
        !/[<>]/.test(code)
      ) {
        const edit = {
          start,
          end,
          content: `[${escaped}](<${escaped}>)`,
        };
        edits.push(edit);
        fileEdits.push(edit);
        if (code.includes("|")) rewritesPipe = true;
      }
    } else if (
      linkProseFiles &&
      node.type === "text" &&
      node.position?.start.offset !== undefined
    ) {
      const start = node.position.start.offset;
      const raw = source.slice(start, node.position.end.offset);
      for (const { index, path } of absoluteFilePathMatches(raw)) {
        // Source offsets stay valid for paths whose own text needs no Markdown decoding.
        if (raw !== node.value && /[\\&]/.test(path)) continue;
        const escaped = path.replace(/[\\[\]&]/g, "\\$&");
        const edit = {
          start: start + index,
          end: start + index + path.length,
          content: `[${escaped}](<${escaped}>)`,
        };
        edits.push(edit);
        fileEdits.push(edit);
      }
    } else if (node.type !== "link" && node.type !== "linkReference" && "children" in node)
      node.children.forEach((child, index) => {
        const previous = node.children[index - 1];
        const start = child.position?.start;
        if (
          breakTables &&
          child.type === "table" &&
          previous?.type === "paragraph" &&
          start?.offset !== undefined &&
          previous.position?.end.line === start.line - 1
        ) {
          let lineStart = start.offset;
          while (lineStart > 0 && !/[\r\n]/.test(source[lineStart - 1]!)) lineStart -= 1;
          // Replace only the container prefix, leaving cell edits disjoint from the table break.
          const [, header = "", , ending = "\n", markers = ""] =
            /^([ \t>]*)([^\r\n]*)(\r\n|\r|\n)([ \t>]*)/.exec(source.slice(lineStart)) ?? [];
          edits.push({
            start: lineStart,
            end: lineStart + header.length,
            content: `${markers.trimEnd()}${ending}${markers}`,
          });
        }
        visit(child);
      });
  };
  visit(parse(markdown));
  // Rewritten pipes can change table structure, so preserve the original pass ordering.
  if (breakTables && rewritesPipe)
    return markdownWithTableBreaks(applyMarkdownEdits(markdown, fileEdits));
  return applyMarkdownEdits(markdown, edits);
}

// A delimiter row such as `|---|:--:|`, possibly inside a blockquote or list item.
function isTableDelimiterRow(line: string): boolean {
  if (!line.includes("-")) return false;
  const row = line.replace(/^[ \t>]+/, "").trim();
  return row
    .replace(/^\||\|$/g, "")
    .split("|")
    .every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function mayHaveTableUnderText(markdown: string): boolean {
  if (!markdown.includes("|")) return false;
  const lines = markdown.split(/\r\n|\r|\n/);
  for (let index = 2; index < lines.length; index += 1) {
    if (isTableDelimiterRow(lines[index]!) && /[^\s>]/.test(lines[index - 2]!)) return true;
  }
  return false;
}

/** md4c starts tables only at paragraph starts; insert breaks to match GFM. */
export function markdownWithTableBreaks(markdown: string): string {
  return transformNativeMarkdown(markdown, undefined, true);
}

// `>` covers a destination continued on a blockquote line.
const WINDOWS_DESTINATION = /\](?:\(|:)[\s>]*<?(?:[A-Za-z]:[\\/]|\\\\)/;

interface DestinationToken {
  readonly start: { readonly offset: number };
  readonly end: { readonly offset: number };
}

/**
 * Markdown reads `C:\work\.t3` as `C:\work.t3`. Web keeps authored Windows destinations
 * literally (see `remarkKeepWindowsPaths` in shared), so escape their backslashes to give
 * both parsers here the same path.
 * Expects authored Markdown: already escaped output would be escaped twice.
 */
function markdownWithWindowsPathDestinations(markdown: string): string {
  // Skips the extra parse for the common message that has no Windows destination.
  if (!WINDOWS_DESTINATION.test(markdown)) return markdown;
  const [, source] = splitLeadingBom(markdown);
  const edits: MarkdownEdit[] = [];
  function record(
    this: { resume(): string; sliceSerialize(token: DestinationToken): string },
    token: DestinationToken,
  ) {
    this.resume();
    const authored = this.sliceSerialize(token);
    if (!isWindowsAbsolutePath(authored) || !authored.includes("\\") || /[<>]/.test(authored))
      return;
    const start = token.start.offset;
    const end = token.end.offset;
    const escaped = authored.replaceAll("\\", "\\\\");
    // A bare destination ends at an unescaped `)`, so wrap it to keep `\)` inside.
    const angled = source[start - 1] === "<";
    edits.push({ start, end, content: angled ? escaped : `<${escaped}>` });
  }
  unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(function (this: Processor) {
      (this.data().fromMarkdownExtensions ??= []).push({
        exit: { resourceDestinationString: record, definitionDestinationString: record },
      });
    })
    .parse(markdown);
  return applyMarkdownEdits(markdown, edits);
}

// Only a bare image paragraph gets a native image slot; a linked one would draw full width.
const isImage = (node: MarkdownNode) => node.type === "image" || node.type === "imageReference";
const isSpace = (node: MarkdownNode) =>
  node.type === "break" || (node.type === "text" && node.value.trim() === "");

/**
 * Native Markdown sizes an image as a block only when it starts its paragraph. These are the
 * images web puts on their own line: one alone on its source line, and the images that end a
 * paragraph after its text, like a screenshot after its caption. A row of those can't sit side
 * by side natively, so each gets its own paragraph.
 */
function markdownWithImageParagraphs(markdown: string): string {
  if (!markdown.includes("![")) return markdown;
  const [, source] = splitLeadingBom(markdown);
  const edits = new Map<number, MarkdownEdit>();
  const split = (start: number, gap: string) => {
    const ending = /\r\n?|\n/.exec(gap)?.[0] ?? "\n";
    edits.set(start, { start, end: start + gap.length, content: ending.repeat(2) });
  };
  for (const block of parse(markdown).children) {
    const blockStart = block.position?.start.offset;
    const blockEnd = block.position?.end.offset;
    if (block.type !== "paragraph" || blockStart === undefined || blockEnd === undefined) continue;
    let trailingStart: number | undefined;
    for (let index = block.children.length - 1; index >= 0; index--) {
      const child = block.children[index]!;
      if (isImage(child)) trailingStart = index;
      else if (!isSpace(child)) break;
    }
    block.children.forEach((child, index) => {
      const start = child.position?.start.offset;
      const end = child.position?.end.offset;
      if (!isImage(child) || start === undefined || end === undefined) return;
      const before = source.slice(blockStart, start);
      const after = source.slice(end, blockEnd);
      const ownsLine = /(?:^|\r|\n)[ \t]*$/.test(before) && /^[ \t]*\\?(?:\r\n?|\n|$)/.test(after);
      if (before.trim() && (ownsLine || (trailingStart !== undefined && index >= trailingStart))) {
        const gap = /[ \t]*(?:\\?(?:\r\n?|\n)[ \t]*)?$/.exec(before)![0];
        split(start - gap.length, gap);
      }
      if (ownsLine && after.trim()) split(end, /^[ \t]*\\?(?:\r\n?|\n)[ \t]*/.exec(after)![0]);
    });
  }
  return applyMarkdownEdits(
    markdown,
    [...edits.values()].sort((a, b) => a.start - b.start),
  );
}

// HTML wrappers can expose Markdown that wasn't in the first AST, so normalize them first.
function normalizedMarkdown(markdown: string): string {
  return markdownWithWindowsPathDestinations(markdownWithHtml(markdown));
}

const autolinkParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkKeepWindowsProsePaths)
  .use(remarkEndAutolinksAtScriptPunctuation);

// md4c links a bare URL only between whitespace and ASCII punctuation; ASCII neighbors it already handles.
const blocksNativeAutolink = (character: string | undefined) =>
  character !== undefined && /[^\0-\x7f\s]/u.test(character);

/**
 * Wraps bare URLs that touch CJK text or full-width punctuation as `<url>` so md4c links them,
 * ending each where web does.
 */
export function markdownWithNativeAutolinks(markdown: string): string {
  if (!/[^\0-\x7f]/u.test(markdown) || !/https?:\/\//i.test(markdown)) return markdown;
  const [, source] = splitLeadingBom(markdown);
  const edits: MarkdownEdit[] = [];
  const visit = (node: MarkdownNode) => {
    if (node.type === "link") {
      const label = node.children.length === 1 ? node.children[0] : undefined;
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (
        label?.type === "text" &&
        label.value === node.url &&
        /^https?:\/\/[^\s<>\\]+$/i.test(node.url) &&
        start !== undefined &&
        end !== undefined &&
        isBareLink(node, source) &&
        (blocksNativeAutolink(source[start - 1]) || blocksNativeAutolink(source[end]))
      ) {
        edits.push({ start, end, content: `<${node.url}>` });
      }
      return;
    }
    // md4c may read `$`, `\(` or `\[` as math when math rendering is on, and a URL inside math is not a link.
    const inlineBlock =
      node.type === "paragraph" || node.type === "heading" || node.type === "tableCell";
    if (
      inlineBlock &&
      /\$|\\[([]/.test(source.slice(node.position?.start.offset, node.position?.end.offset))
    )
      return;
    if (node.type !== "linkReference" && "children" in node) node.children.forEach(visit);
  };
  visit(autolinkParser.runSync(autolinkParser.parse(source), source));
  return applyMarkdownEdits(markdown, edits);
}

export function markdownForNativeParsing(markdown: string): string {
  return markdownWithImageParagraphs(markdownWithNativeAutolinks(normalizedMarkdown(markdown)));
}

export function parseMarkdownDocument(markdown: string): Root {
  return parser.parse(normalizedMarkdown(markdown));
}

export function markdownForNativeRendering(markdown: string, fileLink: RegExp): string {
  return transformNativeMarkdown(markdownForNativeParsing(markdown), fileLink, true);
}

/** Native media slots only cover standalone images; nested file embeds must become links. */
export function markdownWithFileEmbeds(
  markdown: string,
  label: (href: string, standalone: boolean) => string | null,
): { markdown: string; fileHrefs: ReadonlySet<string> } {
  if (!markdown.includes("![")) return { markdown, fileHrefs: EMPTY_FILE_HREFS };
  const fileHrefs = new Set<string>();
  const root = parse(markdown);
  const topLevelBlocks = new Set<MarkdownNode>(root.children);
  const definitions = new Map<string, string>();
  const collect = (node: MarkdownNode) => {
    if (node.type === "definition") {
      const identifier = node.identifier.toUpperCase();
      if (!definitions.has(identifier)) definitions.set(identifier, node.url);
    }
    if ("children" in node) node.children.forEach(collect);
  };
  collect(root);
  const edits: Array<{ start: number; end: number; content: string }> = [];
  const visit = (node: MarkdownNode, standalone = false, insideLink = false) => {
    if (node.type === "image" || node.type === "imageReference") {
      const href =
        node.type === "image" ? node.url : definitions.get(node.identifier.toUpperCase());
      const name = href === undefined ? null : label(href, standalone);
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (href !== undefined && name !== null && start !== undefined && end !== undefined) {
        const text = name.replace(/[\\[\]`*_~|&<>]/g, "\\$&");
        const url = href.replace(/[\\&]/g, "\\$&").replace(/</g, "%3C").replace(/>/g, "%3E");
        edits.push({ start, end, content: insideLink ? text : `[${text}](<${url}>)` });
        fileHrefs.add(href);
      }
    }
    if ("children" in node)
      node.children.forEach((child) =>
        visit(
          child,
          node.type === "paragraph" && node.children.length === 1 && topLevelBlocks.has(node),
          insideLink || node.type === "link" || node.type === "linkReference",
        ),
      );
  };
  visit(root);
  return {
    markdown: applyMarkdownEdits(markdown, edits),
    fileHrefs: fileHrefs.size === 0 ? EMPTY_FILE_HREFS : fileHrefs,
  };
}

const DIRECTION_MARK = { ltr: "‎", rtl: "‏" } as const;

// Like web, an inline formula only counts when the prose around it gives no direction.
function proseText(node: MarkdownNode, skipMath: boolean): string {
  if (node.type === "text") return node.value;
  if (node.type === "inlineCode" || node.type === "code") return " ";
  if (node.type === "math") return ` ${node.value} `;
  if (node.type === "inlineMath") {
    const inline = mathKind(String(node.data?.hProperties?.className)) === "inline";
    return skipMath && inline ? " " : node.value;
  }
  if (!("children" in node)) return "";
  const text = node.children.map((child) => proseText(child, skipMath)).join("");
  return node.type === "paragraph" || node.type === "heading" || node.type === "tableCell"
    ? ` ${text} `
    : text;
}

// The native renderer scans inline code too when it picks a paragraph's direction.
function renderedText(node: MarkdownNode): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  if (!("children" in node)) return "";
  return node.children.map(renderedText).join("");
}

// A mark inside `[label]` or `<url>` would break the reference or autolink.
function firstLeafOffset(node: MarkdownNode): number | undefined {
  if (
    !("children" in node) ||
    node.children.length === 0 ||
    node.type === "link" ||
    node.type === "linkReference"
  ) {
    return node.position?.start.offset;
  }
  return firstLeafOffset(node.children[0]!);
}

/**
 * The native renderer gives each paragraph the direction of its first letter, so an Arabic
 * line that opens with an English name renders left to right. Like the web's
 * `rehypeTextDirection`, each top-level block follows the majority of its words, and a
 * paragraph whose first letter disagrees gets a direction mark that the renderer reads first.
 */
export function markdownWithTextDirection(markdown: string, math = false): string {
  // The parser decodes numeric character references, which can spell right-to-left letters.
  if (
    !hasRightToLeftLetter(markdown) &&
    !(markdown.includes("&#") && hasRightToLeftLetter(decodeHtmlEntities(markdown)))
  ) {
    return markdown;
  }
  const edits: MarkdownEdit[] = [];
  const root = math && mayContainMath(markdown) ? parseMarkdownWithMath(markdown) : parse(markdown);
  for (const block of root.children) {
    if (block.type === "code" || block.type === "html") continue;
    const direction =
      textDirection(proseText(block, true)) ?? textDirection(proseText(block, false));
    if (!direction) continue;
    const mark = (node: MarkdownNode) => {
      if (node.type === "paragraph" || node.type === "heading" || node.type === "tableCell") {
        const offset = firstLeafOffset(node);
        const first = renderedText(node).match(/\p{L}/u)?.[0];
        if (offset !== undefined && first && textDirection(first) !== direction) {
          edits.push({ start: offset, end: offset, content: DIRECTION_MARK[direction] });
        }
        return;
      }
      if ("children" in node) node.children.forEach(mark);
    };
    mark(block);
  }
  return applyMarkdownEdits(markdown, edits);
}

const EMPTY_FILE_HREFS: ReadonlySet<string> = new Set();
const EMPTY_LINK_URLS: ReadonlyArray<string> = [];

interface OffsetRange {
  readonly start: number;
  readonly end: number;
}

function unescapeMarkdownDestination(raw: string): string {
  return decodeHtmlEntities(raw.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "$1"));
}

function normalizeLinkReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toUpperCase();
}

function ignoredLinkRanges(source: string): OffsetRange[] {
  const ranges: OffsetRange[] = [];
  let index = 0;
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let fenceStart = -1;

  // Scan fenced code blocks first so inline backticks inside fences cannot leak out.
  while (index < source.length) {
    const lineStart = index;
    let lineEnd = index;
    while (lineEnd < source.length && source[lineEnd] !== "\n" && source[lineEnd] !== "\r") {
      lineEnd += 1;
    }
    const line = source.slice(lineStart, lineEnd);
    let nextIndex = lineEnd;
    if (nextIndex < source.length) {
      nextIndex += source[nextIndex] === "\r" && source[nextIndex + 1] === "\n" ? 2 : 1;
    }

    const stripped = line.replace(/^(?:[ \t]*>[ \t]?)+/, "");
    if (fenceChar === null) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(stripped);
      if (open && (open[1]![0] === "~" || !open[2]!.includes("`"))) {
        fenceChar = open[1]![0] as "`" | "~";
        fenceLen = open[1]!.length;
        fenceStart = lineStart;
      }
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(stripped);
      if (close && close[1]![0] === fenceChar && close[1]!.length >= fenceLen) {
        ranges.push({ start: fenceStart, end: nextIndex });
        fenceChar = null;
        fenceLen = 0;
        fenceStart = -1;
      }
    }
    index = nextIndex;
  }
  if (fenceChar !== null && fenceStart >= 0) {
    ranges.push({ start: fenceStart, end: source.length });
  }

  // Mask inline code spans and HTML comments outside fenced blocks.
  const fencedCount = ranges.length;
  let fenceIdx = 0;
  let cursor = 0;
  while (cursor < source.length) {
    while (fenceIdx < fencedCount && ranges[fenceIdx]!.end <= cursor) fenceIdx += 1;
    if (fenceIdx < fencedCount && cursor >= ranges[fenceIdx]!.start) {
      cursor = ranges[fenceIdx]!.end;
      continue;
    }
    const limit = fenceIdx < fencedCount ? ranges[fenceIdx]!.start : source.length;
    if (source.startsWith("<!--", cursor)) {
      const closeComment = source.indexOf("-->", cursor + 4);
      if (closeComment !== -1 && closeComment + 3 <= limit) {
        ranges.push({ start: cursor, end: closeComment + 3 });
        cursor = closeComment + 3;
        continue;
      }
    }
    if (source[cursor] === "`" && !isEscaped(source, cursor)) {
      let tickEnd = cursor;
      while (tickEnd < limit && source[tickEnd] === "`") tickEnd += 1;
      const tickCount = tickEnd - cursor;
      let search = tickEnd;
      let foundClose = -1;
      while (search < limit) {
        const nextTick = source.indexOf("`", search);
        if (nextTick === -1 || nextTick >= limit) break;
        let closeEnd = nextTick;
        while (closeEnd < limit && source[closeEnd] === "`") closeEnd += 1;
        if (closeEnd - nextTick === tickCount) {
          foundClose = closeEnd;
          break;
        }
        search = closeEnd;
      }
      if (foundClose !== -1) {
        ranges.push({ start: cursor, end: foundClose });
        cursor = foundClose;
        continue;
      }
      cursor = tickEnd;
      continue;
    }
    cursor += 1;
  }
  if (ranges.length > 1) {
    ranges.sort((a, b) => a.start - b.start);
  }
  return ranges;
}

function rangeContaining(ranges: readonly OffsetRange[], index: number): OffsetRange | undefined {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const range = ranges[mid]!;
    if (index < range.start) hi = mid - 1;
    else if (index >= range.end) lo = mid + 1;
    else return range;
  }
  return undefined;
}

function readLinkDestination(
  source: string,
  openParen: number,
): { readonly url: string; readonly end: number } | null {
  let pos = openParen + 1;
  while (pos < source.length && /[ \t\r\n]/.test(source[pos]!)) pos += 1;
  if (pos >= source.length) return null;
  if (source[pos] === ")") return null;
  if (source[pos] === "<") {
    const start = pos + 1;
    pos = start;
    while (pos < source.length) {
      const ch = source[pos]!;
      if (ch === "\\" && pos + 1 < source.length) {
        pos += 2;
        continue;
      }
      if (ch === "\n" || ch === "\r" || ch === "<") return null;
      if (ch === ">") {
        const raw = source.slice(start, pos);
        let close = pos + 1;
        while (close < source.length && /[ \t\r\n]/.test(source[close]!)) close += 1;
        // Skip optional title before closing paren.
        if (close < source.length && source[close] !== ")") {
          const quote = source[close]!;
          if (quote === '"' || quote === "'" || quote === "(") {
            const endQuote = quote === "(" ? ")" : quote;
            close += 1;
            while (close < source.length && source[close] !== endQuote) {
              close += source[close] === "\\" ? 2 : 1;
            }
            if (close < source.length) close += 1;
            while (close < source.length && /[ \t\r\n]/.test(source[close]!)) close += 1;
          }
        }
        if (source[close] !== ")") return null;
        return { url: unescapeMarkdownDestination(raw), end: close + 1 };
      }
      pos += 1;
    }
    return null;
  }
  const start = pos;
  let parenDepth = 0;
  while (pos < source.length) {
    const ch = source[pos]!;
    if (ch === "\\" && pos + 1 < source.length) {
      pos += 2;
      continue;
    }
    if (/[ \t\r\n]/.test(ch)) break;
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      if (parenDepth === 0) break;
      parenDepth -= 1;
    }
    pos += 1;
  }
  const raw = source.slice(start, pos);
  let close = pos;
  while (close < source.length && /[ \t\r\n]/.test(source[close]!)) close += 1;
  if (close < source.length && source[close] !== ")") {
    const quote = source[close]!;
    if (quote === '"' || quote === "'" || quote === "(") {
      const endQuote = quote === "(" ? ")" : quote;
      close += 1;
      while (close < source.length && source[close] !== endQuote) {
        close += source[close] === "\\" ? 2 : 1;
      }
      if (close < source.length) close += 1;
      while (close < source.length && /[ \t\r\n]/.test(source[close]!)) close += 1;
    }
  }
  if (source[close] !== ")" || !raw) return null;
  return { url: unescapeMarkdownDestination(raw), end: close + 1 };
}

function trimGfmBareUrl(raw: string): string {
  let url = raw;
  while (url.length > 0) {
    const trimmed = url.replace(/[?!.,:*_~]+$/, "");
    if (trimmed !== url) {
      url = trimmed;
      continue;
    }
    if (url.endsWith(")")) {
      let open = 0;
      let close = 0;
      for (const ch of url) {
        if (ch === "(") open += 1;
        else if (ch === ")") close += 1;
      }
      if (close > open) {
        url = url.slice(0, -1);
        continue;
      }
    }
    if (url.endsWith(";")) {
      const entity = /&[a-zA-Z0-9]+;$/.exec(url);
      if (entity) {
        url = url.slice(0, -entity[0].length);
        continue;
      }
    }
    break;
  }
  return url;
}

/**
 * Extracts link destinations synchronously from native-ready Markdown so link styles,
 * pill content, and iOS link context menus commit alongside `markdown` rather than in
 * a post-commit `onLinksChange` follow-up pass.
 */
export function extractMarkdownLinkUrls(markdown: string): ReadonlyArray<string> {
  if (
    !markdown.includes("](") &&
    !markdown.includes("<") &&
    !markdown.includes("]:") &&
    !/https?:\/\/|www\./i.test(markdown)
  ) {
    return EMPTY_LINK_URLS;
  }
  const [, source] = splitLeadingBom(markdown);
  const ignored = ignoredLinkRanges(source);
  const definitions = new Map<string, string>();
  const definitionRanges: OffsetRange[] = [];

  if (source.includes("]:")) {
    const defPattern = /^[ \t>]{0,3}\[([^\]\r\n]+)\]:[ \t]*(?:<([^>\r\n]+)>|([^\s]+))/gm;
    for (const match of source.matchAll(defPattern)) {
      const start = match.index;
      if (rangeContaining(ignored, start)) continue;
      const key = normalizeLinkReferenceLabel(match[1]!);
      const dest = unescapeMarkdownDestination(match[2] ?? match[3] ?? "");
      if (key && dest && !definitions.has(key)) definitions.set(key, dest);
      definitionRanges.push({ start, end: start + match[0].length });
    }
  }

  const urls = new Set<string>();
  const consumed: OffsetRange[] = [...ignored, ...definitionRanges];
  const recordUrl = (url: string, start: number, end: number) => {
    if (url) urls.add(url);
    consumed.push({ start, end });
  };

  // Scan bracketed links (inline and reference) while respecting nested brackets and images.
  let pos = 0;
  while (pos < source.length) {
    const skip = rangeContaining(ignored, pos);
    if (skip) {
      pos = skip.end;
      continue;
    }
    if (source[pos] === "[" && !isEscaped(source, pos)) {
      const isImageLink = bangBefore(source, pos);
      let depth = 1;
      let cursor = pos + 1;
      while (cursor < source.length && depth > 0) {
        const innerSkip = rangeContaining(ignored, cursor);
        if (innerSkip) {
          cursor = innerSkip.end;
          continue;
        }
        const ch = source[cursor]!;
        if (ch === "\\" && cursor + 1 < source.length) {
          cursor += 2;
          continue;
        }
        if (ch === "[") depth += 1;
        else if (ch === "]") depth -= 1;
        cursor += 1;
      }
      if (depth === 0) {
        const closeBracket = cursor - 1;
        if (!isImageLink) {
          if (source[closeBracket + 1] === "(") {
            const parsed = readLinkDestination(source, closeBracket + 1);
            if (parsed) {
              recordUrl(parsed.url, closeBracket + 1, parsed.end);
              pos = parsed.end;
              continue;
            }
          } else if (definitions.size > 0) {
            if (source[closeBracket + 1] === "[") {
              const closeRef = source.indexOf("]", closeBracket + 2);
              if (closeRef !== -1 && !source.slice(closeBracket + 2, closeRef).includes("\n")) {
                const refRaw = source.slice(closeBracket + 2, closeRef);
                const key = normalizeLinkReferenceLabel(
                  refRaw || source.slice(pos + 1, closeBracket),
                );
                const resolved = definitions.get(key);
                if (resolved) {
                  recordUrl(resolved, pos, closeRef + 1);
                  pos = closeRef + 1;
                  continue;
                }
              }
            } else {
              const key = normalizeLinkReferenceLabel(source.slice(pos + 1, closeBracket));
              const resolved = definitions.get(key);
              if (resolved) {
                recordUrl(resolved, pos, closeBracket + 1);
                pos = closeBracket + 1;
                continue;
              }
            }
          }
        }
      }
    }
    pos += 1;
  }

  if (consumed.length > 1) consumed.sort((a, b) => a.start - b.start);

  // Angle-bracket autolinks: <scheme:...>
  if (source.includes("<")) {
    const autolinkPattern = /<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]+)>/g;
    for (const match of source.matchAll(autolinkPattern)) {
      const start = match.index;
      if (rangeContaining(consumed, start)) continue;
      recordUrl(match[1]!, start, start + match[0].length);
    }
    if (consumed.length > 1) consumed.sort((a, b) => a.start - b.start);
  }

  // GFM bare URLs: https?://... or www....
  if (/https?:\/\/|www\./i.test(source)) {
    const barePattern = /(?:^|[\s(*_~])((?:https?:\/\/|www\.)[^\s<>]+)/gi;
    for (const match of source.matchAll(barePattern)) {
      const fullMatch = match[0];
      const candidate = match[1]!;
      const start = match.index + (fullMatch.length - candidate.length);
      if (rangeContaining(consumed, start)) continue;
      const trimmed = trimGfmBareUrl(candidate);
      if (!trimmed) continue;
      const url = /^www\./i.test(trimmed) ? `http://${trimmed}` : trimmed;
      urls.add(url);
    }
  }

  return urls.size === 0 ? EMPTY_LINK_URLS : [...urls];
}

export interface NativeMarkdownPrepared {
  readonly markdown: string;
  readonly fileHrefs: ReadonlySet<string>;
  readonly linkUrls: ReadonlyArray<string>;
}

interface CachedPreparedEntry extends NativeMarkdownPrepared {
  /** The label the output depends on (`undefined` when none was given), or `null` when it depends on none. */
  readonly fileEmbedLabel:
    | ((href: string, standalone: boolean) => string | null)
    | null
    | undefined;
}

const STREAMING_PREFIX_CACHE_LIMIT = 32;
const EXACT_DOCUMENT_CACHE_LIMIT = 256;
const EXACT_DOCUMENT_MAX_CHARS = 32 * 1024;
const streamingPrefixCache = new Map<string, CachedPreparedEntry>();
const exactDocumentCache = new Map<string, CachedPreparedEntry>();

function touchCache<K, V>(cache: Map<K, V>, key: K, value: V, limit: number) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  if (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function getCachedEntry(
  cache: Map<string, CachedPreparedEntry>,
  key: string,
  fileEmbedLabel: ((href: string, standalone: boolean) => string | null) | undefined,
): CachedPreparedEntry | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.fileEmbedLabel !== null && entry.fileEmbedLabel !== fileEmbedLabel) return undefined;
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

function findSafeStreamingSplitIndex(markdown: string): number {
  // Reference definitions can resolve links anywhere in the document.
  if (markdown.includes("]:")) return -1;
  const hasRtl = hasRightToLeftLetter(markdown) || markdown.includes("&#");
  let index = 0;
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let rawHtmlClose: RegExp | null = null;
  let inListBlock = false;
  let sawBlankSinceText = false;
  let lastSafeSplit = -1;

  while (index < markdown.length) {
    const lineStart = index;
    let lineEnd = index;
    while (lineEnd < markdown.length && markdown[lineEnd] !== "\n" && markdown[lineEnd] !== "\r") {
      lineEnd += 1;
    }
    const line = markdown.slice(lineStart, lineEnd);
    let nextIndex = lineEnd;
    if (nextIndex < markdown.length) {
      nextIndex += markdown[nextIndex] === "\r" && markdown[nextIndex + 1] === "\n" ? 2 : 1;
    }

    if (fenceChar !== null) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1]![0] === fenceChar && close[1]!.length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      sawBlankSinceText = false;
      index = nextIndex;
      continue;
    }

    if (rawHtmlClose !== null) {
      if (rawHtmlClose.test(line)) rawHtmlClose = null;
      sawBlankSinceText = false;
      index = nextIndex;
      continue;
    }

    const isBlank = /^[ \t]*$/.test(line);
    if (isBlank) {
      if (lineStart > 0) sawBlankSinceText = true;
      index = nextIndex;
      continue;
    }

    const startsIndented = /^[ \t]/.test(line);
    const startsList = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(line);
    if (sawBlankSinceText && !startsIndented && !(hasRtl && inListBlock && startsList)) {
      lastSafeSplit = lineStart;
    }
    sawBlankSinceText = false;

    if (startsList) {
      inListBlock = true;
    } else if (!startsIndented) {
      inListBlock = false;
    }

    const openFence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (openFence && (openFence[1]![0] === "~" || !openFence[2]!.includes("`"))) {
      fenceChar = openFence[1]![0] as "`" | "~";
      fenceLen = openFence[1]!.length;
      index = nextIndex;
      continue;
    }

    // Track CommonMark HTML block types 1-5 that can span across blank lines.
    if (/^ {0,3}<!--/.test(line) && !line.includes("-->")) {
      rawHtmlClose = /-->/;
    } else if (/^ {0,3}<\?/.test(line) && !line.includes("?>")) {
      rawHtmlClose = /\?>/;
    } else if (/^ {0,3}<!\[CDATA\[/.test(line) && !line.includes("]]>")) {
      rawHtmlClose = /\]\]>/;
    } else if (/^ {0,3}<![A-Z]/.test(line) && !line.includes(">")) {
      rawHtmlClose = />/;
    } else if (
      /^ {0,3}<(?:pre|script|style|textarea)(?:[\s>]|$)/i.test(line) &&
      !/<\/(?:pre|script|style|textarea)>/i.test(line)
    ) {
      rawHtmlClose = /<\/(?:pre|script|style|textarea)>/i;
    }

    index = nextIndex;
  }

  return lastSafeSplit;
}

function prepareNativeMarkdownUncached(
  markdown: string,
  fileLink: RegExp,
  fileEmbedLabel?: (href: string, standalone: boolean) => string | null,
  math = false,
): CachedPreparedEntry {
  const parsed = markdownForNativeParsing(markdown);
  if (!fileEmbedLabel || !parsed.includes("![")) {
    const transformed = transformNativeMarkdown(parsed, fileLink, true);
    if (!fileEmbedLabel || !transformed.includes("![")) {
      const output = markdownWithTextDirection(transformed, math);
      return {
        markdown: output,
        fileHrefs: EMPTY_FILE_HREFS,
        linkUrls: extractMarkdownLinkUrls(output),
        fileEmbedLabel: fileEmbedLabel || !transformed.includes("![") ? null : undefined,
      };
    }
  }
  const content = markdownWithInlineFileLinks(parsed, fileLink);
  const files = markdownWithFileEmbeds(content, fileEmbedLabel);
  const output = markdownWithTextDirection(markdownWithTableBreaks(files.markdown), math);
  return {
    markdown: output,
    fileHrefs: files.fileHrefs,
    linkUrls: extractMarkdownLinkUrls(output),
    fileEmbedLabel,
  };
}

function mergePreparedEntries(
  prefix: CachedPreparedEntry,
  suffix: CachedPreparedEntry,
): CachedPreparedEntry {
  const fileHrefs =
    prefix.fileHrefs.size === 0
      ? suffix.fileHrefs
      : suffix.fileHrefs.size === 0
        ? prefix.fileHrefs
        : new Set([...prefix.fileHrefs, ...suffix.fileHrefs]);
  let linkUrls: ReadonlyArray<string>;
  if (prefix.linkUrls.length === 0) {
    linkUrls = suffix.linkUrls;
  } else if (suffix.linkUrls.length === 0) {
    linkUrls = prefix.linkUrls;
  } else {
    const merged = new Set(prefix.linkUrls);
    let added = false;
    for (const url of suffix.linkUrls) {
      if (!merged.has(url)) {
        merged.add(url);
        added = true;
      }
    }
    linkUrls = added ? [...merged] : prefix.linkUrls;
  }
  return {
    markdown: prefix.markdown + suffix.markdown,
    fileHrefs,
    linkUrls,
    fileEmbedLabel: prefix.fileEmbedLabel !== null ? prefix.fileEmbedLabel : suffix.fileEmbedLabel,
  };
}

function prepareStreamingPrefix(
  prefix: string,
  fileLink: RegExp,
  fileLinkKey: string,
  fileEmbedLabel: ((href: string, standalone: boolean) => string | null) | undefined,
  math: boolean,
): CachedPreparedEntry {
  const cacheKey = `${fileLinkKey}\0${math ? "math" : "plain"}\0${prefix}`;
  const cached = getCachedEntry(streamingPrefixCache, cacheKey, fileEmbedLabel);
  if (cached) return cached;

  const nestedSplit = findSafeStreamingSplitIndex(prefix);
  const computed =
    nestedSplit > 0
      ? mergePreparedEntries(
          prepareStreamingPrefix(
            prefix.slice(0, nestedSplit),
            fileLink,
            fileLinkKey,
            fileEmbedLabel,
            math,
          ),
          prepareNativeMarkdownUncached(prefix.slice(nestedSplit), fileLink, fileEmbedLabel, math),
        )
      : prepareNativeMarkdownUncached(prefix, fileLink, fileEmbedLabel, math);

  touchCache(streamingPrefixCache, cacheKey, computed, STREAMING_PREFIX_CACHE_LIMIT);
  return computed;
}

/**
 * Prepares Markdown for `react-native-enriched-markdown` in one pipeline, reusing
 * completed top-level blocks across streaming ticks and extracting link URLs synchronously.
 */
export function prepareNativeMarkdown(
  markdown: string,
  fileLink: RegExp,
  fileEmbedLabel?: (href: string, standalone: boolean) => string | null,
  math = false,
): NativeMarkdownPrepared {
  const fileLinkKey = `${fileLink.source}\0${fileLink.flags}\0${math ? "math" : "plain"}`;
  // Large streamed replies already reuse completed blocks. Don't retain a full copy for each tick.
  const exactKey =
    markdown.length <= EXACT_DOCUMENT_MAX_CHARS ? `${fileLinkKey}\0${markdown}` : null;
  const exactHit =
    exactKey === null ? undefined : getCachedEntry(exactDocumentCache, exactKey, fileEmbedLabel);
  if (exactHit) return exactHit;

  const splitIndex = findSafeStreamingSplitIndex(markdown);
  const prepared =
    splitIndex > 0
      ? mergePreparedEntries(
          prepareStreamingPrefix(
            markdown.slice(0, splitIndex),
            fileLink,
            fileLinkKey,
            fileEmbedLabel,
            math,
          ),
          prepareNativeMarkdownUncached(markdown.slice(splitIndex), fileLink, fileEmbedLabel, math),
        )
      : prepareNativeMarkdownUncached(markdown, fileLink, fileEmbedLabel, math);

  if (exactKey !== null) {
    touchCache(exactDocumentCache, exactKey, prepared, EXACT_DOCUMENT_CACHE_LIMIT);
  }
  return prepared;
}
