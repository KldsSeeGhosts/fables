import {
  captainAssignmentCanClearPeerHandoff,
  captainAssignmentState,
  captainAssignmentStateLabel,
  captainAssignmentTaskStatus,
  captainOverviewTaskState,
  captainRecentlyFinishedTasks,
  type CaptainAssignmentCard,
  type CaptainOverviewTask,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import type {
  EnvironmentId,
  ModelSelection,
  OrchestrationV2Subagent,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { formatRelativeElapsed } from "../../timestampFormat";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { useQuietThreadProjection } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { Badge } from "../ui/badge";
import { Button, ContentButton } from "../ui/button";
import { CaptainPeerHandoffClearAction } from "./CaptainPeerHandoffClearAction";
import { useCaptainTaskStatusLabel } from "./CaptainTaskRing";
import { SoloMoon, useProviderInstanceDriver } from "../chat/SoloMoon";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import {
  captainSubagentTaskStatus,
  captainTaskActivityMs,
  captainTaskDetail,
  captainThreadTaskStatus,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";

const NO_SUBAGENTS: ReadonlyArray<OrchestrationV2Subagent> = [];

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
  readonly modelSelection?: Pick<ModelSelection, "model"> | null | undefined;
}) {
  const messages = useMessages();
  const provider = useSoloProvider(input.environmentId, input.instanceId);
  const { modelSlug, modelLabel } = resolveSubagentMetadata(
    { model: input.model ?? null, modelSelection: input.modelSelection ?? undefined, provider },
    messages,
  );
  return modelSlug === null ? null : modelLabel;
}

function OverviewTaskRow({
  status,
  driver,
  title,
  captainName,
  machine,
  elapsed,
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
  /** The owning Duet, for flat lists that mix Duets; grouped rows leave it to their heading. */
  readonly captainName?: string | undefined;
  /** The linked machine the task runs on, when it is not the Duet's own. */
  readonly machine?: string | null | undefined;
  readonly elapsed: string;
  readonly detail?: string | null;
  /** The model the Solo runs, as its provider names it; null when nothing reports one. */
  readonly model?: string | null;
  /** A durable assignment state, which says more than the task status. */
  readonly stateLabel?: string | undefined;
  readonly action?: ReactNode;
  readonly disabled?: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const taskStatusLabel = useCaptainTaskStatusLabel(status);
  const [foldedOpen, setFoldedOpen] = useState(false);
  // Running is the normal case and its Duet already counts it, so only exceptions get a word.
  const statusLabel = status === "working" ? null : (stateLabel ?? taskStatusLabel);
  const open = OPEN_TASK_STATUSES.has(status);
  // Open work's detail is progress text or a branch, which reads as noise beside the title, so it
  // folds behind the row's own control; a finished row keeps its result line.
  const result = open ? null : detail;
  const folded = open ? (detail ?? null) : null;
  const meta = statusLabel !== null || model || machine || result;
  return (
    <li className="min-w-0">
      <div className={cn("relative", action && "flex items-center gap-1")}>
        <ContentButton
          variant="inset-row-multiline"
          data-duet-overview-task-row=""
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
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-2">
              {/* A row spends two lines: the title keeps both when nothing else needs one. */}
              <span
                className={cn(
                  "min-w-0 flex-1 text-label break-words text-foreground",
                  meta ? "line-clamp-1" : "line-clamp-2",
                )}
              >
                {title}
              </span>
              {captainName === undefined ? null : (
                <Badge size="sm" variant="secondary" className="max-w-28 self-center">
                  <span className="truncate">{captainName}</span>
                </Badge>
              )}
              <span className="shrink-0 text-meta whitespace-nowrap text-muted-foreground tabular-nums">
                {elapsed}
              </span>
            </span>
            {meta ? (
              <span className="flex min-w-0 flex-wrap gap-x-2 text-meta text-muted-foreground">
                {statusLabel === null ? null : (
                  <span data-duet-task-status={status} className="whitespace-nowrap">
                    {statusLabel}
                  </span>
                )}
                {model ? <span className="min-w-0 truncate">{model}</span> : null}
                {machine ? <span className="min-w-0 break-words">{machine}</span> : null}
                {result ? <span className="min-w-0 basis-full truncate">{result}</span> : null}
              </span>
            ) : null}
          </span>
        </ContentButton>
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
  ownerEnvironmentId,
  stateLabel,
  captainName,
  nowMs,
  onOpen,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly ownerEnvironmentId: ScopedThreadRef["environmentId"];
  readonly stateLabel?: string | undefined;
  readonly captainName?: string | undefined;
  readonly nowMs: number;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
}) {
  const messages = useMessages();
  const status = captainThreadTaskStatus(thread);
  const driver = useProviderInstanceDriver(thread.environmentId, thread.providerInstanceId);
  const model = useSoloModel({
    environmentId: thread.environmentId,
    instanceId: thread.modelSelection?.instanceId ?? thread.providerInstanceId,
    modelSelection: thread.modelSelection,
  });
  const remote = thread.environmentId !== ownerEnvironmentId;
  const machine = useEnvironment(remote ? thread.environmentId : null)?.label;
  return (
    <OverviewTaskRow
      status={status}
      driver={driver}
      title={thread.title}
      captainName={captainName}
      machine={machine}
      model={model}
      stateLabel={stateLabel}
      elapsed={elapsedAt(captainTaskActivityMs({ status, thread }), nowMs, messages)}
      detail={captainTaskDetail({ status, thread })}
      onOpen={() => onOpen({ environmentId: thread.environmentId, threadId: thread.id })}
    />
  );
}

function OverviewRemoteSubagentRow({
  parent,
  task,
  stateLabel,
  captainName,
  nowMs,
}: {
  readonly parent: ScopedThreadRef;
  readonly task: OrchestrationV2Subagent;
  readonly stateLabel?: string | undefined;
  readonly captainName?: string | undefined;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const child = task.remoteChild;
  const title = task.title ?? child?.title ?? child?.label ?? gt`Subagent`;
  const opener = useLinkedThreadOpener(parent, child, title);
  const model = useSoloModel({
    environmentId: child?.environmentId ?? parent.environmentId,
    instanceId: task.modelSelection?.instanceId ?? task.providerInstanceId,
    model: task.executedModel ?? task.model,
    modelSelection: task.modelSelection,
  });
  const machine = useEnvironment(child?.environmentId ?? null)?.label ?? child?.label;
  if (!child) return null;
  const status = captainSubagentTaskStatus(task);
  return (
    <OverviewTaskRow
      status={status}
      driver={task.driver}
      title={title}
      captainName={captainName}
      machine={machine}
      model={model}
      stateLabel={stateLabel}
      elapsed={elapsedAt(captainTaskActivityMs({ status, subagent: task }), nowMs, messages)}
      detail={captainTaskDetail({ status, subagent: task })}
      disabled={opener === null}
      onOpen={() => opener?.open("primary")}
    />
  );
}

function OverviewFinishedLocalRow({
  environmentId,
  task,
  captainName,
  nowMs,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: OrchestrationV2Subagent;
  readonly captainName: string;
  readonly nowMs: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const childThreadId = task.childThreadId;
  const status = captainSubagentTaskStatus(task);
  const model = useSoloModel({
    environmentId,
    instanceId: task.modelSelection?.instanceId ?? task.providerInstanceId,
    model: task.executedModel ?? task.model,
    modelSelection: task.modelSelection,
  });
  return (
    <OverviewTaskRow
      status={status}
      driver={task.driver}
      title={task.title ?? gt`Subagent`}
      captainName={captainName}
      model={model}
      elapsed={elapsedAt(captainTaskActivityMs({ status, subagent: task }), nowMs, messages)}
      detail={captainTaskDetail({ status, subagent: task })}
      disabled={childThreadId === null}
      onOpen={() => {
        if (childThreadId !== null) onOpen(childThreadId);
      }}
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

/** Recently finished delegated tasks for one Captain, local and linked. */
export function OverviewFinishedTaskRows({
  parent,
  delegations,
  captainName,
  nowMs,
  limit,
  onOpen,
}: {
  readonly parent: ScopedThreadRef;
  readonly delegations: ReadonlyArray<OrchestrationV2Subagent>;
  readonly captainName: string;
  readonly nowMs: number;
  readonly limit: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  return captainRecentlyFinishedTasks(delegations, limit).map((task) =>
    task.remoteChild ? (
      <OverviewRemoteSubagentRow
        key={task.id}
        parent={parent}
        task={task}
        captainName={captainName}
        nowMs={nowMs}
      />
    ) : (
      <OverviewFinishedLocalRow
        key={task.id}
        environmentId={parent.environmentId}
        task={task}
        captainName={captainName}
        nowMs={nowMs}
        onOpen={onOpen}
      />
    ),
  );
}

function OverviewAssignmentRow({
  parent,
  assignment,
  captainName,
  nowMs,
  onOpen,
}: {
  readonly parent: ScopedThreadRef;
  readonly assignment: CaptainAssignmentCard;
  readonly captainName?: string | undefined;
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
    <OverviewTaskRow
      action={
        captainAssignmentCanClearPeerHandoff(assignment) ? (
          <CaptainPeerHandoffClearAction assignment={assignment} />
        ) : null
      }
      status={captainAssignmentTaskStatus(state)}
      driver={null}
      stateLabel={captainAssignmentStateLabel(state, messages)}
      title={title}
      captainName={captainName}
      machine={machine}
      elapsed={elapsedAt(Date.parse(assignment.updatedAt) || nowMs, nowMs, messages)}
      disabled={threadId === null || (!local && opener === null)}
      onOpen={() => {
        if (threadId === null) return;
        if (local) onOpen(threadId);
        else opener?.open("primary");
      }}
    />
  );
}

/** One Captain's assignment rows, opened directly on its host or through a linked read. */
export function OverviewAssignmentRows({
  parent,
  assignments,
  captainName,
  nowMs,
  onOpen,
}: {
  readonly parent: ScopedThreadRef;
  readonly assignments: ReadonlyArray<CaptainAssignmentCard>;
  readonly captainName: string;
  readonly nowMs: number;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  return assignments.map((assignment) => (
    <OverviewAssignmentRow
      key={assignment.cardKey}
      parent={parent}
      assignment={assignment}
      captainName={captainName}
      nowMs={nowMs}
      onOpen={onOpen}
    />
  ));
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
      ownerEnvironmentId={parent.environmentId}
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

/** A list whose quiet empty line appears only when none of its row components render. */
export function OverviewTaskList({
  empty,
  children,
}: {
  readonly empty: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <>
      <ul className="peer grid gap-x-6 gap-y-0.5 @min-[56rem]/duets-page:grid-cols-2">
        {children}
      </ul>
      <p className="hidden text-body text-muted-foreground peer-empty:block">{empty}</p>
    </>
  );
}
