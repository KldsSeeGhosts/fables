import { formatModelSelectionEffort } from "@t3tools/client-runtime/state/thread-execution";
import type { ModelSelection, ServerConfig } from "@t3tools/contracts";
import { formatModelSlugName, resolveProviderModelSelection } from "@t3tools/shared/model";

/** A Duet's saved model as its profile pill names it; a combined model id names its family. */
export function duetProfileModel(saved: ModelSelection, providers: ServerConfig["providers"] = []) {
  const selection = resolveProviderModelSelection(saved, providers);
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  return {
    selection,
    provider,
    label:
      provider?.models.find((entry) => entry.slug === selection.model)?.name ??
      formatModelSlugName(selection.model),
    effort: formatModelSelectionEffort(selection, provider?.models),
  };
}
