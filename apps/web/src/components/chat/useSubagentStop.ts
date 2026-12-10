import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

import { toastManager } from "../ui/toast";
import type { PanelSubagentStopTarget } from "./threadSubagentsPanel.logic";

/** Stops a subagent, Solo or workflow, one at a time, as the Solos panel's red square does. */
export function useSubagentStop(environmentId: EnvironmentId, isDuet: boolean) {
  const gt = useGT();
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const stopWorkflow = useAtomCommand(orchestrationEnvironment.stopWorkflow);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateWorkflow = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(environmentId),
  );
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const stop = async (stopKey: string, target: PanelSubagentStopTarget) => {
    if (stoppingId !== null) return;
    setStoppingId(stopKey);
    const result =
      target.kind === "workflow"
        ? await stopWorkflow({ environmentId, input: target.input })
        : await interruptTurn({ environmentId, input: target.input });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title:
          target.kind === "workflow"
            ? gt`Could not stop workflow`
            : isDuet
              ? gt`Could not stop Solo`
              : gt`Could not stop subagent`,
      });
    }
  };
  return { stoppingId, canOperate, canOperateWorkflow, stop };
}
