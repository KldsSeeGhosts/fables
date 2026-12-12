import { useAtomValue } from "@effect/atom-react";
import { useViewabilityAmount } from "@legendapp/list/react-native";
import { useState, type ReactNode } from "react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  captainSubagentTaskStatus,
  captainTaskActivityMs,
  captainTaskDetail,
  captainThreadTaskStatus,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";
import {
  captainAssignmentCanClearPeerHandoff,
  captainAssignmentState,
  captainAssignmentStateLabel,
  captainAssignmentTaskStatus,
  captainOverviewAssignments,
  captainOverviewTaskState,
  captainOverviewWork,
  captainRecentlyFinishedTasks,
  type CaptainAssignmentCard,
  type CaptainAssignmentIndex,
  type CaptainOverviewTask,
  type CaptainOverviewWork,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import {
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ThreadId,
} from "@t3tools/contracts";
import { StackActions, useNavigation } from "@react-navigation/native";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { relativeTime } from "../../lib/time";
import { useEnvironmentServerConfig } from "../../state/entities";
import { cn } from "../../lib/cn";
import { useLinkedThreadReach } from "../../state/linkedThread";
import { environmentThreadDetails } from "../../state/threads";
import { subagentThreadTarget } from "@t3tools/client-runtime/state/thread-subagents";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";
import { CAPTAIN_TASK_STATUS_LABELS } from "./captainLabels";
import { CaptainPeerHandoffClearAction } from "./CaptainPeerHandoffClearAction";
import type { CaptainOverviewRow } from "./captainOverview";
import { SoloMoon } from "./SoloMoon";
import { useAssignmentThreadTargets } from "./useAssignmentThreadTargets";

const DETAILED_CAPTAINS = 3;
const FINISHED_PER_CAPTAIN = 3;
const NO_SUBAGENTS: ReadonlyArray<OrchestrationV2Subagent> = [];

const overviewDelegationsAtom = Atom.family((key: string) => {
  const targets = JSON.parse(key) as ReadonlyArray<readonly [EnvironmentId, ThreadId]>;
  return Atom.make((get) =>
    targets.map(
      ([environmentId, threadId]) =>
        get(environmentThreadDetails.quietThreadAtom(scopeThreadRef(environmentId, threadId)))
          ?.projection.subagents ?? NO_SUBAGENTS,
    ),
  ).pipe(
    Atom.withEquality<ReadonlyArray<ReadonlyArray<OrchestrationV2Subagent>>>((a, b) =>
      a.every((tasks, index) => tasks === b[index]),
    ),
    Atom.setIdleTTL(0),
  );
});

export type OverviewTask =
  | { readonly captainRow: CaptainOverviewRow; readonly thread: EnvironmentThreadShell }
  | { readonly captainRow: CaptainOverviewRow; readonly subagent: OrchestrationV2Subagent }
  | { readonly captainRow: CaptainOverviewRow; readonly assignment: CaptainAssignmentCard };

export function useCaptainOverviewTasks(
  rows: ReadonlyArray<CaptainOverviewRow>,
  assignments: CaptainAssignmentIndex | null,
  connected: ReadonlySet<EnvironmentId>,
  visible: boolean,
) {
  const tracked = rows.map((captainRow) => ({
    captainRow,
    overview: captainOverviewAssignments(
      assignments,
      captainRow.environment.environmentId,
      captainRow.captain.id,
      FINISHED_PER_CAPTAIN,
    ),
  }));
  // Servers without assignment summaries keep the shell and delegation view.
  const detailed = tracked
    .filter(
      ({ captainRow, overview }) =>
        overview === null && connected.has(captainRow.environment.environmentId),
    )
    .map(({ captainRow }) => captainRow)
    .sort(
      (a, b) =>
        Number(b.captain.kind === "chorus") - Number(a.captain.kind === "chorus") ||
        Number(b.activity.attention > 0) - Number(a.activity.attention > 0) ||
        Number(b.activity.working) - Number(a.activity.working) ||
        b.captain.updatedAt.localeCompare(a.captain.updatedAt),
    )
    .slice(0, DETAILED_CAPTAINS);
  const delegations = useAtomValue(
    overviewDelegationsAtom(
      JSON.stringify(
        visible
          ? detailed.map(({ environment, captain }) => [
              environment.environmentId,
              captain.primaryThreadId,
            ])
          : [],
      ),
    ),
  );
  const works = new Map<CaptainOverviewRow, CaptainOverviewWork>();
  const finished: OverviewTask[] = [];
  for (const { captainRow, overview } of tracked) {
    const detailIndex = detailed.indexOf(captainRow);
    works.set(
      captainRow,
      captainOverviewWork({
        primary: captainRow.activity.primary,
        children: captainRow.activity.children,
        assignments: overview?.inFlight ?? null,
        delegations: detailIndex < 0 ? NO_SUBAGENTS : (delegations[detailIndex] ?? NO_SUBAGENTS),
      }),
    );
    for (const assignment of overview?.finished ?? []) finished.push({ captainRow, assignment });
  }
  detailed.forEach((captainRow, index) => {
    const tasks = delegations[index] ?? NO_SUBAGENTS;
    for (const subagent of captainRecentlyFinishedTasks(tasks, FINISHED_PER_CAPTAIN)) {
      finished.push({ captainRow, subagent });
    }
  });
  return { works, finished };
}

export function overviewTaskKey(task: OverviewTask | OverviewWorkTask) {
  const { environment, captain } = task.captainRow;
  if ("task" in task) return overviewTaskKey({ captainRow: task.captainRow, ...task.task });
  return "thread" in task
    ? `${environment.environmentId}:${task.thread.id}`
    : "assignment" in task
      ? `${environment.environmentId}:${captain.id}:${task.assignment.cardKey}`
      : `${environment.environmentId}:${captain.id}:${task.subagent.id}`;
}

function TaskRow(props: {
  /** The owning Duet for flat lists; grouped rows leave it to their heading. */
  readonly name: string | null;
  readonly title: string;
  /** The linked machine the task runs on, when it is not the Duet's own. */
  readonly machine?: string | null | undefined;
  readonly status: CaptainTaskStatus;
  /** The Solo's provider driver; null draws the neutral moon. */
  readonly driver: string | null | undefined;
  /** A durable assignment state, which says more than the task status. */
  readonly stateLabel?: string | undefined;
  readonly detail: string | null;
  readonly activityMs: number;
  readonly nowMs: number;
  readonly visible: boolean;
  readonly action?: ReactNode;
  readonly onOpen: (() => void) | null;
}) {
  const [inViewport, setInViewport] = useState(false);
  useViewabilityAmount((token) => setInViewport(token.sizeVisible > 0));
  const m = useMessages();
  const status = props.stateLabel ?? m(CAPTAIN_TASK_STATUS_LABELS[props.status]);
  const elapsed = relativeTime(new Date(props.activityMs).toISOString(), props.nowMs, m);
  return (
    <View className={props.action === undefined ? undefined : "flex-row items-center pr-2"}>
      <Pressable
        accessible
        accessibilityRole={props.onOpen === null ? "text" : "button"}
        accessibilityLabel={[props.title, props.name, status, elapsed, props.machine, props.detail]
          .filter(Boolean)
          .join(", ")}
        disabled={props.onOpen === null}
        onPress={props.onOpen ?? undefined}
        className={cn(
          props.name === null
            ? "ml-8 min-h-[44px] flex-row items-start gap-2.5 rounded-xl px-2 py-1.5 active:bg-subtle"
            : "min-h-14 flex-row items-center gap-3 rounded-xl px-2 py-2 active:bg-subtle",
          props.action !== undefined && "min-w-0 flex-1",
        )}
      >
        <SoloMoon
          driver={props.driver}
          state={soloMoonState(props.status)}
          size={props.name === null ? 20 : 28}
          disc
          active={props.visible && inViewport}
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-t3-medium text-sm text-foreground" numberOfLines={3}>
            {props.title}
          </Text>
          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
            {[props.name, status, props.machine, props.detail].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <Text className="text-xs text-foreground-muted">{elapsed}</Text>
      </Pressable>
      {props.action === undefined ? null : <View className="justify-center">{props.action}</View>}
    </View>
  );
}

/** How a row reads: flat with its Duet's name, or grouped under its Duet with a machine. */
interface RowPresentation {
  readonly grouped?: boolean;
  /** A state word that says more than the task status, such as Accepted. */
  readonly stateLabel?: string | undefined;
  readonly machineLabel?: ((environmentId: EnvironmentId) => string | undefined) | undefined;
}

function DelegationRow(
  props: RowPresentation & {
    readonly captainRow: CaptainOverviewRow;
    readonly subagent: OrchestrationV2Subagent;
    readonly nowMs: number;
    readonly visible: boolean;
  },
) {
  const navigation = useNavigation();
  const gt = useGT();
  const openLinked = useOpenLinkedThreadRead();
  const { captain, environment } = props.captainRow;
  const { subagent } = props;
  const reach = useLinkedThreadReach(environment.environmentId, [subagent]);
  const target = subagentThreadTarget(
    subagent,
    environment.environmentId,
    reach.ownConnection,
    reach.isLinked,
  );
  const status = captainSubagentTaskStatus(subagent);
  const title = subagent.title ?? subagent.remoteChild?.title ?? gt`Subagent`;
  const detail = captainTaskDetail({ status, subagent });
  return (
    <TaskRow
      name={props.grouped ? null : captain.name}
      title={title}
      status={status}
      driver={subagent.driver}
      stateLabel={props.stateLabel}
      machine={props.grouped ? subagent.remoteChild?.label : null}
      detail={props.grouped ? detail : (detail ?? subagent.remoteChild?.label ?? null)}
      activityMs={captainTaskActivityMs({ status, subagent })}
      nowMs={props.nowMs}
      visible={props.visible}
      onOpen={
        target === null
          ? null
          : () => {
              if (target.linked) openLinked(target, target.linked, title);
              else
                navigation.dispatch(
                  StackActions.push("Thread", {
                    environmentId: target.environmentId,
                    threadId: target.threadId,
                  }),
                );
            }
      }
    />
  );
}

function AssignmentRow(
  props: RowPresentation & {
    readonly captainRow: CaptainOverviewRow;
    readonly assignment: CaptainAssignmentCard;
    readonly nowMs: number;
    readonly visible: boolean;
  },
) {
  const navigation = useNavigation();
  const m = useMessages();
  const openLinked = useOpenLinkedThreadRead();
  const { captain, environment } = props.captainRow;
  const { assignment } = props;
  const thread =
    assignment.threadId === null
      ? null
      : { environmentId: assignment.environmentId, threadId: assignment.threadId };
  const target = useAssignmentThreadTargets(environment.environmentId, [thread])(thread);
  const state = captainAssignmentState(assignment);
  const remote = assignment.environmentId !== environment.environmentId;
  return (
    <TaskRow
      name={props.grouped ? null : captain.name}
      title={assignment.title}
      status={captainAssignmentTaskStatus(state)}
      driver={null}
      stateLabel={captainAssignmentStateLabel(state, m)}
      machine={remote ? props.machineLabel?.(assignment.environmentId) : null}
      detail={null}
      activityMs={Date.parse(assignment.updatedAt) || props.nowMs}
      nowMs={props.nowMs}
      visible={props.visible}
      action={
        captainAssignmentCanClearPeerHandoff(assignment) ? (
          <CaptainPeerHandoffClearAction assignment={assignment} />
        ) : undefined
      }
      onOpen={
        target === null
          ? null
          : () => {
              if (target.linked) openLinked(target, target.linked, assignment.title);
              else
                navigation.dispatch(
                  StackActions.push("Thread", {
                    environmentId: target.environmentId,
                    threadId: target.threadId,
                  }),
                );
            }
      }
    />
  );
}

export function CaptainOverviewTaskRow(props: {
  readonly task: OverviewTask;
  readonly nowMs: number;
  readonly visible: boolean;
}) {
  const { task, nowMs, visible } = props;
  if ("subagent" in task) return <DelegationRow {...task} nowMs={nowMs} visible={visible} />;
  if ("assignment" in task) return <AssignmentRow {...task} nowMs={nowMs} visible={visible} />;
  return <ThreadTaskRow {...task} nowMs={nowMs} visible={visible} />;
}

/** One open task under its Duet's heading on the overview. */
export type OverviewWorkTask = {
  readonly captainRow: CaptainOverviewRow;
  readonly task: CaptainOverviewTask;
};

export function CaptainOverviewWorkRow(props: {
  readonly work: OverviewWorkTask;
  readonly machineLabel: (environmentId: EnvironmentId) => string | undefined;
  readonly nowMs: number;
  readonly visible: boolean;
}) {
  const m = useMessages();
  const { captainRow, task } = props.work;
  const state = captainOverviewTaskState(task);
  const presentation = {
    grouped: true,
    stateLabel: state === null ? undefined : captainAssignmentStateLabel(state, m),
    machineLabel: props.machineLabel,
    nowMs: props.nowMs,
    visible: props.visible,
  };
  if ("subagent" in task)
    return <DelegationRow captainRow={captainRow} subagent={task.subagent} {...presentation} />;
  if ("assignment" in task)
    return <AssignmentRow captainRow={captainRow} assignment={task.assignment} {...presentation} />;
  return <ThreadTaskRow captainRow={captainRow} thread={task.thread} {...presentation} />;
}

function ThreadTaskRow(
  props: RowPresentation & {
    readonly captainRow: CaptainOverviewRow;
    readonly thread: EnvironmentThreadShell;
    readonly nowMs: number;
    readonly visible: boolean;
  },
) {
  const navigation = useNavigation();
  const { thread, nowMs } = props;
  const status = captainThreadTaskStatus(thread);
  const driver =
    useEnvironmentServerConfig(thread.environmentId)?.providers.find(
      (provider) => provider.instanceId === thread.providerInstanceId,
    )?.driver ?? thread.providerInstanceId;
  const remote = thread.environmentId !== props.captainRow.environment.environmentId;
  return (
    <TaskRow
      name={props.grouped ? null : props.captainRow.captain.name}
      title={thread.title}
      status={status}
      driver={driver}
      stateLabel={props.stateLabel}
      machine={remote ? props.machineLabel?.(thread.environmentId) : null}
      detail={captainTaskDetail({ status, thread })}
      activityMs={captainTaskActivityMs({ status, thread })}
      nowMs={nowMs}
      visible={props.visible}
      onOpen={() =>
        navigation.dispatch(
          StackActions.push("Thread", { environmentId: thread.environmentId, threadId: thread.id }),
        )
      }
    />
  );
}
