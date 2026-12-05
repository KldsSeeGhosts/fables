import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { MessageResolver } from "../../i18n/messages";
import {
  duetTaskHeaderByRowId,
  duetTimestampDividers,
  extractDuetDocumentCards,
  formatDuetTimestampDivider,
  inlineDuetThreadLinks,
  parseDuetInlineThreadHref,
} from "./duetStream.logic";

const environmentId = EnvironmentId.make("env-1");
const captainThreadId = ThreadId.make("captain:one");
const firstChild = ThreadId.make("thread:child-one");
const secondChild = ThreadId.make("thread:child-two");
const captainRef = { environmentId, threadId: captainThreadId };

const messageRow = (id: string, createdAt: string, text = "message", role = "assistant") => ({
  id,
  kind: "message",
  createdAt,
  message: { role, text },
});

describe("duetTimestampDividers", () => {
  it("opens the stream and resumes after more than fifteen minutes", () => {
    const rows = [
      messageRow("first", "2026-01-10T10:00:00.000Z"),
      messageRow("close", "2026-01-10T10:10:00.000Z"),
      messageRow("apart", "2026-01-10T10:26:00.000Z"),
      messageRow("later", "2026-01-10T10:27:00.000Z"),
    ];
    expect(duetTimestampDividers(rows)).toEqual(
      new Map([
        ["first", "2026-01-10T10:00:00.000Z"],
        ["apart", "2026-01-10T10:26:00.000Z"],
      ]),
    );
  });

  it("formats day-aware divider timestamps", () => {
    const now = new Date("2026-01-10T16:00:00");
    expect(formatDuetTimestampDivider("2026-01-10T09:30:00", "24-hour", now.getTime())).toMatch(
      /^Today /,
    );
    expect(formatDuetTimestampDivider("2026-01-09T09:30:00", "24-hour", now.getTime())).toMatch(
      /^Yesterday /,
    );
    expect(formatDuetTimestampDivider("2026-01-04T09:30:00", "24-hour", now.getTime())).toContain(
      "Jan 4",
    );
  });
});

describe("duet task headers and inline thread links", () => {
  const firstLink = `[First](<t3-thread://v2/env-1/${firstChild}>)`;
  const secondLink = `[Second](<t3-thread://v2/env-1/${secondChild}>)`;

  it("starts a header when the first linked Captain child changes", () => {
    const rows = [
      messageRow("a", "2026-01-10T10:00:00.000Z", `done ${firstLink}`),
      messageRow("b", "2026-01-10T10:01:00.000Z", `again ${firstLink}`),
      messageRow("c", "2026-01-10T10:02:00.000Z", `next ${secondLink}`),
      messageRow("d", "2026-01-10T10:03:00.000Z", "no child"),
      messageRow("e", "2026-01-10T10:04:00.000Z", `again ${secondLink}`),
    ];
    expect(duetTaskHeaderByRowId(rows, captainRef, new Set([firstChild, secondChild]))).toEqual(
      new Map([
        ["a", firstChild],
        ["c", secondChild],
      ]),
    );
  });

  it("keeps divider and task header maps stable when appended rows add no output", () => {
    const captain = {
      environmentId: EnvironmentId.make("cache-env"),
      threadId: ThreadId.make("captain:cache:0"),
    };
    const child = ThreadId.make("cache-child");
    const first = messageRow(
      "cache-first",
      "2026-01-10T10:00:00.000Z",
      `start [child](#/threads/cache-env/${child})`,
    );
    const dividerRows = [first];
    const dividers = duetTimestampDividers(dividerRows);
    expect(
      duetTimestampDividers([
        ...dividerRows,
        messageRow("cache-close", "2026-01-10T10:05:00.000Z"),
      ]),
    ).toBe(dividers);

    const headers = duetTaskHeaderByRowId(dividerRows, captain, new Set([child]));
    expect(
      duetTaskHeaderByRowId(
        [...dividerRows, messageRow("cache-unlinked", "2026-01-10T10:06:00.000Z", "done")],
        captain,
        new Set([child]),
      ),
    ).toBe(headers);
  });

  it("drops old scan contexts even when their row objects are still reachable", () => {
    const rows = [messageRow("cache-eviction", "2026-01-10T10:00:00.000Z", firstLink)];
    const children = new Set([firstChild]);
    const dividers = duetTimestampDividers(rows, 1);
    const headers = duetTaskHeaderByRowId(rows, captainRef, children);
    for (let index = 2; index <= 6; index += 1) {
      duetTimestampDividers(rows, index);
      duetTaskHeaderByRowId(
        rows,
        { ...captainRef, threadId: ThreadId.make(`captain:${index}:0`) },
        children,
      );
    }
    expect(duetTimestampDividers(rows, 1)).toEqual(dividers);
    expect(duetTimestampDividers(rows, 1)).not.toBe(dividers);
    expect(duetTaskHeaderByRowId(rows, captainRef, children)).toEqual(headers);
    expect(duetTaskHeaderByRowId(rows, captainRef, children)).not.toBe(headers);
  });

  it("rewrites thread links to inline drill-down hrefs", () => {
    const rewritten = inlineDuetThreadLinks(
      `Finished ${firstLink}`,
      environmentId,
      new Map([[`${environmentId}\0${firstChild}`, "Fix the bug"]]),
    );
    expect(rewritten).toBe(
      `Finished [○ First](#duet-thread/${encodeURIComponent(environmentId)}/${encodeURIComponent(firstChild)})`,
    );
    expect(parseDuetInlineThreadHref("#duet-thread/env-1/thread%3Achild-one")).toEqual({
      environmentId,
      threadId: firstChild,
    });
  });

  it("rewrites an unlabeled link again when its translated fallback changes", () => {
    const source = `<t3-thread://v2/env-1/${firstChild}>`;
    const titles = new Map<string, string>();
    const spanish = (() => "Conversación") as unknown as MessageResolver;
    expect(inlineDuetThreadLinks(source, environmentId, titles)).toContain("[○ Thread]");
    expect(inlineDuetThreadLinks(source, environmentId, titles, spanish)).toContain(
      "[○ Conversación]",
    );
  });
});

describe("extractDuetDocumentCards", () => {
  it("extracts standalone markdown and captain document paragraphs", () => {
    const extracted = extractDuetDocumentCards(
      "Here is the report.\n\n[Report](docs/report.md)\n\n[DIGEST.md](captain/DIGEST.md)\n\nClosing prose.",
    );
    expect(extracted.text).toBe("Here is the report.\n\nClosing prose.");
    expect(extracted.documents.map((document) => document.title)).toEqual([
      "report.md",
      "DIGEST.md",
    ]);
    expect(extracted.documents[1]?.captainDocumentName).toBe("DIGEST.md");
  });

  it("only turns standalone PDF and image links into cards in the desktop conversation", () => {
    const extracted = extractDuetDocumentCards(
      "Read [the notes](notes.md) here.\n\n[image](image.png)\n\n[report](docs/report.pdf)",
    );
    expect(extracted.text).toContain("Read [the notes](notes.md) here.");
    expect(extracted.text).toContain("[image](image.png)");
    expect(extracted.documents).toEqual([]);
    const desktop = extractDuetDocumentCards(extracted.text, { includeMedia: true });
    expect(desktop.text).toBe("Read [the notes](notes.md) here.");
    expect(desktop.documents.map(({ title }) => title)).toEqual(["image.png", "report.pdf"]);
  });

  it("keeps public links as links, whether bare or labelled", () => {
    const markdown =
      "See the guide.\n\n[Guide](https://example.com/guide.html)\n\nhttps://example.com/notes.md";
    const extracted = extractDuetDocumentCards(markdown);
    expect(extracted.text).toBe(markdown);
    expect(extracted.documents).toEqual([]);
  });

  it("finds workspace file and image links for the Library without changing timeline cards", () => {
    const markdown =
      "[Report](artifacts/report.pdf)\n\n![Chart](artifacts/chart.png)\n\n[Site](https://example.org/report.pdf)";
    expect(extractDuetDocumentCards(markdown).documents).toEqual([]);
    expect(
      extractDuetDocumentCards(markdown, { includeWorkspaceFiles: true }).documents.map(
        ({ title, href }) => [title, href],
      ),
    ).toEqual([
      ["report.pdf", "artifacts/report.pdf"],
      ["chart.png", "artifacts/chart.png"],
    ]);
  });

  it("leaves fenced code byte for byte, even with blank lines inside", () => {
    const markdown =
      "Example:\n\n```text\n\nnotes.md\n\nDIGEST.md\n\n```\n\n[Report](docs/report.md)";
    const extracted = extractDuetDocumentCards(markdown);
    expect(extracted.text).toBe("Example:\n\n```text\n\nnotes.md\n\nDIGEST.md\n\n```");
    expect(extracted.documents.map((document) => document.title)).toEqual(["report.md"]);
  });
});

describe("duet stream memoization", () => {
  it("reuses document extraction results for unchanged markdown", () => {
    const markdown = "[Report](docs/report-cache.md)";
    expect(extractDuetDocumentCards(markdown)).toBe(extractDuetDocumentCards(markdown));
  });
});
