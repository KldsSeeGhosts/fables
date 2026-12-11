import { duetRowStatus, type DuetRowStatus } from "@t3tools/client-runtime/state/captains";
import {
  createDuetReasoningHeadingAtom,
  presentDuetActivity,
  selectDuetActivity,
  type DuetActivityPresentation,
} from "@t3tools/client-runtime/state/duet-activity";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  threadRuntimeIsActive,
  type EnvironmentThread,
  type EnvironmentThreadShell,
  type EnvironmentThreadStructure,
  type ThreadStructure,
} from "@t3tools/client-runtime/state/models";
import {
  deriveLatestThreadRun,
  deriveThreadStructureRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import { isOrchestrationV2WorkActive, type RunId, type ScopedThreadRef } from "@t3tools/contracts";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { mFallback, msg, plural, part } from "gt-react-native";

export type DuetConversationStatusKind = DuetRowStatus | "archived" | "offline";

type ConversationStatus = {
  readonly kind: DuetConversationStatusKind;
  readonly activity: DuetActivityPresentation | null;
};

type ConversationActivity = ConversationStatus & {
  readonly kind: Exclude<DuetConversationStatusKind, "offline">;
};

function conversationActivity(
  shell: EnvironmentThreadShell | null,
  projection: ThreadStructure | null,
  lastVisitedAt: DateTime.Utc | null,
  getReasoningHeading: (runId: RunId) => string | null,
): ConversationActivity {
  if (shell?.archivedAt != null || projection?.thread.archivedAt != null) {
    return { kind: "archived", activity: null };
  }
  const latestRun =
    shell?.latestRun ?? (projection === null ? null : deriveLatestThreadRun(projection));
  const runtime =
    shell?.runtime ?? (projection === null ? null : deriveThreadStructureRuntime(projection));
  const backgroundTasks =
    shell?.pendingBackgroundTasks ??
    (projection === null
      ? []
      : derivePendingBackgroundWork({
          latestRun: projection.runs.findLast((run) => run.id === latestRun?.runId),
          providerThreads: projection.providerThreads,
          turnItems: projection.turnItems,
          activeProviderThreadId: projection.thread.activeProviderThreadId,
          runs: projection.runs,
          pullRequests: projection.thread.pullRequests,
        }));
  const pendingRequests = shell === null ? projection?.runtimeRequests : undefined;
  const hasPendingApprovals =
    shell?.hasPendingApprovals ??
    pendingRequests?.some(
      (request) =>
        request.status === "pending" &&
        request.kind !== "user_input" &&
        request.kind !== "auth_refresh",
    ) ??
    false;
  const hasPendingUserInput =
    shell?.hasPendingUserInput ??
    pendingRequests?.some(
      (request) => request.status === "pending" && request.kind === "user_input",
    ) ??
    false;
  const pendingSubagentRequest = shell?.pendingSubagentRequest ?? null;

  let activeChildren = 0;
  let childWaiting = false;
  for (const child of projection?.subagents ?? []) {
    if (isOrchestrationV2WorkActive(child.status)) activeChildren++;
    if (child.status === "waiting") childWaiting = true;
  }
  const kind = duetRowStatus({
    primary: {
      hasPendingApprovals,
      hasPendingUserInput,
      pendingSubagentRequest,
      latestRun,
      lastVisitedAt:
        shell?.lastVisitedAt ?? (lastVisitedAt === null ? null : DateTime.formatIso(lastVisitedAt)),
    },
    attention: Number(
      hasPendingApprovals || hasPendingUserInput || pendingSubagentRequest != null || childWaiting,
    ),
    working: threadRuntimeIsActive(runtime) || activeChildren > 0 || backgroundTasks.length > 0,
  });
  if (kind !== "working" && kind !== "approval" && kind !== "input") {
    return { kind, activity: null };
  }
  const runId = runtime?.activeRunId ?? null;
  const activity = selectDuetActivity(projection, {
    runId,
    blockedOnThreadWait: shell?.blockedOnThreadWait,
    hasPendingApprovals,
    hasPendingUserInput,
    pendingRequestId: shell?.pendingRequestId,
    pendingChildRequest: pendingSubagentRequest,
    backgroundTasks,
  });
  if (kind !== "working" && !activity.pendingApproval && !activity.pendingQuestion) {
    return { kind, activity: null };
  }
  return {
    kind,
    activity: presentDuetActivity({
      ...activity,
      reasoningHeading:
        kind === "working" &&
        runId !== null &&
        activity.activeTurnItem === null &&
        activity.waitingOnSolo === null
          ? getReasoningHeading(runId)
          : null,
      runtimePhase: runtime?.status ?? null,
      activeChildren,
      backgroundTasks,
    }),
  };
}

export function createDuetConversationActivityAtom(input: {
  readonly quietThreadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly threadAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThread | null>;
  readonly quietThreadAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadStructure | null>;
  readonly lastVisitedAtAtom: (ref: ScopedThreadRef) => Atom.Atom<DateTime.Utc | null>;
}) {
  const reasoningHeadingAtom = createDuetReasoningHeadingAtom(input);
  const family = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const shell = get(input.quietThreadShellAtom(ref));
      const projection = get(input.quietThreadAtom(ref))?.projection ?? null;
      const lastVisitedAt = shell === null ? get(input.lastVisitedAtAtom(ref)) : null;
      return conversationActivity(shell, projection, lastVisitedAt, (runId) =>
        get(reasoningHeadingAtom(ref, runId)),
      );
    }).pipe(
      Atom.withEquality<ConversationActivity>(
        (previous, next) =>
          previous.kind === next.kind &&
          (previous.activity === next.activity ||
            (previous.activity !== null &&
              next.activity !== null &&
              previous.activity.icon === next.activity.icon &&
              mFallback(previous.activity.message) === mFallback(next.activity.message))),
      ),
    );
  });
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}

export function resolveDuetConversationStatus(input: {
  readonly thread: ConversationActivity;
  readonly connected: boolean;
  readonly captainArchived: boolean;
  readonly workingSolos: number;
  readonly solosNeedingInput: number;
}): ConversationStatus {
  if (!input.connected) return { kind: "offline", activity: null };
  if (input.captainArchived || input.thread.kind === "archived")
    return { kind: "archived", activity: null };
  if (input.thread.kind === "approval" || input.thread.kind === "input") return input.thread;
  if (input.solosNeedingInput > 0) return { kind: "input", activity: null };

  const { workingSolos, thread } = input;
  if (workingSolos > 0 && thread.kind !== "working") {
    return {
      kind: "working",
      activity: {
        message: msg`${plural({ count: workingSolos }, { one: part`Working on ${{ count: workingSolos }} Solo`, other: part`Working on ${{ count: workingSolos }} Solos` })}`,
        icon: "agent",
      },
    };
  }
  return thread;
}
