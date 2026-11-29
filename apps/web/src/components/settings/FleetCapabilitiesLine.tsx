import { fleetPlatformLabel } from "@t3tools/client-runtime/state/fleet-ownership";
import type { FleetExecutionCapabilities } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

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
  const summary = gt(
    "{platform}, {count, plural, one {{count} provider ready} other {{count} providers ready}}, checked {time}",
    {
      platform,
      count: runnable.length,
      time: formatRelativeTimeLabel(capabilities.observedAt, Date.parse(nowMinute), m),
    },
  );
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
            {gt("Verified {time}", {
              time: formatDateTimeTimestamp(capabilities.observedAt, timestampFormat),
            })}
          </span>
          <span>
            {capabilities.access === "local"
              ? gt("Access: this machine")
              : gt("Access: {access}", { access: m(accessConfig[capabilities.access].label) })}
          </span>
          {capabilities.providers.map((provider) => (
            <span key={provider.providerInstanceId}>
              {provider.canRunChildTask
                ? gt("{provider}: {count, plural, one {{count} model} other {{count} models}}", {
                    provider: provider.providerInstanceId,
                    count: provider.models.length,
                  })
                : gt("{provider}: cannot run tasks now", {
                    provider: provider.providerInstanceId,
                  })}
            </span>
          ))}
          {capabilities.iosSimulatorSdk !== undefined ? (
            <span>
              {gt("iOS Simulator SDK {version}", { version: capabilities.iosSimulatorSdk })}
            </span>
          ) : null}
          {capabilities.concurrencyBudget !== null ? (
            <span>
              {gt(
                "{count, plural, one {Runs {count} task at a time} other {Runs {count} tasks at a time}}",
                { count: capabilities.concurrencyBudget },
              )}
            </span>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
