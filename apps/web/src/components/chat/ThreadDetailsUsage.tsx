import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type OrchestrationV2CaptainContextDiagnostics,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  type LimitPace,
  type LimitPoolWindow,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import type { MessageResolver } from "~/i18n/messages";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { BoxIcon, CalendarRangeIcon, GaugeIcon, Minimize2Icon, TimerIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentScope } from "../../state/session";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { observeResize } from "../../lib/observeResize";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { UsageAccessDialog } from "../usage/UsageAccessDialog";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadDetailsCaptainContext } from "./ThreadDetailsCaptainContext";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ContextWindowSegments } from "./ContextWindowMeter";
import { contextWindowSegments } from "./compaction.logic";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  nextPoolReset,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

const USAGE_ROW_CLASS =
  "col-span-full grid min-w-0 grid-cols-subgrid items-center gap-x-2.5 text-meta";

const PACE_LABEL: Record<LimitPace, string> = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
};
export interface ThreadDetailsUsageInput {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly captainContextDiagnostics: OrchestrationV2CaptainContextDiagnostics | null;
}

export type UsageTone = "error" | "warning" | null;

function limitTone(left: number): UsageTone {
  if (left <= 10) return "error";
  if (left <= 20) return "warning";
  return null;
}

/** Provider limits share the canvas's icon and label columns; each row opens the usage page. */
export function ThreadDetailsUsage({
  environmentId,
  providerInstanceId,
  model,
  providers,
  sources,
}: Omit<ThreadDetailsUsageInput, "contextWindow" | "captainContextDiagnostics"> & {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources);
  if (!resolved && quotas.length === 0) return null;

  return (
    <ThreadDetailsSection title={gt`Usage limits`} variant="usage">
      {resolved?.kind === "pool" ? (
        resolved.windows.map((window) => <PoolRow key={window.id} window={window} now={now} />)
      ) : resolved?.limits.needsUsageAccess && providerInstanceId !== null ? (
        <UsageAccessRow
          environmentId={environmentId}
          instanceId={providerInstanceId}
          providers={providers}
        />
      ) : (
        resolved &&
        (quotas.length === 0 || limitsNotice(resolved.limits) === null) && (
          <InstanceRows limits={resolved.limits} now={now} />
        )
      )}
      {quotas.map(({ key, accountLabel, window }) => (
        <LimitRow key={key} window={window} now={now} accountLabel={accountLabel} />
      ))}
    </ThreadDetailsSection>
  );
}

function InstanceRows({
  limits,
  now,
}: {
  readonly limits: ServerProviderUsageLimits;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const notice = limitsNotice(limits, m);
  if (notice) {
    return (
      <UsageRow
        label={gt({ context: "usage limits row label" })`Limits`}
        icon={<TimerIcon />}
        fill={null}
        tone={null}
        value={gt`Unavailable`}
        description={[notice]}
        tooltip={<span className="text-foreground">{notice}</span>}
        opensUsage
      />
    );
  }
  return limits.windows.map((window) => <LimitRow key={window.id} window={window} now={now} />);
}

/** Limits that need T3 to read the agent's sign-in, which the user has not allowed yet. */
function UsageAccessRow({
  environmentId,
  instanceId,
  providers,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly providers: readonly ServerProvider[];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const canAnswer = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const provider = providers.find((entry) => entry.instanceId === instanceId);
  if (provider === undefined) return null;
  return (
    <>
      <div className="col-span-3 grid h-6 grid-cols-subgrid items-center px-2.5">
        <span className="text-muted-foreground">
          {gt({ context: "usage limits row label" })`Limits`}
        </span>
        <span className="col-span-2 text-end">
          {canAnswer ? (
            <Button size="micro" variant="secondary" onClick={() => setOpen(true)}>
              {gt({ context: "allow reading an agent's usage limits" })`Set up`}
            </Button>
          ) : (
            <span className="text-muted-foreground">{gt`Unavailable`}</span>
          )}
        </span>
      </div>
      {open ? (
        <UsageAccessDialog
          prompts={[
            {
              environmentId,
              environmentLabel: "",
              instanceId,
              driver: provider.driver,
            },
          ]}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  );
}

interface ThreadDetailsContextProps {
  readonly usage: ContextWindowSnapshot | null;
  /** Present only on Captain threads; adds the Duet briefing row below the context row. */
  readonly captainContextDiagnostics?: OrchestrationV2CaptainContextDiagnostics | null | undefined;
  readonly onCompact?: (() => void) | undefined;
  /** Why compacting cannot start now; the button stays hoverable to say so. */
  readonly compactUnavailableReason?: string | null | undefined;
  /** Keeps Compact on the row before the provider reports usage, as a Duet's sidebar does. */
  readonly compactWithoutUsage?: boolean | undefined;
}

export function ThreadContextPopover(props: ThreadDetailsContextProps) {
  const gt = useGT();
  const label = gt`Context window`;
  return (
    <Popover>
      <SharedTooltipTrigger render={<span className="flex shrink-0" />} label={label} side="bottom">
        <PopoverTrigger
          render={
            <Button
              className="[-webkit-app-region:no-drag]"
              variant="ghost"
              size="icon-xs"
              aria-label={label}
            />
          }
        >
          <GaugeIcon />
        </PopoverTrigger>
      </SharedTooltipTrigger>
      <PopoverPopup align="end" width="sm" padding="compact" aria-label={label}>
        <div className="grid grid-cols-[1rem_minmax(0,max-content)_minmax(min-content,1fr)] gap-x-1.5">
          <ThreadDetailsContext {...props} />
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** Context fills as tokens are used. Compact follows the composer's real provider command. */
export function ThreadDetailsContext({
  usage,
  captainContextDiagnostics,
  onCompact,
  compactUnavailableReason,
  compactWithoutUsage = false,
}: ThreadDetailsContextProps) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const [collapsed, setCollapsed] = useLocalStorage(
    "thread-details:collapsed:Context breakdown",
    true,
    Schema.Boolean,
  );
  const briefing = captainContextDiagnostics ? (
    <ThreadDetailsCaptainContext diagnostics={captainContextDiagnostics} />
  ) : null;
  const compactButton = onCompact ? (
    <CompactContextButton onCompact={onCompact} unavailableReason={compactUnavailableReason} />
  ) : null;
  if (!usage) {
    const row = (
      <UsageRow
        label={gt({ context: "context window row label" })`Context`}
        icon={<GaugeIcon />}
        fill={null}
        tone={null}
        value={gt({ context: "context usage not reported" })`N/A`}
        tooltip={gt`The provider has not reported context usage.`}
      />
    );
    return (
      <ThreadDetailsSection title={gt`Context window`} variant="usage">
        {compactWithoutUsage && compactButton ? (
          <div className={USAGE_ROW_CLASS}>
            {/* The subgrid's end padding keeps N/A clear of the button laid over its last column. */}
            <div className="col-span-full row-start-1 grid grid-cols-subgrid pe-7.5">{row}</div>
            <span className="col-start-3 row-start-1 flex self-center justify-self-end">
              {compactButton}
            </span>
          </div>
        ) : (
          row
        )}
        {briefing}
      </ThreadDetailsSection>
    );
  }
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const used = maxTokens !== null ? Math.max(0, Math.min(100, usage.usedPercentage ?? 0)) : null;
  const usedTokens = formatContextWindowTokens(usage.usedTokens, locale);
  const contextLabel =
    maxTokens !== null
      ? used !== null
        ? gt`Context: ${{ used: usedTokens }} / ${{ max: formatContextWindowTokens(maxTokens, locale) }} tokens, ${{ percent: Math.round(used) }}% used`
        : gt`Context: ${{ used: usedTokens }} / ${{ max: formatContextWindowTokens(maxTokens, locale) }} tokens used`
      : gt`Context: ${{ usedTokens }} tokens used`;
  return (
    <ThreadDetailsSection title={gt`Context window`} variant="usage">
      <Collapsible
        className="col-span-full grid grid-cols-subgrid"
        open={!collapsed}
        onOpenChange={(open) => setCollapsed(!open)}
      >
        <div className={cn(USAGE_ROW_CLASS, "h-8")}>
          <CollapsibleTrigger
            render={<ThreadDetailsControl part="usage" />}
            aria-label={contextLabel}
          >
            <GaugeIcon className="size-4 shrink-0" />
            <span className="flex h-6 items-center text-foreground">
              {gt({ context: "context window row label" })`Context`}
            </span>
            <span className={cn("flex items-center gap-1.5", onCompact && "pe-7.5")}>
              <span className="min-w-12 flex-1">
                {used !== null ? <ContextWindowSegments usage={usage} minSegmentWidth={2} /> : null}
              </span>
              <span className="shrink-0 text-end tabular-nums text-muted-foreground">
                {used !== null ? `${Math.round(used)}%` : ""}
              </span>
            </span>
          </CollapsibleTrigger>
          <span className="col-start-3 row-start-1 flex justify-self-end">{compactButton}</span>
        </div>
        <CollapsiblePanel className="col-span-full">
          <div className="px-0.5 pb-0.5">
            <div className="surface-composer rounded-lg p-0.5">
              <dl className="text-meta">
                {contextWindowSegments(usage, m).map((segment) => (
                  <div
                    key={segment.label}
                    className="flex h-8 items-center justify-between gap-2 px-2.5"
                  >
                    <dt className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden
                        className={cn("size-2 shrink-0 rounded-xs", segment.color)}
                      />
                      {segment.label}
                    </dt>
                    <dd className="text-caption tabular-nums text-muted-foreground">
                      {segment.tokens.toLocaleString(locale)}
                    </dd>
                  </div>
                ))}
                <div className="flex min-h-8 items-center justify-between gap-2 px-2.5">
                  <dt>
                    {maxTokens !== null
                      ? gt({ context: "context window tokens" })`Used / max`
                      : gt({ context: "context window tokens" })`Used`}
                  </dt>
                  <dd className="text-caption tabular-nums text-muted-foreground">
                    {maxTokens !== null
                      ? gt`${{ used: usage.usedTokens.toLocaleString(locale) }} / ${{ max: maxTokens.toLocaleString(locale) }}`
                      : usage.usedTokens.toLocaleString(locale)}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </CollapsiblePanel>
      </Collapsible>
      {briefing}
    </ThreadDetailsSection>
  );
}

function CompactContextButton({
  onCompact,
  unavailableReason,
}: {
  readonly onCompact: () => void;
  readonly unavailableReason: string | null | undefined;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="secondary"
            aria-label={gt`Compact context`}
            aria-disabled={unavailableReason ? true : undefined}
            aria-description={unavailableReason ?? undefined}
            onClick={unavailableReason ? undefined : onCompact}
          />
        }
      >
        <Minimize2Icon className="size-[13px]" />
      </TooltipTrigger>
      <TooltipPopup side="top">{unavailableReason ?? gt`Compact context`}</TooltipPopup>
    </Tooltip>
  );
}

function resetLabel(
  window: ServerProviderUsageWindow,
  now: number,
  resolve: MessageResolver,
): string | null {
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const remainingMs = resetsAt - now;
  if (!(remainingMs > 0)) return null;
  return isWeeklyWindow(window)
    ? new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(resetsAt)
    : formatDuration(remainingMs, resolve);
}

function isWeeklyWindow(window: ServerProviderUsageWindow): boolean {
  return (window.windowDurationMins ?? 0) >= 24 * 60 || /week/i.test(window.label);
}

function LimitRow({
  window,
  now,
  pooledAccounts = 1,
  accountLabel,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
  readonly pooledAccounts?: number;
  readonly accountLabel?: string;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const left = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const pace = paceOf(window, now);
  const timeLeft = paceRemainingPercent(window, now);
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const remainingMs = resetsAt - now;
  const weekly = isWeeklyWindow(window);
  const modelLabel =
    weekly && window.id.startsWith("seven_day_")
      ? /^Weekly\s*·\s*(.+)$/i.exec(window.label)?.[1]
      : undefined;
  const reset = resetLabel(window, now, m);
  const details = [
    accountLabel || null,
    pace ? m(PACE_LABEL[pace]) : null,
    timeLeft !== null ? gt`${{ timeLeft }}% of the window left` : null,
    window.resetsAt && resetsAt > now
      ? gt`Resets in ${{ duration: formatDuration(remainingMs, m) }}`
      : null,
    window.resetsAt && remainingMs > 0
      ? formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)
      : null,
  ].filter((detail) => detail !== null);
  return (
    <UsageRow
      label={modelLabel ?? window.label}
      shortLabel={weekly && !modelLabel ? window.label.replace(/\s*·\s*Weekly$/i, "") : undefined}
      icon={modelLabel ? <BoxIcon /> : weekly ? <CalendarRangeIcon /> : <TimerIcon />}
      fill={displayed}
      tone={limitTone(left)}
      tick={timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed)}
      value={`${displayed}%`}
      ariaValue={showUsed ? gt`${{ used: displayed }}% used` : gt`${{ left }}% left`}
      description={details}
      opensUsage
      trailing={
        reset ? (
          <span className="whitespace-nowrap text-caption text-dim-foreground">{reset}</span>
        ) : undefined
      }
      tooltip={
        <>
          <span className="text-foreground">
            {showUsed
              ? gt`${{ label: window.label }}: ${{ used: displayed }}% used`
              : gt`${{ label: window.label }}: ${{ left }}% left`}
          </span>
          {accountLabel ? <span className="text-muted-foreground">{accountLabel}</span> : null}
          {pace && timeLeft !== null ? (
            <span>
              <span className="block">{m(PACE_LABEL[pace])}</span>
              <span className="block">{gt`${{ timeLeft }}% of the window left`}</span>
            </span>
          ) : null}
          {window.resetsAt && remainingMs > 0 ? (
            <span>
              <span className="block">
                {pooledAccounts > 1
                  ? gt`Next reset in ${{ duration: formatDuration(remainingMs, m) }}`
                  : gt`Resets in ${{ duration: formatDuration(remainingMs, m) }}`}
              </span>
              <span className="block">
                {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)}
              </span>
            </span>
          ) : null}
          {pooledAccounts > 1 ? (
            <span>
              <T>
                Across <Var>{pooledAccounts}</Var> accounts
              </T>
            </span>
          ) : null}
        </>
      }
    />
  );
}

function PoolRow({ window, now }: { readonly window: LimitPoolWindow; readonly now: number }) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const left = window.remainingPercent;
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const accounts = window.members.length;
  const from = poolSources(window);
  const sourceLabels = [...from.hubs, ...(from.signedIn ? [gt`Signed-in accounts`] : [])];
  const next = nextPoolReset(window, now);
  const resetsAt = next?.member.window.resetsAt;
  const reset =
    next && resetsAt
      ? {
          duration: formatDuration(next.at - now, m),
          time: formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, m),
        }
      : null;
  const details = [
    window.pace ? m(PACE_LABEL[window.pace]) : null,
    next && reset
      ? accounts > 1
        ? gt`+${{ percent: next.restoresPercent }}% in ${{ duration: reset.duration }}`
        : gt`Resets in ${{ duration: reset.duration }}`
      : null,
    reset?.time ?? null,
    sourceLabels.length > 0 ? gt`From ${{ sources: sourceLabels.join(", ") }}` : null,
  ].filter((detail) => detail !== null);
  return (
    <UsageRow
      label={window.label}
      icon={<TimerIcon />}
      fill={displayed}
      tone={limitTone(left)}
      tick={
        window.paceRemainingPercent === null
          ? null
          : usageLimitDisplayPercent(window.paceRemainingPercent, showUsed)
      }
      value={`${displayed}%`}
      ariaValue={showUsed ? gt`${{ used: displayed }}% used` : gt`${{ left }}% left`}
      trailing={
        reset ? (
          <span className="whitespace-nowrap text-caption text-dim-foreground">
            {reset.duration}
          </span>
        ) : undefined
      }
      description={details}
      opensUsage
      tooltip={
        <>
          <span className="text-foreground">
            {showUsed
              ? accounts > 1
                ? gt`${{ label: window.label }}: ${{ used: displayed }}% used across ${{ accounts }} accounts`
                : gt`${{ label: window.label }}: ${{ used: displayed }}% used`
              : accounts > 1
                ? gt`${{ label: window.label }}: ${{ left }}% left across ${{ accounts }} accounts`
                : gt`${{ label: window.label }}: ${{ left }}% left`}
          </span>
          {details.map((detail) => (
            <span key={detail} className="text-muted-foreground">
              {detail}
            </span>
          ))}
        </>
      }
    />
  );
}

function UsageMeter({
  fill,
  tone,
  tick = null,
  className,
}: {
  readonly fill: number | null;
  readonly tone: UsageTone;
  readonly tick?: number | null;
  readonly className?: string;
}) {
  return (
    <span
      data-usage-meter-track
      className={cn(
        "relative block h-1 rounded-full bg-(--usage-meter-track,color-mix(in_oklab,var(--contrast-muted-foreground)_20%,transparent)) forced-colors:outline",
        className,
      )}
    >
      {fill !== null && fill > 0 ? (
        <span
          className={cn(
            "absolute inset-y-0 left-0 rounded-full",
            "forced-colors:bg-[Highlight]",
            tone === "error"
              ? "bg-error"
              : tone === "warning"
                ? "bg-warning"
                : "bg-(--usage-meter-fill,color-mix(in_oklab,var(--contrast-foreground)_80%,transparent))",
          )}
          style={{ width: `max(${fill}%, 2px)` }}
        />
      ) : null}
      {tick !== null ? (
        <span
          aria-hidden
          className="absolute -top-[3px] h-2.5 w-0.5 rounded-sm bg-muted-foreground"
          style={{ left: `${tick}%` }}
        />
      ) : null}
    </span>
  );
}

/** One label, hairline, and value row; the whole row opens the details tooltip. With `opensUsage` it links to the usage page. */
export function UsageRow({
  label,
  shortLabel,
  icon,
  fill,
  tone,
  tick = null,
  value,
  ariaValue = value,
  description = [],
  tooltip,
  trailing,
  opensUsage = false,
  meterBelow = false,
}: {
  readonly label: string;
  readonly shortLabel?: string | undefined;
  readonly icon: ReactNode;
  readonly fill: number | null;
  readonly tone: UsageTone;
  readonly tick?: number | null;
  readonly value: string;
  readonly ariaValue?: string;
  /** Tooltip details a screen reader announces after the row's name. */
  readonly description?: readonly string[];
  readonly tooltip: ReactNode;
  readonly trailing?: ReactNode;
  readonly opensUsage?: boolean;
  readonly meterBelow?: boolean;
}) {
  const gt = useGT();
  const descriptionId = useId();
  const rowProps = {
    "aria-label": gt`${{ label }}: ${{ value: ariaValue }}`,
    "aria-describedby": description.length > 0 ? descriptionId : undefined,
    className: cn(
      "col-span-full grid min-w-0 grid-cols-subgrid items-center gap-x-1.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      meterBelow && "content-center grid-rows-[auto_0.25rem] gap-y-0.5",
      opensUsage ? "cursor-pointer" : "cursor-default",
    ),
  };
  return (
    <Tooltip>
      <div className={cn(USAGE_ROW_CLASS, "h-8", meterBelow && "text-caption")}>
        <TooltipTrigger
          render={
            opensUsage ? <Link to="/usage" {...rowProps} /> : <div tabIndex={0} {...rowProps} />
          }
        >
          <span className="shrink-0 text-muted-foreground [&>svg]:size-4">{icon}</span>
          {shortLabel && shortLabel !== label ? (
            <UsageLabel key={label} label={label} shortLabel={shortLabel} />
          ) : (
            <span className="truncate">{label}</span>
          )}
          <span className={meterBelow ? "contents" : "flex items-center justify-end gap-1.5"}>
            {fill !== null ? (
              <UsageMeter
                fill={fill}
                tone={tone}
                tick={tick}
                className={meterBelow ? "col-start-2 col-end-4 row-start-2" : "min-w-12 flex-1"}
              />
            ) : null}
            <span
              className={cn(
                "shrink-0 whitespace-nowrap text-end tabular-nums text-muted-foreground",
                meterBelow && "col-start-3 row-start-1",
                tone === "error" && "text-error-foreground",
                tone === "warning" && "text-warning-foreground",
              )}
            >
              {value}
            </span>
            {fill !== null && trailing ? <span className="shrink-0">{trailing}</span> : null}
          </span>
          {description.length > 0 ? (
            <span id={descriptionId} hidden>
              {description.join(". ")}
            </span>
          ) : null}
        </TooltipTrigger>
      </div>
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5 text-muted-foreground">
          {tooltip}
          {opensUsage ? <span>{gt`Open usage`}</span> : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function UsageLabel({
  label,
  shortLabel,
}: {
  readonly label: string;
  readonly shortLabel: string;
}) {
  const fullLabel = useRef<HTMLSpanElement>(null);
  const [shortened, setShortened] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- chooses the shorter label only when the grid's measured space cannot fit the full label
  useLayoutEffect(() => {
    const element = fullLabel.current;
    if (!element) return;
    const measure = () => setShortened(element.scrollWidth > element.clientWidth);
    measure();
    return observeResize(element, measure);
  }, []);
  return (
    <span className="relative min-w-0">
      {/* The full label retains its intrinsic width so shortening cannot oscillate the grid. */}
      <span ref={fullLabel} className={cn("block truncate", shortened && "invisible")}>
        {label}
      </span>
      {shortened ? <span className="absolute inset-0 truncate">{shortLabel}</span> : null}
    </span>
  );
}
