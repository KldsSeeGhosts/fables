import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  EMPTY_CAPTAIN_ROUTE_ROLLOVER,
  trackCaptainRouteRollover,
} from "@t3tools/client-runtime/state/captains";
import { visibilityParentKey } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { Activity, useEffect, useLayoutEffect, useRef, useState } from "react";

import ChatView from "./ChatView";
import { useCaptain, useCaptainPrimaryReplacement } from "./captains/useCaptain";
import { BackgroundThreadContext, HiddenThreadContext } from "./chat/backgroundThread";
import { useComposerDraftStore } from "../composerDraftStore";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  LayoutPaneContext,
  useLayoutPane,
  type LayoutPaneState,
} from "../layout/layoutPaneContext";
import { useLayoutStore } from "../layout/layoutStore";
import { useAnyEnvironmentHiding, useQuietThreadShell } from "../state/entities";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";

import { environmentPresentations, environmentUnreachableAtom } from "../state/presentation";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, threadFamilies, useEnvironmentThread } from "../state/threads";
import {
  buildThreadRouteParams,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  type ThreadRouteTarget,
} from "../threadRoutes";

const DUET_ACTIVITY_POOL_CAP = 6;
const NO_CONNECTION_PHASE_ATOM = Atom.make<EnvironmentConnectionPhase | undefined>(undefined);

interface DuetActivityPoolEntry {
  readonly key: string;
  readonly threadRef: ScopedThreadRef;
  readonly lastTouched: number;
}

function removeDuetActivityPoolEntry(
  entries: ReadonlyArray<DuetActivityPoolEntry>,
  key: string,
): ReadonlyArray<DuetActivityPoolEntry> {
  return entries.some((entry) => entry.key === key)
    ? entries.filter((entry) => entry.key !== key)
    : entries;
}

function touchDuetActivityPoolEntry(
  entries: ReadonlyArray<DuetActivityPoolEntry>,
  threadRef: ScopedThreadRef,
): ReadonlyArray<DuetActivityPoolEntry> {
  const key = threadKey(threadRef);
  const existing = entries.find((entry) => entry.key === key);
  const newestTouch = entries.reduce((newest, entry) => Math.max(newest, entry.lastTouched), 0);
  if (existing?.lastTouched === newestTouch) return entries;
  const lastTouched = newestTouch + 1;
  let next: ReadonlyArray<DuetActivityPoolEntry> = existing
    ? entries.map((entry) => (entry.key === key ? { ...entry, lastTouched } : entry))
    : [
        ...entries,
        {
          key,
          threadRef: { environmentId: threadRef.environmentId, threadId: threadRef.threadId },
          lastTouched,
        },
      ];
  if (next.length > DUET_ACTIVITY_POOL_CAP) {
    const oldest = next.reduce((oldest, entry) =>
      entry.lastTouched < oldest.lastTouched ? entry : oldest,
    );
    next = removeDuetActivityPoolEntry(next, oldest.key);
  }
  return next;
}

function updateDuetActivityPool(
  entries: ReadonlyArray<DuetActivityPoolEntry>,
  activeRef: ScopedThreadRef | null,
  hiddenKeys: ReadonlySet<string>,
): ReadonlyArray<DuetActivityPoolEntry> {
  const visibleEntries = entries.some((entry) => hiddenKeys.has(entry.key))
    ? entries.filter((entry) => !hiddenKeys.has(entry.key))
    : entries;
  return activeRef === null
    ? visibleEntries
    : touchDuetActivityPoolEntry(visibleEntries, activeRef);
}

function DuetActivityPoolEntryView({
  entry,
  active,
  routeHidden,
  pane,
  earlierConversationJustEnded,
  evict,
}: {
  readonly entry: DuetActivityPoolEntry;
  readonly active: boolean;
  readonly routeHidden: boolean;
  readonly pane: LayoutPaneState;
  readonly earlierConversationJustEnded: ScopedThreadRef["threadId"] | undefined;
  readonly evict: (key: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const shell = useQuietThreadShell(entry.threadRef);
  const captain = useCaptain(entry.threadRef);
  const environmentUnreachable = useAtomValue(
    environmentUnreachableAtom(entry.threadRef.environmentId),
  );
  const connectionPhase = useAtomValue(
    environmentPresentations.connectionPhaseAtom(entry.threadRef.environmentId),
  );
  const invalid =
    shell === null ||
    shell.deletedAt !== null ||
    shell.archivedAt !== null ||
    captain?.kind !== "duet" ||
    captain.archivedAt !== null ||
    environmentUnreachable ||
    connectionPhase !== "connected";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops a retained Duet as soon as its thread or environment is no longer valid
  useEffect(() => {
    if (invalid) evict(entry.key);
  }, [entry.key, evict, invalid]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases focus on the outgoing chat before input can reach it again
  useLayoutEffect(() => {
    if (active) return;
    const root = rootRef.current;
    const focused = root?.ownerDocument.activeElement;
    if (focused instanceof HTMLElement && root?.contains(focused)) focused.blur();
  }, [active]);
  if (invalid) return null;
  return (
    <div
      ref={rootRef}
      data-duet-activity-entry=""
      data-active={active ? "true" : undefined}
      inert={!active}
      className={
        active
          ? "flex min-h-0 min-w-0 flex-1 flex-col"
          : "invisible absolute inset-0 flex min-h-0 min-w-0 flex-col"
      }
    >
      <Activity mode={active ? "visible" : "hidden"}>
        <LayoutPaneContext
          value={active ? pane : { ...pane, visible: false, focused: false, related: false }}
        >
          <HiddenThreadContext value={!active || routeHidden}>
            <ChatView
              environmentId={entry.threadRef.environmentId}
              threadId={entry.threadRef.threadId}
              earlierConversationJustEnded={active ? earlierConversationJustEnded : undefined}
              routeKind="server"
            />
          </HiddenThreadContext>
        </LayoutPaneContext>
      </Activity>
    </div>
  );
}

/**
 * Keeps the family of an open thread the shell leaves out (an older settled thread) in the shell
 * rows until the route leaves it, so every reader of its shell row finds it.
 */
export function useOpenThreadFamily(threadRef: ScopedThreadRef | null, missing: boolean) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  // Sticks to the route thread, so the row the family brings in does not release it.
  const [mountedKey, setMountedKey] = useState<string | null>(null);
  const nextKey = missing || mountedKey === key ? key : null;
  if (nextKey !== mountedKey) setMountedKey(nextKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the open thread's family in the thread family registry until the route leaves it
  useEffect(() => {
    const ref = mountedKey === null ? null : parseScopedThreadKey(mountedKey);
    if (ref === null) return;
    return threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [mountedKey]);
}

/** Each layout tab retains ChatView across route swaps; only the focused tab owns the URL. */
export function ThreadRouteView({
  target,
  tabId = null,
  focused = true,
  background = false,
}: {
  target: ThreadRouteTarget;
  tabId?: string | null;
  focused?: boolean;
  background?: boolean;
}) {
  const navigate = useNavigate();
  const layoutPane = useLayoutPane();
  const { visible } = layoutPane;
  const scrolledOff = useLayoutStore(
    (state) => tabId !== null && state.scrolledOffTabIds.has(tabId),
  );
  const draftId = target.kind === "draft" ? target.draftId : null;
  const draftSession = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const draftRedirect = useComposerDraftStore((store) =>
    draftId === null ? null : store.getPromotedDraftRedirect(draftId),
  );
  const serverThreadRef = target.kind === "server" ? target.threadRef : null;
  const currentCaptain = useCaptain(serverThreadRef);
  const replacementThreadId = useCaptainPrimaryReplacement(serverThreadRef);
  const [rollover, setRollover] = useState(EMPTY_CAPTAIN_ROUTE_ROLLOVER);
  const routeRollover = trackCaptainRouteRollover(
    rollover,
    serverThreadRef,
    currentCaptain?.archivedAt === null,
    replacementThreadId,
  );
  if (routeRollover !== rollover) setRollover(routeRollover);
  const following = routeRollover.following;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the draft and follows a Duet's live rollover in the workspace and URL
  useEffect(() => {
    if (
      following === null ||
      serverThreadRef === null ||
      (tabId === null && (!focused || background))
    )
      return;
    useComposerDraftStore.getState().moveComposerContent(serverThreadRef, following);
    if (tabId !== null) {
      useLayoutStore.getState().replaceTabContent(tabId, {
        kind: "chat",
        target: { kind: "server", threadRef: following },
      });
    } else {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(following),
        replace: true,
      });
    }
  }, [background, focused, following, navigate, serverThreadRef, tabId]);
  const serverThreadShell = useQuietThreadShell(serverThreadRef);
  const shellStatus = useEnvironmentShellStatus(serverThreadRef?.environmentId ?? null);
  const environmentUnreachable = useAtomValue(
    environmentUnreachableAtom(serverThreadRef?.environmentId ?? null),
  );
  const connectionPhase = useAtomValue(
    serverThreadRef === null
      ? NO_CONNECTION_PHASE_ATOM
      : environmentPresentations.connectionPhaseAtom(serverThreadRef.environmentId),
  );
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(shellStatus);
  const draftThread = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftThreadByRef(serverThreadRef) : null,
  );
  // Reached from the sidebar before finalize, the thread still has its draft.
  const serverThreadDraftId = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftIdByRef(serverThreadRef) : null,
  );
  // The ChatView that carried a draft keeps its key through the redirect to its thread, and only
  // until the route leaves that thread, so later visits reuse the shared unkeyed ChatView.
  const [handoffKey, setHandoffKey] = useState<{ threadKey: string; key: string } | null>(null);
  const draftThreadRef = draftSession
    ? scopeThreadRef(draftSession.environmentId, draftSession.threadId)
    : draftRedirect;
  const nextHandoffKey =
    draftId !== null && draftThreadRef
      ? handoffKey?.key === draftId && handoffKey.threadKey === scopedThreadKey(draftThreadRef)
        ? handoffKey
        : { threadKey: scopedThreadKey(draftThreadRef), key: draftId }
      : serverThreadRef && handoffKey?.threadKey === scopedThreadKey(serverThreadRef)
        ? handoffKey
        : serverThreadRef && serverThreadDraftId
          ? { threadKey: scopedThreadKey(serverThreadRef), key: serverThreadDraftId }
          : null;
  if (nextHandoffKey !== handoffKey) {
    setHandoffKey(nextHandoffKey);
  }
  // Until the shell lists the thread, its own load (HTTP, then the socket)
  // decides whether it exists. Read only then: once listed, ChatView keeps
  // this stream open and its updates need not re-render the route.
  const unlistedThreadRef =
    target.kind === "server" && serverThreadShell === null && draftThread === null
      ? target.threadRef
      : null;
  const unlistedThreadDetail = useEnvironmentThread(
    unlistedThreadRef?.environmentId ?? null,
    unlistedThreadRef?.threadId ?? null,
  );
  useOpenThreadFamily(serverThreadRef, bootstrapComplete && unlistedThreadRef !== null);
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const unlistedThread = Option.getOrNull(Option.map(unlistedThreadDetail.data, (p) => p.thread));
  const unlistedParentKey =
    unlistedThreadRef === null || unlistedThread === null
      ? null
      : visibilityParentKey(unlistedThreadRef.environmentId, unlistedThread);
  const unlistedParentShell = useQuietThreadShell(
    unlistedParentKey === null ? null : parseThreadKey(unlistedParentKey),
  );
  const hidingAnywhere = useAnyEnvironmentHiding();
  const draftRedirectShell = useQuietThreadShell(draftRedirect ?? null);
  const hiddenByTagFilter = serverThreadRef !== null && hiddenKeys.has(threadKey(serverThreadRef));
  // Cached detail can predate a tag or an archive, so while hiding an off-shell thread opens only
  // as the child of a loaded, visible parent (lineage never changes); anything else stays closed.
  const offShellBlocked =
    hidingAnywhere &&
    unlistedThreadRef !== null &&
    !(
      unlistedParentKey !== null &&
      unlistedParentShell !== null &&
      !hiddenKeys.has(unlistedParentKey)
    );
  const renderState = resolveThreadRouteRenderState({
    bootstrapComplete,
    serverThreadExists: serverThreadShell !== null,
    serverThreadDeleted: serverThreadShell?.deletedAt != null,
    unlistedThreadDetail,
    draftThreadExists: draftThread !== null,
    environmentUnreachable,
  });
  const serverRouteCanRender =
    target.kind === "server" &&
    !hiddenByTagFilter &&
    !offShellBlocked &&
    (renderState === "ready" || (renderState === "loading" && serverThreadShell !== null));
  const activeDuetRef =
    serverRouteCanRender &&
    serverThreadShell !== null &&
    serverThreadShell.archivedAt === null &&
    serverThreadShell.deletedAt === null &&
    currentCaptain?.kind === "duet" &&
    currentCaptain.archivedAt === null &&
    !environmentUnreachable &&
    connectionPhase === "connected" &&
    nextHandoffKey === null
      ? target.threadRef
      : null;
  const [duetActivityPool, setDuetActivityPool] = useState<ReadonlyArray<DuetActivityPoolEntry>>(
    [],
  );
  const nextDuetActivityPool = updateDuetActivityPool(duetActivityPool, activeDuetRef, hiddenKeys);
  if (nextDuetActivityPool !== duetActivityPool) setDuetActivityPool(nextDuetActivityPool);
  const evictDuetActivityPoolEntry = useStableCallback((key: string) => {
    setDuetActivityPool((entries) => removeDuetActivityPoolEntry(entries, key));
  });
  const activeDuetPoolKey = activeDuetRef === null ? null : threadKey(activeDuetRef);
  const routeHidden = background || !visible || scrolledOff;
  const duetActivityViews = nextDuetActivityPool.map((entry) => (
    <DuetActivityPoolEntryView
      key={entry.key}
      entry={entry}
      active={entry.key === activeDuetPoolKey}
      routeHidden={routeHidden}
      pane={layoutPane}
      earlierConversationJustEnded={routeRollover.followedFrom}
      evict={evictDuetActivityPoolEntry}
    />
  ));
  let view: React.ReactNode = null;
  let redirect: React.ReactNode = null;
  if (target.kind === "draft") {
    if (
      draftSession &&
      hiddenKeys.has(
        threadKey({ environmentId: draftSession.environmentId, threadId: draftSession.threadId }),
      )
    ) {
      // A draft whose thread is already live and hidden (mid-promotion): never mount it.
      redirect = <Navigate to="/" replace />;
    } else if (draftSession) {
      view = (
        <ChatView
          key={target.draftId}
          draftId={target.draftId}
          environmentId={draftSession.environmentId}
          threadId={draftSession.threadId}
          routeKind="draft"
          forceExpandedMobileComposer
        />
      );
    } else if (draftRedirect && hiddenKeys.has(threadKey(draftRedirect))) {
      // Back to a promoted draft whose thread is now hidden: never mount it.
      redirect = <Navigate to="/" replace />;
    } else if (draftRedirect && hidingAnywhere && draftRedirectShell === null) {
      // While hiding, a thread outside the live list is judged by the server route, unmounted here.
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else if (draftRedirect) {
      // Same slot and key as the server route renders, so the swap keeps this instance.
      view = (
        <ChatView
          key={target.draftId}
          environmentId={draftRedirect.environmentId}
          threadId={draftRedirect.threadId}
          routeKind="server"
        />
      );
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else {
      redirect = <Navigate to="/" replace />;
    }
  } else if (renderState === "unreachable") {
    view = <UnreachableEnvironmentState />;
  } else if (hiddenByTagFilter) {
    redirect = <Navigate to="/" replace />;
  } else if (offShellBlocked) {
    // Before the shell bootstraps, a listed visible thread can still look off-shell.
    if (bootstrapComplete && unlistedThread !== null) redirect = <Navigate to="/" replace />;
  } else if (serverRouteCanRender) {
    view =
      activeDuetRef === null ? (
        <ChatView
          key={nextHandoffKey?.key}
          environmentId={target.threadRef.environmentId}
          threadId={target.threadRef.threadId}
          earlierConversationJustEnded={routeRollover.followedFrom}
          routeKind="server"
        />
      ) : null;
  }

  return (
    <BackgroundThreadContext value={background}>
      <HiddenThreadContext value={routeHidden}>
        {view}
        {duetActivityViews}
      </HiddenThreadContext>
      {background || !focused ? null : redirect}
    </BackgroundThreadContext>
  );
}

function UnreachableEnvironmentState() {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Thread unavailable</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>This thread is on an environment this app is not connected to.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button render={<Link to="/settings/connections" />} size="sm">
          <T>Open Environments</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
