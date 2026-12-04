import { useAtomValue } from "@effect/atom-react";
import type {
  CaptainPeerContact,
  CaptainPeerIntent,
  CaptainPeerMessage,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { HandshakeIcon, InboxIcon, NotebookPenIcon, SendIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { randomUUID } from "~/lib/utils";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useLinkedEnvironments } from "~/state/peerLinks";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { useClientSettings } from "~/hooks/useSettings";
import { useQuietThreadProjection } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { captainCommandError } from "./useCaptain";

const EMPTY_MESSAGES: ReadonlyArray<CaptainPeerMessage> = [];
const peerIntentCopy = (intent: CaptainPeerIntent, gt: ReturnType<typeof useGT>) =>
  intent === "handoff" ? gt`Handoff` : gt`Note`;

function statusCopy(status: CaptainPeerMessage["status"], gt: ReturnType<typeof useGT>) {
  switch (status) {
    case "pending_approval":
      return gt`Pending approval`;
    case "sent":
      return gt`Sent`;
    case "delivered":
      return gt`Delivered`;
    case "read":
      return gt`Read`;
    case "failed":
      return gt`Failed`;
    case "dismissed":
      return gt`Dismissed`;
  }
}

function contactKey(environmentId: string, threadId: string) {
  return `${environmentId}:${threadId}`;
}

function useCaptainPeerMailbox(threadRef: ScopedThreadRef | null, enabled: boolean) {
  const mailboxTarget =
    enabled === true && threadRef !== null
      ? serverEnvironment.captainPeerMailbox({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null;
  const mailbox = useEnvironmentQuery(mailboxTarget);
  const refreshMailbox = mailbox.refresh;
  const quietThread = useQuietThreadProjection(enabled ? threadRef : null);
  const environmentId = threadRef?.environmentId ?? null;
  const threadId = threadRef?.threadId ?? null;
  const seenThreadKey = useRef<string | null>(null);

  // Peer mail is staged by the thread's agent run. The thread projection already streams while
  // the composer is open, so reuse its structural updates to catch freshly staged mail quickly.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors newly staged peer mail into the mailbox query when the thread stream reports activity
  useEffect(() => {
    if (!enabled || environmentId === null || threadId === null || quietThread === null) return;
    const key = `${environmentId}:${threadId}`;
    if (seenThreadKey.current !== key) {
      seenThreadKey.current = key;
      return;
    }
    refreshMailbox();
  }, [enabled, environmentId, quietThread, refreshMailbox, threadId]);

  return mailbox;
}

function useCaptainPeerContacts(threadRef: ScopedThreadRef | null, enabled: boolean) {
  const linkedEnvironments = useLinkedEnvironments(
    enabled && threadRef !== null ? threadRef.environmentId : null,
  );
  const contacts = useAtomValue(
    serverEnvironment.captainPeerDirectoryAcross(
      JSON.stringify(
        enabled && threadRef !== null
          ? [threadRef.environmentId, ...linkedEnvironments.keys()]
          : [],
      ),
    ),
  );
  const byThread = new Map<string, CaptainPeerContact>();
  for (const contact of contacts) {
    const key = contactKey(contact.environmentId, contact.threadId);
    if (!byThread.has(key)) byThread.set(key, contact);
  }
  return { contacts, byThread };
}

function PeerMessageBadge({ intent }: { intent: CaptainPeerIntent }) {
  const gt = useGT();
  return (
    <Badge size="sm" variant={intent === "handoff" ? "info" : "secondary"}>
      {intent === "handoff" ? <HandshakeIcon /> : <NotebookPenIcon />}
      {peerIntentCopy(intent, gt)}
    </Badge>
  );
}

function CaptainPeerApprovalActions({
  message,
  threadRef,
}: {
  readonly message: CaptainPeerMessage;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const approve = useAtomCommand(serverEnvironment.captainPeerApprove, { reportFailure: false });
  const dismiss = useAtomCommand(serverEnvironment.captainPeerDismiss, { reportFailure: false });
  const approveAllowed = useAtomValue(
    serverEnvironment.captainPeerApprove.permissionAtom(threadRef.environmentId),
  );
  const dismissAllowed = useAtomValue(
    serverEnvironment.captainPeerDismiss.permissionAtom(threadRef.environmentId),
  );
  const [busyAction, setBusyAction] = useState<"approve" | "dismiss" | null>(null);

  const run = useStableCallback(async (action: "approve" | "dismiss") => {
    const command = action === "approve" ? approve : dismiss;
    const allowed = action === "approve" ? approveAllowed : dismissAllowed;
    if (!allowed || busyAction !== null) return;
    setBusyAction(action);
    const result = await command({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, id: message.id },
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: captainCommandError(
          result,
          action === "approve"
            ? gt`Could not send the message.`
            : gt`Could not dismiss the message.`,
        ),
      });
    }
  });

  return (
    <>
      <Button
        size="xs"
        variant="ghost"
        disabled={!dismissAllowed || busyAction !== null}
        onClick={() => void run("dismiss")}
      >
        <T>Dismiss</T>
      </Button>
      <Button
        size="xs"
        variant="secondary"
        disabled={!approveAllowed || busyAction !== null}
        onClick={() => void run("approve")}
      >
        <T>Approve & Send</T>
      </Button>
    </>
  );
}

/** Pending outgoing peer mail staged by this Duet, presented in the composer banner stack. */
export function useCaptainPeerApprovalBannerItems({
  threadRef,
  enabled,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly enabled: boolean;
}): ReadonlyArray<ComposerBannerStackItem> {
  const mailbox = useCaptainPeerMailbox(threadRef, enabled);
  const { byThread } = useCaptainPeerContacts(threadRef, enabled);
  if (threadRef === null || !enabled) return [];
  return (mailbox.data?.messages ?? EMPTY_MESSAGES)
    .filter(
      (message) =>
        message.status === "pending_approval" &&
        message.sourceEnvironmentId === threadRef.environmentId &&
        message.sourceThreadId === threadRef.threadId,
    )
    .map((message) => {
      const contact = byThread.get(
        contactKey(message.recipientEnvironmentId, message.recipientThreadId),
      );
      return {
        id: `captain-peer-approval:${message.id}`,
        variant: "warning" as const,
        icon: message.intent === "handoff" ? <HandshakeIcon /> : <NotebookPenIcon />,
        title: (
          <span className="flex min-w-0 items-center gap-2">
            <PeerMessageBadge intent={message.intent} />
            <span className="truncate">
              <T>Send to</T> {message.recipientName}
            </span>
            {contact ? (
              <span className="truncate text-muted-foreground">{contact.environmentLabel}</span>
            ) : null}
          </span>
        ),
        description: message.text,
        actions: <CaptainPeerApprovalActions message={message} threadRef={threadRef} />,
      };
    });
}

function CaptainPeerMessageRow({
  message,
  threadRef,
  contact,
}: {
  readonly message: CaptainPeerMessage;
  readonly threadRef: ScopedThreadRef;
  readonly contact: CaptainPeerContact | undefined;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const markRead = useAtomCommand(serverEnvironment.captainPeerRead, { reportFailure: false });
  const refreshStatus = useAtomCommand(serverEnvironment.captainPeerRefresh, {
    reportFailure: false,
  });
  const readAllowed = useAtomValue(
    serverEnvironment.captainPeerRead.permissionAtom(threadRef.environmentId),
  );
  const refreshAllowed = useAtomValue(
    serverEnvironment.captainPeerRefresh.permissionAtom(threadRef.environmentId),
  );
  const [busy, setBusy] = useState(false);
  const incoming =
    message.recipientEnvironmentId === threadRef.environmentId &&
    message.recipientThreadId === threadRef.threadId;
  const remoteOutgoing = !incoming && message.recipientEnvironmentId !== threadRef.environmentId;

  const run = useStableCallback(async (action: "read" | "refresh") => {
    const command = action === "read" ? markRead : refreshStatus;
    const allowed = action === "read" ? readAllowed : refreshAllowed;
    if (!allowed || busy) return;
    setBusy(true);
    const result = await command({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, id: message.id },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: captainCommandError(
          result,
          action === "read"
            ? gt`Could not mark the message read.`
            : gt`Could not refresh delivery.`,
        ),
      });
    }
  });

  return (
    <article className="rounded-item surface-well p-3">
      <div className="flex flex-wrap items-center gap-2">
        <PeerMessageBadge intent={message.intent} />
        <Badge size="sm" variant="outline">
          {statusCopy(message.status, gt)}
        </Badge>
        <span className="text-micro text-muted-foreground">
          {formatDayAwareTimestamp(message.createdAt, timestampFormat, undefined, undefined)}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-2 gap-y-1 text-meta text-muted-foreground">
        {incoming ? (
          <>
            <span>
              <T>From</T> {message.sourceTitle}
            </span>
            {message.sourceEnvironmentLabel ? <span>{message.sourceEnvironmentLabel}</span> : null}
          </>
        ) : (
          <>
            <span>
              <T>To</T> {message.recipientName}
            </span>
            {contact ? <span>{contact.environmentLabel}</span> : null}
          </>
        )}
      </div>
      <p className="mt-2 whitespace-pre-wrap text-prompt text-foreground">{message.text}</p>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {incoming && message.status === "delivered" ? (
          <Button
            size="xs"
            variant="secondary"
            disabled={!readAllowed || busy}
            onClick={() => void run("read")}
          >
            <T>Mark read</T>
          </Button>
        ) : null}
        {!incoming && message.status === "pending_approval" ? (
          <CaptainPeerApprovalActions message={message} threadRef={threadRef} />
        ) : null}
        {!incoming && remoteOutgoing && message.status === "sent" ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={!refreshAllowed || busy}
            onClick={() => void run("refresh")}
          >
            <T>Refresh status</T>
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function CaptainPeerSendForm({
  threadRef,
  contacts,
  onSent,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly contacts: ReadonlyArray<CaptainPeerContact>;
  readonly onSent: () => void;
}) {
  const gt = useGT();
  const send = useAtomCommand(serverEnvironment.captainPeerSend, { reportFailure: false });
  const sendAllowed = useAtomValue(
    serverEnvironment.captainPeerSend.permissionAtom(threadRef.environmentId),
  );
  const candidates = contacts.filter(
    (contact) =>
      contact.environmentId !== threadRef.environmentId || contact.threadId !== threadRef.threadId,
  );
  const [destinationKey, setDestinationKey] = useState<string | null>(null);
  const [intent, setIntent] = useState<CaptainPeerIntent>("handoff");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const selectedKey =
    destinationKey ??
    (candidates[0] ? contactKey(candidates[0].environmentId, candidates[0].threadId) : null);
  const selected = candidates.find(
    (contact) => contactKey(contact.environmentId, contact.threadId) === selectedKey,
  );

  const submit = useStableCallback(async () => {
    if (!selected || !sendAllowed || busy || text.trim().length === 0) return;
    setBusy(true);
    const result = await send({
      environmentId: threadRef.environmentId,
      input: {
        id: randomUUID(),
        sourceThreadId: threadRef.threadId,
        recipientThreadId: selected.threadId,
        captainId: selected.id,
        ...(selected.environmentId === threadRef.environmentId
          ? {}
          : { environmentId: selected.environmentId }),
        intent,
        text: text.trim(),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: captainCommandError(result, gt`Could not send the message.`),
      });
      return;
    }
    setText("");
    toastManager.add({
      type: "success",
      title: intent === "handoff" ? gt`Handoff sent.` : gt`Note sent.`,
    });
    onSent();
  });

  return (
    <section className="border-t border-border/60 pt-3">
      <h3 className="text-label text-foreground">
        <T>Send to Duet</T>
      </h3>
      {candidates.length === 0 ? (
        <p className="mt-2 text-meta text-muted-foreground">
          <T>No other Duets or Choruses are available.</T>
        </p>
      ) : (
        <div className="mt-3 grid gap-2">
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_9rem]">
            <Select value={selectedKey} onValueChange={(value) => setDestinationKey(value)}>
              <SelectTrigger size="sm" aria-label={gt`Duet recipient`}>
                <SelectValue>
                  {selected ? (
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate">{selected.name}</span>
                      <span className="truncate text-muted-foreground">
                        {selected.environmentLabel}
                      </span>
                    </span>
                  ) : (
                    ""
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {candidates.map((contact) => {
                  const key = contactKey(contact.environmentId, contact.threadId);
                  return (
                    <SelectItem key={key} value={key}>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate">{contact.name}</span>
                        <span className="truncate text-muted-foreground">
                          {contact.environmentLabel}
                        </span>
                      </span>
                    </SelectItem>
                  );
                })}
              </SelectPopup>
            </Select>
            <Select value={intent} onValueChange={(value) => setIntent(value as CaptainPeerIntent)}>
              <SelectTrigger size="sm" aria-label={gt`Message intent`}>
                <SelectValue>{peerIntentCopy(intent, gt)}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="handoff">
                  <T>Handoff</T>
                </SelectItem>
                <SelectItem value="note">
                  <T>Note</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          </div>
          <Textarea
            aria-label={gt`Peer message`}
            maxLength={2000}
            onChange={(event) => setText(event.target.value)}
            placeholder={gt`Write the handoff or note…`}
            rows={3}
            value={text}
          />
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="secondary"
              disabled={!sendAllowed || busy || selected === undefined || text.trim().length === 0}
              onClick={() => void submit()}
            >
              <SendIcon />
              <T>Send</T>
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Inbox trigger and panel for a Duet's incoming and outgoing peer mail. */
export function CaptainPeerInbox({
  threadRef,
  enabled,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly enabled: boolean;
}) {
  const gt = useGT();
  const mailbox = useCaptainPeerMailbox(threadRef, enabled);
  const { contacts, byThread } = useCaptainPeerContacts(threadRef, enabled);
  const messages = mailbox.data?.messages ?? EMPTY_MESSAGES;
  const unreadCount = messages.filter(
    (message) =>
      message.status === "delivered" &&
      message.recipientEnvironmentId === threadRef.environmentId &&
      message.recipientThreadId === threadRef.threadId,
  ).length;
  const peerMessagingEnabled =
    useEnvironment(threadRef.environmentId)?.serverConfig?.environment.capabilities
      .captainPeerMessaging === true;
  const [open, setOpen] = useState(false);
  const close = useStableCallback(() => setOpen(false));
  if (!enabled || !peerMessagingEnabled) return null;

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger render={<Button size="icon-sm" variant="ghost" />} aria-label={gt`Inbox`}>
        <InboxIcon />
        {unreadCount > 0 ? (
          <Badge className="absolute -end-1 -top-1" size="sm" variant="info">
            {unreadCount}
          </Badge>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-[min(32rem,calc(100vw-2rem))]" width="auto">
        <div className="flex items-center justify-between gap-3">
          <PopoverTitle>
            <T>Duet inbox</T>
          </PopoverTitle>
          {unreadCount > 0 ? (
            <Badge size="sm" variant="info">
              {unreadCount} <T>unread</T>
            </Badge>
          ) : null}
        </div>
        <div className="mt-3 grid max-h-[24rem] gap-2 overflow-y-auto pr-1">
          {messages.length === 0 ? (
            <p className="text-meta text-muted-foreground">
              <T>No Duet messages yet.</T>
            </p>
          ) : (
            messages.map((message) => (
              <CaptainPeerMessageRow
                contact={byThread.get(
                  contactKey(message.recipientEnvironmentId, message.recipientThreadId),
                )}
                key={message.id}
                message={message}
                threadRef={threadRef}
              />
            ))
          )}
        </div>
        <div className="mt-3">
          <CaptainPeerSendForm contacts={contacts} onSent={close} threadRef={threadRef} />
        </div>
      </PopoverPopup>
    </Popover>
  );
}
