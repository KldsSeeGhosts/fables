import { useAtomValue } from "@effect/atom-react";
import {
  createDuetReasoningHeadingAtom,
  selectDuetActivity,
  type DuetActivityIcon,
} from "@t3tools/client-runtime/state/duet-activity";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { isOrchestrationV2WorkActive, type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useEnvironment } from "~/state/environments";
import { useQuietThreadProjection, useQuietThreadShell } from "~/state/entities";
import { environmentThreadDetails } from "~/state/threads";

import {
  advanceDuetLiveStatus,
  initialDuetLiveStatusMachine,
  resolveDuetActivityStep,
  duetTurnFailed,
  resolveDuetOrbState,
  type DuetLiveStatusInput,
  type DuetLiveStatusMachine,
  type DuetLiveStatusOutput,
} from "./duetStatus.logic";

const reasoningHeadingAtom = createDuetReasoningHeadingAtom(environmentThreadDetails);
const emptyHeadingAtom = Atom.make<string | null>(null);

const hiddenLiveOutput: DuetLiveStatusOutput = {
  visible: false,
  label: "",
  icon: null,
  outgoing: null,
  celebrating: false,
};

function createDuetLiveStatusStore() {
  let machine: DuetLiveStatusMachine = initialDuetLiveStatusMachine;
  let output = hiddenLiveOutput;
  let input: DuetLiveStatusInput | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const evaluate = () => {
    if (input === null) return;
    clearTimer();
    const step = advanceDuetLiveStatus(machine, input, Date.now());
    machine = step.machine;
    output = step.output;
    if (step.wakeAt !== null) {
      timer = setTimeout(evaluate, Math.max(0, step.wakeAt - Date.now()));
    }
    emit();
  };

  return {
    update(next: DuetLiveStatusInput) {
      input = next;
      evaluate();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot() {
      return output;
    },
    dispose() {
      clearTimer();
      listeners.clear();
    },
  };
}

type DuetLiveStatusStore = ReturnType<typeof createDuetLiveStatusStore>;

function useDuetLiveStatus(
  resetKey: string,
  visible: boolean,
  retainOnHide: boolean,
  label: string,
  icon: DuetActivityIcon | null,
  waiting: boolean,
): DuetLiveStatusOutput {
  const [owned, setOwned] = useState<{ key: string; store: DuetLiveStatusStore }>(() => ({
    key: resetKey,
    store: createDuetLiveStatusStore(),
  }));
  if (owned.key !== resetKey) setOwned({ key: resetKey, store: createDuetLiveStatusStore() });
  const { store } = owned;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the timer-backed label machine in step with the thread's status input while mounted
  useEffect(() => {
    store.update({ visible, retainOnHide, label, icon, waiting });
  }, [store, visible, retainOnHide, label, icon, waiting]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the label machine's timer when the header status unmounts
  useEffect(() => () => store.dispose(), [store]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** A Duet thread's orb state and stabilized live label. */
export function useDuetThreadStatus(threadRef: ScopedThreadRef) {
  const messages = useMessages();
  const shell = useQuietThreadShell(threadRef);
  const detail = useQuietThreadProjection(threadRef);
  const environment = useEnvironment(threadRef.environmentId);

  const projection = detail?.projection ?? null;
  const activeChildren = (projection?.subagents ?? []).filter((task) =>
    isOrchestrationV2WorkActive(task.status),
  );
  const backgroundTasks = shell?.pendingBackgroundTasks ?? [];
  const attention =
    (shell?.hasPendingApprovals === true ? 1 : 0) +
    (shell?.hasPendingUserInput === true ? 1 : 0) +
    (shell?.pendingSubagentRequest !== null && shell?.pendingSubagentRequest !== undefined
      ? 1
      : 0) +
    activeChildren.filter((task) => task.status === "waiting").length;
  const connected = environment === null || environment.connection.phase === "connected";
  const runtimeActive = shell !== null && threadRuntimeIsActive(shell.runtime);
  const state = resolveDuetOrbState({
    connected,
    runtimeActive,
    backgroundTasks: backgroundTasks.length,
    attention,
    activeChildren: activeChildren.length,
    failed: duetTurnFailed(shell?.latestRun),
  });
  const runtimePhase = shell?.runtime?.status ?? null;
  const runId = shell?.runtime?.activeRunId ?? null;
  const activity = selectDuetActivity(projection, {
    runId,
    blockedOnThreadWait: shell?.blockedOnThreadWait,
    hasPendingApprovals: shell?.hasPendingApprovals === true,
    hasPendingUserInput: shell?.hasPendingUserInput === true,
    pendingRequestId: shell?.pendingRequestId,
    pendingChildRequest: shell?.pendingSubagentRequest,
    backgroundTasks,
  });
  const reasoningHeading = useAtomValue(
    state === "working" &&
      runId !== null &&
      activity.activeTurnItem === null &&
      activity.waitingOnSolo === null
      ? reasoningHeadingAtom(threadRef, runId)
      : emptyHeadingAtom,
  );
  const { label, icon } = resolveDuetActivityStep(
    {
      state,
      runtimePhase,
      ...activity,
      reasoningHeading,
      activeChildren: activeChildren.length,
      backgroundTasks,
    },
    messages,
  );
  const live = useDuetLiveStatus(
    `${threadRef.environmentId}:${threadRef.threadId}`,
    state === "working" || state === "waiting",
    state === "idle",
    label,
    icon,
    state === "waiting",
  );

  return {
    state,
    liveLabel: live.label,
    liveVisible: live.visible,
    liveIcon: live.icon,
    liveOutgoing: live.outgoing,
    celebrating: live.celebrating,
  };
}
