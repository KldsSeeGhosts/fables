import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import { useAtomValue } from "@effect/atom-react";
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
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import { T, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import ChatView from "./ChatView";
import { useCaptain, useCaptainPrimaryReplacement } from "./captains/useCaptain";
import { PoppedOutThreadState } from "./ThreadPopoutHost";
import { BackgroundThreadContext, HiddenThreadContext } from "./chat/backgroundThread";
import { useComposerDraftStore } from "../composerDraftStore";
import { useLayoutPane } from "../layout/layoutPaneContext";
import { useLayoutStore } from "../layout/layoutStore";
import { useAnyEnvironmentHiding, useQuietThreadShell } from "../state/entities";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { useThreadPopout } from "../threadPopoutStore";
import { environmentUnreachableAtom } from "../state/presentation";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, threadFamilies, useEnvironmentThread } from "../state/threads";
import {
  buildThreadRouteParams,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  type ThreadRouteRenderState,
  type ThreadRouteTarget,
} from "../threadRoutes";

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
/**
 * The load error of an unloaded thread, or null. Each retry clears the error while it runs, so
 * the failure stays until a retry succeeds or the thread changes.
 */
export function useThreadLoadFailure(
  threadRef: ScopedThreadRef | null,
  renderState: ThreadRouteRenderState,
  error: Option.Option<string>,
): string | null {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const [last, setLast] = useState<{ key: string; error: string } | null>(null);
  const next =
    renderState === "failed" && key !== null && Option.isSome(error)
      ? last?.key === key && last.error === error.value
        ? last
        : { key, error: error.value }
      : renderState === "loading" && last?.key === key
        ? last
        : null;
  if (next !== last) setLast(next);
  return next?.error ?? null;
}

/**
 * Unkeyed so navigating between server threads reuses one ChatView. Rendered by the `_chat`
 * layout, since an element only survives a route swap when the same parent renders it. Draft
 * promotion runs in the draft store; this only follows the redirect it leaves behind.
 * `background` keeps the thread mounted, inert and in place under Settings or Usage.
 */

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
  const { visible } = useLayoutPane();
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
  // One view per thread: its own window has the chat, so this one offers the way back.
  const poppedOut = useThreadPopout(serverThreadRef) !== undefined;
  const shellStatus = useEnvironmentShellStatus(serverThreadRef?.environmentId ?? null);
  const environmentUnreachable = useAtomValue(
    environmentUnreachableAtom(serverThreadRef?.environmentId ?? null),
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
  const loadFailure = useThreadLoadFailure(
    unlistedThreadRef,
    renderState,
    unlistedThreadDetail.error,
  );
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
  } else if (loadFailure !== null) {
    view = <ThreadLoadFailedState error={loadFailure} />;
  } else if (offShellBlocked) {
    // Before the shell bootstraps, a listed visible thread can still look off-shell.
    if (bootstrapComplete && unlistedThread !== null) redirect = <Navigate to="/" replace />;
  } else if (poppedOut) {
    view = <PoppedOutThreadState threadRef={target.threadRef} />;
  } else if (renderState === "ready" || (renderState === "loading" && serverThreadShell !== null)) {
    view = (
      <ChatView
        key={nextHandoffKey?.key}
        environmentId={target.threadRef.environmentId}
        threadId={target.threadRef.threadId}
        earlierConversationJustEnded={routeRollover.followedFrom}
        routeKind="server"
      />
    );
  }

  return (
    <BackgroundThreadContext value={background}>
      <HiddenThreadContext value={background || !visible || scrolledOff}>
        {view}
      </HiddenThreadContext>
      {background || !focused ? null : redirect}
    </BackgroundThreadContext>
  );
}

function ThreadLoadFailedState({ error }: { error: string }) {
  const messages = useMessages();
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Could not load this thread</T>
        </EmptyTitle>
        <EmptyDescription>{threadErrorText(error, messages)}</EmptyDescription>
      </EmptyHeader>
    </Empty>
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
