import { environmentPresentations } from "./presentation";
import { useAtomValue } from "@effect/atom-react";
import {
  arrayElementsEqual,
  parseThreadKey,
  threadKey,
} from "@t3tools/client-runtime/state/entities";
import {
  captainInboxItems,
  captainShells,
  captainShellsByConversation,
  captainThreadActivity,
  duetRowStatus,
  isCaptainRelatedThread,
  withCaptainAssignmentInboxItems,
  type CaptainAssignmentIndex,
  type CaptainInboxItem,
  type DuetRowStatus,
} from "@t3tools/client-runtime/state/captains";
import {
  captainLocalTaskStatus,
  summarizeDuetSolos,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { createEnvironmentThreadShellAtoms } from "@t3tools/client-runtime/state/threads";
import {
  isCaptainThreadId,
  isProviderNativeSubagentThread,
  type Captain,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { environmentShell } from "./shell";
import { duetOpenPullRequests, sameDuetPullRequests } from "./duetPullRequests";
import { environmentThreadShells, threadEnvironment } from "./threads";

const liveSnapshotAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    get(environmentShell.statusAtom(environmentId)) === "live"
      ? get(threadEnvironment.snapshotAtom(environmentId))
      : null,
  ).pipe(Atom.withLabel(`web-captain-live-snapshot:${environmentId}`)),
);

const NO_HIDDEN_TAGS_ATOM = Atom.make(null).pipe(Atom.withLabel("web-captain-no-hidden-tags"));

// Exclude cached shells before rolling up requests, or a disconnected Solo can leave Chorus blocked.
const liveThreadShells = createEnvironmentThreadShellAtoms({
  connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: liveSnapshotAtom,
  hiddenThreadTagsAtom: () => NO_HIDDEN_TAGS_ATOM,
});

interface CaptainActivityTarget {
  readonly environmentId: EnvironmentId;
  readonly captain: Pick<Captain, "primaryThreadId" | "earlierThreadIds">;
  readonly liveOnly?: boolean;
}

export const captainActivityKey = ({
  environmentId,
  captain,
  liveOnly = false,
}: CaptainActivityTarget) =>
  JSON.stringify([environmentId, captain.primaryThreadId, captain.earlierThreadIds, liveOnly]);

function sameActivityShell(a: EnvironmentThreadShell, b: EnvironmentThreadShell): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.environmentId !== b.environmentId ||
    a.lineage.relationshipToParent !== b.lineage.relationshipToParent ||
    a.lineage.parentThreadId !== b.lineage.parentThreadId ||
    a.delegatedFrom?.environmentId !== b.delegatedFrom?.environmentId ||
    a.delegatedFrom?.threadId !== b.delegatedFrom?.threadId ||
    (a.archivedAt === null) !== (b.archivedAt === null) ||
    a.title !== b.title ||
    a.providerInstanceId !== b.providerInstanceId ||
    // A Solo's moon reads its settled outcome.
    a.settledAt !== b.settledAt ||
    a.latestRun?.status !== b.latestRun?.status ||
    a.hasPendingApprovals !== b.hasPendingApprovals ||
    a.hasPendingUserInput !== b.hasPendingUserInput ||
    a.pendingSubagentRequest !== b.pendingSubagentRequest ||
    a.runtime?.status !== b.runtime?.status
  ) {
    return false;
  }
  // The primary's displayed time advances on activity transitions, not on streaming ticks.
  return (
    !isCaptainThreadId(a.id) ||
    (a.pendingBackgroundTasks.length === b.pendingBackgroundTasks.length &&
      a.goal?.objective === b.goal?.objective &&
      a.runtime?.lastError === b.runtime?.lastError &&
      a.latestRun?.completedAt === b.latestRun?.completedAt &&
      (b.latestRun?.status !== "failed" ||
        (a.latestRun?.startedAt === b.latestRun.startedAt &&
          a.latestRun?.requestedAt === b.latestRun.requestedAt)) &&
      a.lastVisitedAt === b.lastVisitedAt &&
      (a.updatedAt === b.updatedAt || threadRuntimeIsActive(b.runtime)))
  );
}

const sameActivityShells = (
  a: ReadonlyArray<EnvironmentThreadShell>,
  b: ReadonlyArray<EnvironmentThreadShell>,
) => a.length === b.length && a.every((shell, index) => sameActivityShell(shell, b[index]!));

function captainActivityShells(source: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>) {
  return Atom.map(source, (shells) =>
    shells.filter((shell) => shell.deletedAt === null && isCaptainRelatedThread(shell)),
  ).pipe(Atom.withEquality(sameActivityShells));
}

const captainShellsAtom = captainActivityShells(environmentThreadShells.threadShellsAtom).pipe(
  Atom.withLabel("web-captain-activity-shells"),
);
const liveCaptainShellsAtom = captainActivityShells(liveThreadShells.threadShellsAtom).pipe(
  Atom.withLabel("web-captain-live-activity-shells"),
);

const captainActivityIndexAtom = Atom.make((get) => {
  return captainShellsByConversation(get(captainShellsAtom));
}).pipe(Atom.withLabel("web-captain-activity-index"));

const EMPTY_ACTIVITY_SHELLS: ReadonlyArray<EnvironmentThreadShell> = [];
const captainConversationShellsAtom = Atom.family((key: string) => {
  const { environmentId, threadId } = parseThreadKey(key);
  return Atom.map(
    captainActivityIndexAtom,
    (index) => index.get(environmentId, threadId) ?? EMPTY_ACTIVITY_SHELLS,
  ).pipe(
    Atom.withEquality(sameActivityShells),
    Atom.withLabel(`web-captain-conversation-shells:${key}`),
  );
});

const liveCaptainActivityIndexAtom = Atom.map(liveCaptainShellsAtom, captainShellsByConversation);
const liveCaptainConversationShellsAtom = Atom.family((key: string) => {
  const { environmentId, threadId } = parseThreadKey(key);
  return Atom.map(
    liveCaptainActivityIndexAtom,
    (index) => index.get(environmentId, threadId) ?? EMPTY_ACTIVITY_SHELLS,
  ).pipe(Atom.withEquality(sameActivityShells));
});

export function useLiveCaptainConversationShells(ref: ScopedThreadRef) {
  return useAtomValue(liveCaptainConversationShellsAtom(threadKey(ref)));
}

// The conversation's shells compare without their pull requests, so each shell is read again.
const duetPullRequestsAtom = Atom.family((key: string) =>
  Atom.make((get) =>
    duetOpenPullRequests(
      get(liveCaptainConversationShellsAtom(key)).map(
        (shell) =>
          get(
            liveThreadShells.quietThreadShellAtom({
              environmentId: shell.environmentId,
              threadId: shell.id,
            }),
          ) ?? shell,
      ),
    ),
  ).pipe(Atom.withEquality(sameDuetPullRequests), Atom.withLabel(`web-duet-pull-requests:${key}`)),
);

/** Open pull requests across a Duet's conversation and its Solos. */
export function useDuetPullRequests(ref: ScopedThreadRef) {
  return useAtomValue(duetPullRequestsAtom(threadKey(ref)));
}

export interface CaptainShelfActivity {
  readonly status: DuetRowStatus;
  readonly attention: number;
  readonly working: boolean;
  /** The primary's latest turn ended in error; the next turn clears it. */
  readonly failed: boolean;
  readonly childCount: number;
  readonly leadTitle: string | undefined;
  readonly primaryTask: string | undefined;
  readonly failurePreview: string | null | undefined;
  readonly lastActiveAt: string | undefined;
  readonly backgroundTasks: number;
  /** The Solos the row draws as mini-moons: unsettled ones first, at most three. */
  readonly solos: ReadonlyArray<ShelfSolo>;
}

export interface ShelfSolo {
  readonly id: string;
  readonly providerInstanceId: string;
  readonly status: CaptainTaskStatus;
}

const SHELF_SOLO_LIMIT = 3;
const SHELF_SOLO_ORDER: Record<CaptainTaskStatus, number> = {
  "needs-input": 0,
  working: 1,
  scheduled: 2,
  failed: 3,
  ready: 4,
  done: 5,
  stopped: 6,
  unknown: 7,
};

function shelfSolos(children: ReadonlyArray<EnvironmentThreadShell> | undefined) {
  return (children ?? [])
    .flatMap((child): ShelfSolo[] =>
      child.archivedAt !== null || isProviderNativeSubagentThread(child.source)
        ? []
        : [
            {
              id: child.id,
              providerInstanceId: child.providerInstanceId,
              status: captainLocalTaskStatus(child, null),
            },
          ],
    )
    .sort((a, b) => SHELF_SOLO_ORDER[a.status] - SHELF_SOLO_ORDER[b.status])
    .slice(0, SHELF_SOLO_LIMIT);
}

const sameShelfSolos = (a: ReadonlyArray<ShelfSolo>, b: ReadonlyArray<ShelfSolo>) =>
  a.length === b.length &&
  a.every(
    (solo, index) =>
      solo.id === b[index]!.id &&
      solo.providerInstanceId === b[index]!.providerInstanceId &&
      solo.status === b[index]!.status,
  );

type ActivityShells = {
  readonly primary?: EnvironmentThreadShell | undefined;
  readonly children?: ReadonlyArray<EnvironmentThreadShell> | undefined;
  readonly attention: number;
  readonly working: boolean;
};

export function captainShelfActivity({
  primary,
  children,
  attention,
  working,
}: ActivityShells): CaptainShelfActivity {
  const lead =
    attention > 0
      ? (children?.find(
          (child) =>
            child.hasPendingApprovals ||
            child.hasPendingUserInput ||
            child.pendingSubagentRequest != null,
        ) ?? primary)
      : working
        ? children?.[0]
        : undefined;
  return {
    status: duetRowStatus({ primary, children, attention, working }),
    attention,
    working,
    failed: primary?.latestRun?.status === "failed",
    childCount:
      working && attention === 0
        ? summarizeDuetSolos(
            (children ?? []).flatMap((child) =>
              isProviderNativeSubagentThread(child.source)
                ? []
                : [captainLocalTaskStatus(child, null)],
            ),
          ).working
        : 0,
    leadTitle: lead?.title,
    primaryTask: primary?.goal?.objective ?? primary?.title,
    failurePreview: primary?.runtime?.lastError,
    lastActiveAt: primary?.updatedAt,
    backgroundTasks: primary?.pendingBackgroundTasks.length ?? 0,
    solos: shelfSolos(children),
  };
}

const captainActivityAtom = Atom.family((key: string) => {
  const [environmentId, primaryThreadId, earlierThreadIds, liveOnly] = JSON.parse(key) as [
    EnvironmentId,
    Captain["primaryThreadId"],
    Captain["earlierThreadIds"],
    boolean,
  ];
  const captain = { primaryThreadId, earlierThreadIds };
  return Atom.make((get): CaptainShelfActivity | null => {
    if (liveOnly && get(environmentShell.statusAtom(environmentId)) !== "live") return null;
    const family = liveOnly
      ? get(liveCaptainShellsAtom)
      : captainShells(
          {
            get: (environmentId, threadId) =>
              get(captainConversationShellsAtom(threadKey({ environmentId, threadId }))),
          },
          environmentId,
          captain,
        );
    const activity = captainThreadActivity(environmentId, captain, family);
    return liveOnly && activity.primary === undefined ? null : captainShelfActivity(activity);
  }).pipe(
    Atom.withEquality<CaptainShelfActivity | null>(
      (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.status === b.status &&
          a.attention === b.attention &&
          a.working === b.working &&
          a.failed === b.failed &&
          a.childCount === b.childCount &&
          a.leadTitle === b.leadTitle &&
          a.primaryTask === b.primaryTask &&
          a.failurePreview === b.failurePreview &&
          a.lastActiveAt === b.lastActiveAt &&
          a.backgroundTasks === b.backgroundTasks &&
          sameShelfSolos(a.solos, b.solos)),
    ),
    Atom.withLabel(`web-captain-activity:${key}`),
  );
});

const captainNeedsUserAtom = Atom.family((key: string) =>
  Atom.map(captainActivityAtom(key), (activity) => (activity?.attention ?? 0) > 0).pipe(
    Atom.withLabel(`web-captain-needs-user:${key}`),
  ),
);

const shelfAttentionAtom = Atom.family((key: string) => {
  const [keys = "", waiting = ""] = key.split("\u0001");
  // Captains already waiting on a request the shells cannot see, such as remote assignments.
  const forced = new Set(waiting === "" ? [] : waiting.split("\n"));
  const targets = (keys === "" ? [] : keys.split("\n")).map(
    (target) => [target, captainNeedsUserAtom(target)] as const,
  );
  return Atom.make((get) =>
    targets.reduce((count, [target, atom]) => count + Number(forced.has(target) || get(atom)), 0),
  ).pipe(Atom.withLabel("web-captain-shelf-attention"));
});

export function useCaptainActivity(key: string): CaptainShelfActivity | null {
  return useAtomValue(captainActivityAtom(key));
}

export const captainShelfStatusRank = {
  approval: 0,
  input: 0,
  working: 1,
  failed: 2,
  done: 3,
  quiet: 4,
  offline: 5,
} as const satisfies Record<DuetRowStatus | "offline", number>;

const captainShelfRanksAtom = Atom.family((keys: string) => {
  const targets = keys === "" ? [] : keys.split("\n").map(captainActivityAtom);
  return Atom.make((get): ReadonlyArray<number> =>
    targets.map((target) => captainShelfStatusRank[get(target)?.status ?? "offline"]),
  ).pipe(Atom.withEquality<ReadonlyArray<number>>(arrayElementsEqual));
});

export function useCaptainShelfStatusRanks(keys: ReadonlyArray<string>) {
  return useAtomValue(captainShelfRanksAtom(keys.join("\n")));
}

export function useCaptainShelfAttention(keys: string, waitingKeys = ""): number {
  return useAtomValue(shelfAttentionAtom(`${keys}\u0001${waitingKeys}`));
}

const requestShellsAtom = Atom.map(environmentThreadShells.threadShellsAtom, (shells) =>
  shells.filter(
    (shell) =>
      shell.deletedAt === null &&
      isCaptainRelatedThread(shell) &&
      (shell.hasPendingApprovals || shell.hasPendingUserInput),
  ),
).pipe(
  Atom.withEquality<ReadonlyArray<EnvironmentThreadShell>>(
    (a, b) =>
      a.length === b.length &&
      a.every((shell, index) => {
        const other = b[index]!;
        return (
          shell.id === other.id &&
          shell.environmentId === other.environmentId &&
          shell.lineage.relationshipToParent === other.lineage.relationshipToParent &&
          shell.lineage.parentThreadId === other.lineage.parentThreadId &&
          shell.archivedAt === other.archivedAt &&
          shell.title === other.title &&
          shell.hasPendingApprovals === other.hasPendingApprovals &&
          shell.hasPendingUserInput === other.hasPendingUserInput &&
          shell.pendingRequestId === other.pendingRequestId &&
          shell.pendingRequestCreatedAt === other.pendingRequestCreatedAt &&
          shell.updatedAt === other.updatedAt
        );
      }),
  ),
);

const emptyRequestShellsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);

/** Requests waiting on the user across the given Captains, newest first. */
export function useCaptainShelfRequestItems(
  environments: Parameters<typeof captainInboxItems>[0],
  assignments: CaptainAssignmentIndex | null,
): CaptainInboxItem[] {
  const shells = useAtomValue(environments.length > 0 ? requestShellsAtom : emptyRequestShellsAtom);
  const items = captainInboxItems(environments, shells).filter(
    ({ kind }) => kind !== "subagent-request",
  );
  return withCaptainAssignmentInboxItems(items, assignments);
}
