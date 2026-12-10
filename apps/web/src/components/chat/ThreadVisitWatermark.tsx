import { useLayoutPane } from "../../layout/layoutPaneContext";
import { useAtomMount } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";

import { createThreadVisitTracker } from "@t3tools/client-runtime/state/thread-visits";
import { type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../../connection/catalog";
import { useThreadHtmlPreviewTheme } from "../../hooks/useHtmlRenderTheme";
import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useUiStateStore } from "../../uiStateStore";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { findLayoutTab, type LayoutTab } from "../../layout/layoutModel";
import { useLayoutStore } from "../../layout/layoutStore";

function makeVisitTracker(view: Window) {
  const isViewed = () => {
    const activity = getDocumentActivity(view);
    return activity.visible && activity.focused;
  };
  return createThreadVisitTracker({
    dispatchedVisits: new Map(),
    viewingAtom: Atom.make((get) => {
      get.addFinalizer(subscribeDocumentActivity(() => get.setSelf(isViewed()), view));
      return isViewed();
    }).pipe(Atom.withLabel("document-viewed")),
    threadShellAtom: environmentThreadShells.threadShellAtom,
    sessionGenerationAtom: environmentCatalog.sessionGenerationAtom,
    visit: threadEnvironment.visit,
    markLocalVisit: (ref, visitedAt) =>
      useUiStateStore.getState().markThreadVisited(scopedThreadKey(ref), visitedAt),
  });
}

const trackersByView = new WeakMap<
  Window,
  WeakMap<LayoutTab | Window, ReturnType<typeof makeVisitTracker>>
>();

function trackerForTab(view: Window, tab: LayoutTab | null) {
  let trackers = trackersByView.get(view);
  if (!trackers) {
    trackers = new WeakMap();
    trackersByView.set(view, trackers);
  }
  const owner = tab ?? view;
  let tracker = trackers.get(owner);
  if (!tracker) {
    tracker = makeVisitTracker(view);
    trackers.set(owner, tracker);
  }
  return tracker;
}

function layoutTabThreadKey(tab: LayoutTab) {
  const content = tab.content;
  if (content.kind === "surface") return scopedThreadKey(content.threadRef);
  if (content.kind === "chat" && content.target.kind === "server") {
    return scopedThreadKey(content.target.threadRef);
  }
  return null;
}

// The visit watermark is the one part of the chat view that follows the
// shell's updatedAt, which ticks while a run streams. The tracker subscribes to
// it outside React, so ChatView keeps reading the quiet shell.
export function ThreadVisitWatermark(props: { readonly threadRef: ScopedThreadRef }) {
  const { visible, tabId } = useLayoutPane();
  const tab = useLayoutStore(
    (state) => findLayoutTab(state.layout, (candidate) => candidate.id === tabId)?.tab ?? null,
  );
  const tabThreadKey = tab ? layoutTabThreadKey(tab) : null;
  const onScreen = useLayoutStore(
    (state) => tabThreadKey === null || state.onScreenThreadKeys.has(tabThreadKey),
  );
  const view = useOwnerWindow();
  const tracker = trackerForTab(view, tab);
  useAtomMount(tracker(visible && onScreen ? props.threadRef : null));
  useThreadHtmlPreviewTheme(props.threadRef);
  return null;
}
