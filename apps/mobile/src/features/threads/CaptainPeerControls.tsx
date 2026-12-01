import { useAtomValue } from "@effect/atom-react";
import { composerCaptainMentions } from "@t3tools/client-runtime/composerThreadItems";
import type {
  CaptainPeerStatus,
  ComposerContextRecord,
  EnvironmentId,
  ThreadContextRecord,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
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

export function CaptainPeerControls({
  environmentId,
  threadId,
  prompt,
  records,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly prompt: string;
  readonly records: ReadonlyArray<ComposerContextRecord>;
}) {
  const gt = useGT();
  const canSend = useAtomValue(
    serverEnvironment.sendCaptainPeerMessage.permissionAtom(environmentId),
  );
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<ThreadContextRecord | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<CaptainPeerStatus | null>(null);
  const directory = useEnvironmentQuery(
    !open || target === null
      ? null
      : serverEnvironment.captainPeerDirectory({
          environmentId,
          input:
            target.environmentId === environmentId ? {} : { environmentId: target.environmentId },
        }),
  );
  const contact =
    target === null
      ? undefined
      : directory.data?.captains.find(
          (entry) =>
            entry.environmentId === target.environmentId &&
            entry.id === target.captain?.id &&
            entry.threadId === target.threadId,
        );
  const mailbox = useEnvironmentQuery(
    open ? serverEnvironment.captainPeerMailbox({ environmentId, input: { threadId } }) : null,
  );
  const send = useAtomCommand(serverEnvironment.sendCaptainPeerMessage);
  const read = useAtomCommand(serverEnvironment.readCaptainPeerMessage);
  const refresh = useAtomCommand(serverEnvironment.refreshCaptainPeerMessage);
  const mentions = composerCaptainMentions(
    prompt,
    records.filter((record) => record.kind === "thread" && "threadId" in record),
  ).filter((record) => record.environmentId !== environmentId || record.threadId !== threadId);

  const start = (record: ThreadContextRecord | null) => {
    setTarget(record);
    setText("");
    setError(null);
    setOpen(true);
  };
  const confirm = async () => {
    if (!canSend || busy || contact === undefined || text.trim() === "") return;
    setBusy(true);
    setError(null);
    const result = await send({
      environmentId,
      input: {
        id: uuidv4(),
        sourceThreadId: threadId,
        recipientThreadId: contact.threadId,
        captainId: contact.id,
        environmentId: contact.environmentId,
        intent: "note",
        text: text.trim(),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setError(gt("Could not send the captain message."));
      return;
    }
    setStatus(result.value.status);
    setTarget(null);
    mailbox.refresh();
  };
  const update = async (id: string, incoming: boolean) => {
    if (!canSend || busy) return;
    setBusy(true);
    setError(null);
    const result = await (incoming ? read : refresh)({ environmentId, input: { threadId, id } });
    setBusy(false);
    if (result._tag === "Failure") {
      setError(gt("Could not update the message receipt."));
    } else {
      mailbox.refresh();
    }
  };

  return (
    <>
      <View className="flex-row flex-wrap items-center px-2">
        <Button tone="text" label={gt("Captain messages")} onPress={() => start(null)} />
        {canSend &&
          mentions.map((mention) => (
            <View key={mention.contextId} className="flex-row items-center">
              <DuetCreature captain={mention.captain} size={16} />
              <Button
                tone="text"
                label={gt("Send to {captain}", { captain: mention.label })}
                onPress={() => start(mention)}
              />
            </View>
          ))}
        {status !== null && (
          <Text className="text-muted-foreground text-xs" accessibilityLiveRegion="polite">
            <PeerStatus status={status} />
          </Text>
        )}
      </View>
      {open && (
        <Sheet
          title={
            target === null
              ? gt("Captain messages")
              : gt("Send to {captain}", { captain: target.label })
          }
          onClose={() => setOpen(false)}
          dismissDisabled={busy}
        >
          <NativeScrollView
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
          >
            <View className="gap-3 p-4">
              {target === null ? (
                <>
                  {mailbox.isPending && mailbox.data === null ? (
                    <Text className="text-foreground">
                      <T>Loading messages…</T>
                    </Text>
                  ) : mailbox.error ? (
                    <Text accessibilityRole="alert" className="text-foreground">
                      {mailbox.error}
                    </Text>
                  ) : mailbox.data?.messages.length === 0 ? (
                    <Text className="text-foreground">
                      <T>No captain messages in this conversation.</T>
                    </Text>
                  ) : null}
                  {mailbox.data?.messages.map((message) => {
                    const incoming =
                      message.recipientEnvironmentId === environmentId &&
                      message.recipientThreadId === threadId;
                    return (
                      <View key={message.id} className="gap-1 rounded-lg border border-border p-3">
                        <Text className="text-muted-foreground text-xs">
                          {incoming
                            ? gt("From {sender}", { sender: message.sourceTitle })
                            : gt("To {recipient}", { recipient: message.recipientName })}
                          {" · "}
                          <PeerStatus status={message.status} />
                        </Text>
                        <Text selectable className="text-foreground">
                          {message.text}
                        </Text>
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
                      </View>
                    );
                  })}
                  <Button
                    tone="text"
                    label={gt("Refresh messages")}
                    onPress={mailbox.refresh}
                    disabled={busy || mailbox.isPending}
                  />
                </>
              ) : (
                <>
                  <Text className="text-muted-foreground">
                    {contact === undefined
                      ? directory.isPending
                        ? gt("Checking the recipient's current conversation…")
                        : gt("Recipient unavailable. Choose the captain again before sending.")
                      : gt("Inbox on {machine}. This won't start a turn or assign work.", {
                          machine: contact.environmentLabel,
                        })}
                  </Text>
                  <TextInput
                    multiline
                    value={text}
                    onChangeText={setText}
                    maxLength={2_000}
                    editable={!busy}
                    accessibilityLabel={gt("Captain message")}
                    placeholder={gt("Write a note…")}
                    className="min-h-28 rounded-lg border border-border p-3 text-foreground"
                  />
                  <Button
                    label={gt("Send note")}
                    onPress={() => void confirm()}
                    disabled={!canSend || busy || contact === undefined || text.trim() === ""}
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
