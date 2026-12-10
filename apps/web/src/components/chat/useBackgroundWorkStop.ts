import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
  type BackgroundWorkStopRequest,
  isBackgroundWorkStopPending,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type OrchestrationV2PendingBackgroundTask,
  type ThreadId,
} from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";
import { useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

/**
 * Stops a thread's background work by interrupting it, the chat's wait-row Stop. The interrupt
 * stops all of it at once; the Stop stays pending until those tasks leave the list.
 */
export function useBackgroundWorkStop(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly onError: (threadId: ThreadId, message: string) => void;
}) {
  const m = useMessages();
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const [requests, setRequests] = useState<Record<string, BackgroundWorkStopRequest | undefined>>(
    {},
  );
  const threadKey = `${input.environmentId}:${input.threadId}`;
  const request = requests[threadKey] ?? null;
  const stopping = isBackgroundWorkStopPending(
    request,
    threadKey,
    input.tasks,
    useDeadlinePassed(request?.retryAt ?? null),
  );
  const stop = async () => {
    const { environmentId, threadId } = input;
    if (
      stopping ||
      threadId === null ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const next: BackgroundWorkStopRequest = {
      threadKey,
      taskIds: input.tasks.map((task) => task.taskId),
      retryAt: null,
    };
    setRequests((current) => ({ ...current, [threadKey]: next }));
    const result = await interruptThreadTurn({ environmentId, input: { threadId } });
    setRequests((current) =>
      current[threadKey] !== next
        ? current
        : {
            ...current,
            [threadKey]:
              result._tag === "Failure"
                ? undefined
                : { ...next, retryAt: Date.now() + BACKGROUND_WORK_STOP_RETRY_AFTER_MS },
          },
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      input.onError(
        threadId,
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("Failed to stop background work.")),
      );
    }
  };
  return { stopping, stop };
}
