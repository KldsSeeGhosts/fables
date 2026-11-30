/* oxlint-disable t3code/no-dot-separated-text -- the Duet dock uses the approved status and option description separators. */
import type { OrchestrationV2PlanStep, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckCircle2Icon, CircleIcon, ListTodoIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "~/lib/utils";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { openCaptainTasks } from "../captains/captainBriefTab";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerRequestCard } from "./ComposerRequestCard";

export function ComposerTaskStatus({ steps }: { steps: ReadonlyArray<OrchestrationV2PlanStep> }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  if (!steps.length) return null;
  const completed = steps.filter((step) => step.status === "completed").length;
  const current = steps.find((step) => step.status === "running");
  return (
    <Collapsible
      open={expanded}
      onOpenChange={setExpanded}
      render={<ComposerRequestCard.Root data-chat-composer-tasks="true" />}
    >
      <ComposerRequestCard.Header
        render={<CollapsibleTrigger render={<button type="button" />} />}
        icon={<ListTodoIcon />}
        title={gt("Tasks", { $context: "heading of the agent's task list" })}
        sub={expanded ? null : current?.text}
        trailing={
          <>
            {!expanded ? (
              <span
                className="flex min-w-0 max-w-24 items-center gap-0.5 overflow-hidden"
                aria-hidden
              >
                {steps.map((step) => (
                  <span
                    key={step.id}
                    className={cn(
                      "h-1 w-3 rounded-full",
                      step.status === "completed"
                        ? "bg-foreground"
                        : step.status === "running"
                          ? "bg-muted-foreground"
                          : "bg-muted-foreground/25",
                    )}
                  />
                ))}
              </span>
            ) : null}
            <span className="text-dim-foreground tabular-nums">
              {completed}/{steps.length}
            </span>
            <ComposerBanner.ToggleIcon expanded={expanded} />
          </>
        }
      />
      <CollapsiblePanel>
        <ComposerTaskSteps steps={steps} />
      </CollapsiblePanel>
    </Collapsible>
  );
}

function ComposerTaskSteps({ steps }: { readonly steps: ReadonlyArray<OrchestrationV2PlanStep> }) {
  const gt = useGT();
  return (
    <ol className="grid gap-2 ps-2.5 pe-3.25 pb-2 text-meta">
      {steps.map((step) => (
        <li
          key={step.id}
          className={cn(
            "flex min-w-0 items-center gap-2",
            step.status === "pending" ? "text-dim-foreground" : "text-muted-foreground",
          )}
        >
          {step.status === "completed" ? (
            <CheckCircle2Icon aria-hidden className="size-3 shrink-0 text-success-foreground" />
          ) : (
            <CircleIcon aria-hidden className="size-3 shrink-0" />
          )}
          <span className="min-w-0 flex-1 truncate">{step.text}</span>
          <span className="text-dim-foreground tabular-nums">
            {step.status === "running"
              ? gt("now", { $context: "task step that is running" })
              : step.durationMs !== undefined
                ? gt("{seconds}s", {
                    seconds: Math.round(step.durationMs / 1000),
                    $context: "elapsed time, seconds",
                  })
                : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function DuetComposerTaskStatus({
  threadRef,
  activeSolos,
  steps,
  onStop,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly activeSolos: number;
  readonly steps?: ReadonlyArray<OrchestrationV2PlanStep> | undefined;
  readonly onStop?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const hasSteps = steps !== undefined && steps.length > 0;
  const actionClass = "min-h-5.5 bg-background px-2.25 text-meta";
  return (
    <Collapsible open={hasSteps && expanded} onOpenChange={setExpanded}>
      <div
        data-duet-task-status
        className="mb-2 flex min-h-7.5 w-fit max-w-full items-center gap-2 self-start rounded-full bg-(--duet-card) ps-3 pe-1.5 text-meta"
      >
        <span
          aria-hidden
          className="size-1.5 shrink-0 rounded-full bg-(--duet-working,var(--info))"
        />
        <span className="shrink-0 text-label text-foreground">
          {gt("Working", { $context: "Duet task status" })}
        </span>
        {activeSolos > 0 ? (
          <span className="min-w-0 truncate text-muted-foreground">
            <span aria-hidden>· </span>
            {gt("waiting on {count, plural, one {{count} Solo} other {{count} Solos}}", {
              count: activeSolos,
            })}
          </span>
        ) : null}
        {hasSteps ? (
          <CollapsibleTrigger render={<ComposerRequestCard.Pill className={actionClass} />}>
            {gt("Details")}
          </CollapsibleTrigger>
        ) : (
          <ComposerRequestCard.Pill
            className={actionClass}
            onClick={() => openCaptainTasks(threadRef)}
          >
            {gt("Details")}
          </ComposerRequestCard.Pill>
        )}
        {onStop ? (
          <ComposerRequestCard.Pill className={actionClass} onClick={onStop}>
            {gt("Stop", { $context: "button to stop a running Duet turn" })}
          </ComposerRequestCard.Pill>
        ) : null}
      </div>
      {hasSteps ? (
        <CollapsiblePanel>
          <div className="mb-2 rounded-xl bg-(--duet-card) pt-2">
            <ComposerTaskSteps steps={steps} />
            {activeSolos > 0 ? (
              <div className="px-2.5 pb-2">
                <ComposerRequestCard.Pill
                  tone="ghost"
                  className="text-meta"
                  onClick={() => openCaptainTasks(threadRef)}
                >
                  {gt("All tasks")}
                </ComposerRequestCard.Pill>
              </div>
            ) : null}
          </div>
        </CollapsiblePanel>
      ) : null}
    </Collapsible>
  );
}
