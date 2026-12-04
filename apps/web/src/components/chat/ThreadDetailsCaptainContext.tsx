import type { OrchestrationV2CaptainContextDiagnostics } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ScrollTextIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";

const ROW_CLASS = "flex h-8 items-center justify-between gap-2 px-2.5";
const VALUE_CLASS = "shrink-0 text-caption tabular-nums text-muted-foreground";

/** The Duet briefing sent with the latest run: its byte budget, sections, and delivery. */
export function ThreadDetailsCaptainContext({
  diagnostics,
}: {
  readonly diagnostics: OrchestrationV2CaptainContextDiagnostics;
}) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useLocalStorage(
    "thread-details:collapsed:Briefing context",
    true,
    Schema.Boolean,
  );
  const { mode, complete, totalBytes, maxBytes, sections, contentHash, transportOutcome } =
    diagnostics;
  const used = maxBytes > 0 ? Math.max(0, Math.min(100, (totalBytes / maxBytes) * 100)) : null;
  const undelivered = transportOutcome !== "delivered";
  const modeLabel =
    mode === "full"
      ? gt({ context: "Duet briefing mode" })`Full`
      : gt({ context: "Duet briefing mode" })`Unchanged`;
  const statusLabel = complete
    ? gt({ context: "Duet briefing status" })`Complete`
    : gt({ context: "Duet briefing status" })`Trimmed`;
  const deliveryLabel =
    transportOutcome === "dropped"
      ? gt({ context: "Duet briefing delivery" })`Dropped`
      : transportOutcome === "fallback"
        ? gt({ context: "Duet briefing delivery" })`Fallback`
        : null;
  const budget = gt`${{ used: formatBytes(totalBytes) }} / ${{ max: formatBytes(maxBytes) }}`;
  const rowLabel = [gt`Briefing: ${{ budget }}`, modeLabel, statusLabel, deliveryLabel]
    .filter((part) => part !== null)
    .join(", ");

  return (
    <Collapsible
      className="col-span-full grid grid-cols-subgrid"
      open={!collapsed}
      onOpenChange={(open) => setCollapsed(!open)}
    >
      <div className="col-span-full grid h-8 min-w-0 grid-cols-subgrid items-center gap-x-1.5 text-meta">
        <CollapsibleTrigger render={<ThreadDetailsControl part="usage" />} aria-label={rowLabel}>
          <ScrollTextIcon className="size-4 shrink-0" />
          <span className="flex h-6 items-center text-foreground">
            {gt({ context: "Duet briefing row label" })`Briefing`}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="min-w-12 flex-1">
              {used !== null ? (
                <span className="relative block h-1 rounded-full bg-(--usage-meter-track,color-mix(in_oklab,var(--contrast-muted-foreground)_20%,transparent))">
                  {used > 0 ? (
                    <span
                      className={cn(
                        "absolute inset-y-0 left-0 rounded-full",
                        undelivered
                          ? "bg-warning"
                          : "bg-(--usage-meter-fill,color-mix(in_oklab,var(--contrast-foreground)_80%,transparent))",
                      )}
                      style={{ width: `max(${used}%, 2px)` }}
                    />
                  ) : null}
                </span>
              ) : null}
            </span>
            <span
              className={cn(
                "shrink-0 text-end tabular-nums",
                undelivered ? "text-warning-foreground" : "text-muted-foreground",
              )}
            >
              {deliveryLabel ?? (used !== null ? `${Math.round(used)}%` : "")}
            </span>
          </span>
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel className="col-span-full">
        <div className="px-0.5 pb-0.5">
          <div className="surface-composer rounded-lg p-0.5">
            <dl className="text-meta">
              <div className={ROW_CLASS}>
                <dt>{gt({ context: "Duet briefing" })`Mode`}</dt>
                <dd className={VALUE_CLASS}>{modeLabel}</dd>
              </div>
              <div className={ROW_CLASS}>
                <dt>{gt({ context: "Duet briefing" })`Status`}</dt>
                <dd className={VALUE_CLASS}>{statusLabel}</dd>
              </div>
              {deliveryLabel ? (
                <div className={ROW_CLASS}>
                  <dt>{gt({ context: "Duet briefing" })`Delivery`}</dt>
                  <dd className={cn(VALUE_CLASS, "text-warning-foreground")}>{deliveryLabel}</dd>
                </div>
              ) : null}
              <div className={ROW_CLASS}>
                <dt>{gt({ context: "Duet briefing bytes" })`Used / max`}</dt>
                <dd className={VALUE_CLASS}>{budget}</dd>
              </div>
              <div className={ROW_CLASS}>
                <dt>{gt({ context: "Duet briefing content hash" })`Hash`}</dt>
                <Tooltip>
                  <TooltipTrigger render={<dd className={cn(VALUE_CLASS, "font-mono")} />}>
                    {contentHash.slice(0, 12)}
                  </TooltipTrigger>
                  <TooltipPopup side="left">
                    <span className="font-mono">{contentHash}</span>
                  </TooltipPopup>
                </Tooltip>
              </div>
            </dl>
            {sections.length > 0 ? (
              <dl
                aria-label={gt`Briefing sections`}
                className="mt-0.5 border-t border-border/60 pt-0.5 text-meta"
              >
                {sections.map((section) => (
                  <div
                    key={section.name}
                    className="flex min-h-8 items-center justify-between gap-2 px-2.5 py-1"
                  >
                    <dt className="flex min-w-0 flex-col">
                      <span className="truncate">{section.name}</span>
                      {section.omissionReason ? (
                        <span className="text-caption text-muted-foreground">
                          {section.omissionReason}
                        </span>
                      ) : null}
                    </dt>
                    <dd className={VALUE_CLASS}>{formatBytes(section.bytes)}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
