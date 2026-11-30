import { useAtom } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  captainForEarlierConversation,
  captainForThread,
} from "@t3tools/client-runtime/state/captains";
import { selectDuetProfile } from "@t3tools/client-runtime/state/duet-profile";
import { AuthOrchestrationReadScope, type Captain, type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  BookOpenTextIcon,
  BrainIcon,
  ListChecksIcon,
  NotebookPenIcon,
  ScrollTextIcon,
  Settings2Icon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { isElectron } from "../../env";
import { useLayoutPane } from "../../layout/layoutPaneContext";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useLiveCaptainConversationShells } from "../../state/captainActivity";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { textDirection } from "~/textDirection";
import { ThreadAutomationsPanel } from "../chat/ThreadAutomationsPanel";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadRelationshipsPanel } from "../chat/ThreadRelationshipsControl";
import { usePanelTabSlots } from "../PanelTabBreadcrumb";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { StatusDot, type StatusDotTone } from "../ui/status-dot";
import { CaptainAvatar } from "./CaptainAvatar";
import {
  CaptainProfileDialogs,
  useCaptainProfile,
  type CaptainProfileFocus,
} from "./CaptainBriefPanel";
import { CaptainTasksDrawer } from "./CaptainTasksDrawer";
import { duetSidebarModelHostAtom, duetSidebarViewAtom } from "./captainBriefTab";
import { useCaptains } from "./useCaptain";

const STATUS_TONE: Record<
  NonNullable<ReturnType<typeof selectDuetProfile>["profile"]>["status"],
  StatusDotTone
> = {
  archived: "neutral",
  unavailable: "neutral",
  quiet: "neutral",
  working: "info",
  approval: "warning",
  input: "warning",
  done: "success",
  failed: "danger",
};

/**
 * A Duet or Chorus conversation's right sidebar: who it is first, with Tasks as a view inside it.
 * The right-panel toggle opens it, so Thread Details never repeats the profile.
 */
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
        threadRef={threadRef}
        onClose={onClose}
        onBack={() => setView("profile")}
      />
    );
  }
  return (
    <DuetProfilePanel
      threadRef={threadRef}
      onClose={onClose}
      onOpenTasks={() => setView("tasks")}
    />
  );
}

function DuetProfilePanel({
  threadRef,
  onClose,
  onOpenTasks,
}: {
  threadRef: ScopedThreadRef;
  onClose: () => void;
  onOpenTasks: () => void;
}) {
  const gt = useGT();
  const { trailingEdge } = useLayoutPane();
  const panelTabSlots = usePanelTabSlots();
  // The standard shell's tab bar already names and closes this surface.
  const hideHeader = panelTabSlots?.showPanelTabs === true;
  const addSurfaceButton = hideHeader ? null : (panelTabSlots?.addSurfaceButton ?? null);
  const captains = useCaptains(threadRef.environmentId);
  const current = captainForThread(captains.data, threadRef.threadId);
  const captain = current ?? captainForEarlierConversation(captains.data, threadRef.threadId);

  return (
    // oxlint-disable-next-line shadcn/no-arbitrary-values -- the Tasks drawer that shares this pane paints the same background
    <div className="flex h-full min-h-0 flex-col bg-background dark:bg-[#1f1f1f]">
      {hideHeader ? null : (
        <div
          className={cn(
            "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center justify-end gap-1 px-3",
            isElectron && "drag-region",
            isElectron && trailingEdge && "wco:pr-(--workspace-native-controls-inset)",
          )}
        >
          <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
            {addSurfaceButton}
            <Button
              variant="ghost"
              size="icon-xs"
              className="size-7"
              aria-label={gt("Close")}
              onClick={onClose}
            >
              <XIcon />
            </Button>
          </div>
        </div>
      )}
      <ScrollArea scrollFade orientation="vertical" className="min-h-0 flex-1">
        {captain === undefined ? (
          <div className="px-4 py-6 text-center text-caption text-muted-foreground">
            {captains.data == null && captains.error === null ? (
              <T>Loading Duet…</T>
            ) : (
              <T>This conversation has no Duet profile.</T>
            )}
          </div>
        ) : (
          <DuetProfile
            key={`${threadRef.environmentId}:${captain.id}`}
            captain={captain}
            threadRef={threadRef}
            isCurrent={current !== undefined}
            onOpenTasks={onOpenTasks}
          />
        )}
      </ScrollArea>
    </div>
  );
}

function ProfileGroup({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="surface-tray rounded-pane p-1">
      {label ? (
        <div className="flex h-7 items-center ps-2.5 text-caption text-muted-foreground">
          {label}
        </div>
      ) : null}
      <div className="surface-composer flex flex-col rounded-lg p-0.5">{children}</div>
    </div>
  );
}

function ProfileDestination({
  icon: Icon,
  label,
  description,
  disabled,
  onOpen,
}: {
  icon: LucideIcon;
  label: string;
  description: string;
  disabled: boolean;
  onOpen: () => void;
}) {
  return (
    <ThreadDetailsControl
      part="choice"
      multiline
      chevronAlign="icon"
      disabled={disabled}
      onClick={onOpen}
    >
      <Icon aria-hidden className="size-4 shrink-0 self-start text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-label leading-4">{label}</span>
        <span className="truncate text-caption leading-4 text-muted-foreground">{description}</span>
      </span>
    </ThreadDetailsControl>
  );
}

/** Where the open conversation's composer shows its model, effort and access controls. */
function ModelHost({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const { environmentId, threadId } = threadRef;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this DOM node so the conversation's composer, a separate tree, can portal its controls here
  useEffect(() => {
    if (host === null) return;
    const atom = duetSidebarModelHostAtom({ environmentId, threadId });
    appAtomRegistry.set(atom, host);
    return () => {
      if (appAtomRegistry.get(atom) === host) appAtomRegistry.set(atom, null);
    };
  }, [host, environmentId, threadId]);
  return (
    // Hidden until a composer fills it, such as while the conversation is not on screen.
    <div className="has-[[data-duet-model-host]:empty]:hidden">
      <ProfileGroup label={gt("Model", { $context: "Duet profile section" })}>
        <div ref={setHost} data-duet-model-host className="flex min-w-0 items-center px-1 py-0.5" />
      </ProfileGroup>
    </div>
  );
}

function DuetProfile({
  captain,
  threadRef,
  isCurrent,
  onOpenTasks,
}: {
  captain: Captain;
  threadRef: ScopedThreadRef;
  /** False for an earlier conversation, which shows its Duet but not the live composer. */
  isCurrent: boolean;
  onOpenTasks: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { environmentId } = threadRef;
  const environment = useEnvironment(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const profile = useCaptainProfile({
    captain,
    environmentId,
    onDelete: () => void navigate({ to: "/captains" }),
  });
  const { current, archived } = profile;
  const isChorus = current.kind === "chorus";
  const unavailable = environment?.connection.phase !== "connected";
  const continuity = useEnvironmentQuery(
    !unavailable && canRead
      ? serverEnvironment.captainContinuityLive({ environmentId, input: { captainId: current.id } })
      : null,
    m,
  );
  const primaryRef = scopeThreadRef(environmentId, current.primaryThreadId);
  const shells = useLiveCaptainConversationShells(primaryRef);
  const selection = selectDuetProfile({
    environmentId,
    captainId: current.id,
    access:
      unavailable || !canRead ? "unavailable" : profile.canUpdate ? "read-write" : "read-only",
    captains: [current],
    shells: { get: () => shells },
    continuity: continuity.isSuccess ? continuity.data : null,
    scheduledTasks: null,
  }).profile;
  const status = selection?.status ?? "unavailable";
  const statusLabel =
    status === "unavailable" && unavailable
      ? gt("Offline", { $context: "Duet status" })
      : {
          archived: gt("Archived", { $context: "Duet status" }),
          unavailable: gt("Unavailable", { $context: "Duet status" }),
          quiet: gt("Ready", { $context: "Duet status" }),
          working: gt("Working", { $context: "Duet status" }),
          approval: gt("Needs you", { $context: "Duet status" }),
          input: gt("Needs you", { $context: "Duet status" }),
          done: gt("Done", { $context: "Duet status" }),
          failed: gt("Failed", { $context: "Duet status" }),
        }[status];
  const memoryCount = selection?.continuity?.memoryCount;
  const open = (focus: CaptainProfileFocus) => profile.edit("memory", focus);

  return (
    <section
      aria-label={isChorus ? gt("Chorus profile") : gt("Duet profile")}
      data-duet-profile
      className="flex flex-col gap-2 px-3 pb-4"
    >
      <div className="flex flex-col items-center gap-1 px-2 pt-3 pb-2 text-center">
        {/* Still: the header orb is the one that moves. */}
        <CaptainAvatar
          avatar={current.avatar}
          kind={current.kind}
          size="portrait"
          state={archived ? "archived" : unavailable ? "offline" : "idle"}
        />
        <h2
          className="mt-2 max-w-full truncate text-title text-foreground"
          dir={textDirection(current.name)}
        >
          {current.name}
        </h2>
        <p className="flex max-w-full items-center gap-1.5 text-caption text-muted-foreground">
          <StatusDot tone={STATUS_TONE[status]} />
          <span className="truncate" data-duet-profile-status>
            {statusLabel}
          </span>
        </p>
        {current.role.trim() !== "" ? (
          <p className="max-w-full truncate text-caption text-muted-foreground" dir="auto">
            {current.role}
          </p>
        ) : null}
        {isCurrent ? null : (
          <p className="text-caption text-muted-foreground">{gt("Earlier conversation")}</p>
        )}
        <Button
          variant="ghost"
          size="xs"
          className="mt-1"
          disabled={unavailable || !profile.canUpdate}
          onClick={() => profile.edit()}
        >
          <Settings2Icon />
          {isChorus ? gt("Customize Chorus") : gt("Customize Duet")}
        </Button>
      </div>
      {unavailable ? (
        <p role="status" className="px-2.5 text-center text-caption text-muted-foreground">
          <T>This host is unavailable. The profile shows the last known information.</T>
        </p>
      ) : null}
      {isCurrent ? <ModelHost threadRef={threadRef} /> : null}
      <ProfileGroup>
        <ProfileDestination
          icon={ListChecksIcon}
          label={gt("Tasks")}
          description={gt("Work it delegated, today and earlier")}
          disabled={false}
          onOpen={onOpenTasks}
        />
      </ProfileGroup>
      {/* Its own column: Thread Details cards order themselves among their siblings. */}
      <div className="flex flex-col gap-2 empty:hidden">
        <ThreadRelationshipsPanel environmentId={environmentId} threadId={threadRef.threadId} />
      </div>
      <ProfileGroup>
        <ThreadAutomationsPanel
          environmentId={environmentId}
          threadId={current.primaryThreadId}
          unavailable={unavailable || !canRead}
          archived={archived}
          presentation="profile"
        />
      </ProfileGroup>
      <ProfileGroup>
        <ProfileDestination
          icon={ScrollTextIcon}
          label={gt("Instructions", { $context: "Duet document" })}
          description={gt("Guides every conversation")}
          disabled={unavailable || !canRead}
          onOpen={() => open("AGENTS.md")}
        />
        <ProfileDestination
          icon={NotebookPenIcon}
          label={gt("Notes", { $context: "Duet document" })}
          description={gt("Open loops it carries forward")}
          disabled={unavailable || !canRead}
          onOpen={() => open("NOTES.md")}
        />
        <ProfileDestination
          icon={BrainIcon}
          label={gt("Memories", { $context: "Duet document" })}
          description={
            memoryCount === undefined
              ? gt("Facts it recalls when relevant")
              : gt("{count, plural, one {# memory} other {# memories}}", { count: memoryCount })
          }
          disabled={unavailable || !canRead}
          onOpen={() => open("memories")}
        />
        <ProfileDestination
          icon={BookOpenTextIcon}
          label={gt("Digest", { $context: "Duet document" })}
          description={gt("What it did and what is new")}
          disabled={unavailable || !canRead}
          onOpen={() => open("DIGEST.md")}
        />
      </ProfileGroup>
      <CaptainProfileDialogs profile={profile} />
    </section>
  );
}
