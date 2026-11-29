import { useAtomValue } from "@effect/atom-react";
import {
  captainHandoffAbandonCopy,
  captainHandoffRecoveryCopy,
} from "@t3tools/client-runtime/state/captains";
import type {
  CaptainHandoffRecovery,
  EnvironmentId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { AlertTriangleIcon, HourglassIcon } from "lucide-react";
import { useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { captainCommandError, useCaptainHandoffOfThread } from "./useCaptain";

function HandoffRecoveryActions({
  recovery,
  environmentId,
  onOpenThread,
}: {
  recovery: CaptainHandoffRecovery;
  environmentId: EnvironmentId;
  onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const allowed = useAtomValue(
    serverEnvironment.resolveCaptainHandoff.permissionAtom(environmentId),
  );
  const resolve = useAtomCommand(serverEnvironment.resolveCaptainHandoff, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const abandonCopy = captainHandoffAbandonCopy(messages);

  const run = async (action: "retry" | "abandon") => {
    if (!allowed || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const result = await resolve({
      environmentId,
      input: { captainId: recovery.captainId, primaryThreadId: recovery.primaryThreadId, action },
    });
    inFlight.current = false;
    setBusy(false);
    setConfirming(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title:
          action === "retry"
            ? captainCommandError(result, gt("Could not retry the handoff."))
            : captainCommandError(result, gt("Could not abandon the handoff.")),
      });
    } else if (action === "retry" && result.value.state === "failed") {
      toastManager.add({
        type: "warning",
        title: gt("Retry did not finish the handoff."),
        description: captainHandoffRecoveryCopy(result.value, messages).description,
      });
    }
  };

  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => onOpenThread(recovery.previousThreadId)}>
        <T>Previous conversation</T>
      </Button>
      <Button
        size="xs"
        variant="ghost"
        disabled={!allowed || busy}
        onClick={() => setConfirming(true)}
      >
        <T>Abandon</T>
      </Button>
      <Button
        size="xs"
        variant="secondary"
        disabled={!allowed || busy}
        onClick={() => void run("retry")}
      >
        <T>Retry</T>
      </Button>
      {confirming ? (
        <AlertDialog
          open
          onOpenChange={(next) => {
            if (!next && !busy) setConfirming(false);
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>{abandonCopy.title}</AlertDialogTitle>
              <AlertDialogDescription>{abandonCopy.description}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                variant="destructive"
                disabled={busy || !allowed}
                onClick={() => void run("abandon")}
              >
                {abandonCopy.confirm}
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
    </>
  );
}

/**
 * The status line for a Duet or Chorus conversation whose reset handoff is pending or failed.
 * Servers without durable handoffs send no recoveries, so nothing renders for them.
 */
export function useCaptainHandoffRecoveryBannerItem(input: {
  threadRef: ScopedThreadRef | null;
  onOpenThread: (threadId: ThreadId) => void;
}): ComposerBannerStackItem | null {
  const messages = useMessages();
  const { threadRef } = input;
  const recovery = useCaptainHandoffOfThread(threadRef);
  if (threadRef === null || recovery === undefined) return null;
  const copy = captainHandoffRecoveryCopy(recovery, messages);
  const failed = recovery.state === "failed";
  return {
    id: `captain-handoff:${threadRef.environmentId}:${recovery.primaryThreadId}`,
    variant: failed ? "warning" : "info",
    icon: failed ? <AlertTriangleIcon aria-hidden /> : <HourglassIcon aria-hidden />,
    title: <span role="status">{copy.title}</span>,
    description: copy.description,
    ...(failed && recovery.failureMessage ? { descriptionDetails: recovery.failureMessage } : {}),
    actions: (
      <HandoffRecoveryActions
        recovery={recovery}
        environmentId={threadRef.environmentId}
        onOpenThread={input.onOpenThread}
      />
    ),
  };
}
