import {
  captainTaskActivityMs,
  captainTaskDetail,
  captainThreadTaskStatus,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";
import {
  captainAssignmentState,
  captainAssignmentStateLabel,
  captainAssignmentTaskStatus,
  captainOverviewAssignments,
  type CaptainAssignmentCard,
  type CaptainAssignmentIndex,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { relativeTime } from "../../lib/time";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";
import { CAPTAIN_TASK_STATUS_LABELS } from "./captainLabels";
import type { CaptainOverviewRow } from "./captainOverview";
import { CaptainTaskRing } from "./CaptainTaskRing";
import { useAssignmentThreadTargets } from "./useAssignmentThreadTargets";

const FINISHED_PER_CAPTAIN = 3;

export type OverviewTask =
  | { readonly captainRow: CaptainOverviewRow; readonly thread: EnvironmentThreadShell }
  | { readonly captainRow: CaptainOverviewRow; readonly assignment: CaptainAssignmentCard };

export function captainOverviewTasks(
  rows: ReadonlyArray<CaptainOverviewRow>,
  assignments: CaptainAssignmentIndex | null,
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
  const inFlight: OverviewTask[] = [];
  const finished: OverviewTask[] = [];
  for (const { captainRow, overview } of tracked) {
    if (overview === null) {
      for (const thread of [...captainRow.activity.children].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      ))
        inFlight.push({ captainRow, thread });
    } else {
      for (const assignment of overview.inFlight) inFlight.push({ captainRow, assignment });
      for (const assignment of overview.finished) finished.push({ captainRow, assignment });
    }
  }
  return { inFlight, finished };
}

export function overviewTaskKey(task: OverviewTask) {
  const { environment, captain } = task.captainRow;
  return "thread" in task
    ? `${environment.environmentId}:${task.thread.id}`
    : `${environment.environmentId}:${captain.id}:${task.assignment.cardKey}`;
}

function TaskRow(props: {
  readonly name: string;
  readonly title: string;
  readonly status: CaptainTaskStatus;
  /** A durable assignment state, which says more than the task status. */
  readonly stateLabel?: string;
  readonly detail: string | null;
  readonly activityMs: number;
  readonly nowMs: number;
  readonly onOpen: (() => void) | null;
}) {
  const m = useMessages();
  const status = props.stateLabel ?? m(CAPTAIN_TASK_STATUS_LABELS[props.status]);
  const elapsed = relativeTime(new Date(props.activityMs).toISOString(), props.nowMs, m);
  return (
    <Pressable
      accessible
      accessibilityRole={props.onOpen === null ? "text" : "button"}
      accessibilityLabel={[props.title, props.name, status, props.detail]
        .filter(Boolean)
        .join(", ")}
      disabled={props.onOpen === null}
      onPress={props.onOpen ?? undefined}
      className="min-h-14 flex-row items-center gap-3 rounded-xl px-2 py-2 active:bg-subtle"
    >
      <CaptainTaskRing status={props.status} />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="font-t3-medium text-sm text-foreground" numberOfLines={2}>
          {props.title}
        </Text>
        <Text className="text-xs text-foreground-muted" numberOfLines={2}>
          {[props.name, status, props.detail].filter(Boolean).join(" · ")}
        </Text>
      </View>
      <Text className="text-xs text-foreground-muted">{elapsed}</Text>
    </Pressable>
  );
}

function AssignmentRow(props: {
  readonly captainRow: CaptainOverviewRow;
  readonly assignment: CaptainAssignmentCard;
  readonly nowMs: number;
}) {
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
  return (
    <TaskRow
      name={captain.name}
      title={assignment.title}
      status={captainAssignmentTaskStatus(state)}
      stateLabel={captainAssignmentStateLabel(state, m)}
      detail={null}
      activityMs={Date.parse(assignment.updatedAt) || props.nowMs}
      nowMs={props.nowMs}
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
}) {
  const navigation = useNavigation();
  const { task, nowMs } = props;
  if ("assignment" in task) return <AssignmentRow {...task} nowMs={nowMs} />;

  const { thread } = task;
  const status = captainThreadTaskStatus(thread);
  return (
    <TaskRow
      name={task.captainRow.captain.name}
      title={thread.title}
      status={status}
      detail={captainTaskDetail({ status, thread })}
      activityMs={captainTaskActivityMs({ status, thread })}
      nowMs={nowMs}
      onOpen={() =>
        navigation.dispatch(
          StackActions.push("Thread", { environmentId: thread.environmentId, threadId: thread.id }),
        )
      }
    />
  );
}
