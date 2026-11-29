import type { RunId } from "@t3tools/contracts";

import type { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import type { WorkspaceIdentity } from "./workspaceIdentity.ts";

// A provider can outlive its startup fiber. Keep its cwd until the run's terminal event commits.
const bindingsByStore = new WeakMap<
  ProjectionStoreV2["Service"],
  Map<RunId, ReadonlyArray<WorkspaceIdentity>>
>();

export function recordActiveWorkspace(
  store: ProjectionStoreV2["Service"],
  runId: RunId,
  workspace: WorkspaceIdentity,
) {
  let bindings = bindingsByStore.get(store);
  if (bindings === undefined) {
    bindings = new Map();
    bindingsByStore.set(store, bindings);
  }
  bindings.set(runId, [...(bindings.get(runId) ?? []), workspace]);
}

export const getActiveWorkspaces = (store: ProjectionStoreV2["Service"], runId: RunId) =>
  bindingsByStore.get(store)?.get(runId);

export const forgetActiveWorkspaces = (store: ProjectionStoreV2["Service"], runId: RunId) =>
  bindingsByStore.get(store)?.delete(runId);
