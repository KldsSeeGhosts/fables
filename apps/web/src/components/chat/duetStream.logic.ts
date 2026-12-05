import { msg } from "gt-react";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  replaceThreadLinks,
  threadLinkCandidates,
  threadLinkRefs,
} from "@t3tools/shared/threadLinks";

import { m, type MessageResolver } from "../../i18n/messages";
import { formatShortTimestamp } from "../../timestampFormat";

export type DuetStreamKind = "channel" | "editorial";

const DUET_TIMESTAMP_GAP_MS = 15 * 60_000;

type TimelineRowLike = {
  readonly id: string;
  readonly kind: string;
  readonly createdAt: string | null;
  readonly message?: {
    readonly role: string;
    readonly text: string;
  };
};

const STREAM_SCAN_CACHE_LIMIT = 4;
const STREAM_TEXT_CACHE_LIMIT = 300;

function commonRowPrefix(
  left: ReadonlyArray<TimelineRowLike>,
  right: ReadonlyArray<TimelineRowLike>,
): number {
  const count = Math.min(left.length, right.length);
  let index = 0;
  while (index < count && left[index] === right[index]) index += 1;
  return index;
}

function scanCacheEntry<T extends { readonly rows: ReadonlyArray<TimelineRowLike> }>(
  cache: T[],
  rows: ReadonlyArray<TimelineRowLike>,
  create: () => T,
): { entry: T; prefix: number } {
  let bestIndex = -1;
  let bestPrefix = -1;
  for (let index = 0; index < cache.length; index += 1) {
    const prefix = commonRowPrefix(cache[index]!.rows, rows);
    if (prefix > bestPrefix) {
      bestIndex = index;
      bestPrefix = prefix;
    }
  }
  if (bestIndex === -1) {
    const entry = create();
    cache.unshift(entry);
    if (cache.length > STREAM_SCAN_CACHE_LIMIT) cache.pop();
    return { entry, prefix: 0 };
  }
  const [entry] = cache.splice(bestIndex, 1);
  cache.unshift(entry!);
  return { entry: entry!, prefix: bestPrefix };
}

function cachedText<Value>(cache: Map<string, Value>, key: string, compute: () => Value): Value {
  if (cache.has(key)) {
    const value = cache.get(key)!;
    cache.delete(key);
    cache.set(key, value);
    return value;
  }
  const value = compute();
  cache.set(key, value);
  if (cache.size > STREAM_TEXT_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return value;
}

type TimestampDividerScan = {
  rows: ReadonlyArray<TimelineRowLike>;
  readonly gapMs: number;
  previousMsByIndex: Array<number | null>;
  dividerByIndex: Array<string | null>;
  result: Map<string, string>;
};

const timestampDividerScansByGap = new Map<number, TimestampDividerScan[]>();

/** Rows that open a centered timestamp: the first message, then messages over fifteen minutes apart. */
export function duetTimestampDividers(
  rows: ReadonlyArray<TimelineRowLike>,
  gapMs = DUET_TIMESTAMP_GAP_MS,
): ReadonlyMap<string, string> {
  let scans = timestampDividerScansByGap.get(gapMs);
  if (scans === undefined) {
    scans = [];
    timestampDividerScansByGap.set(gapMs, scans);
  }
  const { entry, prefix } = scanCacheEntry(scans, rows, () => ({
    rows: [],
    gapMs,
    previousMsByIndex: [],
    dividerByIndex: [],
    result: new Map(),
  }));
  let previousMs = prefix === 0 ? null : entry.previousMsByIndex[prefix - 1]!;
  const previousMsByIndex = entry.previousMsByIndex.slice(0, prefix);
  const dividerByIndex = entry.dividerByIndex.slice(0, prefix);
  let changed = prefix < entry.rows.length;
  for (let index = prefix; index < rows.length; index += 1) {
    const row = rows[index]!;
    let divider: string | null = null;
    if (row.kind === "message" && row.message !== undefined && row.createdAt !== null) {
      const createdMs = Date.parse(row.createdAt);
      if (!Number.isNaN(createdMs)) {
        if (previousMs === null || createdMs - previousMs > gapMs) divider = row.createdAt;
        previousMs = createdMs;
      }
    }
    const before = entry.rows[index];
    if (
      (entry.dividerByIndex[index] ?? null) !== divider ||
      (divider !== null && (before?.id !== row.id || before.createdAt !== divider))
    ) {
      changed = true;
    }
    previousMsByIndex[index] = previousMs;
    dividerByIndex[index] = divider;
  }
  let result = entry.result;
  if (changed) {
    result = new Map();
    for (let index = 0; index < dividerByIndex.length; index += 1) {
      const divider = dividerByIndex[index];
      if (divider !== null) result.set(rows[index]!.id, divider);
    }
  }
  entry.rows = rows;
  entry.previousMsByIndex = previousMsByIndex;
  entry.dividerByIndex = dividerByIndex;
  entry.result = result;
  return result;
}

const sameCalendarDay = (left: Date, right: Date) =>
  left.getFullYear() === right.getFullYear() &&
  left.getMonth() === right.getMonth() &&
  left.getDate() === right.getDate();

const duetDividerDayFormatters = new Map<boolean, Intl.DateTimeFormat>();
function duetDividerDayFormatter(sameYear: boolean): Intl.DateTimeFormat {
  let formatter = duetDividerDayFormatters.get(sameYear);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      ...(sameYear ? {} : { year: "numeric" }),
    });
    duetDividerDayFormatters.set(sameYear, formatter);
  }
  return formatter;
}

/** The centered stream divider's compact, day-aware form. */
export function formatDuetTimestampDivider(
  isoDate: string,
  timestampFormat: TimestampFormat,
  nowMs = Date.now(),
  resolve: MessageResolver = m,
): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return "";
  const time = formatShortTimestamp(isoDate, timestampFormat);
  const now = new Date(nowMs);
  if (sameCalendarDay(date, now)) return resolve(msg`Today ${{ time }}`);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameCalendarDay(date, yesterday)) return resolve(msg`Yesterday ${{ time }}`);
  const sameYear = date.getFullYear() === now.getFullYear();
  const day = duetDividerDayFormatter(sameYear).format(date);
  return `${day} ${time}`;
}

const scopedKey = (ref: ScopedThreadRef) => `${ref.environmentId}\0${ref.threadId}`;

/** The first Captain child thread an assistant message links to, when it links to one. */
function duetTaskThreadLink(
  markdown: string,
  captainRef: ScopedThreadRef,
  childThreadIds: ReadonlySet<ThreadId>,
): ThreadId | null {
  for (const ref of threadLinkRefs(markdown, captainRef.environmentId)) {
    if (
      ref.environmentId === captainRef.environmentId &&
      ref.threadId !== captainRef.threadId &&
      childThreadIds.has(ref.threadId)
    ) {
      return ref.threadId;
    }
  }
  return null;
}

/**
 * Assistant rows that open a task context header. A repeated link stays in the same group; the
 * header returns when the first linked child changes.
 */
type TaskHeaderScan = {
  rows: ReadonlyArray<TimelineRowLike>;
  readonly key: string;
  previousByIndex: Array<ThreadId | null>;
  headerByIndex: Array<ThreadId | null>;
  result: Map<string, ThreadId>;
};

const taskHeaderScans = new Map<string, TaskHeaderScan[]>();

export function duetTaskHeaderByRowId(
  rows: ReadonlyArray<TimelineRowLike>,
  captainRef: ScopedThreadRef,
  childThreadIds: ReadonlySet<ThreadId>,
): ReadonlyMap<string, ThreadId> {
  const key = JSON.stringify([
    captainRef.environmentId,
    captainRef.threadId,
    [...childThreadIds].toSorted(),
  ]);
  let scans = taskHeaderScans.get(key);
  if (scans === undefined) {
    scans = [];
    taskHeaderScans.set(key, scans);
  }
  const { entry, prefix } = scanCacheEntry(scans, rows, () => ({
    rows: [],
    key,
    previousByIndex: [],
    headerByIndex: [],
    result: new Map(),
  }));
  let previous = prefix === 0 ? null : entry.previousByIndex[prefix - 1]!;
  const previousByIndex = entry.previousByIndex.slice(0, prefix);
  const headerByIndex = entry.headerByIndex.slice(0, prefix);
  let changed = prefix < entry.rows.length;
  for (let index = prefix; index < rows.length; index += 1) {
    const row = rows[index]!;
    let header: ThreadId | null = null;
    if (row.kind === "message" && row.message?.role === "assistant") {
      const linked = duetTaskThreadLink(row.message.text, captainRef, childThreadIds);
      if (linked !== null) {
        if (linked !== previous) header = linked;
        previous = linked;
      }
    }
    if (
      (entry.headerByIndex[index] ?? null) !== header ||
      (header !== null && entry.rows[index]?.id !== row.id)
    ) {
      changed = true;
    }
    previousByIndex[index] = previous;
    headerByIndex[index] = header;
  }
  let result = entry.result;
  if (changed) {
    result = new Map();
    for (let index = 0; index < headerByIndex.length; index += 1) {
      const header = headerByIndex[index];
      if (header !== null) result.set(rows[index]!.id, header);
    }
  }
  entry.rows = rows;
  entry.previousByIndex = previousByIndex;
  entry.headerByIndex = headerByIndex;
  entry.result = result;
  return result;
}

/** The fragment href a Duet inline thread link uses before the row intercepts its click. */
function duetInlineThreadHref(ref: ScopedThreadRef): string {
  return `#duet-thread/${encodeURIComponent(ref.environmentId)}/${encodeURIComponent(ref.threadId)}`;
}

export function parseDuetInlineThreadHref(href: string): ScopedThreadRef | null {
  const match = /^#duet-thread\/([^/]+)\/([^/]+)$/.exec(href);
  if (!match) return null;
  try {
    return {
      environmentId: EnvironmentId.make(decodeURIComponent(match[1]!)),
      threadId: ThreadId.make(decodeURIComponent(match[2]!)),
    };
  } catch {
    return null;
  }
}

const markdownLabel = (label: string) =>
  label
    .replace(/[[\]\\\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Rewrites thread links as ordinary inline links for the channel stream. Their click is handled
 * by the assistant bubble, so they never become chips inside a Duet reply.
 */
const inlineThreadLinkCaches = new WeakMap<
  ReadonlyMap<string, string>,
  Map<EnvironmentId, Map<string, string>>
>();

export function inlineDuetThreadLinks(
  markdown: string,
  messageEnvironmentId: EnvironmentId,
  titleByThreadKey: ReadonlyMap<string, string>,
  resolve: MessageResolver = m,
): string {
  const rewrite = () =>
    replaceThreadLinks(markdown, (link, writtenLabel) => {
      const ref = threadLinkCandidates(link, messageEnvironmentId)[0];
      if (!ref) return undefined;
      const title =
        (writtenLabel ? markdownLabel(writtenLabel) : "") ||
        titleByThreadKey.get(scopedKey(ref)) ||
        resolve(msg("Thread"));
      return `[○ ${markdownLabel(title) || resolve(msg("Thread"))}](${duetInlineThreadHref(ref)})`;
    });
  if (resolve !== m) return rewrite();
  let byEnvironment = inlineThreadLinkCaches.get(titleByThreadKey);
  if (byEnvironment === undefined) {
    byEnvironment = new Map();
    inlineThreadLinkCaches.set(titleByThreadKey, byEnvironment);
  }
  let byMarkdown = byEnvironment.get(messageEnvironmentId);
  if (byMarkdown === undefined) {
    byMarkdown = new Map();
    byEnvironment.set(messageEnvironmentId, byMarkdown);
  }
  return cachedText(byMarkdown, markdown, rewrite);
}

const DUET_CAPTAIN_DOCUMENT_NAMES = ["DIGEST.md", "NOTES.md", "AGENTS.md", "CREW.md"] as const;
export type DuetCaptainDocumentName = (typeof DUET_CAPTAIN_DOCUMENT_NAMES)[number];

export interface DuetDocumentReference {
  readonly key: string;
  readonly title: string;
  readonly extension: string;
  readonly href: string | null;
  readonly captainDocumentName: DuetCaptainDocumentName | null;
  readonly action: "open" | "download";
}

const captainDocumentName = (name: string): DuetCaptainDocumentName | null =>
  (DUET_CAPTAIN_DOCUMENT_NAMES as ReadonlyArray<string>).includes(name)
    ? (name as DuetCaptainDocumentName)
    : null;

type DocumentCardOptions = {
  readonly includeWorkspaceFiles?: boolean;
  readonly includeMedia?: boolean;
};

const DUET_FILE_EXTENSION = /^(?:md|html|pdf|png|jpe?g|gif|webp|avif|svg)$/i;

const fileNameOf = (value: string) => {
  const withoutQuery = value.split(/[?#]/, 1)[0] ?? value;
  const decoded = (() => {
    try {
      return decodeURIComponent(withoutQuery);
    } catch {
      return withoutQuery;
    }
  })();
  const normalized = decoded.replaceAll("\\", "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
};

function documentReference(
  source: string,
  href: string | null,
  key: string,
  options: DocumentCardOptions = {},
): DuetDocumentReference | null {
  const title = fileNameOf(source).trim();
  const captainName = captainDocumentName(title);
  const extension = title.includes(".") ? (title.split(".").pop()?.toLowerCase() ?? "") : "";
  const workspaceFile =
    options.includeWorkspaceFiles === true && /^[a-z0-9]{1,12}$/.test(extension);
  const mediaFile = options.includeMedia === true && DUET_FILE_EXTENSION.test(extension);
  if (
    captainName === null &&
    extension !== "md" &&
    extension !== "html" &&
    !workspaceFile &&
    !mediaFile
  ) {
    return null;
  }
  return {
    key,
    title,
    extension,
    href,
    captainDocumentName: captainName,
    action: "open",
  };
}

// A web or mail link points off the workspace and stays an ordinary link.
const hasUrlScheme = (value: string) => /^(?:https?|mailto):/i.test(value);
const FENCE_LINE = /^[ \t]{0,3}(?:```|~~~)/gm;

function parseStandaloneDocumentParagraph(
  paragraph: string,
  key: string,
  options: DocumentCardOptions,
): DuetDocumentReference | null {
  const trimmed = paragraph.trim();
  const linkText =
    options.includeWorkspaceFiles === true && trimmed.startsWith("![") ? trimmed.slice(1) : trimmed;
  const link = /^\[([^\]\n]+)\]\((?:<([^<>\n]+)>|([^\s)\n]+))(?:\s+["'][^"'\n]*["'])?\)$/.exec(
    linkText,
  );
  if (link) {
    const label = link[1]!;
    const href = link[2] ?? link[3] ?? null;
    if (href !== null && hasUrlScheme(href)) return null;
    if (options.includeWorkspaceFiles === true && href !== null) {
      const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(href)?.[0].toLowerCase();
      if (scheme && scheme !== "file:" && !/^[a-z]:[\\/]/i.test(href)) return null;
    }
    return (
      documentReference(label, href, key, { includeMedia: options.includeMedia === true }) ??
      documentReference(href ?? "", href, key, options)
    );
  }
  if (!hasUrlScheme(trimmed) && /^[^\s[\]()]+\.[a-z0-9]+$/i.test(trimmed)) {
    return documentReference(trimmed, trimmed, key, options);
  }
  const bareCaptain = captainDocumentName(trimmed);
  return bareCaptain === null ? null : documentReference(trimmed, null, key, options);
}

/**
 * Standalone document paragraphs become cards in the channel stream. The paragraphs are removed
 * from the markdown so a card does not repeat its own one-line link.
 */
type DocumentCardExtraction = {
  readonly text: string;
  readonly documents: ReadonlyArray<DuetDocumentReference>;
};

const documentCardCaches: Array<Map<string, DocumentCardExtraction>> = [
  new Map(),
  new Map(),
  new Map(),
  new Map(),
];

export function extractDuetDocumentCards(
  markdown: string,
  options: DocumentCardOptions = {},
): DocumentCardExtraction {
  const variant =
    (options.includeWorkspaceFiles === true ? 1 : 0) + (options.includeMedia === true ? 2 : 0);
  return cachedText(documentCardCaches[variant]!, markdown, () =>
    extractDuetDocumentCardsUncached(markdown, options),
  );
}

function extractDuetDocumentCardsUncached(
  markdown: string,
  options: DocumentCardOptions,
): DocumentCardExtraction {
  const pieces = markdown.split(/(\n[ \t]*\n+)/);
  const kept: string[] = [];
  const documents: DuetDocumentReference[] = [];
  let inFence = false;
  for (let index = 0; index < pieces.length; index += 1) {
    const piece = pieces[index]!;
    if (index % 2 === 1) {
      kept.push(piece);
      continue;
    }
    const fences = piece.match(FENCE_LINE)?.length ?? 0;
    const insideCode = inFence || fences > 0;
    if (fences % 2 === 1) inFence = !inFence;
    if (insideCode) {
      kept.push(piece);
      continue;
    }
    const reference = parseStandaloneDocumentParagraph(
      piece,
      `document-${documents.length}`,
      options,
    );
    if (reference === null) {
      kept.push(piece);
    } else {
      documents.push(reference);
    }
  }
  return {
    text: kept
      .join("")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    documents,
  };
}
