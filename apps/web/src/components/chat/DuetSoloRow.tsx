/* oxlint-disable shadcn/no-arbitrary-values, t3code/no-styled-raw-controls, t3code/no-outset-state-indicators, t3code/no-raw-type-classes, t3code/no-dot-separated-text -- Solo cards follow the night-sky spec: its geometry, a 600-weight title and the "Solo · provider · model · time" meta line. */
import { mergeProps } from "@base-ui/react/merge-props";
import { msg, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, WifiOffIcon } from "lucide-react";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import { PROVIDER_DISPLAY_NAMES, type ProviderDriverKind } from "@t3tools/contracts";

import { cn } from "~/lib/utils";
import { SoloMoon } from "./SoloMoon";

const WORKING = {
  label: msg({ context: "Solo row status" })`Working`,
  text: "text-(--duet-working-text,var(--info-foreground))",
  pill: "bg-(--duet-working-text,var(--info-foreground))/10",
};
const DONE = {
  label: msg({ context: "Solo row status" })`Done`,
  text: "text-(--duet-ready-text,var(--success-foreground))",
  pill: "bg-(--duet-ready,var(--success))/12",
};
const STATUS = {
  working: WORKING,
  scheduled: WORKING,
  "needs-input": {
    label: msg({ context: "Solo row status" })`Needs you`,
    text: "text-(--duet-needs-input-text,var(--warning-foreground))",
    pill: "bg-(--duet-needs-input,var(--warning-foreground))/12",
  },
  ready: DONE,
  done: DONE,
  failed: {
    label: msg({ context: "Solo row status" })`Failed`,
    text: "text-error-foreground",
    pill: "bg-error-foreground/10",
  },
  stopped: {
    label: msg({ context: "Solo row status" })`Stopped`,
    text: "text-muted-foreground",
    pill: "bg-foreground/6",
  },
  offline: {
    label: msg({ context: "Solo row status" })`Offline`,
    text: "text-muted-foreground",
    pill: "bg-foreground/6",
  },
};

type SoloStatus = keyof typeof STATUS;

export function soloStatusLabel(status: SoloStatus, m: ReturnType<typeof useMessages>): string {
  return m(STATUS[status].label);
}

/** The status word's color, the same one the sidebar's Duet rows use. */
export const soloStatusTextClass = (status: SoloStatus) => STATUS[status].text;

/** A Solo's status word; finished work reads as a green "Done" chip. With `pill`, every status
 * sits in a tinted chip, as in the details pane's list. */
export function SoloStatusChip({
  status,
  pill = false,
}: {
  readonly status: SoloStatus;
  readonly pill?: boolean;
}) {
  const m = useMessages();
  const visual = STATUS[status];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-meta",
        visual.text,
        visual === DONE && "rounded-full bg-(--duet-ready,var(--success))/12 px-2 py-0.5",
        pill && "h-5.5 rounded-full px-2 text-caption font-medium",
        pill && visual.pill,
      )}
    >
      {status === "offline" ? <WifiOffIcon aria-hidden className="size-3" /> : null}
      {m(visual.label)}
    </span>
  );
}

export function DuetSoloRow({
  title,
  status,
  driver,
  model,
  elapsed,
  remoteLabel,
  selected = false,
  trigger,
  tooltipProps,
}: {
  readonly title: string;
  readonly status: SoloStatus | "unknown";
  /** The provider driver, which picks the moon's tone. */
  readonly driver: string | null | undefined;
  readonly model?: ReactNode;
  readonly elapsed?: ReactNode;
  readonly remoteLabel?: string;
  /** The Solo is the one open beside the Duet. */
  readonly selected?: boolean;
  readonly trigger?: ComponentPropsWithRef<"button">;
  readonly tooltipProps?: ComponentPropsWithRef<"button">;
}) {
  const gt = useGT();
  const m = useMessages();
  const visual = status === "unknown" ? null : STATUS[status];
  const label = visual ? m(visual.label) : gt`Loading Solo`;
  const provider = driver ? PROVIDER_DISPLAY_NAMES[driver as ProviderDriverKind] : undefined;
  const className = cn(
    "my-1 flex min-h-15 w-full min-w-0 items-center gap-3 rounded-[18px] bg-(--duet-card) py-2.5 ps-2.5 pe-3.5 text-start [--muted-foreground:var(--duet-details-popover-muted,var(--duet-conversation-muted))]",
    status === "needs-input" && "inset-ring inset-ring-approval-boundary",
    selected && "inset-ring-[1.5px] inset-ring-foreground/45",
  );
  const content = (
    <>
      {visual && status !== "unknown" ? (
        <SoloMoon
          driver={driver}
          state={soloMoonState(status)}
          disc
          size={40}
          className="size-10"
        />
      ) : (
        <span
          aria-hidden
          className="grid size-10 shrink-0 place-items-center rounded-full bg-background inset-ring inset-ring-foreground/6"
        />
      )}
      {visual ? (
        <>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="truncate text-label font-semibold text-foreground">{title}</span>
            {/* Parts that render nothing, such as an unstarted timer, drop their separator. */}
            <span className="flex min-w-0 items-center overflow-hidden text-meta whitespace-nowrap text-muted-foreground *:shrink-0 *:last:min-w-0 *:last:shrink *:last:truncate *:not-first:before:px-1 *:not-first:before:content-['·']">
              <span>{gt({ context: "Solo card meta" })`Solo`}</span>
              {provider ? <span>{provider}</span> : null}
              {model ? <span>{model}</span> : null}
              {elapsed}
              {remoteLabel ? <span>{gt`on ${{ environment: remoteLabel }}`}</span> : null}
            </span>
          </span>
          {status === "unknown" ? null : <SoloStatusChip status={status} />}
        </>
      ) : (
        <span className="grid min-w-0 flex-1 gap-1.5">
          <span
            aria-hidden
            className="h-2.5 w-1/3 rounded-full bg-(--duet-row-active,var(--duet-card-hover))"
          />
          <span
            aria-hidden
            className="h-2 w-1/2 rounded-full bg-(--duet-row-active,var(--duet-card-hover))"
          />
        </span>
      )}
      {trigger ? (
        <ChevronRightIcon aria-hidden className="size-3.75 shrink-0 text-dim-foreground" />
      ) : null}
    </>
  );
  const props = {
    "data-duet-solo-row": status,
    "data-v2-item-type": "subagent",
    "data-selected": selected ? "" : undefined,
  };
  return trigger ? (
    <button
      {...mergeProps<"button">(tooltipProps, trigger)}
      {...props}
      type="button"
      aria-current={selected ? "true" : undefined}
      aria-label={gt`${{ title }}, ${{ status: label }}. Open Solo`}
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
