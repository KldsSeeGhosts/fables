/* oxlint-disable t3code/no-dot-separated-text -- The approved Library file subtitle names the file type. */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  BookOpenTextIcon,
  BrainIcon,
  FileTextIcon,
  HistoryIcon,
  ImageIcon,
  NotebookPenIcon,
  ScrollTextIcon,
} from "lucide-react";

import { useThreadChatBridgeStore } from "../../layout/threadSurfaceBridge";
import { useRightPanelStore } from "../../rightPanelStore";
import { useProject, useQuietThreadShell, useTimelineVisibleTurnItems } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { extractDuetDocumentCards } from "../chat/duetStream.logic";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import type { CaptainProfile, CaptainProfileFocus } from "./CaptainBriefPanel";
import { CaptainEarlierConversations } from "./CaptainEarlierConversations";
import {
  DuetProfileCard,
  DuetProfileNote,
  DuetProfileRow,
  DuetProfileSection,
  DuetProfileTile,
} from "./DuetProfileCards";
import { useCaptainEarlierConversations } from "./useCaptainEarlierConversations";

export function DuetLibraryTab({
  profile,
  threadRef,
  unavailable,
}: {
  profile: CaptainProfile;
  threadRef: ScopedThreadRef;
  unavailable: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { current } = profile;
  const continuity = useEnvironmentQuery(
    unavailable
      ? null
      : serverEnvironment.captainContinuityLive({
          environmentId: threadRef.environmentId,
          input: { captainId: current.id },
        }),
    messages,
  );
  const count = continuity.data?.summary?.memoryCount;
  const history = useCaptainEarlierConversations({ threadRef, captain: current });
  const documents = [
    {
      title: gt("Instructions", { $context: "Duet document" }),
      subtitle: gt("How {name} works. Sent with every turn.", { name: current.name }),
      // oxlint-disable-next-line t3code/no-untranslated-copy -- This is a filename.
      detail: "AGENTS.md",
      focus: "AGENTS.md",
      icon: ScrollTextIcon,
    },
    {
      title: gt("Notes", { $context: "Duet document" }),
      subtitle: gt("Open loops {name} carries between conversations.", { name: current.name }),
      // oxlint-disable-next-line t3code/no-untranslated-copy -- This is a filename.
      detail: "NOTES.md",
      focus: "NOTES.md",
      icon: NotebookPenIcon,
    },
    {
      title: gt("Memories", { $context: "Duet document" }),
      subtitle: gt("Facts {name} recalls when they matter.", { name: current.name }),
      detail:
        count === undefined
          ? undefined
          : gt("{count, plural, one {{count} memory} other {{count} memories}}", { count }),
      focus: "memories",
      icon: BrainIcon,
    },
    {
      title: gt("Digest", { $context: "Duet document" }),
      subtitle: gt("Recaps of finished work."),
      // oxlint-disable-next-line t3code/no-untranslated-copy -- This is a filename.
      detail: "DIGEST.md",
      focus: "DIGEST.md",
      icon: BookOpenTextIcon,
    },
  ] satisfies ReadonlyArray<{
    title: string;
    subtitle: string;
    detail: string | undefined;
    focus: CaptainProfileFocus;
    icon: typeof BrainIcon;
  }>;

  return (
    <>
      <DuetProfileSection title={gt("Documents")}>
        <DuetProfileCard>
          {documents.map(({ title, subtitle, detail, focus, icon: Icon }) => (
            <DuetProfileRow
              key={focus}
              icon={
                <DuetProfileTile>
                  <Icon className="size-4" />
                </DuetProfileTile>
              }
              title={title}
              subtitle={<span className="block truncate">{subtitle}</span>}
              detail={detail}
              disabled={unavailable}
              onClick={() => profile.edit("memory", focus)}
            />
          ))}
        </DuetProfileCard>
      </DuetProfileSection>
      <LibraryFiles profile={profile} threadRef={threadRef} unavailable={unavailable} />
      <DuetProfileSection title={gt("Conversations")}>
        <DuetProfileCard>
          <Popover>
            <PopoverTrigger
              render={
                <DuetProfileRow
                  icon={<HistoryIcon aria-hidden className="size-4" />}
                  title={gt("Earlier conversations")}
                  detail={history.unexpandedCount}
                  disabled={unavailable || history.unexpandedCount === 0}
                  onClick={() => {}}
                />
              }
            />
            <PopoverPopup align="end" side="left" padding="compact">
              <PopoverTitle>{gt("Earlier conversations")}</PopoverTitle>
              <CaptainEarlierConversations
                captain={current}
                environmentId={threadRef.environmentId}
                onOpen={(threadId) =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams({ ...threadRef, threadId }),
                  })
                }
              />
            </PopoverPopup>
          </Popover>
        </DuetProfileCard>
      </DuetProfileSection>
    </>
  );
}

function LibraryFiles({
  profile,
  threadRef,
  unavailable,
}: {
  profile: CaptainProfile;
  threadRef: ScopedThreadRef;
  unavailable: boolean;
}) {
  const gt = useGT();
  const thread = useQuietThreadShell(threadRef);
  const project = useProject(
    thread ? { environmentId: threadRef.environmentId, projectId: thread.projectId } : null,
  );
  const key = scopedThreadKey(threadRef);
  const chatMounted = useThreadChatBridgeStore((state) => state.byThreadKey[key] !== undefined);
  const rows = useTimelineVisibleTurnItems(chatMounted ? threadRef : null);
  // The timeline atom keeps streaming text stable; only finalized rows enter the file list.
  const files = [];
  const seen = new Set<string>();
  for (let index = rows.length - 1; index >= 0 && files.length < 20; index--) {
    const { item } = rows[index]!;
    if (item.type !== "assistant_message" || item.streaming) continue;
    const { documents } = extractDuetDocumentCards(item.text, { includeWorkspaceFiles: true });
    for (const document of documents.toReversed()) {
      const key = document.href ?? document.title;
      if (files.length === 20) break;
      if (seen.has(key)) continue;
      seen.add(key);
      files.push({ ...document, key });
    }
  }

  function openFile(href: string) {
    const path = href.replace(/^file:\/\//, "").replaceAll("\\", "/");
    const root = (thread?.worktreePath ?? project?.workspaceRoot)
      ?.replaceAll("\\", "/")
      .replace(/\/+$/, "");
    useRightPanelStore
      .getState()
      .openFile(
        threadRef,
        root && path.startsWith(`${root}/`)
          ? path.slice(root.length + 1)
          : path.replace(/^\/+/, ""),
      );
  }

  return (
    <DuetProfileSection title={gt("Files")} detail={gt("From this conversation")}>
      <DuetProfileCard>
        {files.length === 0 ? (
          <DuetProfileNote>
            {gt("Files {name} shares appear here.", { name: profile.current.name })}
          </DuetProfileNote>
        ) : (
          files.map((file) => {
            const Icon = /^(avif|gif|jpe?g|png|svg|webp)$/.test(file.extension)
              ? ImageIcon
              : FileTextIcon;
            return (
              <DuetProfileRow
                key={file.key}
                icon={
                  <DuetProfileTile>
                    <Icon className="size-4" />
                  </DuetProfileTile>
                }
                title={file.title}
                subtitle={gt("Document · {extension}", { extension: file.extension.toUpperCase() })}
                ariaLabel={gt("Open {title}", { title: file.title })}
                disabled={unavailable}
                onClick={() => {
                  if (file.captainDocumentName) profile.edit("memory", file.captainDocumentName);
                  else if (file.href !== null) openFile(file.href);
                }}
              />
            );
          })
        )}
      </DuetProfileCard>
    </DuetProfileSection>
  );
}
