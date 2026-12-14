import type { DeviceServiceState, ServerSettings } from "@t3tools/contracts";
import { msg } from "gt-react";
import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m } from "~/i18n/messages";
import type { ToolCallDiffTarget } from "../../diffPanelStore";
import { AuthTerminalOperateScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
import { useEffect } from "react";
import { useLayoutPane, useLayoutPaneOwnsThreadRef } from "../../layout/layoutPaneContext";
import { registerLayoutOpenBesideAction, type LayoutBesideKind } from "../../layout/layoutActions";
import { requestLayoutSurfacePlacement } from "../../layout/surfaceSync";
import { getLayoutBehavior } from "../../layout/layoutBehavior";
import {
  openDuetTerminalBelow,
  toggleThreadSidePane,
  toggleThreadSurfaceTab,
} from "../../layout/openRules";
import { useLayoutStore } from "../../layout/layoutStore";
import type { useChatTerminalActions } from "./useChatTerminalActions";
import { isPreviewSupportedInRuntime } from "../../previewStateStore";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ThreadPreviewState } from "../../previewStateStore";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { useStableCallback } from "../../hooks/useStableCallback";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import {
  isCaptainThreadId,
  type ScopedThreadRef,
  type PreviewSessionSnapshot,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sideThreadComposer, sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { readThreadShell } from "../../state/entities";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useDiffPanelStore } from "../../diffPanelStore";
import {
  selectSelectedRightPanelSurface,
  selectThreadRightPanelState,
  type RightPanelSurface,
  useRightPanelStore,
  withPullRequestUrlHost,
} from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { isThreadDetailsShown } from "../../layout/threadDetailsSlot";
import { openThreadDetails, threadDetailsViewAtom } from "./threadDetailsTab";
import { requestWorkspaceContentFocus, requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { setActivePreviewTab } from "../../previewStateStore";
import { isBrowserSettingsReadError } from "../../browser/openFileInPreview";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { focusTerminal } from "../../lib/terminalFocus";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { subscribePreviewAction } from "../preview/previewActionBus";
import {
  dockFloatingPreviewInPanel,
  floatPanelSurfaceOnClose,
  panelBrowserTabId,
  panelSurfaceMiniPlayerSource,
} from "../preview/agentOpenedPreviews";
import { getClientSettings } from "../../hooks/useSettings";
import type { threadPullRequestPanelTarget } from "../pullRequest/pullRequestDetail.logic";
import { readLoadedDeviceState } from "../../state/device";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { openDeviceSetupDialog } from "./ChatOverlayHosts";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ChatShortcutCommands } from "./useChatShortcuts";
interface RightPanelActionsInput {
  readonly startTerminal: ReturnType<typeof useChatTerminalActions>["startTerminal"];
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly activeProject: EnvironmentProject | null;
  readonly activeRightPanelSurface: RightPanelSurface | null;
  readonly activePreviewState: ThreadPreviewState;
  readonly serverSettings: ServerSettings | null;
  readonly pullRequestPanelTarget: ReturnType<typeof threadPullRequestPanelTarget> | null;
  readonly isServerThread: boolean;
  /** A side chat pane; the main view already answers preview bus actions. */
  readonly embedded: boolean;
  /** The thread has a diff to show: a Git folder, or turns that changed tracked repositories. */
  readonly diffAvailable: boolean;
  readonly browserAvailable: boolean;
  readonly canOperatePreview: boolean;
  readonly diffOpen: boolean;
  readonly previewPanelOpen: boolean;
  readonly supportsPullRequests: boolean;
  readonly pullRequestsSurfaceAvailable: boolean;
  readonly subagentsSurfaceAvailable: boolean;
  readonly gitCwd: string | null;
  readonly activeProjectCwd: string | null;
  readonly onDiffPanelOpen: (() => void) | undefined;
}

export function needsDeviceSetup(
  loadedState: Pick<DeviceServiceState, "onboardingCompleted" | "hostStatus"> | null,
  serverSettings: Pick<ServerSettings, "enableDeviceSupport" | "deviceOnboardingCompleted"> | null,
): boolean {
  return loadedState !== null
    ? !loadedState.onboardingCompleted || loadedState.hostStatus === "disabled"
    : !serverSettings?.enableDeviceSupport || !serverSettings.deviceOnboardingCompleted;
}

/**
 * Opens surface tabs beside the owning chat, including the palette's and header's
 * open-beside actions. Surface tabs own their rendering, arrangement, and closing.
 */
export function useRightPanelActions(input: RightPanelActionsInput) {
  const {
    startTerminal,
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    activePreviewState,
    serverSettings,
    pullRequestPanelTarget,
    isServerThread,
    embedded,
    diffAvailable,
    browserAvailable,
    canOperatePreview,
    diffOpen,
    previewPanelOpen,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    subagentsSurfaceAvailable,
    gitCwd,
    activeProjectCwd,
    onDiffPanelOpen,
  } = input;

  const layoutPane = useLayoutPane();
  const layoutPaneOwnsThreadRef = useLayoutPaneOwnsThreadRef();
  const ownsThread = layoutPane.focused || layoutPane.related;
  const canOperateTerminal = useEnvironmentScope(
    activeThreadRef?.environmentId ?? null,
    AuthTerminalOperateScope,
  );
  // The window that shows this chat, whose panel and focus these actions move.
  const view = useOwnerWindow();
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const toggleSingletonSurface = (
    threadRef: ScopedThreadRef,
    kind: "diff" | "pull-requests" | "captain-brief",
    beforeOpen?: () => void,
  ) => {
    const store = useRightPanelStore.getState();
    const state = selectThreadRightPanelState(store.byThreadKey, threadRef);
    const active = state.surfaces.find((surface) => surface.id === state.activeSurfaceId);
    if (state.isOpen && active?.kind === kind) {
      store.close(threadRef);
      return;
    }
    beforeOpen?.();
    store.open(threadRef, kind);
  };
  const onToggleDiff = () => {
    if (!activeThreadRef) return;
    const { byThreadKey } = useRightPanelStore.getState();
    const { surfaces } = selectThreadRightPanelState(byThreadKey, activeThreadRef);
    const retainsToolCallDiff =
      surfaces.some((surface) => surface.kind === "diff") &&
      useDiffPanelStore.getState().byThreadKey[scopedThreadKey(activeThreadRef)]?.kind ===
        "tool-call";
    if (!diffAvailable && !diffOpen && !retainsToolCallDiff) return;
    toggleThreadSurfaceTab(activeThreadRef, "diff", () => {
      toggleSingletonSurface(activeThreadRef, "diff", () => {
        if (!diffOpen) onDiffPanelOpen?.();
      });
    });
  };
  const onTogglePullRequests = () => {
    if (!isServerThread || !activeThreadRef) return;
    toggleThreadSurfaceTab(activeThreadRef, "pull-requests", () => {
      toggleSingletonSurface(activeThreadRef, "pull-requests");
    });
  };
  const createBrowserSurface = (profileId?: string, duplicateFrom?: PreviewSessionSnapshot) => {
    if (!activeThreadRef || !canOperatePreview) return;
    void addBrowserSurface({
      threadRef: activeThreadRef,
      openPreview,
      ...(profileId === undefined ? {} : { profileId }),
      ...(duplicateFrom === undefined ? {} : { duplicateFrom }),
    }).then((result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      if (isBrowserSettingsReadError(error)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Unable to open browser")),
            description: errorDisplayMessage(error, m) ?? error.message,
          }),
        );
      }
    });
  };
  const duplicateBrowserSurface = (surface: RightPanelSurface) => {
    if (surface.kind !== "preview" || !surface.resourceId) return;
    const snapshot = activePreviewState.sessions[surface.resourceId];
    if (snapshot) createBrowserSurface(undefined, snapshot);
  };
  const duplicateBrowserSurfaceStable = useStableCallback(duplicateBrowserSurface);
  const createBrowserSurfaceStable = useStableCallback(createBrowserSurface);
  const addDiffSurface = () => {
    if (!activeThreadRef || !diffAvailable) return;
    useDiffPanelStore.getState().selectDefaultScope(activeThreadRef);
    useRightPanelStore.getState().open(activeThreadRef, "diff");
    onDiffPanelOpen?.();
  };
  const addDiffSurfaceStable = useStableCallback(addDiffSurface);
  const openChangesFromThreadPanel = () => {
    addDiffSurface();
  };
  const openChangesFromThreadPanelStable = useStableCallback(openChangesFromThreadPanel);
  const addFilesSurface = () => {
    if (!activeThreadRef || !activeProject) return;
    useRightPanelStore.getState().open(activeThreadRef, "files");
  };
  const addFilesSurfaceStable = useStableCallback(addFilesSurface);
  const addPullRequestsSurface = () => {
    if (!activeThreadRef || !pullRequestsSurfaceAvailable) return;
    useRightPanelStore.getState().open(activeThreadRef, "pull-requests");
  };
  const addPullRequestsSurfaceStable = useStableCallback(addPullRequestsSurface);
  const addSubagentsSurface = () => {
    if (!activeThreadRef || !subagentsSurfaceAvailable) return;
    useRightPanelStore.getState().open(activeThreadRef, "subagents");
  };
  const addSubagentsSurfaceStable = useStableCallback(addSubagentsSurface);
  const addDeviceSurface = () => {
    if (!activeThreadRef) return;
    if (needsDeviceSetup(readLoadedDeviceState(activeThreadRef.environmentId), serverSettings)) {
      openDeviceSetupDialog(scopedThreadKey(activeThreadRef));
      return;
    }
    useRightPanelStore.getState().open(activeThreadRef, "device");
  };
  const addDeviceSurfaceStable = useStableCallback(addDeviceSurface);
  const closePreviewPanel = () => {
    if (activeThreadRef) {
      const source = panelSurfaceMiniPlayerSource(activeRightPanelSurface);
      if (source) {
        floatPanelSurfaceOnClose(activeThreadRef, source, {
          autoShowFloatingPreview: getClientSettings().browserAutoShowFloatingPreview,
          previewState: activePreviewState,
          deviceState:
            source.kind === "device" ? readLoadedDeviceState(activeThreadRef.environmentId) : null,
        });
      }
      useRightPanelStore.getState().close(activeThreadRef);
    }
  };
  const closePreviewPanelStable = useStableCallback(closePreviewPanel);
  const togglePreviewPanel = () => {
    if (!activeThreadRef || !browserAvailable) return;
    if (previewPanelOpen) {
      closePreviewPanel();
      return;
    }
    if (!canOperatePreview) return;
    const panelSurface = selectSelectedRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      activeThreadRef,
    );
    const tabId = panelBrowserTabId(
      activePreviewState,
      panelSurface?.kind === "preview" ? panelSurface.resourceId : null,
    );
    if (tabId) {
      useRightPanelStore.getState().openBrowser(activeThreadRef, tabId);
      dockFloatingPreviewInPanel(activeThreadRef);
    } else {
      createBrowserSurface();
    }
  };
  const togglePreviewPanelStable = useStableCallback(togglePreviewPanel);
  const activateRightPanelSurface = (surface: RightPanelSurface) => {
    if (!activeThreadRef) return;
    useRightPanelStore.getState().activateSurface(activeThreadRef, surface.id);
    dockFloatingPreviewInPanel(activeThreadRef);
    if (surface.kind === "preview" && surface.resourceId) {
      setActivePreviewTab(activeThreadRef, surface.resourceId);
    }
    if (surface.kind === "terminal") {
      focusTerminal(activeThreadRef, surface.activeTerminalId);
    }
    if (surface.kind === "thread") {
      const kind = sideThreadKindOf(
        readThreadShell(scopeThreadRef(activeThreadRef.environmentId, surface.threadId)),
      );
      // A thread with no composer, or one not known yet, takes focus as any other tab does.
      requestWorkspaceFocus(
        kind !== null && sideThreadComposer(kind) === "composer"
          ? {
              area: "panel",
              selector: `[data-side-chat-pane="${CSS.escape(surface.threadId)}"] [data-workspace-area="composer"] [contenteditable="true"]`,
            }
          : { area: "panel" },
      );
    }
    if (surface.kind === "diff" && !diffOpen) {
      onDiffPanelOpen?.();
    }
  };
  const activateRightPanelSurfaceStable = useStableCallback(activateRightPanelSurface);
  const toggleThreadPanel = () => {
    if (!activeThreadRef) return;
    if (!isThreadDetailsShown(activeThreadRef)) {
      appAtomRegistry.set(threadDetailsViewAtom(activeThreadRef), "details");
    } else if (view.document.activeElement?.closest('[data-workspace-area="details"]')) {
      requestWorkspaceContentFocus(view.document);
    }
    toggleThreadSurfaceTab(activeThreadRef, "captain-brief", () =>
      toggleSingletonSurface(activeThreadRef, "captain-brief"),
    );
  };
  const toggleThreadPanelStable = useStableCallback(toggleThreadPanel);
  const addPullRequestSurface = () => {
    if (!supportsPullRequests || activeThreadRef === null || pullRequestPanelTarget === null)
      return;
    useRightPanelStore
      .getState()
      .openPullRequest(activeThreadRef, withPullRequestUrlHost(pullRequestPanelTarget));
  };
  const addPullRequestSurfaceStable = useStableCallback(addPullRequestSurface);
  const moveRightPanelSurfaces = (surfaceIds: readonly string[], targetId: string) => {
    if (activeThreadRef)
      useRightPanelStore.getState().moveSurfaces(activeThreadRef, surfaceIds, targetId);
  };
  const moveRightPanelSurfacesStable = useStableCallback(moveRightPanelSurfaces);
  const copyRightPanelFilePath = (relativePath: string) => {
    const cwd = gitCwd ?? activeProjectCwd;
    const clipboardPath = formatFilePathForClipboard(
      cwd ? resolveWorkspaceFilePath(relativePath, cwd) : relativePath,
    );
    void writeTextToClipboard(clipboardPath).then(undefined, (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Failed to copy path")),
          description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
        }),
      );
    });
  };
  const copyRightPanelFilePathStable = useStableCallback(copyRightPanelFilePath);
  const pullRequestSurfaceAvailable = supportsPullRequests && pullRequestPanelTarget !== null;
  // Saved surfaces restore before this fallback (pen hJiZ5). The first use
  // opens Diff, or Files for a draft that cannot show a diff yet.
  const openSidePaneDefault = (): boolean => {
    if (!activeThreadRef) return false;
    // A Duet's work is its Solos, which its details lead with.
    if (isCaptainThreadId(activeThreadRef.threadId)) {
      openThreadDetails(activeThreadRef);
      return true;
    }
    const opensOn = getLayoutBehavior().sidePaneOpensOn;
    if ((opensOn === "diff" || opensOn === "last-used") && isServerThread && diffAvailable)
      return (addDiffSurface(), true);
    if ((opensOn === "files" || opensOn === "last-used") && activeProject)
      return (addFilesSurface(), true);
    if (opensOn === "browser" && isPreviewSupportedInRuntime()) {
      createBrowserSurface();
      return true;
    }
    if (opensOn === "pull-request" && pullRequestSurfaceAvailable) {
      addPullRequestSurface();
      return true;
    }
    return false;
  };
  const openSidePaneDefaultStable = useStableCallback(openSidePaneDefault);
  // "Open beside…" (palette, new tab page) reaches the focused chat's side
  // pane and terminal through this registration.
  const browserBesideAvailable = canOperatePreview && browserAvailable;
  const diffBesideAvailable = isServerThread && diffAvailable;
  const projectBesideAvailable = activeProject !== null;
  const besideAvailable = (() => {
    const available = new Set<LayoutBesideKind>();
    if (diffBesideAvailable) available.add("diff");
    if (projectBesideAvailable) available.add("files");
    if (projectBesideAvailable && canOperateTerminal) available.add("terminal");
    if (browserBesideAvailable) available.add("browser");
    if (pullRequestSurfaceAvailable) available.add("pull-request");
    if (pullRequestsSurfaceAvailable) available.add("pull-requests");
    if (subagentsSurfaceAvailable) available.add("subagents");
    if (activeThreadRef !== null) available.add("device");
    return available;
  })();
  const openBeside = (
    kind: LayoutBesideKind,
    paneId?: string | null,
    browserProfileId?: string,
  ) => {
    if (activeThreadRef === null) return;
    const targetPaneId = paneId === undefined ? layoutPane.paneId : paneId;
    // The palette opens the surface as a tab of its pane.
    if (
      targetPaneId !== null &&
      !(
        kind === "terminal" &&
        useLayoutStore.getState().singleViewPanes &&
        isCaptainThreadId(activeThreadRef.threadId)
      )
    ) {
      requestLayoutSurfacePlacement(activeThreadRef, { kind: "pane", paneId: targetPaneId });
    }
    if (kind === "diff") addDiffSurface();
    else if (kind === "files") addFilesSurface();
    else if (kind === "browser") createBrowserSurface(browserProfileId);
    else if (kind === "pull-request") addPullRequestSurface();
    else if (kind === "pull-requests") addPullRequestsSurface();
    else if (kind === "subagents") addSubagentsSurface();
    else if (kind === "device") addDeviceSurface();
    else
      startTerminal((threadRef, terminalId) => {
        if (!openDuetTerminalBelow(threadRef, terminalId)) {
          useRightPanelStore.getState().openTerminal(threadRef, terminalId);
        }
      });
  };
  const openBesideStable = useStableCallback(openBeside);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expose only the focused pane actions to the imperative layout launcher and palette.
  useEffect(() => {
    if (!ownsThread) return;
    return registerLayoutOpenBesideAction({ available: besideAvailable, open: openBesideStable });
  }, [besideAvailable, ownsThread, openBesideStable]);

  const onOpenToolDiffStable = useStableCallback((target: ToolCallDiffTarget) => {
    if (!isServerThread || !activeThreadRef) return;
    useDiffPanelStore.getState().selectToolCall(activeThreadRef, target);
    useRightPanelStore.getState().open(activeThreadRef, "diff");
    onDiffPanelOpen?.();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the preview action bus to toggle the preview panel
  useEffect(
    () =>
      embedded
        ? undefined
        : subscribePreviewAction((action) => {
            if (!layoutPaneOwnsThreadRef.current) return;
            if (action === "toggle-panel") togglePreviewPanelStable();
          }, view),
    [embedded, togglePreviewPanelStable, layoutPaneOwnsThreadRef, view],
  );

  const toggleSidePane = () => {
    if (activeThreadRef === null) return;
    toggleThreadSidePane(activeThreadRef, openSidePaneDefaultStable);
  };
  const toggleSidePaneStable = useStableCallback(toggleSidePane);
  const shortcuts = {
    "rightPanel.toggle": () => toggleSidePaneStable(),
    "threadPanel.toggle": () => toggleThreadPanel(),
    "diff.toggle": () => onToggleDiff(),
    "pullRequests.toggle": () => onTogglePullRequests(),
  } satisfies ChatShortcutCommands;

  return {
    shortcuts,
    activateRightPanelSurfaceStable,
    addDeviceSurfaceStable,
    addDiffSurfaceStable,
    addFilesSurfaceStable,
    addPullRequestSurfaceStable,
    addPullRequestsSurfaceStable,
    addSubagentsSurfaceStable,
    closePreviewPanelStable,
    copyRightPanelFilePathStable,
    createBrowserSurface,
    createBrowserSurfaceStable,
    duplicateBrowserSurfaceStable,
    moveRightPanelSurfacesStable,
    onOpenToolDiffStable,
    openChangesFromThreadPanelStable,
    toggleSidePaneStable,
    toggleThreadPanelStable,
  };
}
