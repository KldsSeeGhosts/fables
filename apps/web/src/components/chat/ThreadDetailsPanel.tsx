import type {
  EditorId,
  EnvironmentId,
  ProjectId,
  ProjectScript,
  ResolvedKeybindingsConfig,
  ThreadId,
} from "@t3tools/contracts";

import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";

import type { ComposerThreadTarget, DraftId } from "../../composerDraftStore";
import { useT3ProjectFileState } from "../../hooks/useT3ProjectFileScripts";
import { type EnvMode, type EnvironmentOption } from "../BranchToolbar.logic";
import { BranchToolbar, type BranchToolbarHandle } from "../BranchToolbar";
import GitActionsControl from "../GitActionsControl";
import { isDuetShellEnabled } from "../../hooks/duetShell";
import ProjectScriptsControl, { type ProjectScriptActionResult } from "../ProjectScriptsControl";
import { T, useGT } from "gt-react";
import {
  use,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { cn } from "../../lib/utils";
import { requestWorkspaceFocus, workspaceAreaProps } from "../../lib/workspaceFocus";
import { useThreadDetailsSlot } from "../../layout/threadDetailsSlot";
import { HiddenThreadContext } from "./backgroundThread";
import { openThreadDetails } from "./threadDetailsTab";
import { OpenInPicker } from "./OpenInPicker";
import { ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";
import { ThreadAutomationsPanel } from "./ThreadAutomationsPanel";
import { useCaptain } from "../captains/useCaptain";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";
import { ThreadDetailsDuet } from "./ThreadDetailsDuet";
import { ThreadRepositorySections } from "./ThreadRepositorySections";
import { ThreadServersPanel } from "./ThreadServersPanel";
import {
  ThreadDetailsContext,
  ThreadDetailsUsage,
  type ThreadDetailsUsageInput,
} from "./ThreadDetailsUsage";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadDetailsHeaderCard } from "./ThreadDetailsHeader";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";
import type { TaskListPlan } from "@t3tools/client-runtime/state/thread-execution";
import { ThreadDetailsItemsMenuItems } from "./ThreadDetailsItemsMenu";
import {
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  type ThreadDetailsBlockId,
} from "./threadDetailsItems";
import { ThreadDetailsBlocks } from "./ThreadDetailsBlocks";
import { useClientSettings } from "../../hooks/useSettings";
import { useProject, useServerConfigs } from "../../state/entities";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { ThreadDetailsThreadIssueRows } from "./ThreadDetailsIssueRows";
import { ThreadDetailsThreadPrRows } from "./ThreadDetailsPrRows";
import { SlidersHorizontalIcon } from "lucide-react";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { Menu, MenuItemLabel, MenuPopup } from "../ui/menu";

export interface ThreadDetailsPanelHandle {
  /** Opens the details pane and focuses its branch picker. */
  openBranch: () => void;
}

interface ThreadDetailsPanelProps {
  ref?: Ref<ThreadDetailsPanelHandle>;
  forceNewWorktree?: boolean;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId;
  worktreePath: string | null;
  isServerThread: boolean;
  draftId?: DraftId;
  composerDraftTarget: ComposerThreadTarget;
  activeProjectName: string | undefined;
  activeProjectScripts: ReadonlyArray<ProjectScript> | undefined;
  preferredScriptId: string | null;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  showOpenInPicker: boolean;
  openInShortcutEnabled: boolean;
  gitCwd: string | null;
  workspaceMutationId: string | null;
  isGitRepo: boolean;
  /** Whether the panel's git control listens for the commit and push shortcut; see onGitShortcutHostChange. */
  gitShortcutListening?: boolean;
  onGitShortcutHostChange?: (hosting: boolean) => void;
  /** False when no worktree can come from this folder, so it offers no workspace modes. */
  offersWorkspaceModes: boolean;
  envLocked: boolean;
  availableEnvironments: readonly EnvironmentOption[];
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  onEnvModeChange: (mode: EnvMode) => void;
  envMode: EnvMode;
  activeThreadBranchOverride?: string | null;
  onActiveThreadBranchOverrideChange?: (branch: string | null) => void;
  startFromOrigin: boolean;
  onStartFromOriginChange: (startFromOrigin: boolean) => void;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest: () => void;
  onOpenChanges?: () => void;
  onRunProjectScript: (script: ProjectScript) => void;
  onAddProjectScript: ComponentProps<typeof ProjectScriptsControl>["onAddScript"];
  onUpdateProjectScript: ComponentProps<typeof ProjectScriptsControl>["onUpdateScript"];
  onDeleteProjectScript: (scriptId: string) => Promise<ProjectScriptActionResult>;
  usage: ThreadDetailsUsageInput;
  onCompactContext?: () => void;
  compactUnavailableReason?: string | null;
  taskList: TaskListPlan | null;
}

export function ThreadDetailsPanel({ ref, ...props }: ThreadDetailsPanelProps) {
  const visible = useClientSettings(resolveThreadDetailsVisibility);
  const gt = useGT();
  const slot = useThreadDetailsSlot(
    { environmentId: props.environmentId, threadId: props.threadId },
    !use(HiddenThreadContext),
  );
  const branchToolbarRef = useRef<BranchToolbarHandle>(null);
  // The pane can mount after the open request (a lazy surface, a new layout tab).
  const focusBranchOnHost = useRef(false);
  const focusBranch = () => {
    if (props.isGitRepo) branchToolbarRef.current?.focusBranchPicker();
    else requestWorkspaceFocus({ area: "details" });
  };
  useImperativeHandle(ref, () => ({
    openBranch: () => {
      focusBranchOnHost.current = true;
      flushSync(() =>
        openThreadDetails({ environmentId: props.environmentId, threadId: props.threadId }),
      );
      if (!slot) return;
      focusBranchOnHost.current = false;
      focusBranch();
    },
  }));
  const order = useClientSettings(resolveThreadDetailsOrder);
  const duet = isDuetShellEnabled();
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const t3File = useT3ProjectFileState(
    props.environmentId,
    props.activeProjectScripts && visible.scripts ? props.gitCwd : null,
  );
  const activeThreadRef = { environmentId: props.environmentId, threadId: props.threadId };
  const captain = useCaptain(props.isServerThread ? activeThreadRef : null);
  const project = useProject(scopeProjectRef(props.environmentId, props.projectId));
  const serverConfig = useServerConfigs().get(props.environmentId);
  const tracksFolders = (project?.trackedFolders?.length ?? 0) > 0;
  // A worktree thread reaches tracked repositories only through its own task folder.
  const taskFolderQuery = useEnvironmentQuery(
    // Asked whatever the project tracks now: a thread keeps its task folder when that changes.
    props.isServerThread && props.worktreePath !== null
      ? filesystemEnvironment.taskFolder({
          environmentId: props.environmentId,
          input: { worktreePath: props.worktreePath },
        })
      : null,
  );
  const taskFolder = taskFolderQuery.data?.taskFolder ?? null;
  // A task folder's plain project directory can sit inside someone else's repository.
  const folderIsRepo = props.isGitRepo && taskFolder?.projectIsWorktree !== false;
  // A No project thread's folder sits inside the shared scratch root, so it must never get git.
  // Until the config and project load, a No project thread looks like any other folder.
  const offersGit =
    props.gitCwd !== null &&
    serverConfig !== undefined &&
    project !== null &&
    !isScratchProject(project, serverConfig.scratchWorkspaceRoot);
  // The branch picker owns PR state and portals its rows into the git group.
  const [prRowsContainer, setPrRowsContainer] = useState<HTMLDivElement | null>(null);
  const branchToolbarProps = {
    showGitControls: folderIsRepo,
    environmentId: props.environmentId,
    threadId: props.threadId,
    projectId: props.projectId,
    worktreePath: props.worktreePath,
    isServerThread: props.isServerThread,
    ...(props.draftId ? { draftId: props.draftId } : {}),
    onEnvModeChange: props.onEnvModeChange,
    startFromOrigin: props.startFromOrigin,
    onStartFromOriginChange: props.onStartFromOriginChange,
    envMode: props.envMode,
    ...(props.activeThreadBranchOverride !== undefined
      ? { activeThreadBranchOverride: props.activeThreadBranchOverride }
      : {}),
    ...(props.onActiveThreadBranchOverrideChange
      ? { onActiveThreadBranchOverrideChange: props.onActiveThreadBranchOverrideChange }
      : {}),
    envLocked: props.envLocked,
    forceNewWorktree: props.forceNewWorktree ?? false,
    onComposerFocusRequest: props.onComposerFocusRequest,
    ...(props.onCheckoutPullRequestRequest
      ? { onCheckoutPullRequestRequest: props.onCheckoutPullRequestRequest }
      : {}),
  };

  if (!slot) return null;
  return createPortal(
    <div
      {...workspaceAreaProps("details", 3, gt`Thread details`)}
      ref={(element) => {
        if (!element || !focusBranchOnHost.current) return;
        focusBranchOnHost.current = false;
        focusBranch();
      }}
      data-workspace-focus-key={`details:${props.environmentId}:${props.threadId}`}
      data-thread-details-panel="pane"
      className="min-w-0"
      onContextMenu={(event) => {
        // Popups the details open bubble here through React; they, fields, links, and selected
        // text keep their own menus.
        const target = event.target;
        const selection = event.currentTarget.ownerDocument.getSelection();
        if (
          !(target instanceof Element) ||
          !event.currentTarget.contains(target) ||
          target.closest("input, textarea, [contenteditable], a[href]") ||
          (selection &&
            !selection.isCollapsed &&
            (event.currentTarget.contains(selection.anchorNode) ||
              event.currentTarget.contains(selection.focusNode)))
        )
          return;
        event.preventDefault();
        setMenuPosition({ x: event.clientX, y: event.clientY });
      }}
    >
      {(() => {
        const show = {
          environment: visible.environment,
          openIn: visible.openIn && props.showOpenInPicker,
          scripts: visible.scripts && props.activeProjectScripts !== undefined,
          branch: offersGit && folderIsRepo && visible.branch,
          // Without a branch selector, linked pull requests and issues still need somewhere to show.
          pullRequests: !(offersGit && folderIsRepo) && visible.branch,
          // A plain folder that tracks repositories is not asked to become one itself.
          git:
            offersGit &&
            props.activeProjectName !== undefined &&
            (folderIsRepo || (!tracksFolders && taskFolder === null)) &&
            (visible.gitActions || (visible.changes && folderIsRepo)),
          // Also for a project that tracks nothing: a thread can change a submodule.
          repositories: offersGit && visible.repositories,
        };
        const blocks: Record<ThreadDetailsBlockId, ReactNode> = {
          environment: show.environment ? (
            <BranchToolbar
              layout="panel"
              panelSection="workspace"
              availableEnvironments={props.availableEnvironments}
              {...(props.onEnvironmentChange
                ? { onEnvironmentChange: props.onEnvironmentChange }
                : {})}
              autoEnvironmentLabel={props.autoEnvironmentLabel}
              onAutoEnvironment={props.onAutoEnvironment}
              {...branchToolbarProps}
              // Workspace modes follow the composer's rule, not this folder's own status.
              showGitControls={props.offersWorkspaceModes}
            />
          ) : null,
          openIn: show.openIn ? (
            <OpenInPicker
              keybindings={props.keybindings}
              environmentId={props.environmentId}
              availableEditors={props.availableEditors}
              openInCwd={props.gitCwd}
              enableShortcut={props.openInShortcutEnabled}
              displayMode="panel"
            />
          ) : null,
          scripts:
            show.scripts && props.activeProjectScripts ? (
              <ProjectScriptsControl
                environmentId={props.environmentId}
                displayMode="panel"
                scripts={props.activeProjectScripts}
                fileScripts={t3File.scripts}
                onActionsMenuOpen={t3File.refresh}
                preferredScriptId={props.preferredScriptId}
                onRunScript={props.onRunProjectScript}
                onAddScript={props.onAddProjectScript}
                onUpdateScript={props.onUpdateProjectScript}
                onDeleteScript={props.onDeleteProjectScript}
              />
            ) : null,
          branch:
            show.branch || show.pullRequests ? (
              <>
                {show.branch ? (
                  <BranchToolbar
                    ref={branchToolbarRef}
                    layout="panel"
                    panelSection="branch"
                    {...branchToolbarProps}
                  />
                ) : null}
                {show.pullRequests ? (
                  <>
                    <ThreadDetailsThreadPrRows
                      threadRef={activeThreadRef}
                      project={project}
                      composerTarget={props.composerDraftTarget}
                    />
                    <ThreadDetailsThreadIssueRows threadRef={activeThreadRef} />
                  </>
                ) : null}
              </>
            ) : null,
          git:
            show.git && props.gitCwd ? (
              <GitActionsControl
                showActions={visible.gitActions}
                showChanges={visible.changes}
                gitCwd={props.gitCwd}
                name={props.activeProjectName ?? ""}
                workspaceMutationId={props.workspaceMutationId}
                activeThreadRef={activeThreadRef}
                {...(props.draftId ? { draftId: props.draftId } : {})}
                {...(props.onOpenChanges ? { onOpenChanges: props.onOpenChanges } : {})}
              />
            ) : null,
          repositories: show.repositories ? (
            <ThreadRepositorySections
              environmentId={props.environmentId}
              threadId={props.threadId}
              projectId={props.projectId}
              isServerThread={props.isServerThread}
              threadCwd={props.gitCwd}
              taskFolder={taskFolder}
              reachesTracked={props.worktreePath === null ? tracksFolders : taskFolder !== null}
              onTaskFolderChange={taskFolderQuery.refresh}
              explainsEmpty={!folderIsRepo}
              showActions={visible.gitActions}
            />
          ) : null,
          servers:
            !props.draftId && visible.servers ? (
              <ThreadServersPanel environmentId={props.environmentId} threadId={props.threadId} />
            ) : null,
          // A Duet's own section leads its schedule with the recap.
          automations:
            !props.draftId && visible.automations && !captain ? (
              <ThreadAutomationsPanel
                environmentId={props.environmentId}
                threadId={props.threadId}
              />
            ) : null,
          // A Duet lists its Solos in its own section.
          relationships:
            !props.draftId && !captain && (visible.lineage || visible.sideChats) ? (
              <ThreadRelationshipsPanel
                environmentId={props.environmentId}
                threadId={props.threadId}
                showLineage={visible.lineage}
                showSideChats={visible.sideChats}
                flat={duet}
              />
            ) : null,
          // A Duet's Solos are its task list, so its own checklist would be a second one.
          tasks:
            visible.tasks && props.taskList && !captain ? (
              <ThreadDetailsTasks plan={props.taskList} flat={duet} />
            ) : null,
          usage: visible.usage ? (
            <ThreadDetailsUsage {...props.usage} environmentId={props.environmentId} />
          ) : null,
          context:
            visible.context &&
            (props.usage.contextWindow || props.usage.captainContextDiagnostics) ? (
              <ThreadDetailsContext
                usage={props.usage.contextWindow}
                captainContextDiagnostics={props.usage.captainContextDiagnostics}
                onCompact={props.onCompactContext}
                compactUnavailableReason={props.compactUnavailableReason}
              />
            ) : null,
          machineLoad: visible.machineLoad ? (
            <ThreadDetailsMachineLoad environmentId={props.environmentId} flat={duet} />
          ) : null,
        };
        return (
          <>
            <div
              className={cn(
                "group/details-items thread-details-stack flex flex-col",
                duet ? "gap-5 px-3 pt-1 pb-5" : "gap-1",
              )}
            >
              {duet ? (
                <>
                  {props.isServerThread ? (
                    <ThreadDetailsHeaderCard
                      threadRef={activeThreadRef}
                      meters={
                        visible.context ? (
                          <ThreadDetailsContext
                            usage={props.usage.contextWindow}
                            captainContextDiagnostics={props.usage.captainContextDiagnostics}
                            onCompact={props.onCompactContext}
                            compactUnavailableReason={props.compactUnavailableReason}
                            // A fresh Duet keeps its Compact control before any usage arrives.
                            compactWithoutUsage={captain !== undefined}
                          />
                        ) : null
                      }
                    />
                  ) : null}
                  {captain ? (
                    <ThreadDetailsDuet captain={captain} threadRef={activeThreadRef} />
                  ) : null}
                  {Object.values(show).some(Boolean) ? (
                    <ThreadDetailsSection title={gt`Workspace`} flat>
                      <div>
                        {show.environment ? (
                          <div className="flex min-w-0 items-center">
                            <div className="min-w-0 flex-1">
                              <BranchToolbar
                                layout="panel"
                                panelSection="workspace"
                                availableEnvironments={props.availableEnvironments}
                                {...(props.onEnvironmentChange
                                  ? { onEnvironmentChange: props.onEnvironmentChange }
                                  : {})}
                                autoEnvironmentLabel={props.autoEnvironmentLabel}
                                onAutoEnvironment={props.onAutoEnvironment}
                                panelEnvironmentActions={
                                  show.openIn ? (
                                    <OpenInPicker
                                      keybindings={props.keybindings}
                                      environmentId={props.environmentId}
                                      availableEditors={props.availableEditors}
                                      openInCwd={props.gitCwd}
                                      enableShortcut={props.openInShortcutEnabled}
                                      presentation="menu"
                                    />
                                  ) : undefined
                                }
                                {...branchToolbarProps}
                                // Workspace modes follow the composer's rule, not this folder's own status.
                                showGitControls={props.offersWorkspaceModes}
                              />
                            </div>
                          </div>
                        ) : show.openIn ? (
                          <OpenInPicker
                            keybindings={props.keybindings}
                            environmentId={props.environmentId}
                            availableEditors={props.availableEditors}
                            openInCwd={props.gitCwd}
                            enableShortcut={props.openInShortcutEnabled}
                            displayMode="panel"
                          />
                        ) : null}
                        {show.branch || show.git ? (
                          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center">
                            {show.branch ? (
                              <div className="min-w-0 flex-1">
                                <BranchToolbar
                                  layout="panel"
                                  panelSection="branch"
                                  ref={branchToolbarRef}
                                  panelPrRowsContainer={prRowsContainer}
                                  {...branchToolbarProps}
                                />
                              </div>
                            ) : null}
                            {show.git && props.gitCwd ? (
                              <GitActionsControl
                                keybindings={props.keybindings}
                                displayMode="panel"
                                showActions={visible.gitActions}
                                showChanges={visible.changes}
                                gitCwd={props.gitCwd}
                                name={props.activeProjectName ?? ""}
                                workspaceMutationId={props.workspaceMutationId}
                                listenForShortcuts={props.gitShortcutListening ?? false}
                                {...(props.onGitShortcutHostChange
                                  ? { onShortcutHostChange: props.onGitShortcutHostChange }
                                  : {})}
                                activeThreadRef={activeThreadRef}
                                {...(props.draftId ? { draftId: props.draftId } : {})}
                                {...(props.onOpenChanges
                                  ? { onOpenChanges: props.onOpenChanges }
                                  : {})}
                              />
                            ) : null}
                          </div>
                        ) : null}
                        <div ref={setPrRowsContainer} />
                        {show.pullRequests ? (
                          <ThreadDetailsThreadPrRows
                            threadRef={activeThreadRef}
                            project={project}
                            composerTarget={props.composerDraftTarget}
                          />
                        ) : null}
                        {show.scripts && props.activeProjectScripts ? (
                          <ProjectScriptsControl
                            environmentId={props.environmentId}
                            displayMode="panel"
                            scripts={props.activeProjectScripts}
                            fileScripts={t3File.scripts}
                            onActionsMenuOpen={t3File.refresh}
                            preferredScriptId={props.preferredScriptId}
                            threadId={props.threadId}
                            onRunScript={props.onRunProjectScript}
                            onAddScript={props.onAddProjectScript}
                            onUpdateScript={props.onUpdateProjectScript}
                            onDeleteScript={props.onDeleteProjectScript}
                          />
                        ) : null}
                        {show.repositories ? (
                          <ThreadRepositorySections
                            environmentId={props.environmentId}
                            threadId={props.threadId}
                            projectId={props.projectId}
                            isServerThread={props.isServerThread}
                            threadCwd={props.gitCwd}
                            taskFolder={taskFolder}
                            reachesTracked={
                              props.worktreePath === null ? tracksFolders : taskFolder !== null
                            }
                            onTaskFolderChange={taskFolderQuery.refresh}
                            explainsEmpty={!folderIsRepo}
                            showActions={visible.gitActions}
                          />
                        ) : null}
                      </div>
                    </ThreadDetailsSection>
                  ) : null}
                  {visible.usage ? (
                    <ThreadDetailsSection
                      title={gt({
                        context: "thread details section: usage limits and context window",
                      })`Usage`}
                      flat
                    >
                      <div className="grid grid-cols-[1rem_minmax(0,max-content)_minmax(min-content,1fr)] gap-x-2.5 ps-2.5 pe-2">
                        <ThreadDetailsUsage {...props.usage} environmentId={props.environmentId} />
                      </div>
                    </ThreadDetailsSection>
                  ) : null}

                  {!props.draftId && visible.servers ? (
                    <ThreadServersPanel
                      environmentId={props.environmentId}
                      threadId={props.threadId}
                      flat
                    />
                  ) : null}
                  {!props.draftId && visible.automations && !captain ? (
                    <ThreadAutomationsPanel
                      environmentId={props.environmentId}
                      threadId={props.threadId}
                      flat
                    />
                  ) : null}
                  {blocks.relationships}
                  {blocks.tasks}
                  {/* Sections the user can drag sort among themselves; the gauges stay last. */}
                  {blocks.machineLoad ? (
                    <div className="order-last">{blocks.machineLoad}</div>
                  ) : null}
                </>
              ) : (
                <ThreadDetailsBlocks order={order} blocks={blocks} density="full" />
              )}
              <div className="p-1 group-has-[section]/details-items:hidden group-has-[[data-thread-details-block]:not(:empty)]/details-items:hidden">
                <ThreadDetailsControl
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMenuPosition({ x: rect.left, y: rect.bottom });
                  }}
                >
                  <SlidersHorizontalIcon aria-hidden />
                  <MenuItemLabel>
                    <T>Choose what to show</T>
                  </MenuItemLabel>
                </ThreadDetailsControl>
              </div>
            </div>

            <Menu
              open={menuPosition !== null}
              onOpenChange={(open) => !open && setMenuPosition(null)}
            >
              <MenuPopup
                anchor={
                  menuPosition
                    ? {
                        getBoundingClientRect: () =>
                          new DOMRect(menuPosition.x, menuPosition.y, 0, 0),
                      }
                    : undefined
                }
                align="start"
                side="bottom"
              >
                <ThreadDetailsItemsMenuItems />
              </MenuPopup>
            </Menu>
          </>
        );
      })()}
    </div>,
    slot,
  );
}
