import { useAtomValue } from "@effect/atom-react";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import {
  captainThreadActivity,
  isCaptainActivityThread,
  isCaptainRelatedThread,
  sameCaptainActivity,
  type CaptainActivity,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { createEnvironmentThreadShellAtoms } from "@t3tools/client-runtime/state/threads";
import type { Captain, EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { environmentShell } from "./shell";
import { environmentThreadShells, threadEnvironment } from "./threads";

const liveSnapshotAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    get(environmentShell.statusAtom(environmentId)) === "live"
      ? get(threadEnvironment.snapshotAtom(environmentId))
      : null,
  ).pipe(Atom.withLabel(`web-captain-live-snapshot:${environmentId}`)),
);

// Filter before rolling up requests, so a disconnected Solo cannot make its home appear blocked.
const liveThreadShells = createEnvironmentThreadShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: liveSnapshotAtom,
  hiddenThreadTagsAtom: () => NO_HIDDEN_TAGS_ATOM,
});

const NO_HIDDEN_TAGS_ATOM = Atom.make(null).pipe(Atom.withLabel("web-captain-no-hidden-tags"));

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
  return Atom.make((get): CaptainActivity | null => {
    if (get(environmentShell.statusAtom(environmentId)) !== "live") return null;
    const shells = get(liveThreadShells.threadShellsAtom);
    const activity = captainThreadActivity(environmentId, captain, shells);
    return activity.primary === undefined ? null : activity;
  }).pipe(
    Atom.withEquality<CaptainActivity | null>(
      (a, b) => a === b || (a !== null && b !== null && sameCaptainActivity(a, b)),
    ),
    Atom.withLabel(`web-captain-activity:${key}`),
  );
});

// Only Captain conversations and their tasks, minus one Captain's: other threads' updates, and
// that Captain's, then skip the list that reads the rest.
const captainShellsExceptAtom = Atom.family((key: string) => {
  const except = key === "" ? null : parseKey(key);
  let previous: ReadonlyArray<EnvironmentThreadShell> = [];
  return Atom.make((get) => {
    const next = get(environmentThreadShells.threadShellsAtom).filter(
      (thread) =>
        isCaptainRelatedThread(thread) &&
        (except === null || !isCaptainActivityThread(except.environmentId, except.captain, thread)),
    );
    if (arrayElementsEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`web-captain-shells-except:${key}`));
});

const captainNeedsUserAtom = Atom.family((key: string) =>
  Atom.make((get) => (get(captainActivityAtom(key))?.attention ?? 0) > 0).pipe(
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

/** Captain conversations and their tasks, except one Captain's when `key` names it. */
export function useCaptainShellsExcept(
  key: string | null,
  enabled: boolean,
): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(enabled ? captainShellsExceptAtom(key ?? "") : EMPTY_SHELLS_ATOM);
}

const EMPTY_SHELLS_ATOM = Atom.make<ReadonlyArray<EnvironmentThreadShell>>(Object.freeze([])).pipe(
  Atom.withLabel("web-captain-shells-except:disabled"),
);
