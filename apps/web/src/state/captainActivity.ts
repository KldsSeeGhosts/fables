import { useAtomValue } from "@effect/atom-react";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import {
  captainThreadActivity,
  isCaptainActivityThread,
  sameCaptainActivity,
  type CaptainActivity,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { Captain, EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentThreadShells } from "./threads";

/** One Captain whose activity a row reads on its own. */
export interface CaptainActivityTarget {
  readonly environmentId: EnvironmentId;
  readonly captain: Pick<Captain, "primaryThreadId" | "earlierThreadIds">;
}

export const captainActivityKey = ({ environmentId, captain }: CaptainActivityTarget) =>
  JSON.stringify([environmentId, captain.primaryThreadId, captain.earlierThreadIds]);

const parseKey = (key: string): CaptainActivityTarget => {
  const [environmentId, primaryThreadId, earlierThreadIds] = JSON.parse(key) as [
    CaptainActivityTarget["environmentId"],
    Captain["primaryThreadId"],
    Captain["earlierThreadIds"],
  ];
  return { environmentId, captain: { primaryThreadId, earlierThreadIds } };
};

const captainActivityAtom = Atom.family((key: string) => {
  const { environmentId, captain } = parseKey(key);
  let previous: CaptainActivity | null = null;
  return Atom.make((get) => {
    const next = captainThreadActivity(
      environmentId,
      captain,
      get(environmentThreadShells.threadShellsAtom),
    );
    if (previous !== null && sameCaptainActivity(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`web-captain-activity:${key}`));
});

// Shells without one Captain's threads, so that Captain's updates skip lists that read the rest.
const shellsWithoutCaptainAtom = Atom.family((key: string) => {
  const { environmentId, captain } = parseKey(key);
  let previous: ReadonlyArray<EnvironmentThreadShell> = [];
  return Atom.make((get) => {
    const next = get(environmentThreadShells.threadShellsAtom).filter(
      (thread) => !isCaptainActivityThread(environmentId, captain, thread),
    );
    if (arrayElementsEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`web-shells-without-captain:${key}`));
});

const captainNeedsUserAtom = Atom.family((key: string) =>
  Atom.make((get) => get(captainActivityAtom(key)).attention > 0).pipe(
    Atom.withLabel(`web-captain-needs-user:${key}`),
  ),
);

const NO_ACTIVITY_ATOM = Atom.make<CaptainActivity | null>(null).pipe(
  Atom.withLabel("web-captain-activity:none"),
);
const NO_ATTENTION_ATOM = Atom.make(false).pipe(Atom.withLabel("web-captain-needs-user:none"));

/** One Captain's live activity, or null without a target. Other threads' updates keep it. */
export function useCaptainActivity(key: string | null): CaptainActivity | null {
  return useAtomValue(key === null ? NO_ACTIVITY_ATOM : captainActivityAtom(key));
}

/** Whether one Captain waits on the user; changes only when that flips. */
export function useCaptainNeedsUser(key: string | null): boolean {
  return useAtomValue(key === null ? NO_ATTENTION_ATOM : captainNeedsUserAtom(key));
}

/** Every thread shell except one Captain's, or all of them without a key. */
export function useShellsWithoutCaptain(
  key: string | null,
  enabled: boolean,
): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(
    !enabled
      ? EMPTY_SHELLS_ATOM
      : key === null
        ? environmentThreadShells.threadShellsAtom
        : shellsWithoutCaptainAtom(key),
  );
}

const EMPTY_SHELLS_ATOM = Atom.make<ReadonlyArray<EnvironmentThreadShell>>(Object.freeze([])).pipe(
  Atom.withLabel("web-shells-without-captain:disabled"),
);
