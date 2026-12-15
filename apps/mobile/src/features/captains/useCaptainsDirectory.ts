import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  captainForEarlierConversation,
  captainForThread,
  captainHandoffForThread,
  selectCaptainAssignments,
  selectFleetChorus,
  type CaptainAssignmentIndex,
  type FleetChorusView,
} from "@t3tools/client-runtime/state/captains";
import {
  AuthOrchestrationReadScope,
  isCaptainThreadId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { Atom } from "effect/reactivity";
import {
  createSoloRequestCardsAtom,
  selectInboxSoloTargets,
  soloInboxItems,
} from "@t3tools/client-runtime/state/solo-requests";
import { environmentPresentations } from "../../state/presentation";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useContext, useEffect, useMemo } from "react";

import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import {
  useEnvironmentScope,
  useEnvironmentsDenyingScope,
  useEnvironmentsWithScope,
} from "../../state/session";
import {
  captainConversationForHeader,
  liveCaptainEnvironments,
  resolveCaptainEnvironments,
  threadListCaptainConversationKeys,
  type CaptainEnvironment,
} from "./captainEnvironments";
import { createCaptainDirectoryShellsAtom } from "./captainShellIndex";
import {
  cachedCaptainsAtom,
  cachedChorusHomesAtom,
  persistCaptains,
  persistChorusHomes,
} from "./captainsCache";
import { resolveHomeFleetChorus } from "./fleetChorusHome";

export type { CaptainEnvironment } from "./captainEnvironments";

const NO_SHELLS: ReadonlyArray<EnvironmentThreadShell> = [];
const noCaptainDirectoryShellsAtom = Atom.make(NO_SHELLS);
const captainDirectoryShellsAtom = createCaptainDirectoryShellsAtom(
  environmentThreadShells.threadShellsAtom,
);

/** Every connected environment that runs Captains, with its live Captains and their status. */
export function useCaptainEnvironments(
  environmentId?: EnvironmentId | null,
  options?: { readonly includeArchived?: boolean },
) {
  const { environments } = useEnvironments();
  const scope = environmentId ?? null;
  const candidates = environments
    .filter((environment) => scope === null || environment.environmentId === scope)
    .map((environment) => ({
      environmentId: environment.environmentId,
      label: environment.label,
      enabled: environment.entry.enabled,
      captainsCapability: environment.serverConfig?.environment.capabilities.captains,
    }));
  const readable = useEnvironmentsWithScope(environments, AuthOrchestrationReadScope);
  const denied = useEnvironmentsDenyingScope(environments, AuthOrchestrationReadScope);
  const live = useAtomValue(
    serverEnvironment.captainsLiveAcross(
      JSON.stringify(
        liveCaptainEnvironments(candidates, readable).map((candidate) => candidate.environmentId),
      ),
    ),
  );
  const cached = useAtomValue(cachedCaptainsAtom);
  return resolveCaptainEnvironments({
    candidates,
    readable,
    denied,
    live,
    cached,
    includeArchived: options?.includeArchived ?? false,
  });
}

const captainAssignmentsAtom = Atom.family((environmentIdsKey: string) =>
  Atom.map(
    serverEnvironment.captainAssignmentsLiveAcross(environmentIdsKey),
    selectCaptainAssignments,
  ).pipe(Atom.withLabel(`mobile:captain-assignments:${environmentIdsKey}`)),
);

/** The stable assignment-index atom shared by strips that subscribe without selecting locally. */
export function useCaptainAssignmentsAtom(enabled = true) {
  const { environments } = useEnvironments();
  const readable = useEnvironmentsWithScope(environments, AuthOrchestrationReadScope);
  const supporting = environments.filter(
    (environment) =>
      enabled &&
      environment.entry.enabled &&
      readable.has(environment.environmentId) &&
      environment.serverConfig?.environment.capabilities.captains === true,
  );
  return captainAssignmentsAtom(
    JSON.stringify(supporting.map(({ environmentId }) => environmentId)),
  );
}

/**
 * Assignment summaries from every readable server that tracks them, joined by receipt.
 * Null when none does, so the sheets keep their shell-based rows on older servers.
 */
export function useCaptainAssignments(enabled = true): CaptainAssignmentIndex | null {
  return useAtomValue(useCaptainAssignmentsAtom(enabled));
}

export function useSoloInbox(index: CaptainAssignmentIndex | null) {
  const inbox = useMemo(() => {
    const sources = Array.from(index?.byEnvironment.keys() ?? [], (viaEnvironmentId) =>
      createSoloRequestCardsAtom({
        targets: Atom.make(selectInboxSoloTargets(index, viaEnvironmentId)),
        viaEnvironmentId,
        connectionPhase: environmentPresentations.connectionPhaseAtom,
        pendingRequests: orchestrationEnvironment.v2.pendingRequests,
        linkedPendingRequests: orchestrationEnvironment.v2.linkedPendingRequests,
      }),
    );
    return Atom.make((get) =>
      soloInboxItems(
        sources.flatMap((source) => get(source)),
        index,
      ),
    );
  }, [index]);
  return useAtomValue(inbox);
}

function useLiveFleetChorus() {
  const { environments } = useEnvironments();
  const readable = useEnvironmentsWithScope(environments, AuthOrchestrationReadScope);
  const environmentIds = environments
    .filter(
      ({ entry, environmentId, serverConfig }) =>
        entry.enabled &&
        readable.has(environmentId) &&
        serverConfig?.environment.capabilities.fleetChorus === true,
    )
    .map(({ environmentId }) => environmentId);
  const live = useAtomValue(
    serverEnvironment.fleetChorusLiveAcross(JSON.stringify(environmentIds)),
  );
  return { environments, environmentIds, live };
}

/** The one fleet Chorus projection, chosen from connected servers that understand it. */
export function useFleetChorusStatus() {
  const registry = useContext(RegistryContext);
  const { environmentIds, live } = useLiveFleetChorus();
  return {
    fleet: selectFleetChorus(live),
    refresh: () => {
      for (const environmentId of environmentIds) {
        registry.refresh(serverEnvironment.fleetChorusLive({ environmentId, input: {} }));
      }
    },
  };
}

export function useFleetChorus(): FleetChorusView | null {
  return useFleetChorusStatus().fleet;
}

export function useHomeFleetChorus() {
  const { environments, live } = useLiveFleetChorus();
  const denied = useEnvironmentsDenyingScope(environments, AuthOrchestrationReadScope);
  const cached = useAtomValue(cachedChorusHomesAtom);
  const { fleet, changes } = resolveHomeFleetChorus({
    candidates: environments.map(({ entry, environmentId, serverConfig }) => ({
      environmentId,
      enabled: entry.enabled,
      fleetChorusCapability: serverConfig?.environment.capabilities.fleetChorus,
    })),
    denied,
    live,
    cached,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists verified homes and removes invalid homes from the on-device cache
  useEffect(() => persistChorusHomes(changes), [changes]);
  return fleet;
}

// Snapshots already handed to the cache; an unchanged live list keeps its snapshot object.
const persistedSnapshots = new WeakSet<object>();

/** Saves each environment's live Captains so the next launch draws them before it connects. */
function usePersistLiveCaptains(environments: ReadonlyArray<CaptainEnvironment>) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes live Captains to the on-device cache the next launch reads
  useEffect(() => {
    for (const { environmentId, snapshot } of environments) {
      if (snapshot === null || persistedSnapshots.has(snapshot)) continue;
      persistedSnapshots.add(snapshot);
      persistCaptains(environmentId, snapshot.captains);
    }
  }, [environments]);
}

/**
 * Captain environments plus the shells they read. A list that is covered passes
 * `visible: false` so streaming shells stop re-rendering it.
 */
export function useCaptainsDirectory(options?: {
  readonly visible?: boolean;
  readonly environmentId?: EnvironmentId | null;
}) {
  const environments = useCaptainEnvironments(options?.environmentId);
  const shells = useAtomValueWhileVisible(
    captainDirectoryShellsAtom,
    (options?.visible ?? true) && environments.length > 0,
  );
  return {
    environments,
    shells: environments.length === 0 ? NO_SHELLS : shells,
    showsEnvironment: environments.length > 1,
  };
}

export function useCaptainDirectoryShells(enabled: boolean) {
  return useAtomValue(enabled ? captainDirectoryShellsAtom : noCaptainDirectoryShellsAtom);
}

export function useCaptainDirectoryShellSelection<A>(
  enabled: boolean,
  select: (shells: ReadonlyArray<EnvironmentThreadShell>) => A,
  same: (previous: A, next: A) => boolean,
) {
  const source = enabled ? captainDirectoryShellsAtom : noCaptainDirectoryShellsAtom;
  const selection = useMemo(
    () => Atom.map(source, select).pipe(Atom.withEquality(same)),
    [source, select, same],
  );
  return useAtomValue(selection);
}

export function useHiddenCaptainConversationKeys(hide: "all" | "archived"): string {
  const environments = useCaptainEnvironments(null, { includeArchived: true });
  usePersistLiveCaptains(environments);
  return threadListCaptainConversationKeys(environments, hide);
}

/** The active Captain a thread is the conversation of, or null for every other thread. */
function useThreadCaptains(environmentId: EnvironmentId | null, threadId: ThreadId | null) {
  const isCaptain = environmentId !== null && threadId !== null && isCaptainThreadId(threadId);
  const config = useEnvironmentServerConfig(isCaptain ? environmentId : null);
  const canRead = useEnvironmentScope(isCaptain ? environmentId : null, AuthOrchestrationReadScope);
  return useEnvironmentQuery(
    isCaptain && canRead && config?.environment.capabilities.captains === true
      ? serverEnvironment.captainsLive({ environmentId, input: {} })
      : null,
  );
}

export function useCaptainOfThread(environmentId: EnvironmentId | null, threadId: ThreadId | null) {
  const query = useThreadCaptains(environmentId, threadId);
  const captain = threadId === null ? undefined : captainForThread(query.data, threadId);
  return captain === undefined || captain.archivedAt !== null ? null : captain;
}

/** The Captain shown in the conversation header, including earlier and archived conversations. */
export function useCaptainConversationOfThread(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
) {
  const { data } = useThreadCaptains(environmentId, threadId);
  if (threadId === null) return null;
  return captainConversationForHeader(data?.captains ?? [], threadId);
}

/** The active Captain an earlier conversation, from before a reset, belongs to. */
export function useCaptainOfEarlierConversation(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
) {
  const query = useThreadCaptains(environmentId, threadId);
  return (
    (threadId === null ? undefined : captainForEarlierConversation(query.data, threadId)) ?? null
  );
}

export function useCaptainPrimaryReplacement(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
) {
  const query = useThreadCaptains(environmentId, threadId);
  return threadId === null
    ? undefined
    : captainForEarlierConversation(query.data, threadId)?.primaryThreadId;
}

/** A Captain conversation's pending or failed reset handoff. */
export function useCaptainHandoffOfThread(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
) {
  const query = useThreadCaptains(environmentId, threadId);
  return threadId === null ? undefined : captainHandoffForThread(query.data, threadId);
}
