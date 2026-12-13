import {
  captainAssignmentCanClearPeerHandoff,
  captainAssignmentFinishedMs,
  captainAssignmentState,
  captainAssignmentStateLabel,
  captainAssignmentTaskStatus,
  captainOverviewTaskState,
  type CaptainAssignmentCard,
  type CaptainOverviewTask,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveSubagentMetadata,
  subagentCardDetail,
} from "@t3tools/client-runtime/state/subagent-display";
import type {
  Captain,
  EnvironmentId,
  ModelSelection,
  OrchestrationV2Subagent,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { msg, useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { formatSoloWorkingTime, soloWorkingDeadline } from "@t3tools/client-runtime/soloRowMeta";
import {
  formatSubagentEffort,
  readSelectedEffortValue,
} from "@t3tools/client-runtime/state/thread-execution";
import { useNowAfter } from "../../hooks/useDeadline";
import { SoloHostIcon, useSoloHost } from "../chat/SoloHostIcon";
import { SoloMetaParts } from "../chat/SoloRowMeta";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { formatRelativeElapsed } from "../../timestampFormat";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { Button, ContentButton } from "../ui/button";
import { CaptainAvatar } from "./CaptainAvatar";
import { CaptainPeerHandoffClearAction } from "./CaptainPeerHandoffClearAction";
import { useCaptainTaskStatusLabel } from "./CaptainTaskRing";
import { SoloMoon } from "../chat/SoloMoon";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import {
  captainSubagentTaskStatus,
  captainTaskActivityMs,
  captainTaskDetail,
  captainThreadTaskStatus,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";

const NO_SUBAGENTS: ReadonlyArray<OrchestrationV2Subagent> = [];

/** What a finished child reports when its agent wrote no reply; it says nothing worth a line. */
const NO_RESULT = "Child task completed without an assistant result.";

const outcomeOf = (detail: string | null | undefined) =>
  detail === NO_RESULT ? null : subagentCardDetail(detail?.slice(0, 640));

const elapsedAt = (epochMs: number, nowMs: number, resolve: ReturnType<typeof useMessages>) =>
  formatRelativeElapsed(Math.max(0, nowMs - epochMs), resolve).value;

/** Statuses whose row still has work to do; the overview keeps their detail line out of the way. */
const OPEN_TASK_STATUSES: ReadonlySet<CaptainTaskStatus> = new Set([
  "needs-input",
  "working",
  "scheduled",
  "unknown",
]);

/** The provider entry a Solo's instance resolves to; one selection, so a row re-renders once. */
function useSoloProvider(environmentId: EnvironmentId, instanceId: string | null | undefined) {
  return useAtomValue(
    serverEnvironment.providersValueAtom(environmentId),
    (providers) => providers?.find((provider) => provider.instanceId === instanceId) ?? null,
  );
}

/**
 * The model a Solo runs, as its provider names it, or null when nothing reports one. A Solo whose
 * model is unknown says nothing rather than claiming one.
 */
function useSoloModel(input: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly modelSelection?: ModelSelection | null | undefined;
}) {
  const messages = useMessages();
  const provider = useSoloProvider(input.environmentId, input.instanceId);
  const { modelSlug, modelLabel } = resolveSubagentMetadata(
    { model: input.model ?? null, modelSelection: input.modelSelection ?? undefined, provider },
    messages,
  );
  const modelSelection = input.modelSelection ?? undefined;
  return {
    driver: provider?.driver ?? null,
    model: modelSlug === null ? null : modelLabel,
    effort:
      formatSubagentEffort({ modelSlug, modelSelection, provider: provider ?? undefined }) ??
      readSelectedEffortValue(modelSelection),
  };
}

function OverviewTaskRow({
  status,
  driver,
  title,
  environmentId,
  machine,
  activityMs,
  nowMs,
  effort,
  detail,
  model,
  stateLabel,
  action,
  disabled = false,
  onOpen,
}: {
  readonly status: CaptainTaskStatus;
  /** The Solo's provider driver; null draws the neutral moon. */
  readonly driver: string | null;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly machine?: string | null | undefined;
  readonly activityMs: number;
  readonly nowMs: number;
  readonly effort: string | null;
  readonly detail?: string | null;
  /** The model the Solo runs, as its provider names it; null when nothing reports one. */
  readonly model: string | null;
  /** A durable assignment state, which says more than the task status. */
  readonly stateLabel?: string | undefined;
  readonly action?: ReactNode;
  readonly disabled?: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const taskStatusLabel = useCaptainTaskStatusLabel(status);
  const [foldedOpen, setFoldedOpen] = useState(false);
  const open = OPEN_TASK_STATUSES.has(status);
  const result = open ? null : outcomeOf(detail);
  const startedAt = status === "working" ? activityMs : 0;
  const now = useNowAfter(soloWorkingDeadline(startedAt, nowMs));
  const m = useMessages();
  const elapsed = formatSoloWorkingTime(startedAt, now, m);
  const statusLabel = status === "working" ? taskStatusLabel : (stateLabel ?? taskStatusLabel);
  const folded = open ? (detail ?? null) : null;
  const { config, label: host } = useSoloHost(environmentId, machine ?? undefined);
  const effortLabel = effort ? `${m(msg("Reasoning effort"))} ${effort}` : null;
  const metadata = [model, effortLabel, host].filter(Boolean).join(", ");
  const tooltip = [title, metadata].filter(Boolean).join(", ");
  const control = (
    <ContentButton
      variant="inset-row-multiline"
      data-duet-overview-task-row=""
      aria-label={[title, statusLabel, elapsed, metadata].filter(Boolean).join(", ")}
      data-duet-overview-folded={folded === null ? undefined : ""}
      disabled={disabled}
      className={cn("items-start", action && "min-w-0 flex-1")}
      onClick={onOpen}
    >
      <SoloMoon
        driver={driver}
        state={soloMoonState(status)}
        disc
        size={22}
        className="mt-px size-5.5"
      />
      <span className="grid min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="flex-1 truncate text-label leading-4.5 text-foreground">{title}</span>
          <span
            data-duet-task-status={status}
            className={cn(
              "max-w-1/2 shrink-0 truncate text-meta tabular-nums",
              status === "working"
                ? "text-(--duet-working-text,var(--info-foreground))"
                : "text-muted-foreground",
              status === "failed" && "text-destructive-foreground",
            )}
          >
            {elapsed ? `${statusLabel} ${elapsed}` : statusLabel}
          </span>
        </span>
        {metadata ? (
          <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
            <SoloMetaParts model={model} effort={effort} speed={null} showEffortIcon />
            {host ? (
              <span className="ms-auto flex shrink-0">
                <SoloHostIcon config={config} label={host} />
              </span>
            ) : null}
          </span>
        ) : null}
        {result ? (
          <span className="line-clamp-2 max-w-[90ch] text-body break-words text-foreground">
            {result}
          </span>
        ) : null}
      </span>
    </ContentButton>
  );
  return (
    <li className="min-w-0">
      <div className={cn("relative", action && "flex items-center gap-1")}>
        <SharedTooltipTrigger
          label={tooltip}
          render={
            disabled && host ? (
              <div className="min-w-0 flex-1" tabIndex={0} aria-label={tooltip}>
                {control}
              </div>
            ) : (
              control
            )
          }
        />
        {action}
        {folded === null ? null : (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            data-duet-overview-detail-toggle=""
            aria-expanded={foldedOpen}
            aria-label={
              foldedOpen ? gt`Hide details for ${{ title }}` : gt`Show details for ${{ title }}`
            }
            onClick={() => setFoldedOpen((shown) => !shown)}
            className="absolute end-0.5 top-1/2 -translate-y-1/2"
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("transition-transform", foldedOpen && "rotate-180")}
            />
          </Button>
        )}
      </div>
      {folded !== null && foldedOpen ? (
        <p
          data-duet-overview-detail=""
          className="pt-0.5 pb-1 ps-9.5 pe-7 text-meta break-words text-muted-foreground"
        >
          {folded}
        </p>
      ) : null}
    </li>
  );
}

function OverviewLocalTaskRow({
  thread,
  stateLabel,
  nowMs,
  onOpen,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly stateLabel?: string | undefined;
  readonly nowMs: number;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
}) {
  const status =
    thread.runtime?.status === "queued" ? "scheduled" : captainThreadTaskStatus(thread);
  const model = useSoloModel({
    environmentId: thread.environmentId,
    instanceId: thread.modelSelection?.instanceId ?? thread.providerInstanceId,
    modelSelection: thread.modelSelection,
  });
  return (
    <OverviewTaskRow
      status={status}
      {...model}
      title={thread.title}
      environmentId={thread.environmentId}
      stateLabel={stateLabel}
      activityMs={captainTaskActivityMs({ status, thread })}
      nowMs={nowMs}
      detail={captainTaskDetail({ status, thread })}
      onOpen={() => onOpen({ environmentId: thread.environmentId, threadId: thread.id })}
    />
  );
}

function OverviewRemoteSubagentRow({
  parent,
  task,
  stateLabel,
  nowMs,
}: {
  readonly parent: ScopedThreadRef;
  readonly task: OrchestrationV2Subagent;
  readonly stateLabel?: string | undefined;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const child = task.remoteChild;
  const title = task.title ?? child?.title ?? child?.label ?? gt`Subagent`;
  const opener = useLinkedThreadOpener(parent, child, title);
  const model = useSoloModel({
    environmentId: child?.environmentId ?? parent.environmentId,
    instanceId: task.modelSelection?.instanceId ?? task.providerInstanceId,
    model: task.executedModel ?? task.model,
    modelSelection: task.modelSelection,
  });
  if (!child) return null;
  const status = captainSubagentTaskStatus(task);
  return (
    <OverviewTaskRow
      status={stateLabel ? "scheduled" : status}
      {...model}
      driver={task.driver}
      title={title}
      environmentId={child.environmentId}
      machine={child.label}
      stateLabel={stateLabel}
      activityMs={captainTaskActivityMs({ status, subagent: task })}
      nowMs={nowMs}
      detail={captainTaskDetail({ status, subagent: task })}
      disabled={opener === null}
      onOpen={() => opener?.open("primary")}
    />
  );
}

const delegatedTasks = (subagents: ReadonlyArray<OrchestrationV2Subagent> | undefined) =>
  (subagents ?? NO_SUBAGENTS).filter((task) => task.origin === "app_owned");

/**
 * The delegated tasks of up to three Duet conversations, read from their quiet projections.
 * A fixed number of subscriptions keeps the page's cost bounded however many Duets there are.
 */
export function useOverviewDelegations(
  parents: readonly [ScopedThreadRef | null, ScopedThreadRef | null, ScopedThreadRef | null],
): ReadonlyArray<ReadonlyArray<OrchestrationV2Subagent>> {
  const first = useQuietThreadProjection(parents[0])?.projection.subagents;
  const second = useQuietThreadProjection(parents[1])?.projection.subagents;
  const third = useQuietThreadProjection(parents[2])?.projection.subagents;
  return [delegatedTasks(first), delegatedTasks(second), delegatedTasks(third)];
}

/** Finished work says how it ended only when that is not the usual good outcome. */
const QUIET_FINISHED_STATUSES: ReadonlySet<CaptainTaskStatus> = new Set(["ready", "done"]);

/**
 * One finished task in the flat list that mixes Duets: the owner's emblem, the title with its
 * time beside it, then the owner's name, an unusual ending, the host and the outcome as one line.
 */
function FinishedTaskRow({
  owner,
  status,
  title,
  machine,
  elapsed,
  result,
  stateLabel,
  action,
  disabled = false,
  onOpen,
}: {
  readonly owner: Captain;
  readonly status: CaptainTaskStatus;
  readonly title: string;
  readonly machine?: string | null | undefined;
  readonly elapsed: string;
  readonly result: string | null | undefined;
  readonly stateLabel?: string | undefined;
  readonly action?: ReactNode;
  readonly disabled?: boolean;
  readonly onOpen: () => void;
}) {
  const taskStatusLabel = useCaptainTaskStatusLabel(status);
  const outcome = outcomeOf(result);
  const ending = QUIET_FINISHED_STATUSES.has(status) ? null : (stateLabel ?? taskStatusLabel);
  return (
    <li className="min-w-0">
      <div className={cn(action && "flex items-center gap-1")}>
        <ContentButton
          variant="inset-row-multiline"
          data-duet-finished-row={status}
          title={title}
          disabled={disabled}
          className={cn("items-start", action && "min-w-0 flex-1")}
          onClick={onOpen}
        >
          <CaptainAvatar
            avatar={owner.avatar}
            kind={owner.kind}
            size="chip"
            state="idle"
            className="mt-px"
          />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="line-clamp-2 min-w-0 text-label break-words text-foreground">
              {title}
              <span className="ms-2 text-meta whitespace-nowrap text-muted-foreground tabular-nums">
                {elapsed}
              </span>
            </span>
            <span
              data-duet-finished-meta=""
              className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-body text-muted-foreground"
            >
              <span data-duet-finished-owner="" className="shrink-0">
                {owner.name}
              </span>
              {ending === null ? null : (
                <span data-duet-task-status={status} className="shrink-0">
                  {ending}
                </span>
              )}
              {machine ? <span className="min-w-0 truncate">{machine}</span> : null}
              {outcome ? (
                <span
                  data-duet-finished-outcome=""
                  className="line-clamp-2 min-w-0 basis-full break-words @min-[48rem]/duets-page:line-clamp-1 @min-[48rem]/duets-page:basis-0 @min-[48rem]/duets-page:flex-1"
                >
                  {outcome}
                </span>
              ) : null}
            </span>
          </span>
        </ContentButton>
        {action}
      </div>
    </li>
  );
}

function FinishedAssignmentRow({
  parent,
  owner,
  assignment,
  nowMs,
  onOpen,
}: {
  readonly parent: ScopedThreadRef;
  readonly owner: Captain;
  readonly assignment: CaptainAssignmentCard;
  readonly nowMs: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const messages = useMessages();
  const { threadId, title } = assignment;
  const local = assignment.environmentId === parent.environmentId;
  const opener = useLinkedThreadOpener(
    parent,
    local || threadId === null
      ? undefined
      : { environmentId: assignment.environmentId, threadId, label: title },
    title,
  );
  const machine = useEnvironment(local ? null : assignment.environmentId)?.label;
  const state = captainAssignmentState(assignment);
  return (
    <FinishedTaskRow
      owner={owner}
      action={
        captainAssignmentCanClearPeerHandoff(assignment) ? (
          <CaptainPeerHandoffClearAction assignment={assignment} />
        ) : null
      }
      status={captainAssignmentTaskStatus(state)}
      stateLabel={captainAssignmentStateLabel(state, messages)}
      result={assignment.resultPreview}
      title={title}
      machine={machine}
      elapsed={elapsedAt(captainAssignmentFinishedMs(assignment) || nowMs, nowMs, messages)}
      disabled={threadId === null || (!local && opener === null)}
      onOpen={() => {
        if (threadId === null) return;
        if (local) onOpen(threadId);
        else opener?.open("primary");
      }}
    />
  );
}

function FinishedSubagentRow({
  parent,
  owner,
  task,
  nowMs,
  onOpen,
}: {
  readonly parent: ScopedThreadRef;
  readonly owner: Captain;
  readonly task: OrchestrationV2Subagent;
  readonly nowMs: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const child = task.remoteChild;
  const title = task.title ?? child?.title ?? child?.label ?? gt`Subagent`;
  // A linked Solo opens through the Duet's host, where it offers to connect when it must.
  const opener = useLinkedThreadOpener(parent, child, title);
  const machine = useEnvironment(child?.environmentId ?? null)?.label ?? child?.label;
  const childThreadId = task.childThreadId;
  const status = captainSubagentTaskStatus(task);
  return (
    <FinishedTaskRow
      owner={owner}
      status={status}
      title={title}
      machine={machine}
      result={task.result}
      elapsed={elapsedAt(captainTaskActivityMs({ status, subagent: task }), nowMs, messages)}
      disabled={child ? opener === null : childThreadId === null}
      onOpen={() => {
        if (child) opener?.open("primary");
        else if (childThreadId !== null) onOpen(childThreadId);
      }}
    />
  );
}

export function OverviewFinishedTaskRow({
  parent,
  owner,
  task,
  nowMs,
  onOpen,
}: {
  readonly parent: ScopedThreadRef;
  readonly owner: Captain;
  readonly task: OrchestrationV2Subagent | CaptainAssignmentCard;
  readonly nowMs: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  return "cardKey" in task ? (
    <FinishedAssignmentRow
      parent={parent}
      owner={owner}
      assignment={task}
      nowMs={nowMs}
      onOpen={onOpen}
    />
  ) : (
    <FinishedSubagentRow parent={parent} owner={owner} task={task} nowMs={nowMs} onOpen={onOpen} />
  );
}

function OverviewAssignmentRow({
  parent,
  assignment,
  nowMs,
  onOpen,
}: {
  readonly parent: ScopedThreadRef;
  readonly assignment: CaptainAssignmentCard;
  readonly nowMs: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const messages = useMessages();
  const { threadId, title } = assignment;
  const local = assignment.environmentId === parent.environmentId;
  const opener = useLinkedThreadOpener(
    parent,
    local || threadId === null
      ? undefined
      : { environmentId: assignment.environmentId, threadId, label: title },
    title,
  );
  const thread = useQuietThreadShell(
    threadId === null ? null : { environmentId: assignment.environmentId, threadId },
  );
  const model = useSoloModel({
    environmentId: assignment.environmentId,
    instanceId: thread?.modelSelection?.instanceId ?? thread?.providerInstanceId,
    modelSelection: thread?.modelSelection,
  });
  const state = captainAssignmentState(assignment);
  const status = captainAssignmentTaskStatus(state);
  return (
    <OverviewTaskRow
      action={
        captainAssignmentCanClearPeerHandoff(assignment) ? (
          <CaptainPeerHandoffClearAction assignment={assignment} />
        ) : null
      }
      status={status}
      {...model}
      stateLabel={state === "completed" ? undefined : captainAssignmentStateLabel(state, messages)}
      detail={null}
      title={title}
      environmentId={assignment.environmentId}
      activityMs={
        captainTaskActivityMs({ status, thread }) || Date.parse(assignment.updatedAt) || 0
      }
      nowMs={nowMs}
      disabled={threadId === null || (!local && opener === null)}
      onOpen={() => {
        if (threadId === null) return;
        if (local) onOpen(threadId);
        else opener?.open("primary");
      }}
    />
  );
}

export const overviewWorkKey = (task: CaptainOverviewTask) =>
  "assignment" in task
    ? `assignment:${task.assignment.cardKey}`
    : "thread" in task
      ? `thread:${task.thread.environmentId}:${task.thread.id}`
      : `subagent:${task.subagent.id}`;

/** One open task under its Duet's heading: a local shell, a linked delegation or an assignment. */
export function OverviewWorkRow({
  parent,
  task,
  nowMs,
  onOpenThread,
}: {
  readonly parent: ScopedThreadRef;
  readonly task: CaptainOverviewTask;
  readonly nowMs: number;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const messages = useMessages();
  if ("assignment" in task) {
    return (
      <OverviewAssignmentRow
        parent={parent}
        assignment={task.assignment}
        nowMs={nowMs}
        onOpen={(threadId) => onOpenThread({ environmentId: parent.environmentId, threadId })}
      />
    );
  }
  const state = captainOverviewTaskState(task);
  const stateLabel = state === null ? undefined : captainAssignmentStateLabel(state, messages);
  return "thread" in task ? (
    <OverviewLocalTaskRow
      thread={task.thread}
      stateLabel={stateLabel}
      nowMs={nowMs}
      onOpen={onOpenThread}
    />
  ) : (
    <OverviewRemoteSubagentRow
      parent={parent}
      task={task.subagent}
      stateLabel={stateLabel}
      nowMs={nowMs}
    />
  );
}
