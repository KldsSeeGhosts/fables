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
  isIncomingCaptainPeerMessage,
  unreadCaptainPeerMessages,
  type CaptainPeerDraft,
} from "@t3tools/client-runtime/composerThreadItems";
import { T, useGT } from "gt-react";
import { EllipsisIcon, StickyNoteIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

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
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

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
  receiptAction,
  actions,
}: {
  message: CaptainPeerMessage;
  incoming?: boolean;
  receiptAction?: ReactNode;
  actions?: ReactNode;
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
    <article className="rounded-card border border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-2 text-meta text-muted-foreground">
        <span>{sender}</span>
        <span>
          <PeerStatus status={message.status} />
        </span>
        {receiptAction}
      </div>
      <p className="mt-1 whitespace-pre-wrap wrap-break-word text-body">{message.text}</p>
      {actions}
    </article>
  );
}

export function CaptainPeerUnreadDot() {
  return (
    <span
      aria-hidden
      className="size-1.5 shrink-0 rounded-full bg-info"
      data-duet-notes-unread=""
    />
  );
}

export type CaptainPeerMenuAction = {
  readonly unread: boolean;
  readonly onOpen: () => void;
};

export function CaptainPeerMenuItem({ unread, onOpen }: CaptainPeerMenuAction) {
  const gt = useGT();
  return (
    <MenuItem aria-label={unread ? gt("Duet notes, unread") : undefined} onClick={onOpen}>
      <StickyNoteIcon aria-hidden />
      <T>Duet notes</T>
      {unread ? <CaptainPeerUnreadDot /> : null}
    </MenuItem>
  );
}

export function CaptainPeerMenu(action: CaptainPeerMenuAction) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        aria-label={action.unread ? gt("Duet menu, unread notes") : gt("Duet menu")}
        render={<Button variant="ghost" size="icon-xs" />}
      >
        <EllipsisIcon aria-hidden />
        {action.unread ? <CaptainPeerUnreadDot /> : null}
      </MenuTrigger>
      <MenuPopup align="start">
        <CaptainPeerMenuItem {...action} />
      </MenuPopup>
    </Menu>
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

export function CaptainPeerPanel(
  props: CaptainPeerTarget & {
    readonly composer?: {
      readonly prompt: string;
      readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
    };
    readonly inbox?: {
      readonly open: boolean;
      readonly onOpenChange: (open: boolean) => void;
    };
  },
) {
  const { environmentId, threadId, captainId, composer, inbox } = props;
  const gt = useGT();
  const supported =
    useEnvironment(environmentId)?.serverConfig?.environment.capabilities.captainPeerMessaging ===
    true;
  const allowed = useAtomValue(
    serverEnvironment.sendCaptainPeerMessage.permissionAtom(environmentId),
  );
  const [composerOpen, setComposerOpen] = useState(false);
  const open = inbox?.open ?? composerOpen;
  const setOpen = inbox?.onOpenChange ?? setComposerOpen;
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
  const mentions =
    composer === undefined
      ? []
      : composerCaptainMentions(composer.prompt, composer.threadContexts).filter(
          (record) => record.environmentId !== environmentId || record.captain.id !== captainId,
        );
  if (!supported) return null;

  const start = (
    next: Pick<
      CaptainPeerDraft,
      "environmentId" | "captainId" | "label" | "intent" | "text" | "resend"
    >,
  ) => {
    setDraft({ ...next, id: randomUUID(), attempted: false });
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
      setError(captainCommandError(result, gt("Could not send the note.")));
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
      setError(captainCommandError(result, gt("Could not update the note receipt.")));
    } else {
      mailbox.refresh();
    }
  };

  return (
    <>
      {composer !== undefined &&
      ((allowed && mentions.length > 0) || latestStatus !== undefined) ? (
        <div className="flex flex-wrap items-center gap-x-1 px-2">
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
      ) : null}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy && !next) close();
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {draft === null
                ? gt("Duet notes")
                : draft.resend
                  ? gt("Send again to {captain}", { captain: draft.label })
                  : gt("Send to {captain}", { captain: draft.label })}
            </DialogTitle>
            {draft !== null && (
              <DialogDescription>
                {contact === undefined
                  ? directory.isPending
                    ? gt("Checking the recipient's current conversation…")
                    : gt("Recipient unavailable. Choose the Duet again before sending.")
                  : gt("Inbox on {machine}. This won't start a turn or assign work.", {
                      machine: contact.environmentLabel,
                    })}
              </DialogDescription>
            )}
          </DialogHeader>
          {draft === null ? (
            <div className="max-h-80 space-y-2 overflow-y-auto">
              {mailbox.isPending && mailbox.data === null ? (
                <T>Loading notes…</T>
              ) : mailbox.error ? (
                <p role="alert">{mailbox.error}</p>
              ) : mailbox.data?.messages.length === 0 ? (
                <T>No notes from other Duets yet.</T>
              ) : null}
              {mailbox.data?.messages.map((message) => {
                const incoming = isIncomingCaptainPeerMessage(message, environmentId, captainId);
                return (
                  <CaptainPeerMessageCard
                    key={message.id}
                    message={message}
                    incoming={incoming}
                    receiptAction={
                      allowed && incoming && message.status === "delivered" ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() => void updateReceipt(message.id, true)}
                        >
                          <T>Mark read</T>
                        </Button>
                      ) : allowed &&
                        !incoming &&
                        message.recipientEnvironmentId !== environmentId &&
                        (message.status === "sent" || message.status === "delivered") ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() => void updateReceipt(message.id, false)}
                        >
                          <T>Check delivery</T>
                        </Button>
                      ) : null
                    }
                    actions={
                      allowed && !incoming && message.status === "sent" ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() => resend(message)}
                        >
                          <T>Send again</T>
                        </Button>
                      ) : null
                    }
                  />
                );
              })}
            </div>
          ) : (
            <>
              {draft.resend && (
                <p className="text-body text-muted-foreground">
                  <T>
                    The first note may already have arrived. Sending again can deliver a duplicate.
                  </T>
                </p>
              )}
              <Textarea
                aria-label={gt("Duet note")}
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
            <Button type="button" variant="secondary" disabled={busy} onClick={close}>
              {draft === null ? gt("Close") : gt("Cancel")}
            </Button>
            {draft === null ? (
              <Button
                type="button"
                variant="secondary"
                disabled={busy || mailbox.isPending}
                onClick={mailbox.refresh}
              >
                <T>Refresh notes</T>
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
