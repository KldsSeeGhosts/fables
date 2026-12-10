import { AuthOrchestrationReadScope, type Captain, type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { BookOpenTextIcon, BrainIcon, NotebookPenIcon, ScrollTextIcon } from "lucide-react";

import { useQuietThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import {
  CaptainProfileDialogs,
  useCaptainProfile,
  type CaptainProfileFocus,
} from "../captains/CaptainBriefPanel";
import { CaptainMorningBriefControl, captainMorningBriefTask } from "../captains/CaptainDigest";
import { captainMorningBriefTaskId } from "../captains/captainMorningBrief";
import { openSoloHistory } from "../captains/captainBriefTab";
import { ThreadAutomationsPanel } from "./ThreadAutomationsPanel";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadDetailsDuetSolos } from "./ThreadRelationshipsControl";

/** What a Duet adds to the details card every thread shares: its Solos, schedule and documents. */
export function ThreadDetailsDuet({
  captain,
  threadRef,
}: {
  captain: Captain;
  threadRef: ScopedThreadRef;
}) {
  const navigate = useNavigate();
  const environment = useEnvironment(threadRef.environmentId);
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const unavailable = environment?.connection.phase !== "connected" || !canRead;
  const profile = useCaptainProfile({
    captain,
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    onDelete: () => void navigate({ to: "/captains" }),
  });
  return (
    <>
      <ThreadDetailsDuetSolos
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        captain={captain}
        unavailable={unavailable}
        onOpenHistory={() => openSoloHistory(threadRef)}
      />
      {unavailable ? null : (
        <ThreadAutomationsPanel
          environmentId={threadRef.environmentId}
          threadId={captain.primaryThreadId}
          flat
          lead={{
            taskId: captainMorningBriefTaskId(captain.id),
            node: <DuetRecap key={captain.id} captain={captain} primaryRef={threadRef} />,
          }}
        />
      )}
      <DuetLibrary unavailable={unavailable} onOpen={(focus) => profile.edit("memory", focus)} />
      {profile.editing !== null || profile.error !== null || profile.confirmDelete ? (
        <CaptainProfileDialogs profile={profile} />
      ) : null}
    </>
  );
}

/** The Duet's daily recap, which writes DIGEST.md on its own schedule. */
function DuetRecap({ captain, primaryRef }: { captain: Captain; primaryRef: ScopedThreadRef }) {
  const m = useMessages();
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: primaryRef.environmentId, input: {} }),
    m,
  );
  const thread = useQuietThreadShell(primaryRef);
  return (
    <CaptainMorningBriefControl
      captain={captain}
      environmentId={primaryRef.environmentId}
      thread={thread ?? undefined}
      task={captainMorningBriefTask(tasks.data?.tasks ?? [], captain)}
    />
  );
}

function DuetLibrary({
  unavailable,
  onOpen,
}: {
  unavailable: boolean;
  onOpen: (focus: CaptainProfileFocus) => void;
}) {
  const gt = useGT();
  const documents = [
    {
      title: gt({ context: "Duet document" })`Instructions`,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- This is a filename.
      detail: "AGENTS.md",
      focus: "AGENTS.md",
      icon: ScrollTextIcon,
    },
    {
      title: gt({ context: "Duet document" })`Notes`,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- This is a filename.
      detail: "NOTES.md",
      focus: "NOTES.md",
      icon: NotebookPenIcon,
    },
    {
      title: gt({ context: "Duet document" })`Memories`,
      detail: null,
      focus: "memories",
      icon: BrainIcon,
    },
    {
      title: gt({ context: "Duet document" })`Digest`,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- This is a filename.
      detail: "DIGEST.md",
      focus: "DIGEST.md",
      icon: BookOpenTextIcon,
    },
  ] satisfies ReadonlyArray<{
    title: string;
    detail: string | null;
    focus: CaptainProfileFocus;
    icon: typeof BrainIcon;
  }>;
  return (
    <ThreadDetailsSection title={gt({ context: "Duet documents" })`Library`} flat>
      <div className="flex flex-col">
        {documents.map(({ title, detail, focus, icon: Icon }) => (
          <ThreadDetailsControl
            key={focus}
            part="choice"
            disabled={unavailable}
            onClick={() => onOpen(focus)}
          >
            <Icon aria-hidden />
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {detail ? (
              <span className="shrink-0 font-mono text-caption text-muted-foreground">
                {detail}
              </span>
            ) : null}
          </ThreadDetailsControl>
        ))}
      </div>
    </ThreadDetailsSection>
  );
}
