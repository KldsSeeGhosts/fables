import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import type {
  CaptainId,
  CaptainPeerContact,
  CaptainPeerIntent,
  CaptainPeerMessage,
  ScopedThreadRef,
} from "@t3tools/contracts";
import type { useGT } from "gt-react-native";
import { use, useEffect, useEffectEvent } from "react";

import { useAppActive } from "../../lib/appState";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

export const EMPTY_CAPTAIN_PEER_MESSAGES: ReadonlyArray<CaptainPeerMessage> = [];

export function captainPeerContactKey(environmentId: string, threadId: string) {
  return `${environmentId}:${threadId}`;
}

export function useCaptainPeerMailbox(
  threadRef: ScopedThreadRef | null,
  enabled: boolean,
  options?: { readonly poll: boolean },
) {
  const focused = useIsFocused();
  const appActive = useAppActive();
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const atom =
    enabled && focused && appActive && tabActive && threadRef !== null
      ? serverEnvironment.captainPeerMailbox({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null;
  const mailbox = useEnvironmentQuery(atom);
  const poll = options?.poll === true;
  const refresh = useEffectEvent(() => {
    if (poll && atom !== null && !mailbox.isPending) mailbox.refresh();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the server only while the mailbox's route is visible
  useEffect(() => {
    if (!poll || atom === null) return;
    const timer = setInterval(() => refresh(), 5_000);
    return () => clearInterval(timer);
  }, [poll, atom]);
  return mailbox;
}

export function useCaptainPeerContacts(threadRef: ScopedThreadRef | null, enabled: boolean) {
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
    const key = captainPeerContactKey(contact.environmentId, contact.threadId);
    if (!byThread.has(key)) byThread.set(key, contact);
  }
  return { contacts: [...byThread.values()], byThread };
}

export function captainPeerMessages(
  data: { readonly messages: ReadonlyArray<CaptainPeerMessage> } | null,
) {
  return data?.messages ?? EMPTY_CAPTAIN_PEER_MESSAGES;
}

export function isIncomingCaptainPeerMessage(
  message: CaptainPeerMessage,
  environmentId: ScopedThreadRef["environmentId"],
  captainId: CaptainId,
) {
  return (
    message.recipientEnvironmentId === environmentId && message.recipientCaptainId === captainId
  );
}

export function isOutgoingCaptainPeerMessage(
  message: CaptainPeerMessage,
  threadRef: ScopedThreadRef,
) {
  return (
    message.sourceEnvironmentId === threadRef.environmentId &&
    message.sourceThreadId === threadRef.threadId
  );
}

export function unreadCaptainPeerCount(
  messages: ReadonlyArray<CaptainPeerMessage>,
  environmentId: ScopedThreadRef["environmentId"],
  captainId: CaptainId,
) {
  return messages.filter(
    (message) =>
      message.status === "delivered" &&
      isIncomingCaptainPeerMessage(message, environmentId, captainId),
  ).length;
}

export function captainPeerIntentLabel(intent: CaptainPeerIntent, gt: ReturnType<typeof useGT>) {
  return intent === "handoff" ? gt`Handoff` : gt`Note`;
}

export function captainPeerStatusLabel(
  status: CaptainPeerMessage["status"],
  gt: ReturnType<typeof useGT>,
) {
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
