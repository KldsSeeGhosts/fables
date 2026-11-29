import {
  captainForConversation,
  captainScratchOfflineSnapshot,
  selectCaptainScratchLineage,
  type CaptainScratchLineageRow,
} from "@t3tools/client-runtime/state/captain-scratch-lineage";
import {
  AuthOrchestrationReadScope,
  isCaptainThreadId,
  type CaptainScratchLineageSnapshot,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { useState } from "react";

import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";

const NO_ROWS: ReadonlyArray<CaptainScratchLineageRow> = [];

/** Accepted linked Scratch work that this Duet or Chorus conversation started. */
export function useCaptainScratchLineage(
  environmentId: EnvironmentId | null,
  conversationThreadId: ThreadId | null,
): ReadonlyArray<CaptainScratchLineageRow> {
  const sourceId =
    environmentId !== null &&
    conversationThreadId !== null &&
    isCaptainThreadId(conversationThreadId)
      ? environmentId
      : null;
  const config = useEnvironmentServerConfig(sourceId);
  const canRead = useEnvironmentScope(sourceId, AuthOrchestrationReadScope);
  const { presentationById } = useEnvironments();
  const connected =
    sourceId !== null && presentationById.get(sourceId)?.connection.phase === "connected";
  const captains = useEnvironmentQuery(
    sourceId !== null && canRead && config?.environment.capabilities.captains === true
      ? serverEnvironment.captainsLive({ environmentId: sourceId, input: {} })
      : null,
  );
  const captain =
    conversationThreadId === null
      ? undefined
      : captainForConversation(captains.data, conversationThreadId);
  const supported =
    sourceId !== null &&
    conversationThreadId !== null &&
    canRead &&
    captain !== undefined &&
    config?.environment.capabilities.captainScratchLineage === true;
  const query = useEnvironmentQuery(
    supported
      ? serverEnvironment.captainScratchLineageLive({
          environmentId: sourceId,
          input: { captainId: captain.id, conversationThreadId },
        })
      : null,
  );
  const snapshot = supported ? query.data : null;
  // Keyed by conversation so a snapshot held offline for one never marks another's rows stale.
  const key = supported ? `${captain.id}\n${conversationThreadId}` : null;
  const [held, setHeld] = useState<{
    readonly key: string | null;
    readonly snapshot: CaptainScratchLineageSnapshot | null;
  }>({ key, snapshot: null });
  const previous = held.key === key ? held.snapshot : null;
  const nextOffline = captainScratchOfflineSnapshot({ connected, snapshot, previous });
  if (held.key !== key || nextOffline !== held.snapshot) setHeld({ key, snapshot: nextOffline });
  if (!supported) return NO_ROWS;
  return selectCaptainScratchLineage({
    captainId: captain.id,
    conversationThreadId,
    snapshot,
    live: connected && query.isSuccess && snapshot !== null && snapshot !== nextOffline,
  });
}
