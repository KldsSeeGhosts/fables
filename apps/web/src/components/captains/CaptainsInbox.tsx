import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  withCaptainAssignmentInboxItems,
  captainAssignmentFinishedMs,
  captainAssignmentStateLabel,
  captainResultsAwaitingReview,
  type CaptainActivity,
  type CaptainAssignmentCard,
  type CaptainAssignmentIndex,
  type CaptainOverviewWork,
  laterCaptainNeedsYou,
  nextCaptainAttentionCursor,
  captainInboxItems,
  captainOverviewAssignments,
  captainRecentlyFinishedTasks,
  captainOverviewSources,
  captainOverviewWork,
  captainThreadActivity,
  duetRowStatus,
  partitionCaptainOverview,
  summarizeCaptainOverview,
  type CaptainInboxItem,
} from "@t3tools/client-runtime/state/captains";
import {
  captainTaskActivityMs,
  captainSubagentTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { captainEmblemOf } from "@t3tools/client-runtime/state/captain-palette";
import { CHORUS_ACCENT, DUET_EMBLEM_ACCENT } from "@t3tools/client-runtime/state/night-sky";
import type {
  Captain,
  CaptainAssignmentsPage,
  EnvironmentId,
  FleetChorusHome,
  OrchestrationV2Subagent,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { msg, T, useGT, useLocale, useMessages, plural, part } from "gt-react";
import {
  ChevronDownIcon,
  GitForkIcon,
  MessageCircleQuestionIcon,
  PlusIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useId, useState, type CSSProperties, type ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useTimeOfDayGreeting } from "../chat/ChatHero";
import { duetTurnFailed, resolveDuetOrbState } from "../chat/duetStatus.logic";
import {
  RelativeTimeLabel,
  SIDEBAR_STATUSES,
  SidebarStatusLabel,
} from "../sidebar/SidebarThreadRow";
import { Button, ContentButton } from "../ui/button";
import { Text } from "../ui/text";
import { ApprovalBoundaryCard } from "./ApprovalBoundaryCard";
import { CaptainAvatar } from "./CaptainAvatar";
import { useDuetNavigation } from "../../hooks/useDuetNavigation";
import { CaptainAssignmentDetails } from "./CaptainAssignmentDetails";
import { useCaptainAssignments, type CaptainChannelEnvironment } from "./captainsDirectory";
import {
  OverviewFinishedTaskRow,
  OverviewWorkRow,
  overviewWorkKey,
  useOverviewDelegations,
} from "./CaptainsOverviewTasks";
import { cn } from "../../lib/utils";
import { MorningBriefs } from "./MorningBriefs";
import "./CaptainsInbox.css";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { useFocusSolo, useSoloInbox } from "../../state/soloInbox";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

/** Captains whose delegated tasks the page subscribes to; the rest show only local activity. */
const DETAILED_CAPTAINS = 3;

const FINISHED_LIMIT = 5;

/** Tasks one card shows before it folds the rest behind a row that opens them in place. */
const CARD_TASK_LIMIT = 6;

function DuetSection({
  title,
  count,
  partial = false,
  children,
}: {
  title: ReactNode;
  count?: number;
  /** The count is a lower bound: a server left some of it unloaded. */
  partial?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline gap-2">
        <Text variant="label" emphasis render={<h3 />}>
          {title}
        </Text>
        {count !== undefined && count > 0 ? (
          <Text variant="meta" tone="muted" numeric>
            {partial ? `${count}+` : count}
          </Text>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function ReviewCard({ assignment }: { assignment: CaptainAssignmentCard }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <Text variant="body" render={<p />}>
        {assignment.title}
      </Text>
      <CaptainAssignmentDetails assignment={assignment} />
    </div>
  );
}

function LaterNeedsYou({
  environmentId,
  cursor: start,
  live,
  liveRequests,
  captainOf,
  onReview,
}: {
  environmentId: EnvironmentId;
  cursor: NonNullable<CaptainAssignmentsPage["nextCursor"]>;
  live: CaptainAssignmentIndex | null;
  liveRequests: ReadonlyArray<CaptainInboxItem>;
  captainOf: (environmentId: EnvironmentId, captainId: Captain["id"]) => Captain | undefined;
  onReview: (threadRef: ScopedThreadRef, request: string | null) => void;
}) {
  const [cursor, setCursor] = useState<typeof start | null>(null);
  const [loaded, setLoaded] = useState<ReadonlyArray<CaptainAssignmentsPage>>([]);
  const query = useEnvironmentQuery(
    cursor === null
      ? null
      : serverEnvironment.captainAssignmentsPage({ environmentId, input: { cursor } }),
  );
  const current = cursor === null ? null : query.data;
  const pages = current === null ? loaded : [...loaded, current];
  const { requests, reviews } = laterCaptainNeedsYou(environmentId, pages, live, liveRequests);
  const next = nextCaptainAttentionCursor(
    cursor,
    cursor === null ? start : (current?.nextCursor ?? null),
  );
  const more = () => {
    if (query.error !== null) {
      query.refresh();
      return;
    }
    if (next === null) return;
    setLoaded(pages);
    setCursor(next);
  };
  return (
    <>
      {requests.map((item) => (
        <CaptainInboxCard
          key={`${item.kind}:${item.threadRef.environmentId}:${item.threadRef.threadId}`}
          item={item}
          captain={captainOf(item.environmentId, item.captainId)}
          onReview={onReview}
        />
      ))}
      {reviews.map((assignment) => (
        <ReviewCard key={assignment.cardKey} assignment={assignment} />
      ))}
      {next !== null || query.isPending || query.error !== null ? (
        <div className="col-span-full">
          <Button variant="secondary" size="sm" disabled={query.isPending} onClick={more}>
            {query.error === null ? <T>Show older results</T> : <T>Try again</T>}
          </Button>
        </div>
      ) : null}
    </>
  );
}

/** One request waiting on the user, from a Captain's conversation or its delegated thread. */
function CaptainInboxCard({
  item,
  captain,
  onReview,
}: {
  item: CaptainInboxItem;
  captain: Captain | undefined;
  onReview: (threadRef: ScopedThreadRef, request: string | null) => void;
}) {
  const gt = useGT();
  // A worker on another machine opens like a Tasks row: in place when reachable, else read
  // through the Duet host's link, where it offers to connect.
  const remote = item.environmentId !== item.threadRef.environmentId && captain !== undefined;
  const linked = useLinkedThreadOpener(
    scopeThreadRef(item.environmentId, captain?.primaryThreadId ?? item.threadRef.threadId),
    remote ? { ...item.threadRef, label: item.title } : undefined,
    item.title,
  );
  const parent = scopeThreadRef(
    item.environmentId,
    captain?.primaryThreadId ?? item.threadRef.threadId,
  );
  const focus = useFocusSolo(parent);
  const review = () => {
    if (captain && item.decisionTarget) {
      focus({ target: item.decisionTarget });
      onReview(parent, null);
      return;
    }
    if (linked?.mode === "linked") linked.open("main");
    else onReview(item.threadRef, item.requestId);
  };
  const [icon, label] =
    item.kind === "approval"
      ? [<ShieldAlertIcon key="icon" />, gt`Approval requested`]
      : item.kind === "input"
        ? [<MessageCircleQuestionIcon key="icon" />, gt`Question waiting`]
        : [<GitForkIcon key="icon" />, gt`Delegation request`];
  return (
    <ApprovalBoundaryCard.Root aria-label={gt`${{ kind: label }}: ${{ title: item.title }}`}>
      <ApprovalBoundaryCard.Header
        icon={icon}
        attribution={
          captain ? (
            <>
              <CaptainAvatar
                avatar={captain.avatar}
                kind={captain.kind}
                size="chip"
                state="waiting"
              />
              <span className="truncate">{captain.name}</span>
            </>
          ) : null
        }
      >
        <Text variant="meta" tone="muted">
          {label}
        </Text>
      </ApprovalBoundaryCard.Header>
      <ApprovalBoundaryCard.Title>{item.title}</ApprovalBoundaryCard.Title>
      {item.isChild ? (
        <ApprovalBoundaryCard.Detail>
          {gt`Delegated by ${{ name: captain?.name ?? gt`a Duet` }}`}
        </ApprovalBoundaryCard.Detail>
      ) : null}
      <ApprovalBoundaryCard.Actions>
        <Button size="sm" onClick={review}>
          <T>Review</T>
        </Button>
      </ApprovalBoundaryCard.Actions>
    </ApprovalBoundaryCard.Root>
  );
}

type OverviewDuet = {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly label: string;
  readonly captain: Captain;
  readonly activity: CaptainActivity;
  readonly overview: ReturnType<typeof captainOverviewAssignments>;
  readonly delegations: ReadonlyArray<OrchestrationV2Subagent>;
  readonly work: CaptainOverviewWork;
};

function duetOrbState(row: OverviewDuet, waiting: boolean) {
  return resolveDuetOrbState({
    connected: row.connected,
    attention: row.activity.attention,
    runtimeActive: row.work.conversationWorking,
    backgroundTasks: row.work.background.length,
    activeChildren: waiting ? 0 : row.work.running.length,
    failed: duetTurnFailed(row.activity.primary?.latestRun),
  });
}

function duetInk(captain: Captain) {
  return captain.kind === "chorus"
    ? CHORUS_ACCENT
    : DUET_EMBLEM_ACCENT[captainEmblemOf(captain.avatar)];
}

/**
 * One Duet's open work as a card tinted with its emblem's ink: its header opens the
 * conversation, its tasks open where they run.
 */
function DuetWorkGroup({
  row,
  lane,
  nowMs,
  onOpenThread,
}: {
  readonly row: OverviewDuet;
  readonly lane: "in-flight" | "waiting";
  readonly nowMs: number;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const activityId = useId();
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  const { environmentId, captain, work } = row;
  const waiting = lane === "waiting";
  const state = duetOrbState(row, waiting);
  const parent = scopeThreadRef(environmentId, captain.primaryThreadId);
  const tasks = waiting ? work.waiting : [...work.running, ...work.open];
  const hiddenCount = Math.max(0, tasks.length - CARD_TASK_LIMIT);
  const visible = expanded ? tasks : tasks.slice(0, CARD_TASK_LIMIT);
  const count = waiting
    ? work.waiting.length > 0
      ? gt`${plural({ count: work.waiting.length }, { one: part`${{ count: work.waiting.length }} waiting to start`, other: part`${{ count: work.waiting.length }} waiting to start` })}`
      : null
    : work.running.length > 0
      ? gt`${{ count: work.running.length }} running`
      : null;
  const offline = row.connected
    ? null
    : gt({ context: "Duet status: its machine is unreachable" })`Offline`;
  const status = [count, offline].filter(Boolean).join(", ");
  // Background work is counted, never quoted: its descriptions are the raw shell commands the
  // agents ran, which buried the tasks they belong to.
  const backgroundCount = work.background.length;
  const backgroundJobs =
    backgroundCount === 0
      ? null
      : gt`${plural({ count: backgroundCount }, { one: part`${{ count: backgroundCount }} background job`, other: part`${{ count: backgroundCount }} background jobs` })}`;
  // A Duet can hold a turn and leave work running behind it, so the count stays beside the word.
  const conversation = waiting
    ? work.conversationQueued
      ? captainAssignmentStateLabel("source_queued", messages)
      : null
    : work.conversationWorking
      ? gt`Working in conversation`
      : null;
  const background = waiting ? null : backgroundJobs;
  const activity = conversation ?? background;
  return (
    <li
      className={cn("flex min-w-0 flex-col gap-0.5 rounded-xl border", waiting ? "p-1" : "p-1.5")}
      data-duet-overview-group={lane}
      data-duet-lane-attention={row.activity.attention > 0 ? "" : undefined}
      style={{ "--duet-ink": duetInk(captain) } as CSSProperties}
    >
      <ContentButton
        variant="inset-row-multiline"
        aria-label={
          status === ""
            ? gt`Open ${{ name: captain.name }}`
            : gt`Open ${{ name: captain.name }}, ${{ status }}`
        }
        aria-describedby={activity === null ? undefined : activityId}
        onClick={() => onOpenThread(parent)}
        data-duet-overview-header={waiting ? "waiting" : "active"}
        className="grid w-full grid-cols-[auto_minmax(0,1fr)] items-center"
      >
        <CaptainAvatar
          avatar={captain.avatar}
          kind={captain.kind}
          size={waiting ? "sidebar" : "hero"}
          captainId={captain.id}
          state={state}
          className="row-span-2"
        />
        <span className="flex min-w-0 items-baseline gap-x-2">
          <Text
            variant={waiting ? "label" : "title"}
            emphasis={waiting}
            render={<span className="min-w-0 break-words" />}
          >
            {captain.name}
          </Text>
          {offline === null ? null : (
            <Text variant="meta" tone="muted">
              {offline}
            </Text>
          )}
          {count === null ? null : (
            <Text
              variant="meta"
              numeric
              tone={waiting ? "muted" : "inherit"}
              render={
                <span
                  data-duet-overview-count={waiting ? "waiting" : "working"}
                  className={cn("ms-auto shrink-0", !waiting && "text-(--duet-working-text)")}
                />
              }
            >
              {count}
            </Text>
          )}
        </span>
        {activity === null ? null : (
          <Text
            variant="meta"
            tone="muted"
            render={<span id={activityId} className="col-start-2 flex min-w-0 flex-wrap gap-x-2" />}
          >
            {conversation === null ? null : (
              <span
                className={cn(
                  "min-w-0",
                  work.conversationWorking && !waiting && "text-(--duet-working-text)",
                )}
              >
                {conversation}
              </span>
            )}
            {/* Keeps the two labels apart in the header's accessible description. */}{" "}
            {background === null ? null : <span className="min-w-0">{background}</span>}
          </Text>
        )}
      </ContentButton>
      {tasks.length > 0 ? (
        <ul data-duet-overview-tasks="" id={listId} className="flex min-w-0 flex-col">
          {visible.map((task) => (
            <OverviewWorkRow
              key={overviewWorkKey(task)}
              parent={parent}
              task={task}
              nowMs={nowMs}
            />
          ))}
          {hiddenCount > 0 ? (
            <li>
              <ContentButton
                variant="inset-row-multiline"
                aria-expanded={expanded}
                aria-controls={listId}
                data-duet-overview-fold=""
                onClick={() => setExpanded((open) => !open)}
              >
                <ChevronDownIcon
                  aria-hidden
                  className={cn("size-3.5 transition-transform", expanded && "rotate-180")}
                />
                <Text variant="meta" tone="muted">
                  {expanded ? <T>Show fewer</T> : gt`Show ${{ count: hiddenCount }} more`}
                </Text>
              </ContentButton>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

/** A Duet with nothing under way: its emblem, name and last word, opening its conversation. */
function IdleDuet({ row, onOpen }: { readonly row: OverviewDuet; readonly onOpen: () => void }) {
  const gt = useGT();
  const message = useMessages();
  const { environmentId, captain, activity } = row;
  const state = duetOrbState(row, false);
  const rowStatus = duetRowStatus({ ...activity, working: false });
  const replyKind =
    rowStatus === "done" ||
    rowStatus === "failed" ||
    rowStatus === "approval" ||
    rowStatus === "input"
      ? rowStatus
      : null;
  const replyLabel = !row.connected
    ? gt({ context: "Duet status: its machine is unreachable" })`Offline`
    : replyKind === null
      ? null
      : message(SIDEBAR_STATUSES[replyKind]?.label ?? msg("Needs you"));
  const lastActiveAt = activity.primary?.updatedAt ?? null;
  return (
    <li className="min-w-0">
      <ContentButton
        variant="inset-row-multiline"
        data-duet-overview-idle=""
        aria-label={
          replyLabel !== null
            ? gt`Open ${{ name: captain.name }}, ${{ status: replyLabel }}`
            : gt`Open ${{ name: captain.name }}`
        }
        onClick={onOpen}
        className="w-auto max-w-full"
      >
        <CaptainAvatar
          avatar={captain.avatar}
          kind={captain.kind}
          size="chip"
          captainId={captain.id}
          state={state}
        />
        <span className="flex min-w-0 items-baseline gap-x-2">
          <Text variant="label" truncate>
            {captain.name}
          </Text>
          {!row.connected ? (
            <Text variant="meta" tone="muted">
              {replyLabel}
            </Text>
          ) : replyKind !== null ? (
            <SidebarStatusLabel
              environmentId={environmentId}
              compact
              kind={replyKind}
              label={replyLabel}
              workingStartedAt={null}
            />
          ) : lastActiveAt !== null ? (
            <Text variant="meta" tone="muted" numeric>
              <RelativeTimeLabel timestamp={lastActiveAt} />
            </Text>
          ) : null}
        </span>
      </ContentButton>
    </li>
  );
}

function SummaryStat({
  lit,
  tone,
  children,
}: {
  readonly lit: boolean;
  readonly tone: "working" | "needs-you";
  readonly children: ReactNode;
}) {
  return (
    <span
      data-duet-summary-stat={lit ? tone : undefined}
      className="inline-flex items-center gap-1.5 tabular-nums"
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current opacity-40" />
      {children}
    </span>
  );
}

/** What every Duet has waiting, running and recently done, laid out to read at a glance. */
export function CaptainsInbox({
  environments,
  chorusHome,
  shells: directoryShells,
  onOpenThread,
  onOpenCaptain,
  onCreate,
}: {
  environments: ReadonlyArray<CaptainChannelEnvironment>;
  chorusHome: FleetChorusHome | null;
  shells: ReadonlyArray<EnvironmentThreadShell>;
  onOpenThread: (threadRef: ScopedThreadRef, request?: string | null) => void;
  /** Opens a Captain's conversation. */
  onOpenCaptain: (environmentId: EnvironmentId, captain: Captain) => void;
  onCreate?: (() => void) | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const now = new Date(`${useNowMinute()}Z`);
  const nowMs = now.getTime();
  const hello = useTimeOfDayGreeting();
  const { connected, shells, assignments } = captainOverviewSources(
    useConnectedEnvironmentIds(),
    directoryShells,
    useCaptainAssignments(),
  );
  const duetNavigation = useDuetNavigation();
  const shellItems = captainInboxItems(environments, shells);
  const items = useSoloInbox(
    assignments,
    withCaptainAssignmentInboxItems(
      duetNavigation ? shellItems.filter(({ kind }) => kind !== "subagent-request") : shellItems,
      assignments,
    ),
  );
  const reviews = duetNavigation ? captainResultsAwaitingReview(assignments) : [];
  const attentionCount = items.length + reviews.length;
  const partial = duetNavigation ? (assignments?.partial ?? new Map()) : new Map();
  const captainOf = (environmentId: EnvironmentId, captainId: Captain["id"]) =>
    environments
      .find((environment) => environment.environmentId === environmentId)
      ?.captains.find((captain) => captain.id === captainId);
  const listed = environments
    .flatMap(({ environmentId, label, captains }) =>
      captains.flatMap((captain) =>
        captain.archivedAt === null &&
        (captain.kind !== "chorus" ||
          (chorusHome?.environmentId === environmentId &&
            chorusHome.threadId === captain.primaryThreadId))
          ? [
              {
                environmentId,
                connected: connected.has(environmentId),
                label,
                captain,
                activity: captainThreadActivity(environmentId, captain, shells),
                overview: captainOverviewAssignments(
                  assignments,
                  environmentId,
                  captain.id,
                  FINISHED_LIMIT,
                ),
              },
            ]
          : [],
      ),
    )
    .toSorted(
      (a, b) =>
        Number(b.captain.kind === "chorus") - Number(a.captain.kind === "chorus") ||
        Number(b.activity.attention > 0) - Number(a.activity.attention > 0) ||
        Number(b.activity.working) - Number(a.activity.working) ||
        b.captain.updatedAt.localeCompare(a.captain.updatedAt),
    );
  // Servers without assignment summaries show linked work from a few Duets' conversations only.
  const detailed = listed
    .filter((row) => row.connected && row.overview === null)
    .slice(0, DETAILED_CAPTAINS);
  const parentOf = (index: number) => {
    const row = detailed[index];
    return row === undefined
      ? null
      : scopeThreadRef(row.environmentId, row.captain.primaryThreadId);
  };
  const delegations = useOverviewDelegations([parentOf(0), parentOf(1), parentOf(2)]);
  const active: OverviewDuet[] = listed.map((row) => {
    const detailIndex = detailed.indexOf(row);
    const rowDelegations = detailIndex < 0 ? [] : (delegations[detailIndex] ?? []);
    return {
      ...row,
      delegations: rowDelegations,
      work: captainOverviewWork({
        primary: row.activity.primary,
        children: row.activity.children,
        assignments: row.overview?.inFlight ?? null,
        delegations: rowDelegations,
      }),
    };
  });
  const summary = summarizeCaptainOverview(active.map(({ work }) => work));
  const { inFlight, waiting, idle } = partitionCaptainOverview(active, ({ work }) => work);
  const showNeedsYou = attentionCount > 0 || partial.size > 0;
  const [showOlder, setShowOlder] = useState(false);
  const finished = active
    .flatMap((row) => {
      const tasks =
        row.overview?.finished ?? captainRecentlyFinishedTasks(row.delegations, FINISHED_LIMIT);
      return tasks.map((task) => ({
        row,
        task,
        time:
          "cardKey" in task
            ? captainAssignmentFinishedMs(task)
            : captainTaskActivityMs({ status: captainSubagentTaskStatus(task), subagent: task }),
      }));
    })
    .sort((a, b) => b.time - a.time);
  const recent = finished
    .filter(({ time }) => nowMs - time < 7 * 86_400_000)
    .slice(0, FINISHED_LIMIT);
  const visible = showOlder ? finished : recent;
  const openDuet = (row: OverviewDuet) =>
    onOpenThread(scopeThreadRef(row.environmentId, row.captain.primaryThreadId));

  return (
    <div className="mx-auto flex w-full max-w-[100rem] flex-col gap-4 px-4 pt-3 pb-16 sm:px-6 lg:px-8">
      <header className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <Text variant="display" render={<h2 />}>
            {hello}
          </Text>
          <Text variant="meta" tone="muted" render={<p />}>
            {new Intl.DateTimeFormat(locale, {
              weekday: "long",
              month: "long",
              day: "numeric",
            }).format(now)}
          </Text>
        </div>
        <p
          data-duet-overview-summary=""
          className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted-foreground sm:ms-auto"
        >
          <SummaryStat lit={summary.duetsWorking > 0} tone="working">
            {gt`${plural({ count: summary.duetsWorking }, { one: part`${{ count: summary.duetsWorking }} Duet working`, other: part`${{ count: summary.duetsWorking }} Duets working` })}`}
          </SummaryStat>
          <SummaryStat lit={summary.tasksRunning > 0} tone="working">
            {gt`${plural({ count: summary.tasksRunning }, { one: part`${{ count: summary.tasksRunning }} task running`, other: part`${{ count: summary.tasksRunning }} tasks running` })}`}
          </SummaryStat>
          <SummaryStat lit={showNeedsYou} tone="needs-you">
            {partial.size > 0
              ? gt`${{ count: attentionCount }}+ need you`
              : gt`${plural({ count: attentionCount }, { one: part`${{ count: attentionCount }} needs you`, other: part`${{ count: attentionCount }} need you` })}`}
          </SummaryStat>
        </p>
        {onCreate ? (
          <Button variant="quiet-pill" size="sm" onClick={onCreate}>
            <PlusIcon aria-hidden />
            <T>New Duet</T>
          </Button>
        ) : null}
      </header>

      {showNeedsYou ? (
        <DuetSection title=<T>Needs you</T> count={attentionCount} partial={partial.size > 0}>
          <div className="grid items-start gap-2 @min-[48rem]/duets-page:grid-cols-2 @min-[76rem]/duets-page:grid-cols-3">
            {items.map((item) => (
              <CaptainInboxCard
                key={`${item.kind}:${item.threadRef.environmentId}:${item.threadRef.threadId}`}
                item={item}
                captain={captainOf(item.environmentId, item.captainId)}
                onReview={onOpenThread}
              />
            ))}
            {reviews.map((assignment) => (
              <ReviewCard key={assignment.cardKey} assignment={assignment} />
            ))}
            {[...partial].map(([environmentId, cursor]) => (
              <LaterNeedsYou
                key={environmentId}
                environmentId={environmentId}
                cursor={cursor}
                live={assignments}
                liveRequests={items}
                captainOf={captainOf}
                onReview={onOpenThread}
              />
            ))}
          </div>
        </DuetSection>
      ) : null}

      {active.length === 0 ? (
        <Text variant="body" tone="muted" render={<p />}>
          <T>No Duets yet. Create one to delegate work and get recaps.</T>
        </Text>
      ) : (
        <>
          <DuetSection title=<T>In flight</T> count={inFlight.length}>
            {inFlight.length === 0 ? (
              <Text variant="body" tone="muted" render={<p />}>
                <T>No Duet is working right now.</T>
              </Text>
            ) : (
              <ul className="grid items-start gap-3 @min-[40rem]/duets-page:grid-cols-2 @min-[62rem]/duets-page:grid-cols-3">
                {inFlight.map((row) => (
                  <DuetWorkGroup
                    key={`${row.environmentId}:${row.captain.id}`}
                    row={row}
                    lane="in-flight"
                    nowMs={nowMs}
                    onOpenThread={onOpenThread}
                  />
                ))}
              </ul>
            )}
          </DuetSection>

          {waiting.length > 0 ? (
            <DuetSection title=<T>Waiting to start</T> count={summary.tasksWaiting}>
              <ul className="grid items-start gap-3 @min-[40rem]/duets-page:grid-cols-2 @min-[62rem]/duets-page:grid-cols-3">
                {waiting.map((row) => (
                  <DuetWorkGroup
                    key={`${row.environmentId}:${row.captain.id}`}
                    row={row}
                    lane="waiting"
                    nowMs={nowMs}
                    onOpenThread={onOpenThread}
                  />
                ))}
              </ul>
            </DuetSection>
          ) : null}

          {idle.length > 0 ? (
            <DuetSection title=<T>Idle</T> count={idle.length}>
              <ul className="flex flex-wrap gap-2" aria-label={gt`Idle Duets`}>
                {idle.map((row) => (
                  <IdleDuet
                    key={`${row.environmentId}:${row.captain.id}`}
                    row={row}
                    onOpen={() => openDuet(row)}
                  />
                ))}
              </ul>
            </DuetSection>
          ) : null}
        </>
      )}

      <div className="flex flex-col gap-7 border-t border-(--duet-hairline) pt-6">
        <DuetSection title=<T>Recently finished</T>>
          {visible.length === 0 ? (
            <Text variant="body" tone="muted" render={<p />}>
              <T>No delegated tasks finished recently.</T>
            </Text>
          ) : (
            <ul data-duet-finished="" className="grid min-w-0">
              {visible.map(({ row: { environmentId, captain }, task }) => (
                <OverviewFinishedTaskRow
                  key={`${environmentId}:${captain.id}:${"cardKey" in task ? task.cardKey : task.id}`}
                  parent={scopeThreadRef(environmentId, captain.primaryThreadId)}
                  task={task}
                  owner={captain}
                  nowMs={nowMs}
                />
              ))}
            </ul>
          )}
          {recent.length < finished.length && (
            <Button
              variant="ghost-muted"
              size="xs"
              className="self-start"
              aria-expanded={showOlder}
              onClick={() => setShowOlder(!showOlder)}
            >
              {showOlder ? <T>Show fewer</T> : <T>Show older tasks</T>}
            </Button>
          )}
        </DuetSection>

        <DuetSection title=<T>Recaps</T>>
          {active.length > 0 ? (
            <MorningBriefs
              duets={active.map(({ environmentId, captain, work }) => ({
                environmentId,
                captain,
                working: work.working,
              }))}
              now={now}
              onOpenCaptain={onOpenCaptain}
            />
          ) : (
            <Text variant="body" tone="muted" render={<p />}>
              <T>Create a Duet to delegate work and get recaps.</T>
            </Text>
          )}
        </DuetSection>
      </div>
    </div>
  );
}
