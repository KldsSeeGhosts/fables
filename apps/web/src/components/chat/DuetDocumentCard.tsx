/* oxlint-disable shadcn/no-arbitrary-values, t3code/no-styled-raw-controls, t3code/no-outset-state-indicators, t3code/no-dot-separated-text -- the document card is a semantic row and names the source and file type. */
import type { Captain, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { DownloadIcon, ExternalLinkIcon, FileTextIcon, ImageIcon } from "lucide-react";
import { use } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { CaptainProfileDialogs, useCaptainProfile } from "../captains/CaptainBriefPanel";
import { useCaptain } from "../captains/useCaptain";
import { Button } from "../ui/button";
import { DuetStreamContext } from "./DuetTaskContextHeader";
import type { DuetDocumentReference } from "./duetStream.logic";

function filePanelPath(href: string, workspaceRoot: string | undefined): string {
  const withoutProtocol = href.replace(/^file:\/\//, "");
  const path = withoutProtocol.replaceAll("\\", "/");
  const root = workspaceRoot?.replaceAll("\\", "/").replace(/\/+$/, "");
  if (root && path.startsWith(`${root}/`)) return path.slice(root.length + 1);
  return path.replace(/^\/+/, "");
}

interface DocumentProps {
  readonly document: DuetDocumentReference;
  readonly soloTitle?: string | undefined;
}

function DocumentAction({
  document,
  captainName,
  soloTitle,
  onOpen,
}: DocumentProps & {
  readonly captainName?: string;
  readonly onOpen: (() => void) | null;
}) {
  const gt = useGT();
  const desktop = use(DuetStreamContext).desktopConversation;
  const download = document.action === "download";
  const label = download ? gt("Download") : gt("Open");
  const actionLabel = download
    ? gt("Download {title}", { title: document.title })
    : gt("Open {title}", { title: document.title });
  const extension = document.extension.toUpperCase();
  if (!desktop) {
    return (
      <div className="flex w-[366px] max-w-full items-center gap-3 rounded-xl border border-(--duet-hairline) bg-background p-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-[#f5f5f5] text-muted-foreground dark:bg-[#2a2a2a]">
          <FileTextIcon aria-hidden className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body text-foreground">{document.title}</span>
          <span className="block text-meta text-muted-foreground">
            {gt("Document · {extension}", { extension })}
          </span>
        </span>
        <Button
          variant="secondary"
          size="xs"
          aria-label={actionLabel}
          disabled={!onOpen}
          onClick={onOpen ?? undefined}
        >
          {label}
        </Button>
      </div>
    );
  }

  const detail = captainName
    ? gt("{name}'s library · Markdown", { name: captainName })
    : soloTitle
      ? gt("From {title} · {extension}", { title: soloTitle, extension })
      : gt("Document · {extension}", { extension });
  const FileIcon = /^(?:png|jpe?g|gif|webp|avif|svg)$/i.test(document.extension)
    ? ImageIcon
    : FileTextIcon;
  const ActionIcon = download ? DownloadIcon : ExternalLinkIcon;
  return (
    <button
      type="button"
      data-duet-file-card
      aria-label={actionLabel}
      disabled={!onOpen}
      onClick={onOpen ?? undefined}
      className="group/duet-file flex h-16 w-full max-w-[22rem] items-center gap-3 rounded-2xl bg-(--duet-card) ps-3 pe-3.5 text-start [--muted-foreground:var(--duet-details-popover-muted,var(--duet-conversation-muted))] enabled:cursor-pointer enabled:hover:bg-(--duet-card-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-background text-muted-foreground inset-ring inset-ring-foreground/6">
        <FileIcon aria-hidden className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-label text-foreground">{document.title}</span>
        <span className="block truncate text-meta text-muted-foreground">{detail}</span>
      </span>
      <span
        aria-hidden
        className="grid size-7 shrink-0 place-items-center text-dim-foreground opacity-0 group-focus-visible/duet-file:opacity-100 group-enabled/duet-file:group-hover/duet-file:opacity-100"
      >
        <ActionIcon className="size-4" />
      </span>
    </button>
  );
}

function CaptainMemoryButton({
  captain,
  captainRef,
  ...props
}: DocumentProps & { readonly captain: Captain; readonly captainRef: ScopedThreadRef }) {
  const profile = useCaptainProfile({
    captain,
    environmentId: captainRef.environmentId,
    onDelete: () => {},
  });
  return (
    <>
      <DocumentAction {...props} captainName={captain.name} onOpen={() => profile.edit("memory")} />
      <CaptainProfileDialogs profile={profile} />
    </>
  );
}

export function DuetDocumentCard({
  captainRef,
  threadRef,
  workspaceRoot,
  ...props
}: DocumentProps & {
  readonly captainRef: ScopedThreadRef | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly workspaceRoot: string | undefined;
}) {
  const captain = useCaptain(props.document.captainDocumentName === null ? null : captainRef);
  if (captain && captainRef) {
    return <CaptainMemoryButton {...props} captain={captain} captainRef={captainRef} />;
  }
  const { href } = props.document;
  return (
    <DocumentAction
      {...props}
      onOpen={
        href === null || threadRef === null
          ? null
          : () => {
              useRightPanelStore.getState().openFile(threadRef, filePanelPath(href, workspaceRoot));
            }
      }
    />
  );
}
