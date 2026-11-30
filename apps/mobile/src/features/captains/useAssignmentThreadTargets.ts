import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { useEnvironments } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { assignmentThreadTarget } from "./captainTaskList";

type Target = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** Resolves assignment threads against the Duet host's links, listed only for unreached workers. */
export function useAssignmentThreadTargets(
  viaEnvironmentId: EnvironmentId,
  targets: ReadonlyArray<Target | null>,
) {
  const { presentationById } = useEnvironments();
  const ownConnection = (id: EnvironmentId) => {
    const own = presentationById.get(id);
    return own && { connected: own.connection.phase === "connected" };
  };
  const remote = targets.flatMap((target) =>
    target !== null &&
    target.environmentId !== viaEnvironmentId &&
    ownConnection(target.environmentId)?.connected !== true
      ? [target.environmentId]
      : [],
  );
  const links = useLinkedEnvironments(remote.length > 0 ? viaEnvironmentId : null, remote);
  return (target: Target | null) =>
    assignmentThreadTarget(
      viaEnvironmentId,
      target,
      target === null
        ? ""
        : (links.get(target.environmentId) ??
            presentationById.get(target.environmentId)?.entry.target.label ??
            target.environmentId),
      ownConnection,
      (id) => links.has(id),
    );
}
