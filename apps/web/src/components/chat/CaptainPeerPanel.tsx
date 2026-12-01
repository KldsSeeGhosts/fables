import { useAtomValue } from "@effect/atom-react";
import type {
  CaptainPeerStatus,
  EnvironmentId,
  ThreadContextRecord,
  ThreadId,
} from "@t3tools/contracts";
import { composerCaptainMentions } from "@t3tools/client-runtime/composerThreadItems";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { randomUUID } from "~/lib/utils";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { CaptainAvatar } from "../captains/CaptainAvatar";
import { captainCommandError } from "../captains/useCaptain";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";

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

export function CaptainPeerPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly prompt: string;
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
}) {
  const { environmentId, threadId } = props;
  const gt = useGT();
  const supported =
    useEnvironment(environmentId)?.serverConfig?.environment.capabilities.captainPeerMessaging ===
    true;
  const allowed = useAtomValue(
    serverEnvironment.sendCaptainPeerMessage.permissionAtom(environmentId),
  );
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<ThreadContextRecord | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastStatus, setLastStatus] = useState<{ label: string; status: CaptainPeerStatus } | null>(
    null,
  );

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
    open && supported
      ? serverEnvironment.captainPeerMailbox({ environmentId, input: { threadId } })
      : null,
  );
  const send = useAtomCommand(serverEnvironment.sendCaptainPeerMessage, { reportFailure: false });
  const read = useAtomCommand(serverEnvironment.readCaptainPeerMessage, { reportFailure: false });
  const refresh = useAtomCommand(serverEnvironment.refreshCaptainPeerMessage, {
    reportFailure: false,
  });
  const mentions = composerCaptainMentions(props.prompt, props.threadContexts).filter(
    (record) => record.environmentId !== environmentId || record.threadId !== threadId,
  );
  if (!supported) return null;

  const start = (record: ThreadContextRecord | null) => {
    setTarget(record);
    setText("");
    setError(null);
    setOpen(true);
  };

  const confirm = async () => {
    if (!allowed || busy || contact === undefined || text.trim() === "") return;
    setBusy(true);
    setError(null);
    const result = await send({
      environmentId,
      input: {
        id: randomUUID(),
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
      setError(captainCommandError(result, gt("Could not send the captain message.")));
      return;
    }
    setLastStatus({ label: `@${contact.name}`, status: result.value.status });
    setTarget(null);
    setText("");
    mailbox.refresh();
  };

  const updateReceipt = async (id: string, incoming: boolean) => {
    if (!allowed || busy) return;
    setBusy(true);
    setError(null);
    const result = await (incoming ? read : refresh)({ environmentId, input: { threadId, id } });
    setBusy(false);
    if (result._tag === "Failure") {
      setError(captainCommandError(result, gt("Could not update the message receipt.")));
    } else {
      mailbox.refresh();
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-1 px-2">
        <Button type="button" variant="ghost" size="xs" onClick={() => start(null)}>
          <T>Captain messages</T>
        </Button>
        {allowed &&
          mentions.map((mention) => (
            <Button
              type="button"
              key={mention.contextId}
              variant="ghost"
              size="xs"
              onClick={() => start(mention)}
            >
              <CaptainAvatar avatar={mention.captain.avatar} kind={mention.captain.kind} />
              {gt("Send to {captain}", { captain: mention.label })}
            </Button>
          ))}
        {lastStatus !== null && (
          <span role="status" className="inline-flex gap-2 px-1 text-meta text-muted-foreground">
            <span>{lastStatus.label}</span>
            <span>
              <PeerStatus status={lastStatus.status} />
            </span>
          </span>
        )}
      </div>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {target === null
                ? gt("Captain messages")
                : gt("Send to {captain}", { captain: target.label })}
            </DialogTitle>
            {target !== null && (
              <DialogDescription>
                {contact === undefined
                  ? directory.isPending
                    ? gt("Checking the recipient's current conversation…")
                    : gt("Recipient unavailable. Choose the captain again before sending.")
                  : gt("Inbox on {machine}. This won't start a turn or assign work.", {
                      machine: contact.environmentLabel,
                    })}
              </DialogDescription>
            )}
          </DialogHeader>
          {target === null ? (
            <div className="max-h-80 space-y-2 overflow-y-auto">
              {mailbox.isPending && mailbox.data === null ? (
                <T>Loading messages…</T>
              ) : mailbox.error ? (
                <p role="alert">{mailbox.error}</p>
              ) : mailbox.data?.messages.length === 0 ? (
                <T>No captain messages in this conversation.</T>
              ) : null}
              {mailbox.data?.messages.map((message) => {
                const incoming =
                  message.recipientEnvironmentId === environmentId &&
                  message.recipientThreadId === threadId;
                return (
                  <article key={message.id} className="rounded-card border border-border px-3 py-2">
                    <div className="flex flex-wrap items-center gap-x-2 text-meta text-muted-foreground">
                      <span>
                        {incoming
                          ? gt("From {sender}", { sender: message.sourceTitle })
                          : gt("To {recipient}", { recipient: message.recipientName })}
                      </span>
                      <span>
                        <PeerStatus status={message.status} />
                      </span>
                      {allowed && incoming && message.status === "delivered" && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() => void updateReceipt(message.id, true)}
                        >
                          <T>Mark read</T>
                        </Button>
                      )}
                      {allowed &&
                        !incoming &&
                        message.recipientEnvironmentId !== environmentId &&
                        (message.status === "sent" || message.status === "delivered") && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={busy}
                            onClick={() => void updateReceipt(message.id, false)}
                          >
                            <T>Check delivery</T>
                          </Button>
                        )}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap wrap-break-word text-body">
                      {message.text}
                    </p>
                  </article>
                );
              })}
            </div>
          ) : (
            <Textarea
              aria-label={gt("Captain message")}
              placeholder={gt("Write a note…")}
              value={text}
              maxLength={2_000}
              onChange={(event) => setText(event.target.value)}
              disabled={busy}
            />
          )}
          {error !== null && (
            <p role="alert" className="text-body text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              {target === null ? gt("Close") : gt("Cancel")}
            </Button>
            {target === null ? (
              <Button
                type="button"
                variant="secondary"
                disabled={busy || mailbox.isPending}
                onClick={mailbox.refresh}
              >
                <T>Refresh messages</T>
              </Button>
            ) : (
              <Button
                type="button"
                disabled={!allowed || busy || contact === undefined || text.trim() === ""}
                onClick={() => void confirm()}
              >
                <T>Send note</T>
              </Button>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
