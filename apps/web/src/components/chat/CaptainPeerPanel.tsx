import { useAtomValue } from "@effect/atom-react";
import type {
  CaptainId,
  CaptainPeerMessage,
  CaptainPeerReceipt,
  CaptainPeerStatus,
  EnvironmentId,
  ThreadContextRecord,
  ThreadId,
} from "@t3tools/contracts";
import {
  composerCaptainMentions,
  editCaptainPeerDraft,
  findCaptainMentionContact,
  type CaptainPeerDraft,
} from "@t3tools/client-runtime/composerThreadItems";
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
  readonly captainId: CaptainId;
  readonly prompt: string;
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
}) {
  const { environmentId, threadId, captainId } = props;
  const gt = useGT();
  const supported =
    useEnvironment(environmentId)?.serverConfig?.environment.capabilities.captainPeerMessaging ===
    true;
  const allowed = useAtomValue(
    serverEnvironment.sendCaptainPeerMessage.permissionAtom(environmentId),
  );
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<CaptainPeerDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<(CaptainPeerReceipt & { label: string }) | null>(
    null,
  );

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
    (open || lastReceipt !== null) && supported
      ? serverEnvironment.captainPeerMailbox({ environmentId, input: { threadId } })
      : null,
  );
  const latestStatus =
    mailbox.data?.messages.find((message) => message.id === lastReceipt?.id)?.status ??
    lastReceipt?.status;
  const send = useAtomCommand(serverEnvironment.sendCaptainPeerMessage, { reportFailure: false });
  const read = useAtomCommand(serverEnvironment.readCaptainPeerMessage, { reportFailure: false });
  const refresh = useAtomCommand(serverEnvironment.refreshCaptainPeerMessage, {
    reportFailure: false,
  });
  const mentions = composerCaptainMentions(props.prompt, props.threadContexts).filter(
    (record) => record.environmentId !== environmentId || record.captain.id !== captainId,
  );
  if (!supported) return null;

  const start = (
    next: Pick<
      CaptainPeerDraft,
      "environmentId" | "captainId" | "label" | "intent" | "text" | "resend"
    > | null,
  ) => {
    if (next === null && lastReceipt !== null) mailbox.refresh();
    setDraft(next === null ? null : { ...next, id: randomUUID(), attempted: false });
    setError(null);
    setOpen(true);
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
    if (!allowed || busy || draft === null || contact === undefined || draft.text.trim() === "")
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
      setError(captainCommandError(result, gt("Could not send the captain message.")));
      return;
    }
    setLastReceipt({ ...result.value, label: `@${contact.name}` });
    setDraft(null);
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
              onClick={() =>
                start({
                  environmentId: mention.environmentId,
                  captainId: mention.captain.id,
                  label: mention.label,
                  intent: "note",
                  text: "",
                  resend: false,
                })
              }
            >
              <CaptainAvatar avatar={mention.captain.avatar} kind={mention.captain.kind} />
              {gt("Send to {captain}", { captain: mention.label })}
            </Button>
          ))}
        {lastReceipt !== null && latestStatus !== undefined && (
          <span role="status" className="inline-flex gap-2 px-1 text-meta text-muted-foreground">
            <span>{lastReceipt.label}</span>
            <span>
              <PeerStatus status={latestStatus} />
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
              {draft === null
                ? gt("Captain messages")
                : draft.resend
                  ? gt("Send again to {captain}", { captain: draft.label })
                  : gt("Send to {captain}", { captain: draft.label })}
            </DialogTitle>
            {draft !== null && (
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
          {draft === null ? (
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
                  message.recipientCaptainId === captainId;
                return (
                  <article key={message.id} className="rounded-card border border-border px-3 py-2">
                    <div className="flex flex-wrap items-center gap-x-2 text-meta text-muted-foreground">
                      <span>
                        {incoming
                          ? message.sourceEnvironmentLabel === undefined
                            ? gt("From {sender}", { sender: message.sourceTitle })
                            : gt("From {sender} on {machine}", {
                                sender: message.sourceTitle,
                                machine: message.sourceEnvironmentLabel,
                              })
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
                    {allowed && !incoming && message.status === "sent" && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        onClick={() => resend(message)}
                      >
                        <T>Send again</T>
                      </Button>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <>
              {draft.resend && (
                <p className="text-body text-muted-foreground">
                  <T>
                    The first message may already have arrived. Sending again can deliver a
                    duplicate.
                  </T>
                </p>
              )}
              <Textarea
                aria-label={gt("Captain message")}
                placeholder={gt("Write a note…")}
                value={draft.text}
                maxLength={2_000}
                onChange={(event) =>
                  setDraft(editCaptainPeerDraft(draft, event.target.value, randomUUID))
                }
                disabled={busy}
              />
            </>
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
              {draft === null ? gt("Close") : gt("Cancel")}
            </Button>
            {draft === null ? (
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
                disabled={!allowed || busy || contact === undefined || draft.text.trim() === ""}
                onClick={() => void confirm()}
              >
                {draft.resend ? <T>Send again</T> : <T>Send note</T>}
              </Button>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
