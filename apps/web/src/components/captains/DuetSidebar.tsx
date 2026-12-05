import { Tabs } from "@base-ui/react/tabs";
import { useAtom, useAtomSet } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  captainForEarlierConversation,
  captainForThread,
  captainThreadActivity,
  fleetChorusStateLabel,
  withoutStoredChoruses,
} from "@t3tools/client-runtime/state/captains";
import { selectDuetProfile } from "@t3tools/client-runtime/state/duet-profile";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type Captain,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, plural, part } from "gt-react";
import {
  BellIcon,
  CheckIcon,
  ChevronsRightIcon,
  EllipsisIcon,
  TriangleAlertIcon,
  Settings2Icon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { isElectron } from "../../env";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { useLayoutPane } from "../../layout/layoutPaneContext";
import { cn } from "../../lib/utils";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import { useLiveCaptainConversationShells } from "../../state/captainActivity";
import { useProjects, useQuietThreadShell } from "../../state/entities";
import { useEnvironment, useEnvironmentProviders } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { textDirection } from "~/textDirection";
import { describeComposerEffort } from "../chat/ComposerModelEffort";
import { ModelPickerContent } from "../chat/ModelPickerContent";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ThreadAutomationsPanel } from "../chat/ThreadAutomationsPanel";
import { DuetProfileLineage } from "../chat/ThreadRelationshipsControl";
import { useApplyThreadModelPick } from "../chat/useApplyThreadModelPick";
import { usePanelTabSlots } from "../PanelTabBreadcrumb";
import { ProjectFavicon } from "../ProjectFavicon";
import { sidebarFolderRowId } from "../sidebar/SidebarProjectFolderHeader";
import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebar } from "../ui/sidebar";
import { CaptainAvatar } from "./CaptainAvatar";
import { CaptainProfileDialogs, useCaptainProfile } from "./CaptainBriefPanel";
import { CaptainTasksDrawer } from "./CaptainTasksDrawer";
import { captainDrawerTabAtom, duetSidebarViewAtom, type DuetProfileTab } from "./captainBriefTab";
import { useCaptainEnvironments, useFleetChorus } from "./captainsDirectory";
import { DuetComputerTab } from "./DuetComputerTab";
import { DuetLibraryTab } from "./DuetLibraryTab";
import {
  DuetProfileCard,
  DuetProfileRow,
  DuetProfileSection,
  DuetProfileStatusLine,
  type DuetProfileStatus,
} from "./DuetProfileCards";
import { useCaptains } from "./useCaptain";
import { useDuetSolos } from "./useDuetSolos";

const BADGES = {
  working: [EllipsisIcon, "bg-(--duet-working,var(--primary))"],
  approval: [TriangleAlertIcon, "bg-(--duet-needs-input,var(--warning-foreground))"],
  input: [TriangleAlertIcon, "bg-(--duet-needs-input,var(--warning-foreground))"],
  done: [CheckIcon, "bg-(--duet-ready,var(--success-foreground))"],
  failed: [XIcon, "bg-error-foreground"],
  offline: [WifiOffIcon, "bg-dim-foreground"],
} as const;

export function DuetSidebar({
  threadRef,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  onClose: () => void;
}) {
  const [view, setView] = useAtom(duetSidebarViewAtom(threadRef));
  if (view === "tasks") {
    return (
      <CaptainTasksDrawer
        key={scopedThreadKey(threadRef)}
        threadRef={threadRef}
        onClose={onClose}
        onBack={() => setView("profile")}
      />
    );
  }
  return <DuetProfilePanel threadRef={threadRef} onClose={onClose} view={view} setView={setView} />;
}

function DuetProfilePanel({
  threadRef,
  onClose,
  view,
  setView,
}: {
  threadRef: ScopedThreadRef;
  onClose: () => void;
  view: DuetProfileTab;
  setView: (view: DuetProfileTab | "tasks") => void;
}) {
  const gt = useGT();
  const { trailingEdge } = useLayoutPane();
  const panelTabSlots = usePanelTabSlots();
  const hideClose = panelTabSlots?.showPanelTabs === true;
  const captains = useCaptains(threadRef.environmentId);
  const current = captainForThread(captains.data, threadRef.threadId);
  const captain = current ?? captainForEarlierConversation(captains.data, threadRef.threadId);
  const close = hideClose ? null : (
    <>
      {panelTabSlots?.addSurfaceButton}
      <Button variant="ghost" size="icon-pill" aria-label={gt`Close`} onClick={onClose}>
        <ChevronsRightIcon />
      </Button>
    </>
  );
  const barClassName = cn(
    "flex h-[52px] shrink-0 items-center justify-end gap-0.5 px-2.5",
    isElectron && "drag-region",
    isElectron && trailingEdge && "wco:pe-(--workspace-native-controls-inset)",
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {captain === undefined ? (
        <>
          <div className={barClassName}>{close}</div>
          <p className="px-4 text-meta text-muted-foreground">
            {captains.data == null && captains.error === null ? (
              <T>Loading Duet…</T>
            ) : (
              <T>This conversation has no Duet profile.</T>
            )}
          </p>
        </>
      ) : (
        <DuetProfile
          captain={captain}
          threadRef={threadRef}
          isCurrent={current !== undefined}
          view={view}
          setView={setView}
          close={close}
          barClassName={barClassName}
        />
      )}
    </div>
  );
}

function DuetProfile({
  captain,
  threadRef,
  isCurrent,
  view,
  setView,
  close,
  barClassName,
}: {
  captain: Captain;
  threadRef: ScopedThreadRef;
  isCurrent: boolean;
  view: DuetProfileTab;
  setView: (value: DuetProfileTab | "tasks") => void;
  close: React.ReactNode;
  barClassName: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const setTasksTab = useAtomSet(captainDrawerTabAtom(threadRef));
  const { environmentId } = threadRef;
  const environment = useEnvironment(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const profile = useCaptainProfile({
    captain,
    environmentId,
    threadId: threadRef.threadId,
    onDelete: () => void navigate({ to: "/captains" }),
  });
  const { current, archived } = profile;
  const isChorus = current.kind === "chorus";
  const unavailable = environment?.connection.phase !== "connected";
  const primaryRef = scopeThreadRef(environmentId, current.primaryThreadId);
  const shells = useLiveCaptainConversationShells(primaryRef);
  const selection = selectDuetProfile({
    environmentId,
    captainId: current.id,
    access:
      unavailable || !canRead ? "unavailable" : profile.canUpdate ? "read-write" : "read-only",
    captains: [current],
    shells: { get: () => shells },
    continuity: null,
    scheduledTasks: null,
  }).profile;
  const workingCount = useDuetSolos(primaryRef, current, { activeOnly: true })?.working ?? 0;

  const status: DuetProfileStatus = unavailable ? "offline" : (selection?.status ?? "unavailable");
  const statusLabel = {
    archived: gt({ context: "Duet status" })`Archived`,
    unavailable: gt({ context: "Duet status" })`Unavailable`,
    offline: gt({ context: "Duet status" })`Offline`,
    quiet: gt({ context: "Duet status" })`Ready`,
    working: gt({ context: "Duet status" })`Working`,
    approval: gt({ context: "Duet status" })`Needs you`,
    input: gt({ context: "Duet status" })`Needs you`,
    done: gt({ context: "Duet status" })`Done`,
    failed: gt({ context: "Duet status" })`Failed`,
    stopped: gt({ context: "Duet status" })`Stopped`,
  }[status];
  const profileStatus = unavailable
    ? // oxlint-disable-next-line t3code/no-dot-separated-text -- The offline status explains the retained data.
      gt`Offline · last known information`
    : status === "working" && workingCount > 0
      ? gt`${plural({ count: workingCount }, { one: part`Working on ${{ count: workingCount }} Solo`, other: part`Working on ${{ count: workingCount }} Solos` })}`
      : statusLabel;
  const role = current.role.trim() || (isChorus ? gt`Fleet coordinator` : "");
  const badge = status in BADGES ? BADGES[status as keyof typeof BADGES] : null;
  const BadgeIcon = badge?.[0] ?? EllipsisIcon;
  const customize = isChorus ? gt`Customize Chorus` : gt`Customize Duet`;
  const tabLabels = {
    profile: gt({ context: "Duet profile tab" })`Details`,
    library: gt({ context: "Duet profile tab" })`Library`,
    computer: gt({ context: "Duet profile tab" })`Computer`,
  };
  const regionLabel = isChorus ? gt`Chorus profile` : gt`Duet profile`;
  const roleClass =
    "mt-0.5 max-w-full break-words rounded-item px-2 text-meta text-muted-foreground";

  return (
    <section
      aria-label={regionLabel}
      data-duet-profile
      className="@container/duet-profile flex min-h-0 flex-1 flex-col"
    >
      <div className={barClassName}>
        <div className="flex items-center gap-0.5 [-webkit-app-region:no-drag]">
          {profile.canUpdate || unavailable ? (
            <SharedTooltipTrigger
              render={<span className="flex" />}
              label={customize}
              side="bottom"
            >
              <Button
                variant="ghost"
                size="icon-pill"
                aria-label={customize}
                disabled={unavailable || !profile.canUpdate}
                onClick={() => profile.edit()}
              >
                <Settings2Icon />
              </Button>
            </SharedTooltipTrigger>
          ) : null}
          {close}
        </div>
      </div>
      <ScrollArea scrollFade orientation="vertical" className="min-h-0 flex-1">
        <div className="px-4 pb-6 [--type-title:1.375rem]">
          <div data-duet-profile-header className="flex flex-col items-center text-center">
            <div className="relative grid size-20 place-items-center">
              <CaptainAvatar
                avatar={current.avatar}
                kind={current.kind}
                size="portrait"
                state={
                  archived
                    ? "archived"
                    : unavailable
                      ? "offline"
                      : status === "working"
                        ? "working"
                        : status === "input" || status === "approval"
                          ? "waiting"
                          : status === "failed"
                            ? "failed"
                            : "idle"
                }
              />
              {badge ? (
                <span
                  aria-hidden
                  className={cn(
                    "absolute -end-0.5 bottom-0 grid size-6 place-items-center rounded-full text-white ring-3 ring-background",
                    badge[1],
                  )}
                >
                  <BadgeIcon className="size-3.5" />
                </span>
              ) : null}
            </div>
            <h2
              dir={textDirection(current.name)}
              className="mt-3 max-w-full break-words font-display text-title leading-7 [--text-title--font-weight:500]"
            >
              {current.name}
            </h2>
            <p className="mt-0.5" data-duet-profile-status role="status">
              <DuetProfileStatusLine status={status} muted>
                {isChorus && !unavailable ? (
                  <ChorusStatus fallback={profileStatus} machine={environment?.label} />
                ) : (
                  profileStatus
                )}
              </DuetProfileStatusLine>
            </p>
            {profile.canUpdate ? (
              <button
                type="button"
                // oxlint-disable-next-line t3code/no-styled-raw-controls -- The portrait role is an inline editable label.
                className={cn(
                  roleClass,
                  "min-h-6 enabled:hover:bg-(--duet-card) focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-45",
                  !role && "text-dim-foreground",
                )}
                disabled={unavailable}
                aria-disabled={unavailable || undefined}
                onClick={() => profile.edit("profile", "role")}
                dir="auto"
              >
                {role || gt`Add a role`}
              </button>
            ) : role ? (
              <p className={roleClass} dir="auto">
                {role}
              </p>
            ) : null}
            {isCurrent ? null : <p className={roleClass}>{gt`Earlier conversation`}</p>}
          </div>
          <Tabs.Root
            key={JSON.stringify([threadRef.environmentId, threadRef.threadId, captain.id])}
            value={view}
            onValueChange={(value: DuetProfileTab) => setView(value)}
          >
            <Tabs.List
              activateOnFocus
              className="mx-auto mt-4 flex w-fit max-w-full gap-0.5 rounded-full bg-(--duet-card) p-0.75 [--duet-tab-shadow:0_1px_2px_rgb(0_0_0/8%),0_0_0_1px_color-mix(in_srgb,var(--foreground)_6%,transparent)]"
              aria-label={regionLabel}
            >
              {(Object.keys(tabLabels) as DuetProfileTab[]).map((tab) => (
                <Tabs.Tab
                  key={tab}
                  value={tab}
                  className="h-7 rounded-full px-2 text-meta @min-[17rem]/duet-profile:px-3.25 [--text-meta--font-weight:500] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-active:bg-background data-active:text-foreground data-active:shadow-(--duet-tab-shadow)"
                >
                  {tabLabels[tab]}
                </Tabs.Tab>
              ))}
            </Tabs.List>
            <Tabs.Panel
              keepMounted
              value="profile"
              tabIndex={unavailable ? 0 : -1}
              className="mt-6 flex flex-col gap-5"
            >
              {view === "profile" ? (
                <>
                  <ProfileModel
                    key={scopedThreadKey(primaryRef)}
                    primaryRef={primaryRef}
                    disabled={unavailable || !isCurrent || !canOperate}
                  />
                  {isChorus ? <ProfileFleet unavailable={unavailable} /> : null}
                  <DuetProfileLineage
                    environmentId={environmentId}
                    threadId={threadRef.threadId}
                    captain={current}
                    isCurrent={isCurrent}
                    status={status}
                    statusLabel={statusLabel}
                    unavailable={unavailable}
                    onOpenTasks={() => {
                      setTasksTab("all");
                      setView("tasks");
                    }}
                  />
                  <ThreadAutomationsPanel
                    environmentId={environmentId}
                    threadId={current.primaryThreadId}
                    unavailable={unavailable || !canRead}
                    presentation="profile"
                    profileName={current.name}
                    profileReadOnly={!profile.canUpdate}
                  />
                  <ProfileNotifications unavailable={unavailable} />
                  <ProfileProjects
                    captain={current}
                    environmentId={environmentId}
                    unavailable={unavailable}
                  />
                </>
              ) : null}
            </Tabs.Panel>
            <Tabs.Panel
              keepMounted
              value="library"
              tabIndex={unavailable || !canRead ? 0 : -1}
              className="mt-6 flex flex-col gap-5"
            >
              {view === "library" ? (
                <DuetLibraryTab
                  profile={profile}
                  threadRef={threadRef}
                  unavailable={unavailable || !canRead}
                />
              ) : null}
            </Tabs.Panel>
            <Tabs.Panel keepMounted value="computer" className="mt-6 flex flex-col gap-5">
              {view === "computer" ? <DuetComputerTab threadRef={threadRef} /> : null}
            </Tabs.Panel>
          </Tabs.Root>
        </div>
      </ScrollArea>
      {profile.editing !== null || profile.error !== null || profile.confirmDelete ? (
        <CaptainProfileDialogs profile={profile} />
      ) : null}
    </section>
  );
}

function ChorusStatus({ fallback, machine }: { fallback: string; machine: string | undefined }) {
  const gt = useGT();
  const m = useMessages();
  const fleet = useFleetChorus();
  if (fleet !== null && fleet.status.state !== "ready")
    return fleetChorusStateLabel(fleet.status.state, m);
  // oxlint-disable-next-line t3code/no-dot-separated-text -- The Chorus status names its home machine.
  return machine ? gt`Ready · home on ${{ machine }}` : fallback;
}

function ProfileModel({
  primaryRef,
  disabled,
}: {
  primaryRef: ScopedThreadRef;
  disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const thread = useQuietThreadShell(primaryRef);
  const providers = useEnvironmentProviders().get(primaryRef.environmentId);
  const settings = useEnvironmentSettings(primaryRef.environmentId);
  const project = useProjects().find(
    (item) => item.environmentId === primaryRef.environmentId && item.id === thread?.projectId,
  );
  const [open, setOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const apply = useApplyThreadModelPick();
  const selection = thread?.modelSelection;
  const entries = deriveProviderInstanceEntries(providers ?? []);
  const configured = applyProviderInstanceSettings(entries, settings, thread?.projectId ?? null);
  const selected = configured.find((entry) => entry.instanceId === selection?.instanceId);
  const model =
    selection && selected?.models.find((candidate) => candidate.slug === selection.model);
  const effort =
    selection && selected
      ? describeComposerEffort(
          {
            provider: selected.driverKind,
            instanceId: selected.instanceId,
            model: selection.model,
            models: selected.models,
            modelOptions: selection.options,
            threadRef: primaryRef,
          },
          "label",
          "sm",
          m,
        ).detail
      : null;
  const models = open
    ? new Map(
        configured.map((entry) => [
          entry.instanceId,
          getAppModelOptionsForInstance(
            settings,
            entry,
            selection?.instanceId === entry.instanceId ? selection.model : null,
          ),
        ]),
      )
    : new Map();
  const row = (
    <DuetProfileRow
      icon={
        selected && (
          <ProviderInstanceIcon
            driverKind={selected.driverKind}
            displayName={selected.displayName}
            size="compact"
          />
        )
      }
      title={
        <span className="flex items-center gap-2">
          <span className="truncate">
            {model?.name ?? (selection ? formatModelSlugName(selection.model) : gt`Unavailable`)}
          </span>
          {effort ? <span className="shrink-0 text-muted-foreground">{effort}</span> : null}
        </span>
      }
      disabled={disabled || !selection || !configured.length}
      onClick={() => setOpen(true)}
    />
  );
  return (
    <DuetProfileSection title={gt`Model`}>
      <DuetProfileCard>
        {disabled || !selection || !configured.length ? (
          <SharedTooltipTrigger
            render={<span className="block" />}
            label={gt`Change the model from the current conversation with operating access.`}
          >
            {row}
          </SharedTooltipTrigger>
        ) : (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger render={row} />
            {open ? (
              <PopoverPopup initialFocus={searchInputRef} align="end" padding="none">
                <ModelPickerContent
                  environmentId={primaryRef.environmentId}
                  workspaceCwd={thread?.worktreePath ?? project?.workspaceRoot ?? null}
                  activeInstanceId={selection.instanceId}
                  model={selection.model}
                  lockedProvider={null}
                  instanceEntries={configured}
                  modelOptionsByInstance={models}
                  terminalOpen={false}
                  searchInputRef={searchInputRef}
                  onRequestClose={() => setOpen(false)}
                  onInstanceModelChange={(instanceId, model) => {
                    useComposerDraftStore.getState().setModelSelection(
                      primaryRef,
                      {
                        instanceId,
                        model,
                        ...(instanceId === selection.instanceId &&
                        model === selection.model &&
                        selection.options
                          ? { options: selection.options }
                          : {}),
                      },
                      { explicit: true, replaceOptions: true },
                    );
                    void apply(primaryRef);
                    setOpen(false);
                  }}
                />
              </PopoverPopup>
            ) : null}
          </Popover>
        )}
      </DuetProfileCard>
    </DuetProfileSection>
  );
}

function ProfileNotifications({ unavailable }: { unavailable: boolean }) {
  const gt = useGT();
  const navigate = useNavigate();
  const mode = useClientSettings((settings) => settings.notificationMode);
  const label = {
    "notifications-and-sound": gt`Banner and sound`,
    notifications: gt`Banner only`,
    sound: gt`Sound only`,
    off: gt({ context: "notification mode" })`Off`,
  }[mode];
  return (
    <DuetProfileSection title={gt`Notifications`}>
      <DuetProfileCard>
        <DuetProfileRow
          icon={<BellIcon aria-hidden className="size-4" />}
          title={label}
          subtitle={gt`For every Duet when it finishes or needs you`}
          disabled={unavailable}
          onClick={() => void navigate({ to: "/settings/general", hash: "notifications" })}
        />
      </DuetProfileCard>
    </DuetProfileSection>
  );
}

function ProfileProjects({
  captain,
  environmentId,
  unavailable,
}: {
  captain: Captain;
  environmentId: ScopedThreadRef["environmentId"];
  unavailable: boolean;
}) {
  const gt = useGT();
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId && captain.scopedProjectIds.includes(project.id),
  );
  return (
    <DuetProfileSection title={gt`Projects`}>
      <DuetProfileCard>
        {captain.scopedProjectIds.length === 0 ? (
          <DuetProfileRow title={gt`All projects`} />
        ) : (
          projects.map((project) => (
            <ProfileProjectRow key={project.id} project={project} unavailable={unavailable} />
          ))
        )}
      </DuetProfileCard>
    </DuetProfileSection>
  );
}

function ProfileProjectRow({
  project,
  unavailable,
}: {
  project: EnvironmentProject;
  unavailable: boolean;
}) {
  const { setOpen } = useSidebar();
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const key = deriveLogicalProjectKeyFromSettings(project, grouping);
  return (
    <DuetProfileRow
      title={project.title}
      icon={<ProjectFavicon project={project} className="size-3.5" />}
      subtitle={
        <span className="font-mono text-caption">
          <MiddleTruncate value={project.workspaceRoot} />
        </span>
      }
      disabled={unavailable}
      onClick={() => {
        useUiStateStore.getState().setProjectExpanded(key, true);
        setOpen(true);
        requestWorkspaceFocus({
          area: "sidebar",
          selector: `[data-sidebar-row="${CSS.escape(sidebarFolderRowId(key))}"]`,
        });
      }}
    />
  );
}

function ProfileFleet({ unavailable }: { unavailable: boolean }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { supporting, results } = useCaptainEnvironments();
  const rows = supporting.flatMap((machine, index) =>
    withoutStoredChoruses(AsyncResult.getOrElse(results[index]!, () => null)?.captains ?? [])
      .filter((captain) => captain.archivedAt === null)
      .map((captain) => ({ machine, captain })),
  );
  const machines = new Map(
    rows.map(({ machine }) => [machine.environmentId, machine.connection.phase === "connected"]),
  );
  const online = [...machines.values()].filter(Boolean).length;
  return (
    <DuetProfileSection title={gt`Fleet`}>
      <DuetProfileCard>
        {rows.map(({ machine, captain }) => (
          <ProfileFleetRow
            key={`${machine.environmentId}:${captain.id}`}
            captain={captain}
            environmentId={machine.environmentId}
            machine={machine.label}
            online={machine.connection.phase === "connected"}
            unavailable={unavailable}
          />
        ))}
        <DuetProfileRow
          title={gt`${{ online }} of ${{ total: machines.size }} machines online`}
          disabled={unavailable}
          onClick={() => void navigate({ to: "/settings/connections" })}
        />
      </DuetProfileCard>
    </DuetProfileSection>
  );
}

function ProfileFleetRow({
  captain,
  environmentId,
  machine,
  online,
  unavailable,
}: {
  captain: Captain;
  environmentId: ScopedThreadRef["environmentId"];
  machine: string;
  online: boolean;
  unavailable: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const ref = scopeThreadRef(environmentId, captain.primaryThreadId);
  const shells = useLiveCaptainConversationShells(ref);
  const activity = captainThreadActivity(environmentId, captain, shells);
  const status = !online
    ? "offline"
    : activity.attention > 0
      ? "input"
      : activity.working
        ? "working"
        : "quiet";
  const label = {
    offline: gt`Offline`,
    input: gt`Needs you`,
    working: gt`Working`,
    quiet: gt`Ready`,
  }[status];
  return (
    <DuetProfileRow
      icon={
        <CaptainAvatar
          avatar={captain.avatar}
          size="picker"
          state={online ? "idle" : "offline"}
          className={online ? "size-[22px]" : "size-[22px] opacity-42"}
        />
      }
      title={captain.name}
      subtitle={machine}
      detail={<DuetProfileStatusLine status={status}>{label}</DuetProfileStatusLine>}
      disabled={unavailable}
      onClick={() =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) })
      }
    />
  );
}
