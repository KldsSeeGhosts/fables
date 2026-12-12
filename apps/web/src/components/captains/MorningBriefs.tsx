import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  captainBriefItems,
  captainBriefVisible,
  captainDigestNewSection,
  captainDigestRest,
} from "@t3tools/client-runtime/state/captain-digest";
import { captainEmblemOf } from "@t3tools/client-runtime/state/captain-palette";
import { CHORUS_ACCENT, DUET_EMBLEM_ACCENT } from "@t3tools/client-runtime/state/night-sky";
import { captainDocument } from "@t3tools/client-runtime/state/captains";
import type { Captain, CaptainDocument, EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useLocale } from "gt-react";
import { useId, useState, type CSSProperties, type ReactNode } from "react";

import ChatMarkdown from "../ChatMarkdown";
import { Button, ContentButton } from "../ui/button";
import { Text } from "../ui/text";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CaptainAvatar } from "./CaptainAvatar";
import { openThreadDetails } from "../chat/threadDetailsTab";
import { useCaptains } from "./useCaptain";

export interface MorningBriefDuet {
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly working: boolean;
}

type OpenCaptain = (environmentId: EnvironmentId, captain: Captain) => void;

function briefDay(updatedAt: string, now: Date): "today" | "yesterday" | "older" {
  const day = new Date(updatedAt);
  const same = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (same(day, now)) return "today";
  return same(day, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
    ? "yesterday"
    : "older";
}

/** When a recap was written, as briefly as the day allows: a time today, else a day. */
function Freshness({ updatedAt, now }: { updatedAt: string; now: Date }) {
  const locale = useLocale();
  const day = new Date(updatedAt);
  const kind = briefDay(updatedAt, now);
  const fullDate = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(day);
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Text variant="meta" tone="muted" numeric render={<time dateTime={updatedAt} />} />}
      >
        {kind === "today" ? (
          new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(day)
        ) : kind === "yesterday" ? (
          <T>Yesterday</T>
        ) : (
          new Intl.DateTimeFormat(locale, {
            month: "short",
            day: "numeric",
            ...(day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
          }).format(day)
        )}
      </TooltipTrigger>
      <TooltipPopup>{fullDate}</TooltipPopup>
    </Tooltip>
  );
}

/** Stable keys for entries that can repeat: the text plus how many times it has appeared. */
function keyed<T extends string | { readonly kind: string }>(entries: ReadonlyArray<T>) {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const text = typeof entry === "string" ? entry : JSON.stringify(entry);
    const count = seen.get(text) ?? 0;
    seen.set(text, count + 1);
    return { key: `${text}#${count}`, entry };
  });
}

const duetInk = (captain: Captain) =>
  captain.kind === "chorus" ? CHORUS_ACCENT : DUET_EMBLEM_ACCENT[captainEmblemOf(captain.avatar)];

/** The recap's own words: its new items, then controls for the rest. */
function RecapBody({
  environmentId,
  captain,
  content,
}: {
  environmentId: EnvironmentId;
  captain: Captain;
  content: string;
}) {
  const gt = useGT();
  const listId = useId();
  const restId = useId();
  const [expanded, setExpanded] = useState(false);
  const [restOpen, setRestOpen] = useState(false);
  const newSection = captainDigestNewSection(content);
  const brief = newSection ?? content.trim();
  const rest = captainDigestRest(content);
  const entries = captainBriefItems(brief, { boldLabels: captain.kind === "chorus" });
  const { visible, collapsible, hiddenCount } = captainBriefVisible(entries, expanded, 2);

  const controls =
    collapsible || rest !== "" ? (
      <div className="-ms-2 flex flex-wrap gap-1">
        {collapsible ? (
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => setExpanded((open) => !open)}
          >
            {expanded ? <T>Show fewer</T> : gt`Show ${{ count: hiddenCount }} more`}
          </Button>
        ) : null}
        {rest !== "" ? (
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            aria-expanded={restOpen}
            aria-controls={restId}
            onClick={() => setRestOpen((open) => !open)}
          >
            {restOpen ? <T>Hide the rest of the digest</T> : <T>Rest of the digest</T>}
          </Button>
        ) : null}
      </div>
    ) : null;

  return (
    <>
      {newSection === "" ? (
        <Text variant="body" tone="muted" render={<p />}>
          <T>Nothing new since the last recap.</T>
        </Text>
      ) : (
        <ul role="list" id={listId} className="flex flex-col gap-2.5">
          {keyed(visible).map(({ key, entry }) =>
            entry.kind === "label" ? (
              <li key={key} className="pt-1 first:pt-0">
                <Text variant="meta" tone="muted" render={<h4 />}>
                  {entry.text}
                </Text>
              </li>
            ) : (
              <li key={key} data-duet-brief-item="" className="min-w-0">
                {/* The links stay where the Duet wrote them, at the end of their sentence. */}
                <ChatMarkdown
                  text={[entry.markdown, ...entry.references].join(" ")}
                  cwd={undefined}
                  environmentId={environmentId}
                  className="text-body leading-relaxed"
                />
              </li>
            ),
          )}
        </ul>
      )}
      {controls}
      {restOpen && rest !== "" ? (
        <div id={restId} data-duet-brief-rest="" className="pt-2">
          <ChatMarkdown
            text={rest}
            cwd={undefined}
            environmentId={environmentId}
            className="text-body leading-relaxed text-muted-foreground"
          />
        </div>
      ) : null}
    </>
  );
}

/** One Duet's recap as a note signed with its emblem and name, which open its conversation. */
function RecapNote({
  environmentId,
  captain,
  working,
  document,
  now,
  onOpenCaptain,
  children,
}: MorningBriefDuet & {
  document: CaptainDocument | undefined;
  now: Date;
  onOpenCaptain: OpenCaptain;
  children: ReactNode;
}) {
  const gt = useGT();
  const nameId = useId();
  return (
    <article
      data-duet-brief=""
      style={{ "--duet-ink": duetInk(captain) } as CSSProperties}
      aria-labelledby={nameId}
      className="flex min-w-0 flex-col gap-1"
    >
      <header className="-ms-2 flex min-w-0 items-center gap-1">
        <ContentButton
          variant="inset-row-multiline"
          data-duet-brief-signature=""
          aria-label={gt`Open ${{ name: captain.name }}'s conversation`}
          onClick={() => onOpenCaptain(environmentId, captain)}
          className="w-auto min-w-0"
        >
          <CaptainAvatar
            avatar={captain.avatar}
            kind={captain.kind}
            size="editorPicker"
            state={working ? "working" : "idle"}
          />
          <Text variant="label" emphasis truncate id={nameId}>
            {captain.name}
          </Text>
        </ContentButton>
        {document === undefined ? null : <Freshness updatedAt={document.updatedAt} now={now} />}
      </header>
      <div data-duet-brief-body="" className="flex min-w-0 flex-col gap-1.5">
        {children}
      </div>
    </article>
  );
}

/** A recap from today or yesterday, or one still loading or failing to load. */
function MorningBrief({
  environmentId,
  captain,
  working,
  now,
  onOpenCaptain,
}: MorningBriefDuet & { now: Date; onOpenCaptain: OpenCaptain }) {
  const details = useCaptains(environmentId, captain.id);
  const document = captainDocument(details.data, captain.id, "DIGEST.md");
  const content = document?.content ?? "";
  const loading = details.data === null && details.error === null;
  if (!loading && details.error === null && content.trim() === "") return null;
  if (
    document !== undefined &&
    details.error === null &&
    briefDay(document.updatedAt, now) === "older"
  )
    return null;
  return (
    <li className="min-w-0">
      <RecapNote
        environmentId={environmentId}
        captain={captain}
        working={working}
        document={details.error === null ? document : undefined}
        now={now}
        onOpenCaptain={onOpenCaptain}
      >
        {loading ? (
          <Text variant="body" tone="muted" render={<p />}>
            <T>Loading the recap…</T>
          </Text>
        ) : details.error !== null ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Text variant="body" tone="muted" render={<p />}>
              <T>The recap could not be loaded.</T>
            </Text>
            <Button type="button" variant="ghost-muted" size="xs" onClick={details.refresh}>
              <T>Retry</T>
            </Button>
          </div>
        ) : (
          <RecapBody environmentId={environmentId} captain={captain} content={content} />
        )}
      </RecapNote>
    </li>
  );
}

/** A recap older than yesterday: a pill with its day that opens the note below the strip. */
function OlderRecap({
  environmentId,
  captain,
  working,
  now,
  onOpenCaptain,
}: MorningBriefDuet & { now: Date; onOpenCaptain: OpenCaptain }) {
  const noteId = useId();
  const [open, setOpen] = useState(false);
  const details = useCaptains(environmentId, captain.id);
  const document = captainDocument(details.data, captain.id, "DIGEST.md");
  if (details.data === null || details.error !== null || document === undefined) return null;
  if (document.content.trim() === "" || briefDay(document.updatedAt, now) !== "older") return null;
  return (
    <>
      <Button
        type="button"
        variant="quiet-pill"
        size="sm"
        data-duet-brief-older=""
        aria-expanded={open}
        aria-controls={noteId}
        onClick={() => setOpen(!open)}
      >
        <CaptainAvatar avatar={captain.avatar} kind={captain.kind} size="row" state="idle" />
        {captain.name}
        <Freshness updatedAt={document.updatedAt} now={now} />
      </Button>
      {open ? (
        <div id={noteId} data-duet-brief-older-note="" className="order-last basis-full pt-3">
          <RecapNote
            environmentId={environmentId}
            captain={captain}
            working={working}
            document={document}
            now={now}
            onOpenCaptain={onOpenCaptain}
          >
            <RecapBody environmentId={environmentId} captain={captain} content={document.content} />
          </RecapNote>
        </div>
      ) : null}
    </>
  );
}

function MissingBriefPill({
  environmentId,
  captain,
  onOpenCaptain,
}: Omit<MorningBriefDuet, "working"> & { onOpenCaptain: OpenCaptain }) {
  const gt = useGT();
  const details = useCaptains(environmentId, captain.id);
  const document = captainDocument(details.data, captain.id, "DIGEST.md");
  if (details.data === null || details.error !== null) return null;
  if ((document?.content ?? "").trim() !== "") return null;
  return (
    <Button
      type="button"
      variant="quiet-pill"
      size="sm"
      data-duet-brief-missing-duet=""
      aria-label={gt`Set up the recap for ${{ name: captain.name }}`}
      onClick={() => {
        openThreadDetails(scopeThreadRef(environmentId, captain.primaryThreadId));
        onOpenCaptain(environmentId, captain);
      }}
    >
      <CaptainAvatar avatar={captain.avatar} kind={captain.kind} size="row" state="idle" />
      {captain.name}
    </Button>
  );
}

/**
 * Today's and yesterday's recaps as signed notes, then two quiet strips: older recaps that open
 * in place and the Duets without one.
 */
export function MorningBriefs({
  duets,
  now,
  onOpenCaptain,
}: {
  duets: ReadonlyArray<MorningBriefDuet>;
  now: Date;
  onOpenCaptain: OpenCaptain;
}) {
  const key = (duet: MorningBriefDuet) => `${duet.environmentId}:${duet.captain.id}`;
  return (
    <div className="@container/briefs flex min-w-0 flex-col gap-5">
      <ol
        role="list"
        data-duet-briefs=""
        className="grid items-start gap-x-14 gap-y-7 empty:hidden @min-[60rem]/briefs:grid-cols-2"
      >
        {duets.map((duet) => (
          <MorningBrief key={key(duet)} {...duet} now={now} onOpenCaptain={onOpenCaptain} />
        ))}
      </ol>
      <div data-duet-briefs-strip="older" className="flex flex-wrap items-center gap-2">
        <Text variant="meta" tone="muted" render={<h4 className="me-1" />}>
          <T>Earlier</T>
        </Text>
        {duets.map((duet) => (
          <OlderRecap key={key(duet)} {...duet} now={now} onOpenCaptain={onOpenCaptain} />
        ))}
      </div>
      <div data-duet-briefs-strip="missing" className="flex flex-wrap items-center gap-2">
        <Text variant="meta" tone="muted" render={<h4 className="me-1" />}>
          <T>No recap yet</T>
        </Text>
        {duets.map(({ environmentId, captain }) => (
          <MissingBriefPill
            key={`${environmentId}:${captain.id}`}
            environmentId={environmentId}
            captain={captain}
            onOpenCaptain={onOpenCaptain}
          />
        ))}
        <Text variant="meta" tone="muted" render={<p className="ms-1" />}>
          <T>Turn on the recap in Tasks → Scheduled.</T>
        </Text>
      </div>
    </div>
  );
}
