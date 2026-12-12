import "./DuetHeaderChrome.css";

import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isCaptainThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Maximize2Icon, Minimize2Icon, PanelRightIcon, PlusIcon, XIcon } from "lucide-react";
import { memo, useRef } from "react";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { requestWorkspaceContentFocus } from "~/lib/workspaceFocus";

import { isDuetShellEnabled } from "../../hooks/duetShell";
import { shortcutLabelForCommand } from "../../keybindings";
import { closeLayoutTabByUser, openLayoutNewTab } from "../../layout/layoutActions";
import { findLayoutTab, type LayoutState, type LayoutTab } from "../../layout/layoutModel";
import { useLayoutPane } from "../../layout/layoutPaneContext";
import { useLayoutStore } from "../../layout/layoutStore";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { Button } from "../ui/button";
import { useMobileSidebarSheetMounted } from "../ui/sidebar";
import { Toggle } from "../ui/toggle";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface DetailsToggleControl {
  readonly open: boolean;
  readonly shortcutLabel: string | null;
  readonly onToggle: () => void;
}

export interface PanelLayoutControlsProps {
  showThreadPanelControl?: boolean;
  /** The thread's details pane, the side pane every thread opens on. */
  details: DetailsToggleControl;
  /** Shown instead of the toggle's label when there is no thread to detail. */
  disabledReason?: string | null;
}

/** Opens and closes the thread's details pane. */
function DetailsToggle({
  control,
  disabledReason,
}: {
  control: DetailsToggleControl;
  disabledReason: string | null;
}) {
  const gt = useGT();
  const duet = isDuetShellEnabled();
  const ownerDocument = useOwnerWindow().document;
  const label = gt`Toggle details`;
  const closeFromPanelByPointer = useRef(false);
  const buttonProps = {
    "aria-label": label,
    "aria-pressed": control.open,
    disabled: disabledReason !== null,
    onPointerDown: () => {
      closeFromPanelByPointer.current =
        control.open &&
        ownerDocument.activeElement?.closest(
          '[data-workspace-area="panel"], [data-workspace-area="details"]',
        ) != null;
    },
    onClick: (event: { detail: number }) => {
      const shouldFocusChat = event.detail > 0 && closeFromPanelByPointer.current;
      closeFromPanelByPointer.current = false;
      control.onToggle();
      if (shouldFocusChat) requestWorkspaceContentFocus(ownerDocument);
    },
  };
  return (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" data-thread-panel-toggle />}
      label={
        disabledReason ??
        (control.shortcutLabel
          ? gt`Toggle details (${{ shortcut: control.shortcutLabel }})`
          : label)
      }
      side="bottom"
    >
      {duet ? (
        <button
          type="button"
          {...buttonProps}
          data-duet-header-icon=""
          data-right-panel-toggle=""
          className="shrink-0 [-webkit-app-region:no-drag]"
        >
          <PanelRightIcon aria-hidden className="size-4" strokeWidth={2.25} />
        </button>
      ) : (
        <Button
          {...buttonProps}
          className="relative shrink-0 [-webkit-app-region:no-drag]"
          variant="ghost"
          size="icon-sm"
        >
          <PanelRightIcon className="size-3.5" />
        </Button>
      )}
    </SharedTooltipTrigger>
  );
}

function DuetClosePaneControl({ tabId }: { tabId: string }) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "tab.close");
  const label = gt`Close`;
  return (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" />}
      label={shortcut ? gt`Close (${{ shortcut }})` : label}
      side="bottom"
    >
      <button
        type="button"
        aria-label={label}
        onClick={() => closeLayoutTabByUser(tabId)}
        data-duet-header-icon=""
        data-layout-tab-close=""
        className="shrink-0 [-webkit-app-region:no-drag]"
      >
        <XIcon aria-hidden className="size-4" strokeWidth={2.25} />
      </button>
    </SharedTooltipTrigger>
  );
}

function DuetNewTabControl({ tabId }: { tabId: string }) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "tab.new");
  return (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" />}
      label={shortcut ? gt`New tab (${{ shortcut }})` : gt`New tab`}
      side="bottom"
    >
      <button
        type="button"
        aria-label={gt`New tab`}
        onClick={() => {
          useLayoutStore.getState().focusTab(tabId);
          openLayoutNewTab();
        }}
        data-duet-header-icon=""
        data-layout-new-tab=""
        className="shrink-0 [-webkit-app-region:no-drag]"
      >
        <PlusIcon aria-hidden className="size-4" strokeWidth={2.25} />
      </button>
    </SharedTooltipTrigger>
  );
}

/**
 * A Duet's header offers to close its tab only when something else stays on screen: another
 * tab in its pane, or another pane, that is not one of this Duet's own panels (Tasks, diffs).
 */
export function duetTabHasNeighbor(layout: LayoutState, tabId: string): boolean {
  const location = findLayoutTab(layout, (tab) => tab.id === tabId);
  if (location === null) return false;
  const { content } = location.tab;
  const ownThread =
    content.kind === "chat" && content.target.kind === "server"
      ? scopedThreadKey(content.target.threadRef)
      : null;
  const isOwnPanel = (tab: LayoutTab) =>
    tab.content.kind === "surface" &&
    ownThread !== null &&
    scopedThreadKey(tab.content.threadRef) === ownThread;
  if (location.pane.tabs.some((tab) => tab.id !== tabId && !isOwnPanel(tab))) return true;
  return location.workspace.columns.some((column) =>
    column.panes.some((pane) => {
      if (pane.id === location.pane.id) return false;
      const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0];
      return active !== undefined && !isOwnPanel(active);
    }),
  );
}

export const PanelLayoutControls = memo(function PanelLayoutControls({
  showThreadPanelControl = true,
  details,
  disabledReason = null,
}: PanelLayoutControlsProps) {
  const duet = isDuetShellEnabled();
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  const { split, tabId: layoutTabId } = useLayoutPane();
  const duetConversationThreadRef = useLayoutStore((state) => {
    if (!duet || layoutTabId === null) return null;
    const content = findLayoutTab(state.layout, (tab) => tab.id === layoutTabId)?.tab.content;
    return content?.kind === "chat" &&
      content.target.kind === "server" &&
      isCaptainThreadId(content.target.threadRef.threadId)
      ? content.target.threadRef
      : null;
  });
  const duetConversationTabId = duetConversationThreadRef === null ? null : layoutTabId;
  const closable = useLayoutStore(
    (state) =>
      duet && split && layoutTabId !== null && duetTabHasNeighbor(state.layout, layoutTabId),
  );

  if (mobileSidebarSheetMounted) return null;

  return (
    <div
      className="flex h-full shrink-0 items-center gap-1 [-webkit-app-region:no-drag]"
      data-panel-layout-controls
    >
      {duetConversationTabId !== null ? <DuetNewTabControl tabId={duetConversationTabId} /> : null}
      {showThreadPanelControl ? (
        <DetailsToggle control={details} disabledReason={disabledReason} />
      ) : null}
      {closable && layoutTabId !== null ? <DuetClosePaneControl tabId={layoutTabId} /> : null}
    </div>
  );
});

export const RightPanelMaximizeControl = memo(function RightPanelMaximizeControl({
  maximized,
  onToggle,
  shortcutLabel,
}: {
  maximized: boolean;
  onToggle: () => void;
  shortcutLabel: string | null;
}) {
  const gt = useGT();
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  if (mobileSidebarSheetMounted) return null;
  const label = maximized ? gt`Restore panel size` : gt`Maximize panel`;
  const tooltipLabel = shortcutLabel
    ? maximized
      ? gt`Restore panel size (${{ shortcut: shortcutLabel }})`
      : gt`Maximize panel (${{ shortcut: shortcutLabel }})`
    : label;
  return (
    <SharedTooltipTrigger
      render={
        <Toggle
          className="shrink-0 [-webkit-app-region:no-drag]"
          pressed={maximized}
          onPressedChange={onToggle}
          aria-label={label}
          variant="ghost"
          size="sm"
        >
          {maximized ? (
            <Minimize2Icon className="size-3.5" />
          ) : (
            <Maximize2Icon className="size-3.5" />
          )}
        </Toggle>
      }
      label={tooltipLabel}
      side="bottom"
    />
  );
});
