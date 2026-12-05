import { useAtomValue } from "@effect/atom-react";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useEnvironmentServerConfig } from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import { SoloMoon } from "../captains/SoloMoon";
import { useDuetTokens } from "../captains/useDuetTokens";
import { assistantBylineMessageRuns } from "./assistantByline.logic";
import type { ThreadFeedRow } from "./pending-thread-feed";

export interface AssistantBylineInfo {
  readonly driver: string;
  readonly name: string;
  readonly model: string;
}

/** The moon names the provider here, not a state, so it always draws full. */
const BYLINE_MOON = { phase: "done", dimmed: false } as const;

/**
 * Bylines for a thread's answers, keyed by message id. Each names the provider and model persisted
 * on the run that produced it, so switching providers later does not relabel earlier answers.
 */
export function useAssistantBylines(
  ref: ScopedThreadRef,
  rows: ReadonlyArray<ThreadFeedRow>,
  enabled: boolean,
): ReadonlyMap<string, AssistantBylineInfo> {
  // One string, so the feed re-renders only when a run's provider or model changes.
  const runSignature = useAtomValue(environmentThreadDetails.quietThreadAtom(ref), (detail) =>
    enabled
      ? (detail?.projection.runs ?? [])
          .map((run) => `${run.id}\t${run.providerInstanceId}\t${run.modelSelection.model}`)
          .join("\n")
      : "",
  );
  const providers = useEnvironmentServerConfig(enabled ? ref.environmentId : null)?.providers;
  if (runSignature === "") return new Map();
  const runs = new Map(
    runSignature.split("\n").map((line) => {
      const [id = "", instanceId = "", model = ""] = line.split("\t");
      return [id, { instanceId, model }] as const;
    }),
  );
  const bylines = new Map<string, AssistantBylineInfo>();
  for (const [messageId, runId] of assistantBylineMessageRuns(rows)) {
    const run = runs.get(runId);
    if (run === undefined) continue;
    const provider = providers?.find((candidate) => candidate.instanceId === run.instanceId);
    // An instance the environment no longer lists keeps its id, which names default instances.
    const driver = provider?.driver ?? run.instanceId;
    const model = provider?.models.find((candidate) => candidate.slug === run.model);
    bylines.set(messageId, {
      driver,
      name: PROVIDER_DISPLAY_NAMES[driver as ProviderDriverKind] ?? run.instanceId,
      model: model
        ? (resolveModelShortName(model, provider?.driver) ?? model.name)
        : formatModelSlugName(run.model),
    });
  }
  return bylines;
}

export function AssistantByline({ byline }: { readonly byline: AssistantBylineInfo }) {
  const tokens = useDuetTokens();
  return (
    <View className="mb-1.5 flex-row items-center gap-1.5 px-1">
      <SoloMoon driver={byline.driver} state={BYLINE_MOON} size={16} />
      <Text className="font-t3-semibold" numberOfLines={1} style={{ fontSize: 13 }}>
        {byline.name}
      </Text>
      <Text
        className="min-w-0 shrink"
        numberOfLines={1}
        style={{ fontSize: 12.5, color: tokens.cardMuted }}
      >
        {byline.model}
      </Text>
    </View>
  );
}
