import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  CaptainId,
  CaptainPeerContact,
  CaptainPeerIntent,
  CaptainPeerMessage,
  EnvironmentId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useEnvironmentServerConfig } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useStableCallback } from "../../lib/useStableCallback";
import { uuidv4 } from "../../lib/uuid";
import { CaptainOrb } from "./CaptainOrb";
import { CaptainPeerApprovalActions } from "./CaptainPeerApprovalCard";
import {
  captainPeerContactKey,
  captainPeerIntentLabel,
  captainPeerMessages,
  captainPeerStatusLabel,
  isIncomingCaptainPeerMessage,
  unreadCaptainPeerCount,
  useCaptainPeerContacts,
  useCaptainPeerMailbox,
} from "./captainPeerMailbox";
import { useCaptainOfThread } from "./useCaptainsDirectory";

type CaptainPeerInboxTarget = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
};

function PeerMessageRow(props: {
  readonly message: CaptainPeerMessage;
  readonly threadRef: ScopedThreadRef;
  readonly captainId: CaptainId;
  readonly contact: CaptainPeerContact | undefined;
}) {
  const gt = useGT();
  const { message, threadRef } = props;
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
  const inFlight = useRef(false);
  const incoming = isIncomingCaptainPeerMessage(message, threadRef.environmentId, props.captainId);
  const canRefresh =
    !incoming &&
    (message.status === "sent" ||
      (message.status === "delivered" &&
        message.recipientEnvironmentId !== threadRef.environmentId));

  const run = useStableCallback(async (action: "read" | "refresh") => {
    const command = action === "read" ? markRead : refreshStatus;
    const allowed = action === "read" ? readAllowed : refreshAllowed;
    if (!allowed || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const result = await command({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, id: message.id },
    });
    inFlight.current = false;
    setBusy(false);
    if (result._tag === "Failure") {
      Dialog.alert(
        action === "read" ? gt`Could not mark the message read.` : gt`Could not refresh delivery.`,
        String(squashAtomCommandFailure(result)),
      );
    }
  });

  return (
    <View className="gap-2 rounded-2xl border border-border-subtle bg-grouped-card p-3">
      <View className="flex-row flex-wrap items-center gap-2">
        <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
          <SymbolView
            name={message.intent === "handoff" ? "arrow.uturn.forward" : "doc.text"}
            size={11}
            tintColorClassName="accent-icon-muted"
          />
          <Text className="font-t3-medium text-2xs text-foreground-muted">
            {captainPeerIntentLabel(message.intent, gt)}
          </Text>
        </View>
        <View className="rounded-full bg-subtle px-2 py-0.5">
          <Text className="font-t3-medium text-2xs text-foreground-muted">
            {captainPeerStatusLabel(message.status, gt)}
          </Text>
        </View>
        <Text className="ml-auto text-xs text-foreground-muted">
          <RelativeTime timestamp={message.createdAt} />
        </Text>
      </View>
      <View className="flex-row flex-wrap gap-x-2 gap-y-1">
        {incoming ? (
          <>
            <Text className="text-xs text-foreground-muted">
              {gt`From ${{ name: message.sourceTitle }}`}
            </Text>
            {message.sourceEnvironmentLabel ? (
              <Text className="text-xs text-foreground-muted">
                {message.sourceEnvironmentLabel}
              </Text>
            ) : null}
          </>
        ) : (
          <>
            <Text className="text-xs text-foreground-muted">
              {gt`To ${{ name: message.recipientName }}`}
            </Text>
            {props.contact ? (
              <Text className="text-xs text-foreground-muted">
                {props.contact.environmentLabel}
              </Text>
            ) : null}
          </>
        )}
      </View>
      <Text className="text-sm leading-normal text-foreground">{message.text}</Text>
      {incoming && message.status === "delivered" ? (
        <View className="flex-row justify-end">
          <Button
            label={gt`Mark read`}
            tone="secondary"
            size="compact"
            disabled={!readAllowed || busy}
            loading={busy}
            onPress={() => void run("read")}
          />
        </View>
      ) : null}
      {!incoming && message.status === "pending_approval" ? (
        <View className="flex-row flex-wrap justify-end gap-2">
          <CaptainPeerApprovalActions message={message} threadRef={threadRef} />
        </View>
      ) : null}
      {canRefresh ? (
        <View className="flex-row justify-end">
          <Button
            label={gt`Refresh status`}
            tone="text"
            size="compact"
            disabled={!refreshAllowed || busy}
            loading={busy}
            onPress={() => void run("refresh")}
          />
        </View>
      ) : null}
    </View>
  );
}

function SendToDuetForm(props: {
  readonly threadRef: ScopedThreadRef;
  readonly contacts: ReadonlyArray<CaptainPeerContact>;
  readonly onSent: () => void;
}) {
  const gt = useGT();
  const send = useAtomCommand(serverEnvironment.captainPeerSend, { reportFailure: false });
  const sendAllowed = useAtomValue(
    serverEnvironment.captainPeerSend.permissionAtom(props.threadRef.environmentId),
  );
  const candidates = props.contacts.filter(
    (contact) =>
      contact.environmentId !== props.threadRef.environmentId ||
      contact.threadId !== props.threadRef.threadId,
  );
  const [destinationKey, setDestinationKey] = useState<string | null>(null);
  const [intent, setIntent] = useState<CaptainPeerIntent>("handoff");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const lastAttempt = useRef<{ readonly key: string; readonly id: string } | null>(null);
  const selectedKey =
    destinationKey ??
    (candidates[0]
      ? captainPeerContactKey(candidates[0].environmentId, candidates[0].threadId)
      : null);
  const selected = candidates.find(
    (contact) => captainPeerContactKey(contact.environmentId, contact.threadId) === selectedKey,
  );

  const submit = useStableCallback(async () => {
    const trimmed = text.trim();
    if (!selected || !sendAllowed || inFlight.current || trimmed.length === 0) return;
    inFlight.current = true;
    setBusy(true);
    // A lost response can follow delivery. Reuse the ID when retrying the same draft.
    const key = JSON.stringify([selectedKey, selected.id, intent, trimmed]);
    const id = lastAttempt.current?.key === key ? lastAttempt.current.id : uuidv4();
    lastAttempt.current = { key, id };
    const result = await send({
      environmentId: props.threadRef.environmentId,
      input: {
        id,
        sourceThreadId: props.threadRef.threadId,
        recipientThreadId: selected.threadId,
        captainId: selected.id,
        ...(selected.environmentId === props.threadRef.environmentId
          ? {}
          : { environmentId: selected.environmentId }),
        intent,
        text: trimmed,
      },
    });
    inFlight.current = false;
    setBusy(false);
    if (result._tag === "Success") lastAttempt.current = null;
    if (result._tag === "Failure" || result.value.status === "failed") {
      Dialog.alert(
        gt`Could not send the message.`,
        result._tag === "Failure" ? String(squashAtomCommandFailure(result)) : undefined,
      );
      return;
    }
    setText("");
    props.onSent();
  });

  return (
    <View className="gap-3 border-t border-border-subtle pt-4">
      <Text className="font-t3-medium text-base text-foreground">
        <T>Send to Duet</T>
      </Text>
      {candidates.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          <T>No other Duets or Choruses are available.</T>
        </Text>
      ) : (
        <>
          <View className="gap-2">
            <Text className="text-xs font-t3-medium text-foreground-muted">
              <T>Recipient</T>
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {candidates.map((contact) => {
                const key = captainPeerContactKey(contact.environmentId, contact.threadId);
                const selectedContact = key === selectedKey;
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="radio"
                    accessibilityLabel={gt`${{ name: contact.name }} on ${{ environment: contact.environmentLabel }}`}
                    accessibilityState={{ selected: selectedContact }}
                    disabled={busy}
                    onPress={() => setDestinationKey(key)}
                    className={`min-w-[46%] flex-row items-center gap-2 rounded-2xl border px-2.5 py-2 ${
                      selectedContact
                        ? "border-primary bg-primary/10"
                        : "border-border-subtle bg-grouped-card"
                    }`}
                  >
                    <CaptainOrb captain={contact} size={24} />
                    <View className="min-w-0 flex-1">
                      <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
                        {contact.name}
                      </Text>
                      <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
                        {contact.environmentLabel}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
          <SegmentedControl
            size="compact"
            variant="card"
            role="tab"
            selected={intent}
            onSelect={(next) => {
              if (!inFlight.current) setIntent(next);
            }}
            options={[
              { value: "handoff" as const, label: gt`Handoff` },
              { value: "note" as const, label: gt`Note` },
            ]}
          />
          <TextInput
            multiline
            accessibilityLabel={gt`Peer message`}
            editable={!busy}
            maxLength={2000}
            onChangeText={setText}
            placeholder={gt`Write the handoff or note…`}
            submitBehavior="newline"
            value={text}
            className="min-h-24 text-sm"
          />
          <Button
            label={gt`Send`}
            icon="arrow.up"
            tone="primary"
            fullWidth
            loading={busy}
            disabled={!sendAllowed || busy || selected === undefined || text.trim().length === 0}
            onPress={() => void submit()}
          />
        </>
      )}
    </View>
  );
}

export function CaptainPeerInboxSheet({ route }: StaticScreenProps<CaptainPeerInboxTarget>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const threadRef = route.params;
  const config = useEnvironmentServerConfig(threadRef.environmentId);
  const captain = useCaptainOfThread(threadRef.environmentId, threadRef.threadId);
  const enabled =
    captain !== null && config?.environment.capabilities.captainPeerMessaging === true;
  const mailbox = useCaptainPeerMailbox(threadRef, enabled, { poll: true });
  const { contacts, byThread } = useCaptainPeerContacts(threadRef, enabled);
  const messages = captainPeerMessages(mailbox.data);
  const unreadCount =
    captain === null ? 0 : unreadCaptainPeerCount(messages, threadRef.environmentId, captain.id);
  const close = () => navigation.goBack();

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Duet inbox`} onClose={close} />
      <ScreenContent>
        <ScreenScrollView
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {config === null ? (
            <Text className="py-8 text-center text-sm text-foreground-muted">
              {gt`Loading messages…`}
            </Text>
          ) : !enabled || captain === null ? (
            <Text className="py-8 text-center text-sm text-foreground-muted">
              <T>Duet messages are not available on this environment.</T>
            </Text>
          ) : (
            <>
              <View className="flex-row items-center justify-between gap-3">
                <Text className="font-t3-medium text-base text-foreground">
                  <T>Messages</T>
                </Text>
                {unreadCount > 0 ? (
                  <View className="rounded-full bg-warning/20 px-2.5 py-1">
                    <Text className="font-t3-medium text-xs text-warning-foreground">
                      {gt`${{ count: unreadCount }} unread`}
                    </Text>
                  </View>
                ) : null}
              </View>
              {mailbox.error ? (
                <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
                  {mailbox.error}
                </Text>
              ) : null}
              {messages.length === 0 ? (
                <Text className="py-4 text-sm text-foreground-muted">
                  {mailbox.isPending ? gt`Loading messages…` : gt`No Duet messages yet.`}
                </Text>
              ) : (
                <View className="gap-2">
                  {messages.map((message) => (
                    <PeerMessageRow
                      key={message.id}
                      message={message}
                      threadRef={threadRef}
                      captainId={captain.id}
                      contact={byThread.get(
                        captainPeerContactKey(
                          message.recipientEnvironmentId,
                          message.recipientThreadId,
                        ),
                      )}
                    />
                  ))}
                </View>
              )}
              <SendToDuetForm
                key={captainPeerContactKey(threadRef.environmentId, threadRef.threadId)}
                threadRef={threadRef}
                contacts={contacts}
                onSent={() => {
                  if (navigation.isFocused()) close();
                }}
              />
            </>
          )}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}
