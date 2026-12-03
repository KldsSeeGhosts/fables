import { fleetPlatformLabel } from "@t3tools/client-runtime/state/fleet-ownership";
import type { FleetExecutionCapabilities } from "@t3tools/contracts";
import { useGT, useMessages, plural, part } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { formatDateTimeTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";
import { accessConfig } from "../auth/ConnectAgentSurface";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** What the environment verified about itself, as one line with the details in a tooltip. */
export function FleetCapabilitiesLine({
  capabilities,
}: {
  readonly capabilities: FleetExecutionCapabilities;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMinute = useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const runnable = capabilities.providers.filter((provider) => provider.canRunChildTask);
  const platform = fleetPlatformLabel(capabilities.platform, m);
  const summary = gt`${{ platform }}, ${plural({ count: runnable.length }, { one: part`${{ count: runnable.length }} provider ready`, other: part`${{ count: runnable.length }} providers ready` })}, checked ${{ time: formatRelativeTimeLabel(capabilities.observedAt, Date.parse(nowMinute), m) }}`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<p tabIndex={0} className="truncate text-meta text-muted-foreground/80" />}
      >
        {summary}
      </TooltipTrigger>
      <TooltipPopup side="top" className="max-w-sm">
        <div className="grid gap-1 text-meta">
          <span>
            {gt`Verified ${{ time: formatDateTimeTimestamp(capabilities.observedAt, timestampFormat) }}`}
          </span>
          <span>
            {capabilities.access === "local"
              ? gt`Access: this machine`
              : gt`Access: ${{ access: m(accessConfig[capabilities.access].label) }}`}
          </span>
          {capabilities.providers.map((provider) => (
            <span key={provider.providerInstanceId}>
              {provider.canRunChildTask
                ? gt`${{ provider: provider.providerInstanceId }}: ${plural({ count: provider.models.length }, { one: part`${{ count: provider.models.length }} model`, other: part`${{ count: provider.models.length }} models` })}`
                : gt`${{ provider: provider.providerInstanceId }}: cannot run tasks now`}
            </span>
          ))}
          {capabilities.iosSimulatorSdk !== undefined ? (
            <span>{gt`iOS Simulator SDK ${{ version: capabilities.iosSimulatorSdk }}`}</span>
          ) : null}
          {capabilities.concurrencyBudget !== null ? (
            <span>
              {gt`${plural({ count: capabilities.concurrencyBudget }, { one: part`Runs ${{ count: capabilities.concurrencyBudget }} task at a time`, other: part`Runs ${{ count: capabilities.concurrencyBudget }} tasks at a time` })}`}
            </span>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
