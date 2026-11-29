import { useAtomValue } from "@effect/atom-react";
import {
  captainHandoffAbandonCopy,
  captainHandoffRecoveryCopy,
  captainUnresolvedHandoff,
} from "@t3tools/client-runtime/state/captains";
import type { Captain, CaptainHandoffRecovery, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { AlertTriangleIcon, HourglassIcon } from "lucide-react";
import { useState } from "react";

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
import { captainCommandError, useCaptains } from "./useCaptain";

function HandoffRecoveryActions({
  captain,
  recovery,
  environmentId,
  onOpenThread,
}: {
  captain: Captain;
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
  const [confirming, setConfirming] = useState(false);
  const abandonCopy = captainHandoffAbandonCopy(messages);

  const run = async (action: "retry" | "abandon") => {
    if (!allowed || busy) return;
    setBusy(true);
    const result = await resolve({
      environmentId,
      input: { captainId: captain.id, primaryThreadId: recovery.primaryThreadId, action },
    });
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
  captain: Captain | undefined;
  environmentId: EnvironmentId;
  onOpenThread: (threadId: ThreadId) => void;
}): ComposerBannerStackItem | null {
  const messages = useMessages();
  const { captain, environmentId } = input;
  const query = useCaptains(captain === undefined ? null : environmentId);
  const recovery =
    captain === undefined ? undefined : captainUnresolvedHandoff(query.data, captain);
  if (captain === undefined || recovery === undefined || captain.archivedAt !== null) return null;
  const copy = captainHandoffRecoveryCopy(recovery, messages);
  const failed = recovery.state === "failed";
  return {
    id: `captain-handoff:${recovery.primaryThreadId}`,
    variant: failed ? "warning" : "info",
    icon: failed ? <AlertTriangleIcon aria-hidden /> : <HourglassIcon aria-hidden />,
    title: <span role="status">{copy.title}</span>,
    description: copy.description,
    ...(failed && recovery.failureMessage ? { descriptionDetails: recovery.failureMessage } : {}),
    actions: (
      <HandoffRecoveryActions
        captain={captain}
        recovery={recovery}
        environmentId={environmentId}
        onOpenThread={input.onOpenThread}
      />
    ),
  };
}
