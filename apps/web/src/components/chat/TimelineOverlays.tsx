/* oxlint-disable t3code/no-styled-raw-controls -- the Duet scroll control is a transcript overlay. */
import { T, useGT } from "gt-react";
import { ArrowDownIcon, ChevronDownIcon, ShieldIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * Sits `bottom` pixels up, clear of the composer and its attached banners. The summary names
 * what waits at the end of the timeline, which is out of view while it shows.
 */
export function ScrollToEndButton(props: {
  readonly visible: boolean;
  readonly duet?: boolean;
  readonly bottom: number;
  readonly summary: ReadonlyArray<string>;
  readonly pendingApprovalCount?: number | undefined;
  readonly pendingSubagentApprovalCount?: number | undefined;
  readonly onScrollToEnd: () => void;
}) {
  const gt = useGT();
  const ownApprovals = props.pendingApprovalCount ?? 0;
  const subagentApprovals = props.pendingSubagentApprovalCount ?? 0;
  const totalApprovals = ownApprovals + subagentApprovals;
  const hasApprovalWaiting = totalApprovals > 0;
  const approvalLabel =
    ownApprovals > 0
      ? totalApprovals === 1
        ? gt("Approval waiting")
        : gt("{count} approvals waiting", { count: totalApprovals })
      : subagentApprovals === 1
        ? gt("Subagent approval waiting")
        : gt("{count} subagent approvals waiting", { count: subagentApprovals });

  const onPointerDown = (event: React.PointerEvent) => event.preventDefault();
  const button = props.duet ? (
    <button
      type="button"
      data-scroll-to-end="true"
      data-approval-waiting={hasApprovalWaiting ? "true" : undefined}
      aria-label={hasApprovalWaiting ? approvalLabel : gt("Scroll to end")}
      onPointerDown={onPointerDown}
      onClick={props.onScrollToEnd}
      className="pointer-events-auto grid size-8 cursor-pointer place-items-center rounded-full border border-(--duet-panel-border,var(--border)) bg-(--duet-composer-fill,var(--background)) text-foreground shadow-(--duet-panel-shadow) hover:bg-(--duet-card-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <ArrowDownIcon aria-hidden className="size-4" />
    </button>
  ) : (
    <Button
      data-scroll-to-end="true"
      data-approval-waiting={hasApprovalWaiting ? "true" : undefined}
      onPointerDown={onPointerDown}
      onClick={props.onScrollToEnd}
      className="pointer-events-auto"
      size="xs"
      variant="floating"
    >
      {hasApprovalWaiting ? (
        <ShieldIcon aria-hidden className="size-3.5 text-warning-foreground" />
      ) : null}
      {hasApprovalWaiting ? approvalLabel : <T>Scroll to end</T>}
      <ChevronDownIcon aria-hidden className="size-3.5" />
    </Button>
  );
  return (
    <div
      className={cn(
        "chat-scroll-to-bottom pointer-events-none absolute z-30 flex justify-center py-1.5",
        props.duet && "transition-none",
      )}
      data-visible={props.visible}
      inert={!props.visible}
      style={{ bottom: props.bottom }}
    >
      {props.summary.length > 0 ? (
        <Tooltip>
          <TooltipTrigger render={button} />
          <TooltipPopup>
            {props.summary.map((part) => (
              <span className="block" key={part}>
                {part}
              </span>
            ))}
          </TooltipPopup>
        </Tooltip>
      ) : (
        button
      )}
    </div>
  );
}
