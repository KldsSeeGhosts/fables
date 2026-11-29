import { useAtomValue } from "@effect/atom-react";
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
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useCaptains } from "./useCaptain";

const NO_ROWS: ReadonlyArray<CaptainScratchLineageRow> = [];

/** Accepted linked Scratch work that this Duet or Chorus conversation started. */
export function useCaptainScratchLineage(
  ref: ScopedThreadRef,
): ReadonlyArray<CaptainScratchLineageRow> {
  const messages = useMessages();
  const isConversation = isCaptainThreadId(ref.threadId);
  const environmentId = isConversation ? ref.environmentId : null;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  const captains = useCaptains(environmentId);
  const captain = captainForConversation(captains.data, ref.threadId);
  const supported =
    environmentId !== null &&
    canRead &&
    captain !== undefined &&
    config?.environment.capabilities.captainScratchLineage === true;
  const query = useEnvironmentQuery(
    supported
      ? serverEnvironment.captainScratchLineageLive({
          environmentId: ref.environmentId,
          input: { captainId: captain.id, conversationThreadId: ref.threadId },
        })
      : null,
    messages,
  );
  const snapshot = supported ? query.data : null;
  const [offline, setOffline] = useState<CaptainScratchLineageSnapshot | null>(null);
  const nextOffline = captainScratchOfflineSnapshot({ connected, snapshot, previous: offline });
  if (nextOffline !== offline) setOffline(nextOffline);
  if (!supported) return NO_ROWS;
  return selectCaptainScratchLineage({
    captainId: captain.id,
    conversationThreadId: ref.threadId,
    snapshot,
    live: connected && query.isSuccess && snapshot !== null && snapshot !== nextOffline,
  });
}
