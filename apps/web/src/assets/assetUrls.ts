import { useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import {
  type AssetUrlState as RuntimeAssetUrlState,
  assetUrlStateFromResult,
  blockedAssetUrlState,
  EMPTY_ASSET_URL_ATOM,
  isAssetUrlRefused,
  makeRevisionedAssetUrlFamily,
  resolveAssetUrl,
  retainShownAssetUrl,
  type ShownAssetUrl,
} from "@t3tools/client-runtime/state/assets";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { type AssetImageSize, AssetResource, EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useState } from "react";

import { assetEnvironment } from "~/state/assets";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { environmentPresentations } from "~/state/presentation";
import { usePreparedConnection } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

export { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";

export type AssetUrlState = RuntimeAssetUrlState & { readonly waiting?: boolean };

const revisionedAssetUrl = makeRevisionedAssetUrlFamily(assetEnvironment.createUrl);

/**
 * Pass `revision` for a workspace file whose bytes can change under the same
 * path; each new revision gets a freshly minted URL.
 */
export function useAssetUrlState(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
  revision?: string | null,
  imageSize?: AssetImageSize,
): AssetUrlState {
  const blocked = blockedAssetUrlState(
    resource,
    useFilesystemReadAccess(environmentId, useMessages()),
  );
  const preparedConnection = usePreparedConnection(environmentId);
  const result = useAtomValue(
    blocked !== null || environmentId === null || resource === null
      ? EMPTY_ASSET_URL_ATOM
      : revision === undefined
        ? assetEnvironment.createUrl({
            environmentId,
            input: { resource, ...(imageSize === undefined ? {} : { imageSize }) },
          })
        : revisionedAssetUrl({
            environmentId,
            input: { resource, ...(imageSize === undefined ? {} : { imageSize }) },
            revision,
          }),
  );
  if (blocked !== null) return blocked;
  return {
    ...assetUrlStateFromResult(
      result,
      preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null,
    ),
    ...(result.waiting ? { waiting: true } : {}),
  };
}

const NO_CONNECTION_PHASE_ATOM = Atom.make<EnvironmentConnectionPhase | undefined>(undefined);

/**
 * `state` for an image shown in place: once resolved, the URL stays through a dropped
 * connection, so the loaded image stays on screen until the host refuses it.
 */
export function useShownImageAssetUrlState(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
  state: AssetUrlState,
): AssetUrlState {
  const connectionPhase = useAtomValue(
    environmentId === null
      ? NO_CONNECTION_PHASE_ATOM
      : environmentPresentations.connectionPhaseAtom(environmentId),
  );
  const key = JSON.stringify([environmentId, resource]);
  const [shown, setShown] = useState<ShownAssetUrl | null>(null);
  const next = retainShownAssetUrl(
    shown,
    key,
    state,
    isAssetUrlRefused(state, connectionPhase, state.waiting === true),
  );
  if (next !== shown) setShown(next);
  return state._tag === "Success" ? state : (next?.state ?? state);
}

export function useAssetUrlRefresher(environmentId: EnvironmentId | null) {
  const connection = usePreparedConnection(environmentId);
  const httpBaseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  const refresh = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  return async (resource: AssetResource | null, imageSize?: AssetImageSize) => {
    if (environmentId === null || resource === null || httpBaseUrl === null) return null;
    const result = await refresh({
      environmentId,
      input: { resource, ...(imageSize === undefined ? {} : { imageSize }) },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
  };
}

export function useAssetUrlRefresh(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
  imageSize?: AssetImageSize,
): () => Promise<string | null> {
  const refresh = useAssetUrlRefresher(environmentId);
  return () => refresh(resource, imageSize);
}

export function useAssetUrls(
  environmentId: EnvironmentId,
  resources: ReadonlyArray<AssetResource>,
  imageSize?: AssetImageSize,
): ReadonlyArray<string | null> {
  return useAssetUrlStates(environmentId, resources, imageSize).map((state) =>
    state._tag === "Success" ? state.url : null,
  );
}

export function useAssetUrlStates(
  environmentId: EnvironmentId,
  resources: ReadonlyArray<AssetResource>,
  imageSize?: AssetImageSize,
): ReadonlyArray<AssetUrlState> {
  const preparedConnection = usePreparedConnection(environmentId);
  const { canReadFiles } = useFilesystemReadAccess(environmentId);
  const allowedResources = canReadFiles
    ? resources
    : resources.filter((resource) => !isFileResource(resource));
  const results = useAtomValue(
    assetEnvironment.createUrls({
      environmentId,
      resources: allowedResources,
      ...(imageSize === undefined ? {} : { imageSize }),
    }),
  );
  const httpBaseUrl =
    preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null;
  let resultIndex = 0;
  const states: AssetUrlState[] = [];
  for (const resource of resources) {
    if (!canReadFiles && isFileResource(resource)) {
      states.push({ _tag: "Loading" });
      continue;
    }
    const result = results[resultIndex++];
    states.push(result ? assetUrlStateFromResult(result, httpBaseUrl) : { _tag: "Loading" });
  }
  return states;
}

function isFileResource(resource: AssetResource): boolean {
  return (
    resource._tag === "workspace-file" ||
    resource._tag === "media-file" ||
    resource._tag === "draft-workspace-file" ||
    (resource._tag === "native-app-icon" && resource.app._tag === "app-path")
  );
}
