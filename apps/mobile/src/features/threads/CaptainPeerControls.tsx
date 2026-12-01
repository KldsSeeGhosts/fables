import { useAtomValue } from "@effect/atom-react";
import {
  composerCaptainMentions,
  editCaptainPeerDraft,
  findCaptainMentionContact,
  isIncomingCaptainPeerMessage,
  unreadCaptainPeerMessages,
  type CaptainPeerDraft,
} from "@t3tools/client-runtime/composerThreadItems";
import type {
  CaptainId,
  CaptainPeerMessage,
  CaptainPeerReceipt,
  CaptainPeerStatus,
  ComposerContextRecord,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { uuidv4 } from "../../lib/uuid";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { DuetCreature } from "../captains/DuetCreature";

function PeerStatus({ status }: { status: CaptainPeerStatus }) {
  switch (status) {
    case "sent":
      return <T>Sent, delivery unconfirmed</T>;
    case "delivered":
      return <T>Delivered</T>;
    case "read":
      return <T>Read</T>;
    case "failed":
      return <T>Delivery failed</T>;
  }
}

export function CaptainPeerMessageCard({
  message,
  incoming = true,
  children,
}: {
  message: CaptainPeerMessage;
  incoming?: boolean;
  children?: ReactNode;
}) {
  const gt = useGT();
  const sender = incoming
    ? message.sourceEnvironmentLabel === undefined
      ? gt("From {sender}", { sender: message.sourceTitle })
      : gt("From {sender} on {machine}", {
          sender: message.sourceTitle,
          machine: message.sourceEnvironmentLabel,
        })
    : gt("To {recipient}", { recipient: message.recipientName });
  return (
    <View className="gap-1 rounded-lg border border-border p-3">
      <Text className="text-xs text-foreground-muted">
        {sender}
        {" · "}
        <PeerStatus status={message.status} />
      </Text>
      <Text selectable className="text-foreground">
        {message.text}
      </Text>
      {children}
    </View>
  );
}

type CaptainPeerTarget = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly captainId: CaptainId;
};

export function useUnreadCaptainPeerMessages(target: CaptainPeerTarget | null) {
  const mailbox = useEnvironmentQuery(
    target === null
      ? null
      : serverEnvironment.captainPeerMailbox({
          environmentId: target.environmentId,
          input: { threadId: target.threadId },
        }),
  );
  return target === null
    ? []
    : unreadCaptainPeerMessages(mailbox.data?.messages, target.environmentId, target.captainId);
}

export function CaptainPeerControls(
  props: CaptainPeerTarget & {
    readonly composer?: {
      readonly prompt: string;
      readonly records: ReadonlyArray<ComposerContextRecord>;
    };
    readonly inbox?: {
      readonly open: boolean;
      readonly onOpenChange: (open: boolean) => void;
    };
  },
) {
  const { environmentId, threadId, captainId, composer, inbox } = props;
  const gt = useGT();
  const canSend = useAtomValue(
    serverEnvironment.sendCaptainPeerMessage.permissionAtom(environmentId),
  );
  const [composerOpen, setComposerOpen] = useState(false);
  const open = inbox?.open ?? composerOpen;
  const setOpen = inbox?.onOpenChange ?? setComposerOpen;
  const [draft, setDraft] = useState<CaptainPeerDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<CaptainPeerReceipt | null>(null);
  const directory = useEnvironmentQuery(
    !open || draft === null
      ? null
      : serverEnvironment.captainPeerDirectory({
          environmentId,
          input:
            draft.environmentId === environmentId ? {} : { environmentId: draft.environmentId },
        }),
  );
  const contact =
    draft === null
      ? undefined
      : findCaptainMentionContact(directory.data?.captains, draft.environmentId, draft.captainId);
  const mailbox = useEnvironmentQuery(
    open || lastReceipt !== null
      ? serverEnvironment.captainPeerMailbox({ environmentId, input: { threadId } })
      : null,
  );
  const latestStatus =
    mailbox.data?.messages.find((message) => message.id === lastReceipt?.id)?.status ??
    lastReceipt?.status;
  const send = useAtomCommand(serverEnvironment.sendCaptainPeerMessage);
  const read = useAtomCommand(serverEnvironment.readCaptainPeerMessage);
  const refresh = useAtomCommand(serverEnvironment.refreshCaptainPeerMessage);
  const mentions =
    composer === undefined
      ? []
      : composerCaptainMentions(
          composer.prompt,
          composer.records.filter((record) => record.kind === "thread" && "threadId" in record),
        ).filter(
          (record) => record.environmentId !== environmentId || record.captain.id !== captainId,
        );

  const start = (
    next: Pick<
      CaptainPeerDraft,
      "environmentId" | "captainId" | "label" | "intent" | "text" | "resend"
    >,
  ) => {
    setDraft({ ...next, id: uuidv4(), attempted: false });
    setError(null);
    setOpen(true);
  };
  const close = () => {
    setDraft(null);
    setError(null);
    setOpen(false);
  };
  const resend = (message: CaptainPeerMessage) =>
    start({
      environmentId: message.recipientEnvironmentId,
      captainId: message.recipientCaptainId,
      label: `@${message.recipientName}`,
      intent: message.intent,
      text: message.text,
      resend: true,
    });

  const confirm = async () => {
    if (!canSend || busy || draft === null || contact === undefined || draft.text.trim() === "")
      return;
    setDraft({ ...draft, attempted: true });
    setBusy(true);
    setError(null);
    const result = await send({
      environmentId,
      input: {
        id: draft.id,
        sourceThreadId: threadId,
        recipientThreadId: contact.threadId,
        captainId: contact.id,
        environmentId: contact.environmentId,
        intent: draft.intent,
        text: draft.text.trim(),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setError(gt("Could not send the note."));
      return;
    }
    setLastReceipt(result.value);
    setDraft(null);
    mailbox.refresh();
  };
  const update = async (id: string, incoming: boolean) => {
    if (!canSend || busy) return;
    setBusy(true);
    setError(null);
    const result = await (incoming ? read : refresh)({ environmentId, input: { threadId, id } });
    setBusy(false);
    if (result._tag === "Failure") {
      setError(gt("Could not update the note receipt."));
    } else {
      mailbox.refresh();
    }
  };

  return (
    <>
      {composer !== undefined &&
      ((canSend && mentions.length > 0) || latestStatus !== undefined) ? (
        <View className="flex-row flex-wrap items-center px-2">
          {canSend &&
            mentions.map((mention) => (
              <View key={mention.contextId} className="flex-row items-center">
                <DuetCreature captain={mention.captain} size={16} />
                <Button
                  tone="text"
                  label={gt("Send to {captain}", { captain: mention.label })}
                  onPress={() =>
                    start({
                      environmentId: mention.environmentId,
                      captainId: mention.captain.id,
                      label: mention.label,
                      intent: "note",
                      text: "",
                      resend: false,
                    })
                  }
                />
              </View>
            ))}
          {latestStatus !== undefined && (
            <Text className="text-xs text-foreground-muted" accessibilityLiveRegion="polite">
              <PeerStatus status={latestStatus} />
            </Text>
          )}
        </View>
      ) : null}
      {open && (
        <Sheet
          title={
            draft === null
              ? gt("Duet notes")
              : draft.resend
                ? gt("Send again to {captain}", { captain: draft.label })
                : gt("Send to {captain}", { captain: draft.label })
          }
          onClose={close}
          dismissDisabled={busy}
        >
          <NativeScrollView
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
          >
            <View className="gap-3 p-4">
              {draft === null ? (
                <>
                  {mailbox.isPending && mailbox.data === null ? (
                    <Text className="text-foreground">
                      <T>Loading notes…</T>
                    </Text>
                  ) : mailbox.error ? (
                    <Text accessibilityRole="alert" className="text-foreground">
                      {mailbox.error}
                    </Text>
                  ) : mailbox.data?.messages.length === 0 ? (
                    <Text className="text-foreground">
                      <T>No notes from other Duets yet.</T>
                    </Text>
                  ) : null}
                  {mailbox.data?.messages.map((message) => {
                    const incoming = isIncomingCaptainPeerMessage(
                      message,
                      environmentId,
                      captainId,
                    );
                    return (
                      <CaptainPeerMessageCard
                        key={message.id}
                        message={message}
                        incoming={incoming}
                      >
                        {canSend && incoming && message.status === "delivered" && (
                          <Button
                            tone="text"
                            label={gt("Mark read")}
                            disabled={busy}
                            onPress={() => void update(message.id, true)}
                          />
                        )}
                        {canSend &&
                          !incoming &&
                          message.recipientEnvironmentId !== environmentId &&
                          (message.status === "sent" || message.status === "delivered") && (
                            <Button
                              tone="text"
                              label={gt("Check delivery")}
                              disabled={busy}
                              onPress={() => void update(message.id, false)}
                            />
                          )}
                        {canSend && !incoming && message.status === "sent" && (
                          <Button
                            tone="text"
                            label={gt("Send again")}
                            disabled={busy}
                            onPress={() => resend(message)}
                          />
                        )}
                      </CaptainPeerMessageCard>
                    );
                  })}
                  <Button
                    tone="text"
                    label={gt("Refresh notes")}
                    onPress={mailbox.refresh}
                    disabled={busy || mailbox.isPending}
                  />
                </>
              ) : (
                <>
                  <Text className="text-foreground-muted">
                    {contact === undefined
                      ? directory.isPending
                        ? gt("Checking the recipient's current conversation…")
                        : gt("Recipient unavailable. Choose the Duet again before sending.")
                      : gt("Inbox on {machine}. This won't start a turn or assign work.", {
                          machine: contact.environmentLabel,
                        })}
                  </Text>
                  {draft.resend && (
                    <Text className="text-foreground-muted">
                      <T>
                        The first note may already have arrived. Sending again can deliver a
                        duplicate.
                      </T>
                    </Text>
                  )}
                  <TextInput
                    multiline
                    value={draft.text}
                    onChangeText={(text) => setDraft(editCaptainPeerDraft(draft, text, uuidv4))}
                    maxLength={2_000}
                    editable={!busy}
                    accessibilityLabel={gt("Duet note")}
                    placeholder={gt("Write a note…")}
                    className="min-h-28 rounded-lg border border-border p-3 text-foreground"
                  />
                  <Button
                    label={draft.resend ? gt("Send again") : gt("Send note")}
                    onPress={() => void confirm()}
                    disabled={!canSend || busy || contact === undefined || draft.text.trim() === ""}
                  />
                </>
              )}
              {error !== null && (
                <Text accessibilityRole="alert" className="text-foreground">
                  {error}
                </Text>
              )}
            </View>
          </NativeScrollView>
        </Sheet>
      )}
    </>
  );
}
