import {
  MESSAGE_HEADING_LEVEL,
  MessageAuthorHeading,
  useCarriedTextFade,
} from "./TimelineRowParts";
import { type TimelineRow, TimelineRowActivityCtx, TimelineRowCtx } from "./timelineRowContext";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { MessageId, type TurnItemId } from "@t3tools/contracts";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import { agentWorkingDirectories } from "@t3tools/client-runtime/workspace-basename-lookup";
import { T, useGT, useMessages } from "gt-react";
import { use, useState } from "react";
import { type ChatMessage } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { GitForkIcon, ReplyIcon } from "lucide-react";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { Button } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { readResponseSubagents, useAssistantMessageText } from "../../state/entities";
import { MessageCopyButton } from "./MessageCopyButton";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readThreadTurnItems } from "../../state/entities";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import {
  extractDuetDocumentCards,
  inlineDuetThreadLinks,
  parseDuetInlineThreadHref,
} from "./duetStream.logic";
import { DuetStreamContext, DuetTaskContextHeader } from "./DuetTaskContextHeader";
import { DuetDocumentCard } from "./DuetDocumentCard";
import { useRightPanelStore } from "../../rightPanelStore";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const DUET_ASSISTANT_BUBBLE =
  "duet-assistant-bubble in-data-duet-conversation:w-fit in-data-duet-conversation:max-w-full in-data-duet-conversation:rounded-3xl in-data-duet-conversation:rounded-es-lg in-data-duet-conversation:bg-(--duet-assistant-bubble,var(--muted)) in-data-duet-conversation:px-3.75 in-data-duet-conversation:py-2.5";

export function AssistantTimelineRow({
  row,
  joinsPrevious,
}: {
  row: Extract<TimelineRow, { kind: "message" }>;
  joinsPrevious: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const resolve = useMessages();
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const duetStream = use(DuetStreamContext);
  const duetChannel = duetStream.enabled && duetStream.kind === "channel";
  const linkedText = duetChannel
    ? inlineDuetThreadLinks(text, ctx.activeThreadEnvironmentId, duetStream.threadTitles, resolve)
    : text;
  const extracted = duetChannel
    ? extractDuetDocumentCards(linkedText, { includeMedia: duetStream.desktopConversation })
    : { text: linkedText, documents: [] };
  const messageText =
    !row.message.streaming &&
    !row.suppressEmptyResponse &&
    extracted.documents.length === 0 &&
    extracted.text.trim().length === 0
      ? gt`(empty response)`
      : extracted.text;
  const textRef = useCarriedTextFade(row.message.id, Boolean(row.message.streaming));
  const taskHeaderId = duetChannel ? duetStream.taskHeaders.get(row.id) : undefined;
  const openInlineThread = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!duetChannel) return;
    const target = event.target instanceof Element ? event.target.closest("a") : null;
    const href = target?.getAttribute("href");
    if (!href) return;
    const ref = parseDuetInlineThreadHref(href);
    if (ref === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (
      duetStream.captainRef !== null &&
      ref.environmentId === duetStream.captainRef.environmentId &&
      duetStream.childThreads.has(ref.threadId)
    ) {
      useRightPanelStore.getState().openThread(duetStream.captainRef, ref.threadId);
    } else {
      ctx.onOpenThread(ref.threadId, ref.environmentId, "primary");
    }
  };

  return (
    <>
      {taskHeaderId !== undefined && duetStream.captainRef !== null ? (
        <DuetTaskContextHeader captainRef={duetStream.captainRef} childThreadId={taskHeaderId} />
      ) : null}
      <div
        className="relative min-w-0 px-1 py-0.5 in-data-duet-conversation:p-0"
        onClickCapture={openInlineThread}
      >
        <MessageAuthorHeading>Fables</MessageAuthorHeading>
        <div
          ref={textRef}
          data-thread-find-text="true"
          className={
            messageText
              ? cn(
                  DUET_ASSISTANT_BUBBLE,
                  joinsPrevious && "in-data-duet-conversation:rounded-ss-lg",
                )
              : undefined
          }
        >
          <AssistantCitationSource
            messageId={row.message.id}
            {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
            itemKey={row.id}
            request={ctx.citationRequest}
            listRef={ctx.listRef}
          >
            <ChatMarkdown
              text={messageText}
              renderInsights
              previewMarkdownFences
              cwd={ctx.markdownCwd}
              agentDirectories={() =>
                ctx.threadRef && row.projectedItem
                  ? agentWorkingDirectories(readThreadTurnItems(ctx.threadRef), row.projectedItem)
                  : []
              }
              threadRef={ctx.threadRef ?? undefined}
              isStreaming={Boolean(row.message.streaming)}
              streamingId={row.message.id}
              lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
              skills={ctx.skills}
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
              onUseArtifactTemplate={ctx.onUseArtifactTemplate}
              onRunShellCommand={ctx.onRunShellCommand}
              onImageExpand={ctx.onImageExpand}
            />
          </AssistantCitationSource>
        </div>
        {extracted.documents.length > 0 ? (
          <div
            className="mt-2 flex flex-col gap-2 in-data-duet-conversation:mt-1 in-data-duet-conversation:gap-1"
            data-thread-find-ignore
          >
            {extracted.documents.map((document) => (
              <DuetDocumentCard
                key={document.key}
                document={document}
                captainRef={duetStream.captainRef}
                threadRef={ctx.threadRef}
                workspaceRoot={ctx.workspaceRoot}
                soloTitle={
                  taskHeaderId === undefined
                    ? undefined
                    : duetStream.childThreads.get(taskHeaderId)?.title
                }
              />
            ))}
          </div>
        ) : null}
        {!row.showAssistantMeta && row.projectedItem?.item.status === "interrupted" ? (
          <div className="mt-1.5 flex">
            <AssistantStatusBadge status="interrupted" />
          </div>
        ) : null}
        {row.showAssistantMeta ? (
          <AssistantMessageMeta
            className="mt-1.5 in-data-duet-conversation:mt-0.5 in-data-duet-conversation:min-h-5"
            projectedItem={row.projectedItem}
            message={row.message}
            showCopyButton={row.showAssistantCopyButton}
            copyStreaming={row.assistantCopyStreaming}
          />
        ) : null}
      </div>
    </>
  );
}

/** Text an agent sent with `send_to_user`, shown as its own words. */
export function SentMessageTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "sent-message" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <MessageAuthorHeading>Fables</MessageAuthorHeading>
      {/* Sent messages have no message id; citations name their turn item instead. */}
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        itemKey={row.id}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
      >
        <ChatMarkdown
          text={row.text}
          previewMarkdownFences
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
          skills={ctx.skills}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onRunShellCommand={ctx.onRunShellCommand}
          onImageExpand={ctx.onImageExpand}
        />
      </AssistantCitationSource>
    </div>
  );
}

function AssistantForkButton({
  projectedItem,
}: {
  readonly projectedItem: NonNullable<Extract<TimelineRow, { kind: "message" }>["projectedItem"]>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const support = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const canFork = canForkProjectedAssistantItem({
    projectedItem,
    capabilities: support.providerSession?.capabilities,
  });

  const onForkFromRun = ctx.onForkFromRun;
  if (!canFork || onForkFromRun === undefined || projectedItem.item.runId === null) return null;
  const runId = projectedItem.item.runId;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onForkFromRun({ sourceThreadId: projectedItem.sourceThreadId, runId }).finally(
              () => setBusy(false),
            );
          }}
          aria-label={gt`Fork from this response`}
        />
      }
      label={
        <>
          <T>Fork from this response</T>
        </>
      }
    >
      <GitForkIcon className={cn("size-3", busy && "motion-safe:animate-pulse")} />
    </SharedTooltipTrigger>
  );
}

export function AssistantMetaTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  return (
    <div className="px-1">
      <AssistantMessageMeta
        className="mt-0.5"
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        alwaysVisible
      />
    </div>
  );
}

function AssistantMessageMeta({
  className,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  alwaysVisible?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();

  return (
    <div
      className={cn(
        // A leading icon button pulls out by its padding, so its glyph starts on the text edge.
        "flex items-center gap-2 text-xs tabular-nums transition-opacity duration-200 [&>button:first-child]:-ms-1.5",
        alwaysVisible
          ? "opacity-100"
          : "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100",
        className,
      )}
    >
      {projectedItem && projectedItem.item.status !== "completed" ? (
        <AssistantStatusBadge status={projectedItem.item.status} />
      ) : null}
      <AssistantCopyButton
        message={message}
        showCopyButton={showCopyButton}
        streaming={copyStreaming}
      />
      {projectedItem?.item.type === "assistant_message" ? (
        <AssistantForkButton projectedItem={projectedItem} />
      ) : null}
      {!message.streaming && projectedItem ? (
        <AssistantReplyButton message={message} itemId={projectedItem.sourceItemId} />
      ) : null}
      {!message.streaming && (
        <SharedTooltipTrigger
          render={<p className="font-medium text-xs text-(--chat-muted-foreground) tabular-nums" />}
          label={formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, m)}
        >
          {formatDayAwareTimestamp(message.updatedAt, ctx.timestampFormat, undefined, undefined, m)}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}

function AssistantReplyButton({ message, itemId }: { message: ChatMessage; itemId: TurnItemId }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { threadRef, onReplyToResponse } = ctx;
  if (!threadRef || !onReplyToResponse || !message.text.trim()) return null;

  const reply = () => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source = [
      ...document.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ].find(
      (element) =>
        element.dataset.assistantCitationSource === message.id &&
        element.dataset.assistantCitationThread === threadRef.threadId &&
        element.dataset.assistantCitationEnvironment === threadRef.environmentId,
    );
    const opening = captureAssistantMessageOpening(source ?? null, message.text);
    if (!opening) return;
    onReplyToResponse(
      responseContextRecord({
        citation: { version: 1, ...threadRef, messageId: message.id, ...opening },
        itemId,
        subagents: readResponseSubagents(threadRef, itemId),
      }),
    );
  };

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={reply}
          aria-label={gt`Reply to this response`}
        />
      }
      label={
        <>
          <T>Reply to this response</T>
        </>
      }
    >
      <ReplyIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

function AssistantStatusBadge({ status }: { status: string }) {
  return (
    <span className="rounded-badge border border-transparent bg-badge-neutral px-1.5 py-0.5 font-mono text-micro text-muted-foreground">
      {status}
    </span>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return <MessageCopyButton text={assistantCopyState.text ?? ""} variant="ghost" />;
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
        citationSource={{
          messageId: MessageId.make(row.id),
          ...(ctx.threadRef ? { threadRef: ctx.threadRef } : {}),
          itemKey: row.id,
          request: ctx.citationRequest,
          listRef: ctx.listRef,
        }}
      />
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { onAppFullscreenChange, renderHtmlRender } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);

  return (
    <div className="html-preview-lane min-w-0 rounded-xl border border-transparent px-1 duet:border-(--duet-hairline)">
      {renderHtmlRender ? (
        <CustomHtmlRenderRow row={row} render={renderHtmlRender} />
      ) : (
        <HtmlRenderFrame
          key={row.htmlRender.attachmentId}
          environmentId={ctx.activeThreadEnvironmentId}
          htmlRender={row.htmlRender}
          threadRef={ctx.threadRef ?? undefined}
          onFullscreenChange={onFullscreenChange}
        />
      )}
    </div>
  );
}

function CustomHtmlRenderRow({
  row,
  render,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
  render: NonNullable<import("./timelineRowContext").TimelineRowSharedState["renderHtmlRender"]>;
}) {
  return render(row);
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0 px-1">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}
