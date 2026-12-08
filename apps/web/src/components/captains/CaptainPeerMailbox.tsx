import { useAtomValue } from "@effect/atom-react";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import type {
  CaptainPeerContact,
  CaptainPeerIntent,
  CaptainPeerMessage,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import { ChevronLeftIcon, HandshakeIcon, NotebookPenIcon, SendIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore, useRef } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { isElectron } from "../../env";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useLayoutPane } from "~/layout/layoutPaneContext";
import { useLinkedEnvironments } from "~/state/peerLinks";
import { useQuietThreadShell } from "~/state/entities";
import {
  useEnvironmentQuery,
  useEnvironmentQueryData,
  useEnvironmentQueryRefresh,
  useEnvironmentQuerySelector,
} from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { useClientSettings } from "~/hooks/useSettings";
import { useEnvironment } from "~/state/environments";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { captainCommandError, useCaptain } from "./useCaptain";

const EMPTY_MESSAGES: ReadonlyArray<CaptainPeerMessage> = [];
const MAILBOX_REFRESH_INTERVAL_MS = 5_000;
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

const documentIsVisible = () => document.visibilityState === "visible";
const neverVisible = () => false;
const subscribeToVisibility = (onChange: () => void) => {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
};
const skipVisibilitySubscription = () => () => {};

function useVisibleCaptainPeerMailbox(threadRef: ScopedThreadRef | null, enabled: boolean) {
  const { visible: paneVisible } = useLayoutPane();
  const active = enabled && paneVisible && threadRef !== null;
  const visible = useSyncExternalStore(
    active ? subscribeToVisibility : skipVisibilitySubscription,
    active ? documentIsVisible : neverVisible,
    neverVisible,
  );
  return visible && threadRef !== null
    ? serverEnvironment.captainPeerMailbox({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId },
      })
    : null;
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
    if (result._tag === "Failure" || result.value.status === "failed") {
      const fallback =
        action === "approve" ? gt`Could not send the message.` : gt`Could not dismiss the message.`;
      toastManager.add({
        type: "error",
        title: result._tag === "Failure" ? captainCommandError(result, fallback) : fallback,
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
  const mailboxAtom = useVisibleCaptainPeerMailbox(threadRef, enabled);
  const mailbox = useEnvironmentQuerySelector(mailboxAtom, selectEnvironmentQueryData);
  const pending = (mailbox?.messages ?? EMPTY_MESSAGES).filter(
    (message) => message.status === "pending_approval",
  );
  const { byThread } = useCaptainPeerContacts(threadRef, pending.length > 0);
  if (threadRef === null || !enabled) return [];
  return pending.map((message) => {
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
            <T>
              Send to <Var>{message.recipientName}</Var>
            </T>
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
  incoming,
  message,
  threadRef,
  contact,
}: {
  readonly message: CaptainPeerMessage;
  readonly threadRef: ScopedThreadRef;
  readonly contact: CaptainPeerContact | undefined;
  readonly incoming: boolean;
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
  const canRefresh =
    !incoming &&
    (message.status === "sent" ||
      (message.recipientEnvironmentId !== threadRef.environmentId &&
        message.status === "delivered"));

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
              <T>
                From <Var>{message.sourceTitle}</Var>
              </T>
            </span>
            {message.sourceEnvironmentLabel ? <span>{message.sourceEnvironmentLabel}</span> : null}
          </>
        ) : (
          <>
            <span>
              <T>
                To <Var>{message.recipientName}</Var>
              </T>
            </span>
            {contact ? <span>{contact.environmentLabel}</span> : null}
          </>
        )}
      </div>
      <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-prompt text-foreground">
        {message.text}
      </p>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2 empty:hidden">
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
        {canRefresh ? (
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
}: {
  readonly threadRef: ScopedThreadRef;
  readonly contacts: ReadonlyArray<CaptainPeerContact>;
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
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const lastAttempt = useRef<{ readonly key: string; readonly id: string } | null>(null);
  const selectedKey =
    destinationKey ??
    (candidates[0] ? contactKey(candidates[0].environmentId, candidates[0].threadId) : null);
  const selected = candidates.find(
    (contact) => contactKey(contact.environmentId, contact.threadId) === selectedKey,
  );

  const submit = useStableCallback(async () => {
    const body = text.trim();
    if (!selected || !sendAllowed || busy || body.length === 0) return;
    // A response lost after delivery can be retried with the same message ID.
    const key = JSON.stringify([selectedKey, selected.id, body]);
    const id = lastAttempt.current?.key === key ? lastAttempt.current.id : randomUUID();
    lastAttempt.current = { key, id };
    setBusy(true);
    const result = await send({
      environmentId: threadRef.environmentId,
      input: {
        id,
        sourceThreadId: threadRef.threadId,
        recipientThreadId: selected.threadId,
        captainId: selected.id,
        ...(selected.environmentId === threadRef.environmentId
          ? {}
          : { environmentId: selected.environmentId }),
        intent: "handoff",
        text: body,
      },
    });
    setBusy(false);
    if (result._tag === "Success") lastAttempt.current = null;
    if (result._tag === "Failure" || result.value.status === "failed") {
      const fallback = gt`Could not send the message.`;
      toastManager.add({
        type: "error",
        title: result._tag === "Failure" ? captainCommandError(result, fallback) : fallback,
      });
      return;
    }
    setText("");
    toastManager.add({ type: "success", title: gt`Handoff sent.` });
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
          <Select disabled={busy} value={selectedKey} onValueChange={setDestinationKey}>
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
          <Textarea
            aria-label={gt`Peer message`}
            disabled={busy}
            maxLength={2000}
            onChange={(event) => setText(event.target.value)}
            placeholder={gt`Write a handoff…`}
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
              {gt`Send handoff`}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Peer mail belongs to a Duet's own conversation: an archived Duet, or a thread another machine
 * started, has no mailbox of its own. */
function useDuetHandoffsAvailability(threadRef: ScopedThreadRef | null) {
  const captain = useCaptain(threadRef);
  const shell = useQuietThreadShell(threadRef);
  const capability =
    useEnvironment(threadRef?.environmentId ?? null)?.serverConfig?.environment.capabilities
      .captainPeerMessaging === true;
  const enabled =
    threadRef !== null &&
    captain !== undefined &&
    captain.archivedAt === null &&
    shell?.linkOrigin == null &&
    capability;
  const captainId = enabled && captain !== undefined ? captain.id : null;
  return { enabled, captainId };
}

function useDuetHandoffsState(threadRef: ScopedThreadRef | null) {
  const { enabled, captainId } = useDuetHandoffsAvailability(threadRef);
  const mailboxAtom = useVisibleCaptainPeerMailbox(threadRef, enabled);
  const mailboxData = useEnvironmentQueryData(mailboxAtom);
  const messages = mailboxData?.messages ?? EMPTY_MESSAGES;
  const unreadCount =
    threadRef === null || captainId === null
      ? 0
      : messages.filter(
          (message) =>
            message.status === "delivered" &&
            message.recipientEnvironmentId === threadRef.environmentId &&
            message.recipientCaptainId === captainId,
        ).length;
  return { enabled, captainId, mailboxAtom, messages, unreadCount };
}

const handoffsUnreadLabel = (count: number, gt: ReturnType<typeof useGT>) =>
  gt`Handoffs, ${{ count }} unread`;

/** The unread handoffs and their label, for the Duet profile's Handoffs row. */
export function useDuetHandoffsUnread(threadRef: ScopedThreadRef | null) {
  const gt = useGT();
  const { enabled, unreadCount } = useDuetHandoffsState(threadRef);
  return { enabled, count: unreadCount, label: handoffsUnreadLabel(unreadCount, gt) };
}

/** The Duet sidebar toggle's unread signal. It polls on its own, because the row that shows the
 * count is not mounted while the sidebar is closed. */
export function useDuetHandoffsUnreadSignal(threadRef: ScopedThreadRef | null) {
  const gt = useGT();
  const { enabled, mailboxAtom, unreadCount } = useDuetHandoffsState(threadRef);
  const { refresh, isPending } = useEnvironmentQueryRefresh(mailboxAtom);
  const refreshMailbox = useStableCallback(() => {
    if (mailboxAtom !== null && documentIsVisible() && !isPending()) refresh();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Peer deliveries from another client do not invalidate this query.
  useEffect(() => {
    if (mailboxAtom === null) return;
    refreshMailbox();
    const timer = window.setInterval(refreshMailbox, MAILBOX_REFRESH_INTERVAL_MS);
    window.addEventListener("focus", refreshMailbox);
    document.addEventListener("visibilitychange", refreshMailbox);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshMailbox);
      document.removeEventListener("visibilitychange", refreshMailbox);
    };
  }, [mailboxAtom, refreshMailbox]);
  return { enabled, count: unreadCount, label: handoffsUnreadLabel(unreadCount, gt) };
}

/** A Duet's Handoffs: the peer mail its profile opens, with Handoff as its only send verb. */
export function DuetHandoffsView({
  threadRef,
  onBack,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const { trailingEdge } = useLayoutPane();
  const { enabled, captainId, mailboxAtom } = useDuetHandoffsState(threadRef);
  const mailbox = useEnvironmentQuery(mailboxAtom);
  const { contacts, byThread } = useCaptainPeerContacts(threadRef, enabled);
  const messages = mailbox.data?.messages ?? EMPTY_MESSAGES;
  const isIncoming = (message: CaptainPeerMessage) =>
    captainId !== null &&
    message.recipientEnvironmentId === threadRef.environmentId &&
    message.recipientCaptainId === captainId;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div
        className={cn(
          "flex h-[52px] shrink-0 items-center gap-1 px-2.5",
          isElectron && "drag-region",
          isElectron && trailingEdge && "wco:pe-(--workspace-native-controls-inset)",
        )}
      >
        <Button
          variant="ghost"
          size="icon-xs"
          className="[-webkit-app-region:no-drag]"
          aria-label={gt`Back to profile`}
          onClick={onBack}
        >
          <ChevronLeftIcon />
        </Button>
        <h2 className="min-w-0 truncate text-label text-foreground">{gt`Handoffs`}</h2>
      </div>
      <ScrollArea scrollFade orientation="vertical" className="min-h-0 flex-1">
        <div className="grid gap-2 px-3 pb-3">
          {mailbox.error ? (
            <p role="status" className="text-meta text-error-foreground">
              {mailbox.error}
            </p>
          ) : null}
          {messages.length === 0 && !mailbox.error ? (
            <p className="text-meta text-muted-foreground">
              {mailbox.isPending ? gt`Loading handoffs…` : gt`No handoffs yet.`}
            </p>
          ) : (
            messages.map((message) => (
              <CaptainPeerMessageRow
                contact={byThread.get(
                  contactKey(message.recipientEnvironmentId, message.recipientThreadId),
                )}
                incoming={isIncoming(message)}
                key={message.id}
                message={message}
                threadRef={threadRef}
              />
            ))
          )}
        </div>
      </ScrollArea>
      {enabled ? (
        <div className="shrink-0 px-3 pb-3">
          <CaptainPeerSendForm contacts={contacts} threadRef={threadRef} />
        </div>
      ) : null}
    </div>
  );
}
