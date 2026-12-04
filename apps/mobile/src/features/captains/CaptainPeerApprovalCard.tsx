import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { CaptainPeerMessage, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { useStableCallback } from "../../lib/useStableCallback";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  captainPeerContactKey,
  captainPeerIntentLabel,
  captainPeerMessages,
  isOutgoingCaptainPeerMessage,
  useCaptainPeerContacts,
  useCaptainPeerMailbox,
} from "./captainPeerMailbox";

export function CaptainPeerApprovalActions(props: {
  readonly message: CaptainPeerMessage;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const approve = useAtomCommand(serverEnvironment.captainPeerApprove, { reportFailure: false });
  const dismiss = useAtomCommand(serverEnvironment.captainPeerDismiss, { reportFailure: false });
  const approveAllowed = useAtomValue(
    serverEnvironment.captainPeerApprove.permissionAtom(props.threadRef.environmentId),
  );
  const dismissAllowed = useAtomValue(
    serverEnvironment.captainPeerDismiss.permissionAtom(props.threadRef.environmentId),
  );
  const [busyAction, setBusyAction] = useState<"approve" | "dismiss" | null>(null);
  const inFlight = useRef(false);

  const run = useStableCallback(async (action: "approve" | "dismiss") => {
    const command = action === "approve" ? approve : dismiss;
    const allowed = action === "approve" ? approveAllowed : dismissAllowed;
    if (!allowed || inFlight.current) return;
    inFlight.current = true;
    setBusyAction(action);
    const result = await command({
      environmentId: props.threadRef.environmentId,
      input: { threadId: props.threadRef.threadId, id: props.message.id },
    });
    inFlight.current = false;
    setBusyAction(null);
    if (result._tag === "Failure" || result.value.status === "failed") {
      Dialog.alert(
        action === "approve" ? gt`Could not send the message.` : gt`Could not dismiss the message.`,
        result._tag === "Failure" ? String(squashAtomCommandFailure(result)) : undefined,
      );
    }
  });

  return (
    <>
      <Button
        label={gt`Dismiss`}
        tone="text"
        size="compact"
        disabled={!dismissAllowed || busyAction !== null}
        onPress={() => void run("dismiss")}
      />
      <Button
        label={gt`Approve & Send`}
        tone="secondary"
        size="compact"
        disabled={!approveAllowed || busyAction !== null}
        loading={busyAction === "approve"}
        onPress={() => void run("approve")}
      />
    </>
  );
}

/** Staged outgoing peer mail waiting for the user above a Duet composer. */
export function CaptainPeerApprovalCards(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly enabled: boolean;
}) {
  const gt = useGT();
  const mailbox = useCaptainPeerMailbox(props.threadRef, props.enabled);
  const threadRef = props.threadRef;
  const pending = captainPeerMessages(mailbox.data).filter(
    (message) =>
      threadRef !== null &&
      message.status === "pending_approval" &&
      isOutgoingCaptainPeerMessage(message, threadRef),
  );
  const { byThread } = useCaptainPeerContacts(threadRef, pending.length > 0);
  if (threadRef === null || pending.length === 0) return null;

  return (
    <>
      {pending.map((message) => {
        const contact = byThread.get(
          captainPeerContactKey(message.recipientEnvironmentId, message.recipientThreadId),
        );
        return (
          <View
            key={message.id}
            className="mx-3 mb-2 gap-2 rounded-xl border border-warning-border bg-warning/10 p-3"
          >
            <View className="flex-row gap-2">
              <View className="pt-0.5">
                <SymbolView
                  name={message.intent === "handoff" ? "arrow.uturn.forward" : "doc.text"}
                  size={16}
                  tintColorClassName="accent-warning-foreground"
                />
              </View>
              <View className="min-w-0 flex-1 gap-1">
                <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
                  <View className="rounded-full bg-warning/20 px-2 py-0.5">
                    <Text className="font-t3-medium text-2xs text-warning-foreground">
                      {captainPeerIntentLabel(message.intent, gt)}
                    </Text>
                  </View>
                  <Text
                    className="min-w-0 shrink font-t3-medium text-sm text-foreground"
                    numberOfLines={1}
                  >
                    {gt`Send to ${{ name: message.recipientName }}`}
                  </Text>
                  {contact ? (
                    <Text
                      className="min-w-0 shrink text-xs text-foreground-muted"
                      numberOfLines={1}
                    >
                      {contact.environmentLabel}
                    </Text>
                  ) : null}
                </View>
                <Text className="text-sm text-foreground">{message.text}</Text>
              </View>
            </View>
            <View className="flex-row flex-wrap justify-end gap-2">
              <CaptainPeerApprovalActions message={message} threadRef={threadRef} />
            </View>
          </View>
        );
      })}
    </>
  );
}
