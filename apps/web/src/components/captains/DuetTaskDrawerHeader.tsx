/* oxlint-disable shadcn/no-arbitrary-values, t3code/no-raw-type-classes, t3code/no-styled-raw-controls, t3code/no-dot-separated-text -- the V3 Duet drill-down spec fixes exact type sizes and the meta line's separators. */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, T } from "gt-react";
import { ChevronLeftIcon, EllipsisVerticalIcon, GitBranchIcon, XIcon } from "lucide-react";
import type { PointerEvent, ReactNode, Ref } from "react";

import { isElectron } from "../../env";
import { beginLayoutTabDrag } from "../../layout/layoutDrag";
import { useLayoutPane } from "../../layout/layoutPaneContext";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { usePanelTabSlots } from "../PanelTabBreadcrumb";
import { SoloMoon } from "../chat/SoloMoon";
import { useSoloIdentity } from "../chat/SoloPaneHeader";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";

function showTaskInChannel(childThreadId: ThreadId) {
  const selector = `[data-duet-task-header="${CSS.escape(childThreadId)}"]`;
  const headers = [...document.querySelectorAll<HTMLElement>(selector)];
  const header =
    headers.find((entry) => entry.closest("[data-right-panel-surface-content]") === null) ??
    headers[0];
  if (!header) return;
  header.scrollIntoView({ behavior: "smooth", block: "center" });
  header.dataset.duetTaskHighlight = "true";
  window.setTimeout(() => {
    if (header.isConnected) delete header.dataset.duetTaskHighlight;
  }, 1000);
}

const STATUS_TEXT: Partial<Record<ReturnType<typeof useSoloIdentity>["status"], string>> = {
  working: "text-(--duet-working-text)",
  "needs-input": "text-(--duet-needs-input-text)",
  ready: "text-(--duet-ready-text)",
  failed: "text-(--duet-failed-text)",
};

/** Moon, live status, provider, model and branch: the Solo's one identity line in the drawer. */
function SoloIdentity({
  shell,
  title,
  channel,
  named,
  onPointerDown,
}: {
  shell: EnvironmentThreadShell;
  title: string;
  channel: ReactNode;
  named: boolean;
  onPointerDown: ((event: PointerEvent) => void) | undefined;
}) {
  const solo = useSoloIdentity(shell);
  const fullMeta = [solo.statusLabel, solo.provider, solo.model, shell.branch]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      {named ? (
        <span className="flex shrink-0 [-webkit-app-region:no-drag]" onPointerDown={onPointerDown}>
          <SoloMoon driver={solo.driver} state={solo.moonState} disc size={28} className="size-7" />
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        {named ? (
          <h2
            className="w-fit max-w-full truncate text-[14px] font-medium leading-5 text-foreground [-webkit-app-region:no-drag]"
            onPointerDown={onPointerDown}
          >
            {title}
          </h2>
        ) : null}
        <SharedTooltipTrigger
          side="bottom"
          align="start"
          label={
            <span className="grid max-w-80 gap-0.5">
              <span>{title}</span>
              <span className="text-muted-foreground">{fullMeta}</span>
            </span>
          }
          render={
            <p className="flex w-fit max-w-full min-w-0 items-center overflow-hidden text-[12px] leading-4 whitespace-nowrap text-(--duet-meta) [-webkit-app-region:no-drag] *:not-first:before:px-1 *:not-first:before:text-(--duet-meta) *:not-first:before:content-['·']" />
          }
        >
          {channel}
          <span data-solo-status={solo.status} className={cn("shrink-0", STATUS_TEXT[solo.status])}>
            {solo.statusLabel}
          </span>
          {/* The moon's tone already names the provider, so its label yields first. */}
          {solo.provider ? (
            <span className="shrink-0 @max-[440px]/drawer:hidden">{solo.provider}</span>
          ) : null}
          <span className="min-w-[7ch] shrink truncate">{solo.model}</span>
          {shell.branch ? (
            <span className="flex min-w-[9ch] shrink-[3] items-center">
              <GitBranchIcon aria-hidden className="me-0.5 size-3 shrink-0 opacity-70" />
              <span className="truncate">{shell.branch}</span>
            </span>
          ) : null}
        </SharedTooltipTrigger>
      </div>
    </>
  );
}

/** The Duet drill-down chrome around a Captain child thread opened in the right drawer. */
export function DuetTaskDrawerHeader({
  parentThreadRef,
  childThreadId,
  channelName,
  actionsRef,
  onBack,
  onClose,
  children,
}: {
  readonly parentThreadRef: ScopedThreadRef;
  readonly childThreadId: ThreadId;
  readonly channelName: string | null;
  readonly actionsRef?: Ref<HTMLDivElement>;
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { tabId: layoutTabId, trailingEdge } = useLayoutPane();
  const panelTabSlots = usePanelTabSlots();
  // With the panel tab strip shown, the active tab names the Solo; the header keeps its meta line.
  const named = panelTabSlots?.showPanelTabs !== true;
  // With no tab strip, the Solo's name drags its layout tab, like a chat header's title.
  const dragTab =
    named && layoutTabId !== null
      ? (event: PointerEvent) => beginLayoutTabDrag(event, layoutTabId)
      : undefined;
  const addSurfaceButton =
    panelTabSlots?.showPanelTabs === true ? null : (panelTabSlots?.addSurfaceButton ?? null);
  const childRef = scopeThreadRef(parentThreadRef.environmentId, childThreadId);
  const shell = useQuietThreadShell(childRef);
  const title = shell?.title.trim() || gt({ context: "Duet delegated task" })`Task`;
  const showInChannelLabel = channelName
    ? gt`Show in #${{ channel: channelName }}`
    : gt`Show in channel`;
  const channel = (
    <button
      type="button"
      aria-label={showInChannelLabel}
      className="max-w-[12ch] shrink-0 cursor-pointer truncate rounded-sm text-(--duet-link) outline-none hover:underline focus-visible:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset [-webkit-app-region:no-drag]"
      onClick={() => showTaskInChannel(childThreadId)}
    >
      {channelName ? `#${channelName}` : showInChannelLabel}
    </button>
  );
  const openFullThread = () => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(childRef),
    });
  };
  return (
    <div data-duet-task-drawer="" className="flex h-full min-h-0 flex-col bg-background">
      <div
        data-duet-task-drawer-header=""
        className={cn(
          "@container/drawer flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-2 border-b border-(--duet-hairline) ps-1.5 pe-2",
          isElectron && "drag-region",
          isElectron && trailingEdge && "wco:pr-(--workspace-native-controls-inset)",
        )}
      >
        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0 [-webkit-app-region:no-drag]"
          aria-label={gt`Back to the Duet`}
          onClick={onBack}
        >
          <ChevronLeftIcon />
        </Button>
        {shell ? (
          <SoloIdentity
            shell={shell}
            title={title}
            channel={channel}
            named={named}
            onPointerDown={dragTab}
          />
        ) : (
          <div className="min-w-0 flex-1">
            {named ? (
              <h2 className="truncate text-[14px] font-medium leading-5 text-foreground">
                {title}
              </h2>
            ) : null}
            <p className="flex text-[12px] leading-4">{channel}</p>
          </div>
        )}
        <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
          {addSurfaceButton}
          {actionsRef ? <div ref={actionsRef} className="flex empty:hidden" /> : null}
          <Menu>
            <MenuTrigger
              render={
                <Button variant="ghost" size="icon-xs" aria-label={gt`Thread actions`}>
                  <EllipsisVerticalIcon />
                </Button>
              }
            />
            <MenuPopup side="bottom" align="end">
              <MenuItem onClick={() => showTaskInChannel(childThreadId)}>
                {showInChannelLabel}
              </MenuItem>
              <MenuItem onClick={openFullThread}>
                <T>Open full thread</T>
              </MenuItem>
              <MenuSeparator />
              <MenuItem onClick={onClose}>
                <T>Close panel</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
          <Button variant="ghost" size="icon-xs" aria-label={gt`Close panel`} onClick={onClose}>
            <XIcon />
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
