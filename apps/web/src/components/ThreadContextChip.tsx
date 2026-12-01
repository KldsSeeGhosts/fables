import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadContextRecord, ProjectId } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";
import type { MouseEventHandler } from "react";
import { useGT } from "gt-react";

import { openLinkedThreadRead, resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { useLinkedEnvironments } from "~/state/peerLinks";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useProject, useThreadShell } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { beginLayoutContentDrag } from "~/layout/layoutDrag";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ProjectFavicon } from "./ProjectFavicon";
import { ThreadChipHoverCard } from "./ThreadChipHoverCard";
import { ThreadHoverCardPopup } from "./ThreadHoverCard";
import { Tooltip, TooltipTrigger } from "./ui/tooltip";
import { CaptainAvatar } from "./captains/CaptainAvatar";

export function ThreadContextChip(props: {
  record: Pick<ThreadContextRecord, "environmentId" | "threadId" | "title" | "captain">;
  fromEnvironmentId?: EnvironmentId | null;
  projectId?: ProjectId | null;
  copyMarkdown?: string;
  unreadable?: boolean;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  inPromptEditor?: boolean;
}) {
  const gt = useGT();
  const { environmentId, threadId } = props.record;
  const { captain } = props.record;
  const from = props.fromEnvironmentId ?? null;
  const connected = useConnectedEnvironmentIds().includes(environmentId);
  const linkedLabel = useLinkedEnvironments(
    captain && !connected && from !== environmentId ? from : null,
    environmentId,
  ).get(environmentId);
  const shell = useThreadShell({ environmentId, threadId });
  const lookup = useEnvironmentQuery(
    shell === null && captain === undefined && props.projectId === undefined
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId,
          input: { threadIds: [threadId] },
        })
      : null,
  );
  const metadata = lookup.data?.[threadId];
  const projectId = shell?.projectId ?? props.projectId ?? metadata?.projectId;
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);
  const title = captain
    ? props.record.title
    : shell?.title?.trim() || metadata?.title.trim() || props.record.title;
  const icon = captain ? (
    <CaptainAvatar avatar={captain.avatar} kind={captain.kind} />
  ) : project ? (
    <ProjectFavicon project={project} className="size-[1em] self-center" />
  ) : (
    <MessagesSquareIcon />
  );
  const navigate = useNavigate();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="thread"
            {...(props.unreadable ? { state: "invalid" as const } : {})}
            render={
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId }}
                onClick={(event) => {
                  props.onClick?.(event);
                  if (event.defaultPrevented) return;
                  if (event.button !== 0) return;
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  if (from !== null && linkedLabel !== undefined) {
                    event.preventDefault();
                    openLinkedThreadRead({
                      panelRef: null,
                      target: {
                        viaEnvironmentId: from,
                        environmentId,
                        threadId,
                        label: linkedLabel,
                        title,
                      },
                      intent: "main",
                      navigate,
                    });
                    return;
                  }
                  if (shell?.lineage.sideChat !== true) return;
                  // A side chat opens as a tab beside its parent, not as its own page.
                  event.preventDefault();
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(
                      resolveThreadOpenRoute({ environmentId, threadId }, shell),
                    ),
                  });
                }}
                draggable={false}
              />
            }
            aria-label={captain ? title : gt("Thread, {title}", { title })}
            onPointerDown={(event) => {
              if (props.inPromptEditor) return;
              beginLayoutContentDrag(event, {
                kind: "thread",
                threadRef: scopeThreadRef(environmentId, threadId),
              });
            }}
            data-markdown-copy={props.copyMarkdown}
            className="no-underline"
          >
            {icon}
            <ContextChipLabel>{title}</ContextChipLabel>
          </ContextChip>
        }
      />
      <ThreadHoverCardPopup side="top">
        <ThreadChipHoverCard
          title={title}
          project={project}
          shell={shell}
          unreadable={props.unreadable === true}
        />
      </ThreadHoverCardPopup>
    </Tooltip>
  );
}
