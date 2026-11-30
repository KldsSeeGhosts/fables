import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { m as resolveMessage } from "~/i18n/messages";
import { CalendarClockIcon, PlayIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScheduledTask,
  type ThreadId,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { Switch } from "../ui/switch";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { useClientSettings } from "../../hooks/useSettings";
import { ScheduledRelativeLabel } from "../settings/ScheduledTasksSettings";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

import { readEnvironmentScope } from "../../state/session";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS } from "./threadDetailsPanelStyles";
import { StatusDot, type StatusDotTone } from "../ui/status-dot";

function reportFailure(title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: thrownErrorMessage(error, resolveMessage) ?? String(error),
    }),
  );
}

function taskScheduleLine(
  task: ScheduledTask,
  timestampFormat: TimestampFormat,
  timeZone: string | undefined,
  resolve: typeof resolveMessage,
) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="truncate">
        {scheduleLabel(task.schedule, timestampFormat, timeZone, task.nextRunAt, resolve)}
      </span>
      {task.blockedByPolicy !== undefined ? (
        <span className="truncate">{task.blockedByPolicy}</span>
      ) : task.enabled && task.nextRunAt !== null ? (
        <span className="shrink-0">
          <T>
            next <ScheduledRelativeLabel value={task.nextRunAt} />
          </T>
        </span>
      ) : task.enabled ? null : (
        <span className="shrink-0">
          <T context="automation state">paused</T>
        </span>
      )}
    </span>
  );
}

const STATUS_DOT_TONE: Record<ScheduledTask["lastRunStatus"], StatusDotTone> = {
  never: "neutral",
  running: "info",
  succeeded: "success",
  failed: "danger",
};

export function ThreadAutomationsPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** "profile" nests the list in the Duet profile and explains an empty list instead of hiding. */
  readonly presentation?: "card" | "profile";
  readonly unavailable?: boolean;
  readonly archived?: boolean;
}) {
  const profile = props.presentation === "profile";
  const hasOperatePermission = useAtomValue(
    serverEnvironment.runScheduledTaskNow.permissionAtom(props.environmentId),
  );
  const canOperate = hasOperatePermission && !props.unavailable;
  const tasksQuery = useEnvironmentQuery(
    props.unavailable
      ? null
      : serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} }),
    useMessages(),
  );
  const setTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "thread automation toggle",
  });
  const runTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "thread automation run now",
  });
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const navigate = useNavigate();
  const gt = useGT();
  const m = useMessages();
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const boundTasks = (tasksQuery.data?.tasks ?? []).filter(
    (task) => task.threadId === props.threadId,
  );

  if (!profile && boundTasks.length === 0 && tasksQuery.error === null) return null;

  const nextRun = boundTasks
    .filter((task) => task.enabled && task.nextRunAt !== null)
    .map((task) => task.nextRunAt!)
    .sort()[0];

  const toggleEnabled = async (task: ScheduledTask, enabled: boolean) => {
    if (
      !canOperate ||
      busyTaskId !== null ||
      !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    setBusyTaskId(task.id);
    const result = await setTaskEnabled({
      environmentId: props.environmentId,
      input: { id: task.id, enabled },
    });
    setBusyTaskId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt("Could not update automation"), squashAtomCommandFailure(result));
    }
  };

  const canRunProfileTask = (task: ScheduledTask) =>
    !props.archived && task.blockedByPolicy === undefined && task.lastRunStatus !== "running";

  const runNow = async (task: ScheduledTask) => {
    if (
      !canOperate ||
      (profile && !canRunProfileTask(task)) ||
      busyTaskId !== null ||
      !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    setBusyTaskId(task.id);
    const result = await runTaskNow({
      environmentId: props.environmentId,
      input: { id: task.id },
    });
    setBusyTaskId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt("Could not run automation"), squashAtomCommandFailure(result));
    }
  };

  const openSettings = () =>
    void navigate({
      to: "/settings/scheduled-tasks",
      search: { environmentId: props.environmentId },
    });
  const rows = (
    <>
      <div className="max-h-[13.5rem] overflow-x-hidden overflow-y-auto">
        {boundTasks.map((task) => (
          <div key={task.id} className={`${THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS} min-h-9`}>
            <ThreadDetailsControl
              className="min-w-0 flex-1"
              multiline
              aria-label={
                profile && !canOperate
                  ? gt("View {title}", { title: task.title })
                  : gt("Edit {title}", { title: task.title })
              }
              onClick={() =>
                void navigate({
                  to: "/settings/scheduled-tasks",
                  search: { environmentId: props.environmentId, taskId: task.id },
                })
              }
            >
              <span className="relative shrink-0">
                <CalendarClockIcon className="size-4 text-muted-foreground" />
                {task.enabled ? (
                  <span className="absolute -right-0.5 -top-0.5">
                    <StatusDot tone={STATUS_DOT_TONE[task.lastRunStatus]} />
                  </span>
                ) : null}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-label leading-4">{task.title}</span>
                <span className="truncate text-caption leading-4 text-muted-foreground">
                  {taskScheduleLine(task, timestampFormat, tasksQuery.data?.timeZone, m)}
                </span>
              </span>
            </ThreadDetailsControl>
            {task.schedule.type !== "webhook" ? (
              <ThreadDetailsControl
                part="icon"
                aria-label={gt("Run {title} now", { title: task.title })}
                disabled={
                  !canOperate ||
                  busyTaskId !== null ||
                  task.lastRunStatus === "running" ||
                  (profile && !canRunProfileTask(task))
                }
                onClick={() => void runNow(task)}
              >
                <PlayIcon />
              </ThreadDetailsControl>
            ) : null}
            <Switch
              size="sm"
              checked={task.enabled}
              disabled={!canOperate || busyTaskId !== null}
              aria-label={
                task.enabled
                  ? gt("Pause {title}", { title: task.title })
                  : gt("Resume {title}", { title: task.title })
              }
              onCheckedChange={(enabled) => void toggleEnabled(task, enabled)}
            />
          </div>
        ))}
      </div>
      {tasksQuery.error !== null ? (
        <p className="px-2 py-1 text-caption text-error-foreground">
          <T>
            Could not load automations: <Var>{tasksQuery.error}</Var>
          </T>
        </p>
      ) : null}
    </>
  );

  if (profile) {
    return (
      <div data-thread-automations-panel className="flex flex-col">
        <div className="flex h-7 items-center gap-1 ps-2.5">
          <span className="text-caption text-muted-foreground">
            <T>Scheduled tasks</T>
          </span>
          {nextRun ? (
            <span className="ms-auto truncate text-caption text-muted-foreground">
              <T>
                next <ScheduledRelativeLabel value={nextRun} />
              </T>
            </span>
          ) : null}
          <ThreadDetailsControl
            part="icon"
            className={nextRun ? undefined : "ms-auto"}
            aria-label={gt("Manage scheduled tasks")}
            onClick={openSettings}
          >
            <Settings2Icon />
          </ThreadDetailsControl>
        </div>
        {props.unavailable ? (
          <p role="status" className="px-2.5 pb-1.5 text-caption text-muted-foreground">
            <T>Scheduled tasks are unavailable.</T>
          </p>
        ) : tasksQuery.data === null && tasksQuery.error === null ? (
          <p role="status" className="px-2.5 pb-1.5 text-caption text-muted-foreground">
            <T>Loading scheduled tasks…</T>
          </p>
        ) : boundTasks.length === 0 && tasksQuery.error === null ? (
          <p className="px-2.5 pb-1.5 text-caption text-muted-foreground">
            {canOperate ? (
              <T>
                Nothing scheduled for this conversation. Ask the Duet to do something on a schedule,
                or add a task in Settings.
              </T>
            ) : (
              <T>Nothing scheduled for this conversation.</T>
            )}
          </p>
        ) : (
          rows
        )}
      </div>
    );
  }

  return (
    <ThreadDetailsSection
      title={gt("Automations")}
      summary={
        boundTasks.length ? (
          nextRun ? (
            <T>
              <Var>{boundTasks.length}</Var>, next <ScheduledRelativeLabel value={nextRun} />
            </T>
          ) : (
            boundTasks.length
          )
        ) : undefined
      }
      action={
        <ThreadDetailsControl
          part="icon"
          aria-label={gt("Manage scheduled tasks")}
          onClick={openSettings}
        >
          <Settings2Icon />
        </ThreadDetailsControl>
      }
      data-thread-automations-panel
    >
      {rows}
    </ThreadDetailsSection>
  );
}
