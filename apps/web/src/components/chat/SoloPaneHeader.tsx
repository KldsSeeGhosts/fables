import { useAtomValue } from "@effect/atom-react";
import { captainThreadTaskStatus } from "@t3tools/client-runtime/state/captain-tasks";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import { PROVIDER_DISPLAY_NAMES, type ProviderDriverKind } from "@t3tools/contracts";
import { formatModelSlugName, resolveProviderModelSelection } from "@t3tools/shared/model";

import { serverEnvironment } from "../../state/server";
import { useCaptainTaskStatusLabel } from "../captains/CaptainTaskRing";
import { SoloMoon, useProviderInstanceDriver } from "./SoloMoon";

/** A Solo's moon inputs and its "provider · model" names, as its card shows them. */
export function useSoloIdentity(shell: EnvironmentThreadShell) {
  const status = captainThreadTaskStatus(shell);
  const statusLabel = useCaptainTaskStatusLabel(status);
  const driver = useProviderInstanceDriver(shell.environmentId, shell.providerInstanceId);
  const selection = shell.modelSelection;
  // A saved combined model id names its family, as the composer shows it.
  const modelName = useAtomValue(
    serverEnvironment.providersValueAtom(shell.environmentId),
    (providers) => {
      const { model } = resolveProviderModelSelection(selection, providers ?? []);
      return (
        providers
          ?.find((provider) => provider.instanceId === selection.instanceId)
          ?.models.find((candidate) => candidate.slug === model)?.name ?? null
      );
    },
  );
  return {
    status,
    statusLabel,
    driver,
    moonState: soloMoonState(status),
    provider: driver ? PROVIDER_DISPLAY_NAMES[driver as ProviderDriverKind] : undefined,
    model: modelName ?? formatModelSlugName(selection.model),
  };
}

/** A Duet's Solo opened beside it leads with its moon: phase for the state, tone for the provider. */
export function SoloPaneHeader({ shell, title }: { shell: EnvironmentThreadShell; title: string }) {
  const solo = useSoloIdentity(shell);
  const meta = [solo.provider, solo.model, solo.statusLabel];
  return (
    <div data-solo-pane-header="" className="flex shrink-0 items-center gap-3 px-4 pt-4 pb-2">
      <SoloMoon driver={solo.driver} state={solo.moonState} disc size={56} className="size-14" />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <h2 className="truncate text-title text-foreground">{title}</h2>
        {/* oxlint-disable-next-line t3code/no-dot-separated-text -- The night-sky spec gives the Solo hero the Solo card's "provider · model" meta line. */}
        <p className="flex min-w-0 items-center overflow-hidden text-meta whitespace-nowrap text-muted-foreground *:shrink-0 *:last:min-w-0 *:last:shrink *:last:truncate *:not-first:before:px-1 *:not-first:before:content-['·']">
          {meta.map((part) => (part ? <span key={part}>{part}</span> : null))}
        </p>
      </div>
    </div>
  );
}
