import { useAtomValue } from "@effect/atom-react";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import type {
  CaptainPeerContact,
  CaptainPeerIntent,
  CaptainPeerMessage,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import { HandshakeIcon, NotebookPenIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useLayoutPane } from "~/layout/layoutPaneContext";
import { useLinkedEnvironments } from "~/state/peerLinks";
import { useEnvironmentQueryRefresh, useEnvironmentQuerySelector } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { captainCommandError } from "./useCaptain";

const EMPTY_MESSAGES: ReadonlyArray<CaptainPeerMessage> = [];
const MAILBOX_REFRESH_INTERVAL_MS = 5_000;
const peerIntentCopy = (intent: CaptainPeerIntent, gt: ReturnType<typeof useGT>) =>
  intent === "handoff" ? gt`Handoff` : gt`Note`;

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
