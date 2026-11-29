import { useAtomValue } from "@effect/atom-react";
import {
  captainForEarlierConversation,
  captainForThread,
  captainHandoffForThread,
} from "@t3tools/client-runtime/state/captains";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  isCaptainThreadId,
  type CaptainId,
  type CaptainSnapshot,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "gt-react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";

function useCanReadCaptains(environmentId: EnvironmentId | null) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  return canRead && config?.environment.capabilities.captains === true;
}

export function useCaptains(environmentId: EnvironmentId | null, captainId?: CaptainId) {
  const messages = useMessages();
  const canRead = useCanReadCaptains(environmentId);
  return useEnvironmentQuery(
    environmentId !== null && canRead
      ? serverEnvironment.captainsLive({
          environmentId,
          input: captainId === undefined ? {} : { captainId },
        })
      : null,
    messages,
  );
}

function captainThreadSelection<A>(
  select: (
    snapshot: CaptainSnapshot | null,
    threadId: ScopedThreadRef["threadId"],
  ) => A | undefined,
) {
  return Atom.family((key: string | null) => {
    if (key === null) return Atom.make<A | undefined>(undefined);
    const { environmentId, threadId } = parseThreadKey(key);
    const live = serverEnvironment.captainsLive({ environmentId, input: {} });
    return Atom.make((get) =>
      select(
        AsyncResult.getOrElse(get(live), () => null),
        threadId,
      ),
    ).pipe(Atom.withEquality<A | undefined>(Equal.equals));
  });
}

const captainForThreadAtom = captainThreadSelection(captainForThread);
const captainHandoffForThreadAtom = captainThreadSelection(captainHandoffForThread);
const captainPrimaryReplacementAtom = captainThreadSelection(
  (snapshot, threadId) => captainForEarlierConversation(snapshot, threadId)?.primaryThreadId,
);

function useReadableCaptainThreadKey(threadRef: ScopedThreadRef | null) {
  const captainThread =
    threadRef !== null && isCaptainThreadId(threadRef.threadId) ? threadRef : null;
  const canRead = useCanReadCaptains(captainThread?.environmentId ?? null);
  return canRead && captainThread !== null ? threadKey(captainThread) : null;
}

export function useCaptain(threadRef: ScopedThreadRef | null) {
  return useAtomValue(captainForThreadAtom(useReadableCaptainThreadKey(threadRef)));
}

export function useCaptainPrimaryReplacement(threadRef: ScopedThreadRef | null) {
  return useAtomValue(captainPrimaryReplacementAtom(useReadableCaptainThreadKey(threadRef)));
}

export function useCaptainHandoffOfThread(threadRef: ScopedThreadRef | null) {
  return useAtomValue(captainHandoffForThreadAtom(useReadableCaptainThreadKey(threadRef)));
}

export function captainCommandError<A, E>(
  result: Extract<AtomCommandResult<A, E>, { readonly _tag: "Failure" }>,
  fallback: string,
) {
  const failure = squashAtomCommandFailure(result);
  return failure instanceof Error ? failure.message : fallback;
}
