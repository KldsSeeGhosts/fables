import type { Captain, ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  BookOpenTextIcon,
  BrainIcon,
  NotebookPenIcon,
  ScrollTextIcon,
  Settings2Icon,
  type LucideIcon,
} from "lucide-react";

import { useEnvironment } from "../../state/environments";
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
import { useDuetThreadStatus } from "./DuetThreadStatus";
import type { DuetOrbState } from "./duetStatus.logic";

const STATUS_TONE: Record<DuetOrbState, StatusDotTone> = {
  idle: "neutral",
  working: "info",
  waiting: "warning",
  offline: "neutral",
};

function ProfileDestination({
  icon: Icon,
  label,
  description,
  onOpen,
}: {
  icon: LucideIcon;
  label: string;
  description: string;
  onOpen: () => void;
}) {
  return (
    <ThreadDetailsControl part="choice" multiline chevronAlign="icon" onClick={onOpen}>
      <Icon aria-hidden className="size-4 shrink-0 self-start text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-label leading-4">{label}</span>
        <span className="line-clamp-2 text-caption leading-4 text-muted-foreground">
          {description}
        </span>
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
  const navigate = useNavigate();
  const status = useDuetThreadStatus(threadRef);
  const environment = useEnvironment(threadRef.environmentId);
  const profile = useCaptainProfile({
    captain,
    environmentId: threadRef.environmentId,
    onDelete: () => void navigate({ to: "/captains" }),
  });
  const { current, archived } = profile;
  const isChorus = current.kind === "chorus";
  const unavailable = environment !== null && environment.connection.phase !== "connected";
  const statusLabel = archived
    ? gt("Archived", { $context: "Duet status" })
    : status.liveVisible && status.liveLabel !== ""
      ? status.liveLabel
      : status.state === "working"
        ? gt("Working", { $context: "Duet status" })
        : status.state === "waiting"
          ? gt("Needs you", { $context: "Duet status" })
          : status.state === "offline"
            ? gt("Offline", { $context: "Duet status" })
            : gt("Ready", { $context: "Duet status" });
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
            <StatusDot tone={archived ? "neutral" : STATUS_TONE[status.state]} />
            <span className="truncate" data-duet-profile-status>
              {statusLabel}
            </span>
          </p>
        </div>
        <ThreadDetailsControl
          part="icon"
          className="self-start"
          disabled={!profile.canUpdate}
          aria-label={isChorus ? gt("Customize Chorus") : gt("Customize Duet")}
          onClick={() => profile.edit()}
        >
          <Settings2Icon />
        </ThreadDetailsControl>
      </div>
      {unavailable ? (
        <p role="status" className="px-2.5 pb-2 text-caption text-muted-foreground">
          <T>
            This host is unavailable. You can read the last known profile; edits wait until it
            reconnects.
          </T>
        </p>
      ) : null}
      <div className="surface-composer flex flex-col rounded-lg p-0.5">
        <ProfileDestination
          icon={ScrollTextIcon}
          label={gt("Instructions", { $context: "Duet document" })}
          description={gt("How it works, read at the start of every conversation.")}
          onOpen={() => open("AGENTS.md")}
        />
        <ProfileDestination
          icon={NotebookPenIcon}
          label={gt("Notes", { $context: "Duet document" })}
          description={gt("Open loops and context it carries into the next conversation.")}
          onOpen={() => open("NOTES.md")}
        />
        <ProfileDestination
          icon={BrainIcon}
          label={gt("Memories", { $context: "Duet document" })}
          description={gt("Facts it recalls when they are relevant.")}
          onOpen={() => open("memories")}
        />
        <ProfileDestination
          icon={BookOpenTextIcon}
          label={gt("Digest", { $context: "Duet document" })}
          description={gt("Recaps of what it has done and what is new.")}
          onOpen={() => open("DIGEST.md")}
        />
        {showAutomations ? (
          <ThreadAutomationsPanel
            environmentId={threadRef.environmentId}
            threadId={threadRef.threadId}
            presentation="profile"
          />
        ) : null}
      </div>
      <CaptainProfileDialogs profile={profile} />
    </section>
  );
}
