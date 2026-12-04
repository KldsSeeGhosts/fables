import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";

/** Archived detail is needed only for an open delegation frozen out of the live shell list. */
export function hasInFlightDuetSoloMissingLiveShell(input: {
  readonly environmentId: EnvironmentId;
  readonly subagents: ReadonlyArray<Pick<OrchestrationV2Subagent, "childThreadId" | "status">>;
  readonly shells: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "id">>;
}): boolean {
  return input.subagents.some((subagent) => {
    if (
      subagent.childThreadId === null ||
      !(subagent.status === "waiting" || isOrchestrationV2WorkActive(subagent.status))
    ) {
      return false;
    }
    return !input.shells.some(
      (shell) => shell.environmentId === input.environmentId && shell.id === subagent.childThreadId,
    );
  });
}
