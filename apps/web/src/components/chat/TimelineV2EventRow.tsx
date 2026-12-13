import { type TimelineRow, TimelineRowCtx } from "./timelineRowContext";
import { WorkLogBlock } from "./WorkLog";
import { memo, use } from "react";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { DuetStreamContext } from "./DuetTaskContextHeader";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { FeedbackRequestCard } from "./FeedbackRequestCard";
import { HandoffRequestCard } from "./HandoffRequestCard";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";

export function V2EventTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const ctx = use(TimelineRowCtx);
  const duet = use(DuetStreamContext).desktopConversation;
  const { item, visibility } = row.projectedItem;
  const retryRunId =
    visibility === "local" &&
    item.type === "run_interrupt_result" &&
    item.runId !== null &&
    ctx.retryableWorkspacePreparationRunIds.has(item.runId)
      ? item.runId
      : null;
  if (item.type === "subagent") {
    if (duet) {
      return (
        <div className="flex flex-col gap-1 pt-1 pb-1.5">
          <V2SubagentGroup key={`${ctx.routeThreadKey}:${row.id}`} row={row} />
        </div>
      );
    }
    return (
      <WorkLogBlock continues={row.continuesWorkLog} precedesPrompt={row.precedesPrompt}>
        <V2SubagentGroup key={`${ctx.routeThreadKey}:${row.id}`} row={row} />
      </WorkLogBlock>
    );
  }
  if (item.type === "run_interrupt_result" && !duet) {
    return (
      <WorkLogBlock continues={row.continuesWorkLog} precedesPrompt={row.precedesPrompt}>
        <V2LifecycleRow
          environmentId={ctx.activeThreadEnvironmentId}
          item={item}
          runs={ctx.runs}
          onOpenThread={ctx.onOpenThread}
          onRetryWorkspacePreparation={
            retryRunId === null ? undefined : () => ctx.onRetryWorkspacePreparation?.(retryRunId)
          }
        />
      </WorkLogBlock>
    );
  }
  if (item.type === "secret_request") {
    return (
      <SecretRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "feedback_request") {
    return (
      <FeedbackRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "handoff_request") {
    return (
      <HandoffRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "link_request") {
    return (
      <LinkRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  const lifecycleRow = (
    <V2LifecycleRow
      environmentId={ctx.activeThreadEnvironmentId}
      item={item}
      resourceSummary={row.resourceSummary}
      runs={ctx.runs}
      onOpenThread={ctx.onOpenThread}
      onRetryWorkspacePreparation={
        retryRunId === null ? undefined : () => ctx.onRetryWorkspacePreparation?.(retryRunId)
      }
    />
  );
  return item.type === "run_interrupt_result" ? (
    <WorkLogBlock continues={row.continuesWorkLog}>{lifecycleRow}</WorkLogBlock>
  ) : (
    lifecycleRow
  );
}

/** Subagents in a turn: one row each on the tool rows' rhythm, in the order they were started. */
export const V2SubagentGroup = memo(function V2SubagentGroup({
  row,
}: {
  row: Extract<TimelineRow, { kind: "event" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const disclosure = row.agentDisclosure;
  const Chevron = disclosure?.expanded ? ChevronUpIcon : ChevronDownIcon;
  return (
    <>
      {(row.subagents ?? [row.projectedItem]).map(({ item }) =>
        item.type === "subagent" ? (
          <V2LifecycleRow
            environmentId={ctx.activeThreadEnvironmentId}
            key={item.id}
            item={item}
            runs={ctx.runs}
            onOpenThread={ctx.onOpenThread}
          />
        ) : null,
      )}
      {disclosure ? (
        <button
          type="button"
          aria-expanded={disclosure.expanded}
          data-scroll-anchor-ignore
          onClick={() => ctx.onToggleWorkGroup(disclosure.groupId, row.id)}
          className="ms-7 flex min-h-6 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          {disclosure.expanded ? gt`Show less` : gt`Show ${{ count: disclosure.count }} more`}
          <Chevron aria-hidden className="size-3.5 shrink-0" />
        </button>
      ) : null}
    </>
  );
});
