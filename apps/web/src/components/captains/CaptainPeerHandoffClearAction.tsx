import {
  captainAssignmentCanClearPeerHandoff,
  captainPeerAssignmentMessageId,
  type CaptainAssignmentCard,
} from "@t3tools/client-runtime/state/captains";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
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
import { captainCommandError } from "./useCaptain";

export function CaptainPeerHandoffClearAction({
  assignment,
}: {
  readonly assignment: CaptainAssignmentCard;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dismiss = useAtomCommand(serverEnvironment.captainPeerDismiss, {
    reportFailure: false,
  });
  const canOperate = useEnvironmentScope(
    assignment.ownerEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const messageId = captainPeerAssignmentMessageId(assignment);
  const sourceThreadId = assignment.sourceThreadId;
  if (
    !canOperate ||
    messageId === null ||
    sourceThreadId === null ||
    !captainAssignmentCanClearPeerHandoff(assignment)
  ) {
    return null;
  }

  const submit = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await dismiss({
      environmentId: assignment.ownerEnvironmentId,
      input: { threadId: sourceThreadId, id: messageId },
    });
    setPending(false);
    if (result._tag === "Success") {
      setOpen(false);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    setError(captainCommandError(result, gt`Could not clear the handoff.`));
  };

  return (
    <>
      <Button variant="ghost-muted" size="xs" onClick={() => setOpen(true)}>
        <T>Clear</T>
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!next && pending) return;
          setOpen(next);
          if (!next) setError(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Clear this handoff?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This removes the handoff from Waiting to start and cancels it if it is still queued.
                Work that already started is not cancelled. The handoff stays in history.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error ? (
            <p role="alert" className="px-5 pb-4 text-body text-destructive-foreground">
              {error}
            </p>
          ) : null}
          <AlertDialogFooter>
            <Button variant="secondary" disabled={pending} onClick={() => setOpen(false)}>
              <T>Cancel</T>
            </Button>
            <Button disabled={pending} onClick={() => void submit()}>
              {pending ? <T>Clearing…</T> : <T>Clear handoff</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
