import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  withCaptainAssignmentInboxItems,
  captainAssignmentState,
  captainResultsAwaitingReview,
  captainAssignmentTaskStatus,
  type CaptainAssignmentCard,
  type CaptainAssignmentIndex,
  laterCaptainNeedsYou,
  nextCaptainAttentionCursor,
  captainInboxItems,
  captainOverviewAssignments,
  captainThreadActivity,
  duetRowStatus,
  type CaptainInboxItem,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  Captain,
  CaptainAssignmentsPage,
  EnvironmentId,
  FleetChorusHome,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { GitForkIcon, MessageCircleQuestionIcon, PlusIcon, ShieldAlertIcon } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useTimeOfDayGreeting } from "../chat/ChatHero";
import { duetTurnFailed, resolveDuetOrbState } from "../chat/duetStatus.logic";
import { SIDEBAR_STATUSES, SidebarStatusLabel } from "../sidebar/SidebarThreadRow";
import { Button, ContentButton } from "../ui/button";
import { Text } from "../ui/text";
import { ApprovalBoundaryCard } from "./ApprovalBoundaryCard";
import { CaptainAvatar } from "./CaptainAvatar";
import { useDuetNavigation } from "../../hooks/useDuetNavigation";
import { CaptainAssignmentDetails } from "./CaptainAssignmentDetails";
import { useCaptainAssignments, type CaptainChannelEnvironment } from "./captainsDirectory";
import {
  OverviewAssignmentRows,
  OverviewFinishedTaskRows,
  OverviewLocalTaskRows,
  OverviewRemoteActiveTaskRows,
  OverviewTaskList,
  useOverviewRemoteTaskCounts,
} from "./CaptainsOverviewTasks";
import { MorningBriefs } from "./MorningBriefs";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

/** Captains whose delegated tasks the page subscribes to; the rest show only local activity. */
const DETAILED_CAPTAINS = 3;

const FINISHED_PER_CAPTAIN = 3;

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
    <section className="space-y-3 border-t border-border pt-6 first:border-t-0 first:pt-0">
      <div className="flex items-baseline gap-2">
        <Text variant="title" render={<h3 />}>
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
        <div>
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
  const review = () => {
    if (linked?.mode === "linked") linked.open("main");
    else onReview(item.threadRef, item.requestId);
  };
  const [icon, label] =
    item.kind === "approval"
      ? [<ShieldAlertIcon key="icon" />, gt("Approval requested")]
      : item.kind === "input"
        ? [<MessageCircleQuestionIcon key="icon" />, gt("Question waiting")]
        : [<GitForkIcon key="icon" />, gt("Delegation request")];
  return (
    <ApprovalBoundaryCard.Root
      aria-label={gt("{kind}: {title}", { kind: label, title: item.title })}
    >
      <ApprovalBoundaryCard.Header
        icon={icon}
        attribution={
          captain ? (
            <>
              <CaptainAvatar
                avatar={captain.avatar}
                kind={captain.kind}
                size="picker"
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
          {gt("Delegated by {name}", {
            name: captain?.name ?? gt("a Duet"),
          })}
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

function blocked(thread: EnvironmentThreadShell) {
  return (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null
  );
}

function DuetOverviewCard({
  environmentId,
  captain,
  primary,
  activeThreads,
  assignments,
  attention,
  working,
  includeRemoteCounts,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly primary: EnvironmentThreadShell | undefined;
  readonly activeThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly assignments: ReadonlyArray<CaptainAssignmentCard> | null;
  readonly attention: number;
  readonly working: boolean;
  readonly includeRemoteCounts: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const message = useMessages();
  const environment = useEnvironment(environmentId);
  const remoteCounts = useOverviewRemoteTaskCounts(
    assignments === null && includeRemoteCounts
      ? scopeThreadRef(environmentId, captain.primaryThreadId)
      : null,
  );
  const assignmentStatuses = assignments?.map((assignment) =>
    captainAssignmentTaskStatus(captainAssignmentState(assignment)),
  );
  const runningCount =
    assignmentStatuses?.filter((status) => status === "working").length ??
    activeThreads.filter((thread) => !blocked(thread)).length + remoteCounts.running;
  const waitingCount =
    assignmentStatuses?.filter((status) => status === "needs-input").length ??
    activeThreads.filter(blocked).length + remoteCounts.waiting;
  const latestTask =
    assignments === null
      ? activeThreads.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
      : assignments[0];
  const rowStatus = duetRowStatus({
    primary,
    attention: attention + waitingCount,
    working: working || runningCount > 0,
  });
  const replyKind = rowStatus === "done" || rowStatus === "failed" ? rowStatus : null;
  const replyLabel = replyKind === null ? null : message(SIDEBAR_STATUSES[replyKind].label);
  const status =
    latestTask?.title ??
    (attention > 0
      ? gt("A request is waiting in conversation")
      : working
        ? gt("Working in conversation")
        : rowStatus === "done"
          ? gt("Finished a reply you haven't seen")
          : rowStatus === "failed"
            ? null
            : gt("No active work"));
  const state = resolveDuetOrbState({
    connected: environment === null || environment.connection.phase === "connected",
    attention: attention + waitingCount,
    runtimeActive: working,
    backgroundTasks: 0,
    activeChildren: runningCount,
    failed: duetTurnFailed(primary?.latestRun),
  });
  return (
    <li className="min-w-0">
      <ContentButton
        variant="selection-card"
        data-duet-overview-card=""
        aria-label={
          replyLabel !== null
            ? gt("Open {name}, {status}", { name: captain.name, status: replyLabel })
            : gt("Open {name}", { name: captain.name })
        }
        onClick={onOpen}
        className="h-full w-full"
      >
        <span className="flex h-full w-full items-start gap-4 p-4">
          <span className="pt-0.5">
            <CaptainAvatar
              avatar={captain.avatar}
              kind={captain.kind}
              size="hero"
              state={state}
              animateOnMount
            />
          </span>
          <span className="grid min-w-0 flex-1 gap-1.5">
            <span className="grid min-w-0">
              <span className="flex min-w-0 items-center gap-2">
                <Text variant="label" truncate>
                  {captain.name}
                </Text>
              </span>
              {captain.role ? (
                <Text variant="meta" tone="muted" truncate>
                  {captain.role}
                </Text>
              ) : null}
            </span>
            {status === null ? null : (
              <Text variant="body" tone="muted" truncate>
                {status}
              </Text>
            )}
            {runningCount > 0 || waitingCount > 0 || replyKind !== null ? (
              <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-meta">
                {replyKind !== null ? (
                  <SidebarStatusLabel
                    environmentId={environmentId}
                    compact
                    kind={replyKind}
                    label={replyLabel}
                    workingStartedAt={null}
                  />
                ) : null}
                {runningCount > 0 ? (
                  <span className="text-(--duet-working-text) tabular-nums">
                    {gt("{count} running", { count: runningCount })}
                  </span>
                ) : null}
                {waitingCount > 0 ? (
                  <span className="text-(--duet-needs-input-text) tabular-nums">
                    {gt("{count} waiting", { count: waitingCount })}
                  </span>
                ) : null}
              </span>
            ) : null}
          </span>
        </span>
      </ContentButton>
    </li>
  );
}

/** What every Captain has waiting, running and recently done, in one editorial column. */
export function CaptainsInbox({
  environments,
  chorusHome,
  shells,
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
  const assignments = useCaptainAssignments();
  const duetNavigation = useDuetNavigation();
  const shellItems = captainInboxItems(environments, shells);
  const items = withCaptainAssignmentInboxItems(
    duetNavigation ? shellItems.filter(({ kind }) => kind !== "subagent-request") : shellItems,
    assignments,
  );
  const reviews = duetNavigation ? captainResultsAwaitingReview(assignments) : [];
  const attentionCount = items.length + reviews.length;
  const partial = duetNavigation ? (assignments?.partial ?? new Map()) : new Map();
  const captainOf = (environmentId: EnvironmentId, captainId: Captain["id"]) =>
    environments
      .find((environment) => environment.environmentId === environmentId)
      ?.captains.find((captain) => captain.id === captainId);
  const active = environments
    .flatMap(({ environmentId, label, captains }) =>
      captains.flatMap((captain) =>
        captain.archivedAt === null &&
        (captain.kind !== "chorus" ||
          (chorusHome?.environmentId === environmentId &&
            chorusHome.threadId === captain.primaryThreadId))
          ? [
              {
                environmentId,
                label,
                captain,
                ...captainThreadActivity(environmentId, captain, shells),
                overview: captainOverviewAssignments(
                  assignments,
                  environmentId,
                  captain.id,
                  FINISHED_PER_CAPTAIN,
                ),
              },
            ]
          : [],
      ),
    )
    .toSorted(
      (a, b) =>
        Number(b.captain.kind === "chorus") - Number(a.captain.kind === "chorus") ||
        Number(b.attention > 0) - Number(a.attention > 0) ||
        Number(b.working) - Number(a.working) ||
        b.captain.updatedAt.localeCompare(a.captain.updatedAt),
    );
  const duets = active.filter(({ captain }) => captain.kind === "duet");
  const detailed = new Set(
    active.filter(({ overview }) => overview === null).slice(0, DETAILED_CAPTAINS),
  );
  const open = (environmentId: EnvironmentId) => (threadId: ScopedThreadRef["threadId"]) =>
    onOpenThread(scopeThreadRef(environmentId, threadId));

  const needsYou = (
    <DuetSection title=<T>Needs you</T> count={attentionCount} partial={partial.size > 0}>
      {attentionCount === 0 && partial.size === 0 ? (
        <Text variant="body" tone="muted" render={<p />}>
          <T>Nothing is waiting on you.</T>
        </Text>
      ) : (
        <div className="flex flex-col gap-2">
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
      )}
    </DuetSection>
  );

  return (
    <div className="@container mx-auto flex w-full max-w-4xl flex-col gap-9 px-6 pt-12 pb-20">
      <header className="flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-1 space-y-2.5">
          <Text variant="meta" tone="muted" render={<p />}>
            {new Intl.DateTimeFormat(locale, {
              weekday: "long",
              month: "long",
              day: "numeric",
            }).format(now)}
          </Text>
          <Text variant="display-lg" render={<h2 />}>
            {hello}
          </Text>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-meta text-muted-foreground">
            <span className="tabular-nums">
              {gt("{count, plural, one {{count} Duet} other {{count} Duets}}", {
                count: duets.length,
              })}
            </span>
            <span className="tabular-nums">
              {partial.size > 0
                ? gt("{count}+ need you", { count: attentionCount })
                : gt("{count, plural, one {{count} needs you} other {{count} need you}}", {
                    count: attentionCount,
                  })}
            </span>
          </div>
        </div>
        {onCreate ? (
          <Button variant="quiet-pill" size="sm" onClick={onCreate}>
            <PlusIcon aria-hidden />
            <T>New Duet</T>
          </Button>
        ) : null}
      </header>

      {duetNavigation ? needsYou : null}

      {duets.length > 0 ? (
        <ul className="grid grid-cols-1 gap-3 @lg:grid-cols-2 @3xl:grid-cols-3">
          {duets.map((row) => {
            const { environmentId, captain, primary, children, attention, working, overview } = row;
            return (
              <DuetOverviewCard
                key={`${environmentId}:${captain.id}`}
                environmentId={environmentId}
                captain={captain}
                primary={primary}
                activeThreads={children}
                assignments={overview?.inFlight ?? null}
                attention={attention}
                working={working}
                includeRemoteCounts={detailed.has(row)}
                onOpen={() => onOpenThread(scopeThreadRef(environmentId, captain.primaryThreadId))}
              />
            );
          })}
        </ul>
      ) : (
        <Text variant="body" tone="muted" render={<p />}>
          <T>No Duets yet. Create one to delegate work and get recaps.</T>
        </Text>
      )}

      {!duetNavigation ? needsYou : null}

      <DuetSection title=<T>In flight</T>>
        <OverviewTaskList empty=<T>No delegated work is running.</T>>
          {active.map((row) => {
            const { environmentId, captain, children, overview } = row;
            const parent = scopeThreadRef(environmentId, captain.primaryThreadId);
            return overview !== null ? (
              <OverviewAssignmentRows
                key={`${environmentId}:${captain.id}`}
                parent={parent}
                assignments={overview.inFlight}
                captainName={captain.name}
                nowMs={nowMs}
                onOpen={open(environmentId)}
              />
            ) : (
              <Fragment key={`${environmentId}:${captain.id}`}>
                <OverviewLocalTaskRows
                  threads={[...children].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))}
                  captainName={captain.name}
                  nowMs={nowMs}
                  onOpen={open(environmentId)}
                />
                {detailed.has(row) ? (
                  <OverviewRemoteActiveTaskRows
                    parent={parent}
                    captainName={captain.name}
                    nowMs={nowMs}
                  />
                ) : null}
              </Fragment>
            );
          })}
        </OverviewTaskList>
      </DuetSection>

      <DuetSection title=<T>Recently finished</T>>
        <OverviewTaskList empty=<T>No delegated tasks finished recently.</T>>
          {active.map((row) => {
            const { environmentId, captain, overview } = row;
            const parent = scopeThreadRef(environmentId, captain.primaryThreadId);
            return overview !== null ? (
              <OverviewAssignmentRows
                key={`${environmentId}:${captain.id}`}
                parent={parent}
                assignments={overview.finished}
                captainName={captain.name}
                nowMs={nowMs}
                onOpen={open(environmentId)}
              />
            ) : detailed.has(row) ? (
              <OverviewFinishedTaskRows
                key={`${environmentId}:${captain.id}`}
                parent={parent}
                captainName={captain.name}
                nowMs={nowMs}
                limit={FINISHED_PER_CAPTAIN}
                onOpen={open(environmentId)}
              />
            ) : null;
          })}
        </OverviewTaskList>
      </DuetSection>

      <DuetSection title=<T>Recaps</T>>
        {active.length > 0 ? (
          <MorningBriefs duets={active} now={now} onOpenCaptain={onOpenCaptain} />
        ) : (
          <Text variant="body" tone="muted" render={<p />}>
            <T>Create a Duet to delegate work and get recaps.</T>
          </Text>
        )}
      </DuetSection>
    </div>
  );
}
