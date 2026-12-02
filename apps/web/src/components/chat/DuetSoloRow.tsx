/* oxlint-disable shadcn/no-arbitrary-values, t3code/no-styled-raw-controls, t3code/no-outset-state-indicators -- Solo rows have their own transcript geometry. */
import { mergeProps } from "@base-ui/react/merge-props";
import { msg, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, WifiOffIcon } from "lucide-react";
import type { ComponentPropsWithRef, ReactNode } from "react";

import { cn } from "~/lib/utils";

const WORKING = {
  label: msg("Working", { $context: "Solo row status" }),
  text: "text-(--duet-working-text,var(--info-foreground))",
  dot: "bg-(--duet-working,var(--info))",
};
const DONE = {
  label: msg("Done", { $context: "Solo row status" }),
  text: "text-(--duet-ready-text,var(--success-foreground))",
  dot: "bg-(--duet-ready,var(--success))",
};
const STATUS = {
  working: WORKING,
  scheduled: WORKING,
  "needs-input": {
    label: msg("Needs you", { $context: "Solo row status" }),
    text: "text-(--duet-needs-input-text,var(--warning-foreground))",
    dot: "bg-(--duet-needs-input,var(--warning))",
  },
  ready: DONE,
  done: DONE,
  failed: {
    label: msg("Failed", { $context: "Solo row status" }),
    text: "text-error-foreground",
    dot: "bg-error-foreground",
  },
  stopped: {
    label: msg("Stopped", { $context: "Solo row status" }),
    text: "text-muted-foreground",
    dot: "bg-dim-foreground",
  },
  offline: {
    label: msg("Offline", { $context: "Solo row status" }),
    text: "text-muted-foreground",
    dot: "bg-dim-foreground",
  },
};

export function DuetSoloRow({
  title,
  status,
  avatar,
  model,
  remoteLabel,
  trigger,
  tooltipProps,
}: {
  readonly title: string;
  readonly status: keyof typeof STATUS | "unknown";
  readonly avatar: ReactNode;
  readonly model?: ReactNode;
  readonly remoteLabel?: string;
  readonly trigger?: ComponentPropsWithRef<"button">;
  readonly tooltipProps?: ComponentPropsWithRef<"button">;
}) {
  const gt = useGT();
  const m = useMessages();
  const visual = status === "unknown" ? null : STATUS[status];
  const label = visual ? m(visual.label) : gt("Loading Solo");
  const className = cn(
    "my-1 flex h-11 w-[min(86%,38rem)] min-w-0 items-center gap-2.5 rounded-[14px] bg-(--duet-card) ps-2 pe-3 text-start [--muted-foreground:var(--duet-details-popover-muted,var(--duet-conversation-muted))]",
    status === "needs-input" && "inset-ring inset-ring-approval-boundary",
  );
  const content = (
    <>
      <span
        aria-hidden
        className={cn(
          "grid shrink-0 place-items-center rounded-lg bg-background inset-ring inset-ring-foreground/6",
          visual ? "size-7" : "mx-0.75 size-5.5",
        )}
      >
        {visual ? avatar : null}
      </span>
      {visual ? (
        <>
          <span className="min-w-0 flex-1 truncate text-label text-foreground">{title}</span>
          {remoteLabel ? (
            <span className="max-w-1/4 shrink-0 truncate text-meta text-muted-foreground">
              {gt("on {environment}", { environment: remoteLabel })}
            </span>
          ) : null}
          {model ? (
            <span className="hidden shrink-0 @min-[30rem]/duet-timeline:inline">{model}</span>
          ) : null}
          <span className={cn("inline-flex shrink-0 items-center gap-1.5 text-meta", visual.text)}>
            {status === "offline" ? (
              <WifiOffIcon aria-hidden className="size-3" />
            ) : (
              <span aria-hidden className={cn("size-1.5 rounded-full", visual.dot)} />
            )}
            {label}
          </span>
        </>
      ) : (
        <>
          <span
            aria-hidden
            className="h-2.5 w-1/3 rounded-full bg-(--duet-row-active,var(--duet-card-hover))"
          />
          <span
            aria-hidden
            className="ms-auto h-2.5 w-12 rounded-full bg-(--duet-row-active,var(--duet-card-hover))"
          />
        </>
      )}
      {trigger ? (
        <ChevronRightIcon aria-hidden className="size-3.75 shrink-0 text-dim-foreground" />
      ) : null}
    </>
  );
  const props = {
    "data-duet-solo-row": status,
    "data-v2-item-type": "subagent",
  };
  return trigger ? (
    <button
      {...mergeProps<"button">(tooltipProps, trigger)}
      {...props}
      type="button"
      aria-label={gt("{title}, {status}. Open Solo", { title, status: label })}
      className={cn(
        className,
        "cursor-pointer hover:bg-(--duet-card-hover) active:bg-(--duet-card-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        trigger.className,
      )}
    >
      {content}
    </button>
  ) : (
    <div
      {...(tooltipProps as ComponentPropsWithRef<"div">)}
      {...props}
      className={className}
      aria-label={visual ? undefined : label}
    >
      {content}
    </div>
  );
}
