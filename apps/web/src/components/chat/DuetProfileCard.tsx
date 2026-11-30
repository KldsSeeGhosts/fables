import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { selectDuetProfile } from "@t3tools/client-runtime/state/duet-profile";
import { AuthOrchestrationReadScope, type Captain, type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  BookOpenTextIcon,
  BrainIcon,
  NotebookPenIcon,
  ScrollTextIcon,
  Settings2Icon,
  type LucideIcon,
} from "lucide-react";

import { useEnvironment } from "../../state/environments";
import { useLiveCaptainConversationShells } from "../../state/captainActivity";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { CaptainAvatar } from "../captains/CaptainAvatar";
import {
  CaptainProfileDialogs,
  useCaptainProfile,
  type CaptainProfileFocus,
} from "../captains/CaptainBriefPanel";
import { StatusDot, type StatusDotTone } from "../ui/status-dot";
import { textDirection } from "~/textDirection";
import { ThreadAutomationsPanel } from "./ThreadAutomationsPanel";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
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

/**
 * Who this Duet or Chorus is and what it carries forward, above the conversation's own cards.
 * The creature stays still here; the header orb is the one that animates.
 */
export function DuetProfileCard({
  captain,
  threadRef,
  showAutomations,
}: {
  captain: Captain;
  threadRef: ScopedThreadRef;
  showAutomations: boolean;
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
      data-thread-details-card
      data-duet-profile-card
      className="surface-tray -order-1 rounded-pane p-1"
    >
      <div className="flex items-center gap-3 px-2.5 pt-2 pb-2.5">
        <CaptainAvatar
          avatar={current.avatar}
          size="profile"
          state={archived ? "archived" : "idle"}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="truncate text-label text-foreground" dir={textDirection(current.name)}>
            {current.name}
          </h2>
          {current.role.trim() !== "" ? (
            <p className="truncate text-caption text-muted-foreground" dir="auto">
              {current.role}
            </p>
          ) : null}
          <p className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
            <StatusDot tone={STATUS_TONE[status]} />
            <span className="truncate" data-duet-profile-status>
              {statusLabel}
            </span>
          </p>
        </div>
        <ThreadDetailsControl
          part="icon"
          className="self-start"
          disabled={unavailable || !profile.canUpdate}
          aria-label={isChorus ? gt("Customize Chorus") : gt("Customize Duet")}
          onClick={() => profile.edit()}
        >
          <Settings2Icon />
        </ThreadDetailsControl>
      </div>
      {unavailable ? (
        <p role="status" className="px-2.5 pb-2 text-caption text-muted-foreground">
          <T>This host is unavailable. The profile shows the last known information.</T>
        </p>
      ) : null}
      <div className="surface-composer flex flex-col rounded-lg p-0.5">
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
        {showAutomations ? (
          <ThreadAutomationsPanel
            environmentId={threadRef.environmentId}
            threadId={current.primaryThreadId}
            unavailable={unavailable || !canRead}
            archived={archived}
            presentation="profile"
          />
        ) : null}
      </div>
      <CaptainProfileDialogs profile={profile} />
    </section>
  );
}
