import {
  captainAssignmentCanClearPeerHandoff,
  captainPeerAssignmentMessageId,
  type CaptainAssignmentCard,
} from "@t3tools/client-runtime/state/captains";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export function CaptainPeerHandoffClearAction({
  assignment,
}: {
  readonly assignment: CaptainAssignmentCard;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(
    assignment.ownerEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const dismiss = useAtomCommand(serverEnvironment.captainPeerDismiss, {
    label: "duet clear handoff",
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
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
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const result = await dismiss({
      environmentId: assignment.ownerEnvironmentId,
      input: { threadId: sourceThreadId, id: messageId },
    });
    inFlight.current = false;
    setBusy(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    Dialog.alert(gt`Could not clear the handoff.`, String(squashAtomCommandFailure(result)));
  };

  const confirm = () => {
    if (inFlight.current) return;
    Dialog.confirm({
      title: gt`Clear this handoff?`,
      message: gt`This removes the handoff from Waiting to start and cancels it if it is still queued. Work that already started is not cancelled. The handoff stays in history.`,
      confirmText: gt`Clear handoff`,
      onConfirm: () => void submit(),
    });
  };

  return (
    <Button
      label={gt`Clear`}
      accessibilityLabel={gt`Clear handoff`}
      tone="text"
      size="compact"
      disabled={busy}
      loading={busy}
      onPress={confirm}
    />
  );
}
