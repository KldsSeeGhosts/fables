/* oxlint-disable t3code/no-styled-raw-controls -- Glance tiles are compact meters that open a popover, not standalone button chrome. */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, PullRequestChecksState, ScopedThreadRef } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { threadDetailsSlotRef, threadGlanceSlotKey } from "../../layout/threadDetailsSlot";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { cn } from "../../lib/utils";
import { useDuetPullRequests } from "../../state/captainActivity";
import {
  ThreadDetailsContext,
  ThreadDetailsUsage,
  type ThreadDetailsUsageInput,
} from "../chat/ThreadDetailsUsage";
import {
  resolveThreadDetailsLimits,
  type ThreadDetailsLimits,
} from "../chat/ThreadDetailsUsage.logic";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

const USAGE_GRID = "grid grid-cols-[1rem_minmax(0,max-content)_minmax(min-content,1fr)] gap-x-1.5";

const CHECKS_TONE: Record<PullRequestChecksState | "none", string> = {
  passing: "bg-(--duet-ready)",
  pending: "bg-(--duet-needs-input)",
  failing: "bg-error-foreground",
  none: "bg-dim-foreground/50",
};

/**
 * Context, usage and pull requests under a Duet's name, whichever tab is open. The chat's
 * details card owns context and usage, so it portals those tiles into this row's slot.
 */
export function DuetGlanceRow({
  threadRef,
  conversationRef,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly conversationRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const slotRef = threadDetailsSlotRef(threadGlanceSlotKey(scopedThreadKey(threadRef)));
  return (
    <div
      role="group"
      aria-label={gt`At a glance`}
      data-duet-glance
      className="flex gap-1.5 px-3 pb-3"
    >
      <div ref={slotRef} className="contents" />
      <DuetPullRequestsTile conversationRef={conversationRef} />
    </div>
  );
}

function GlanceTile({
  label,
  value,
  meter,
  popupLabel,
  children,
}: {
  readonly label: string;
  readonly value: string;
  readonly meter: ReactNode;
  readonly popupLabel: string;
  readonly children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`${label}: ${value}`}
        render={
          <button
            type="button"
            data-duet-glance-tile=""
            className="flex min-w-0 flex-1 basis-0 cursor-pointer flex-col gap-1.5 rounded-lg border border-(--duet-hairline) bg-(--duet-card) px-2.5 py-2 text-start outline-none hover:bg-(--duet-card-hover) focus-visible:outline-2 focus-visible:outline-ring"
          />
        }
      >
        <span className="flex min-w-0 items-baseline justify-between gap-1 text-caption text-muted-foreground">
          <span className="truncate">{label}</span>
          <span className="shrink-0 tabular-nums text-foreground">{value}</span>
        </span>
        {meter}
      </PopoverTrigger>
      <PopoverPopup align="start" width="sm" padding="compact" aria-label={popupLabel}>
        {children}
      </PopoverPopup>
    </Popover>
  );
}

function Meter({ percent, tone }: { readonly percent: number | null; readonly tone: string }) {
  return (
    <span aria-hidden className="h-1 overflow-hidden rounded-full bg-(--duet-hairline)">
      {percent !== null ? (
        <span className={cn("block h-full rounded-full", tone)} style={{ width: `${percent}%` }} />
      ) : null}
    </span>
  );
}

function lowestLimitLeft(limits: ThreadDetailsLimits | null): number | null {
  const left =
    limits === null
      ? []
      : limits.kind === "pool"
        ? limits.windows.map((window) => window.remainingPercent)
        : limitsNotice(limits.limits) === null
          ? limits.limits.windows.map(remainingPercent)
          : [];
  return left.length > 0 ? Math.min(...left) : null;
}

/** The tiles the chat's details card fills: they need its composer's compact command. */
export function DuetGlanceTiles({
  environmentId,
  usage,
  showUsage,
  showContext,
  onCompact,
  compactUnavailableReason,
}: {
  readonly environmentId: EnvironmentId;
  readonly usage: ThreadDetailsUsageInput;
  readonly showUsage: boolean;
  readonly showContext: boolean;
  readonly onCompact?: (() => void) | undefined;
  readonly compactUnavailableReason?: string | null | undefined;
}) {
  const gt = useGT();
  const nowMinute = useNowMinute(showUsage);
  const context = usage.contextWindow;
  const maxTokens = context?.maxTokens != null && context.maxTokens > 0 ? context.maxTokens : null;
  const used =
    context && maxTokens !== null
      ? Math.round(Math.max(0, Math.min(100, context.usedPercentage ?? 0)))
      : null;
  const left = showUsage
    ? lowestLimitLeft(
        resolveThreadDetailsLimits(
          usage.providerInstanceId,
          usage.model,
          usage.providers,
          usage.sources,
          Date.parse(`${nowMinute}:00Z`),
        ),
      )
    : null;
  return (
    <>
      {showContext ? (
        <GlanceTile
          label={gt({ context: "context window tile" })`Context`}
          value={used !== null ? `${used}%` : gt({ context: "context usage not reported" })`N/A`}
          meter={
            <Meter
              percent={used}
              tone={used !== null && used >= 85 ? "bg-(--duet-needs-input)" : "bg-(--duet-working)"}
            />
          }
          popupLabel={gt`Context window`}
        >
          <div className={USAGE_GRID}>
            <ThreadDetailsContext
              usage={context}
              captainContextDiagnostics={usage.captainContextDiagnostics}
              onCompact={onCompact}
              compactUnavailableReason={compactUnavailableReason}
            />
          </div>
        </GlanceTile>
      ) : null}
      {left !== null ? (
        <GlanceTile
          label={gt({ context: "usage limits tile" })`Usage`}
          value={gt`${{ percent: left }}% left`}
          meter={
            <Meter
              percent={left}
              tone={
                left <= 10
                  ? "bg-error-foreground"
                  : left <= 20
                    ? "bg-(--duet-needs-input)"
                    : "bg-(--duet-ready)"
              }
            />
          }
          popupLabel={gt`Usage limits`}
        >
          <div className={USAGE_GRID}>
            <ThreadDetailsUsage {...usage} environmentId={environmentId} />
          </div>
        </GlanceTile>
      ) : null}
    </>
  );
}

function DuetPullRequestsTile({ conversationRef }: { readonly conversationRef: ScopedThreadRef }) {
  const gt = useGT();
  const prs = useDuetPullRequests(conversationRef);
  const openPrLink = useOpenPrLink(conversationRef);
  const checksLabel: Record<PullRequestChecksState | "none", string> = {
    passing: gt`Checks passed`,
    pending: gt`Checks running`,
    failing: gt`Checks failing`,
    none: gt`No checks yet`,
  };
  return (
    <GlanceTile
      label={gt({ context: "pull requests tile" })`PRs`}
      value={
        prs.length === 0
          ? gt({ context: "no open pull requests" })`None`
          : gt`${{ count: prs.length }} open`
      }
      meter={
        prs.length === 0 ? (
          <Meter percent={null} tone="" />
        ) : (
          <span aria-hidden className="flex h-1 gap-0.5">
            {prs.slice(0, 8).map((pr) => (
              <span
                key={pr.key}
                className={cn("flex-1 rounded-full", CHECKS_TONE[pr.checks ?? "none"])}
              />
            ))}
          </span>
        )
      }
      popupLabel={gt`Open pull requests`}
    >
      {prs.length === 0 ? (
        <p className="px-1 py-1 text-meta text-muted-foreground">
          {gt`No open pull requests from this Duet or its Solos.`}
        </p>
      ) : (
        <ul className="-mx-1 flex max-h-80 flex-col overflow-y-auto">
          {prs.map((pr) => (
            <li key={pr.key}>
              <a
                href={pr.url}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => void openPrLink(event, pr.url, pr.threadRef)}
                className="flex min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-meta outline-none hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span
                  aria-hidden
                  className={cn("size-2 shrink-0 rounded-full", CHECKS_TONE[pr.checks ?? "none"])}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-foreground">
                    {pr.title === null ? `#${pr.number}` : `#${pr.number} ${pr.title}`}
                  </span>
                  <span className="flex min-w-0 gap-1.5 text-caption text-muted-foreground">
                    <span className="shrink-0">
                      {pr.isDraft ? gt`Draft` : checksLabel[pr.checks ?? "none"]}
                    </span>
                    <span className="truncate">{pr.repository}</span>
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </GlanceTile>
  );
}
