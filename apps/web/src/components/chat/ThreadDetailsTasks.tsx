import {
  currentTaskListStep,
  providerTaskStepId,
  TASK_STEP_STATUS_LABELS,
  type TaskListPlan,
} from "@t3tools/client-runtime/state/thread-execution";
import { CheckIcon, ChevronDownIcon, CircleDotIcon, CircleIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { Button } from "../ui/button";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

/**
 * The agent's latest task list. It stays open while steps remain so they tick off live, and folds
 * to its count once every step is done; folded mid-run, or in a short card, it keeps the current step.
 */
export function ThreadDetailsTasks({
  plan,
  compact,
  hosted = false,
}: {
  readonly plan: TaskListPlan;
  readonly compact: boolean;
  readonly hosted?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const done = plan.steps.filter((step) => step.status === "completed").length;
  const current = currentTaskListStep(plan.steps);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const expanded = toggled ?? current !== undefined;
  const shown = expanded ? plan.steps : current ? [current] : [];
  const doneLabel = gt`${{ done }}/${{ total: plan.steps.length }} done`;
  const count = (
    <span
      className={cn(
        "text-caption tabular-nums",
        done === plan.steps.length ? "text-success-foreground" : "text-muted-foreground",
      )}
    >
      {done}/{plan.steps.length}
    </span>
  );

  if (compact) {
    return (
      <ThreadDetailsSection title={gt`Tasks`} variant="usage">
        <div className="flex h-6 min-w-0 items-center gap-2 px-2.5 text-meta">
          <span className="shrink-0 text-muted-foreground">{gt`Tasks`}</span>
          <span className="min-w-0 flex-1 truncate text-foreground/80">
            {current?.text ?? doneLabel}
          </span>
          {current ? count : null}
        </div>
      </ThreadDetailsSection>
    );
  }

  return (
    <ThreadDetailsSection
      title={gt`Tasks`}
      hosted={hosted}
      action={
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? gt`Collapse tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
              : gt`Expand tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
          }
          onClick={() => setToggled(!expanded)}
        >
          {current ? (
            count
          ) : (
            <span className="text-caption text-success-foreground">{doneLabel}</span>
          )}
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
        </Button>
      }
    >
      {/* The section's frame hides itself when empty, so a folded, finished list renders nothing. */}
      {shown.length > 0 ? (
        <ul
          data-thread-details-task-list
          className="flex max-h-48 flex-col overflow-y-auto text-meta"
        >
          {shown.map((step) => (
            <li key={step.id} className="flex min-w-0 items-start gap-2 px-2.5 py-1">
              <span
                aria-hidden
                className={cn(
                  "flex h-4 shrink-0 items-center [&>svg]:size-3.5",
                  step.status === "completed"
                    ? "text-success"
                    : step.status === "running"
                      ? "text-primary"
                      : "text-muted-foreground/40",
                )}
              >
                {step.status === "completed" ? (
                  <CheckIcon />
                ) : step.status === "running" ? (
                  <CircleDotIcon />
                ) : (
                  <CircleIcon />
                )}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 wrap-anywhere",
                  step.status === "completed"
                    ? "text-muted-foreground/60"
                    : step.status === "running"
                      ? "text-foreground/90"
                      : "text-muted-foreground",
                )}
              >
                <span className="sr-only">{m(TASK_STEP_STATUS_LABELS[step.status])}: </span>
                <span>{step.text}</span>
                {hosted && providerTaskStepId(step) ? (
                  <code className="block break-all text-caption text-muted-foreground">
                    {providerTaskStepId(step)}
                  </code>
                ) : null}
              </span>
              {step.durationMs !== undefined ? (
                <span className="shrink-0 text-micro text-muted-foreground/50 tabular-nums">
                  {formatDuration(step.durationMs, m)}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </ThreadDetailsSection>
  );
}
