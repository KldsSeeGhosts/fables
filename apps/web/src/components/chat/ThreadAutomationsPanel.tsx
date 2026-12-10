/* oxlint-disable t3code/no-dot-separated-text -- The Profile schedule subtitle shows the schedule alongside its state. */
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { m as resolveMessage } from "~/i18n/messages";
import { CalendarClockIcon, PlayIcon, PlusIcon, Settings2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";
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

import {
  DuetProfileCard,
  DuetProfileNote,
  DuetProfileRow,
  DuetProfileSection,
} from "../captains/DuetProfileCards";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { useClientSettings } from "../../hooks/useSettings";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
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
  /** The profile keeps the schedule entry visible when there are no scheduled tasks. */
  readonly presentation?: "card" | "profile";
  readonly unavailable?: boolean;
  readonly archived?: boolean;
  readonly profileName?: string;
  readonly profileReadOnly?: boolean;
  /** Leads the profile's section, such as a Duet's recap, whose task the list then leaves out. */
  readonly profileLead?: { readonly node: ReactNode; readonly taskId: string } | undefined;
}) {
  const profile = props.presentation === "profile";
  const hasOperatePermission = useAtomValue(
    serverEnvironment.runScheduledTaskNow.permissionAtom(props.environmentId),
  );
  const canOperate = hasOperatePermission && !props.unavailable && !props.profileReadOnly;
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
    (task) => task.threadId === props.threadId && task.id !== props.profileLead?.taskId,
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
      reportFailure(gt`Could not update automation`, squashAtomCommandFailure(result));
    }
  };

  const runNow = async (task: ScheduledTask) => {
    if (
      !canOperate ||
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
      reportFailure(gt`Could not run automation`, squashAtomCommandFailure(result));
    }
  };

  const openSettings = () =>
    void navigate({
      to: "/settings/scheduled-tasks",
      search: { environmentId: props.environmentId },
    });
  if (profile) {
    return (
      <DuetProfileSection
        title={gt({ context: "Duet profile section of scheduled tasks" })`Scheduled`}
        detail={
          <Button
            variant="ghost"
            size="xs"
            aria-label={gt`Manage scheduled tasks`}
            aria-disabled={props.unavailable || undefined}
            disabled={props.unavailable}
            onClick={openSettings}
          >
            <PlusIcon aria-hidden className="size-3" />
            {gt({ context: "scheduled task action" })`New`}
          </Button>
        }
      >
        {props.archived ? (
          <DuetProfileNote role="status">{gt`Routines don't run while this Duet is archived.`}</DuetProfileNote>
        ) : null}
        {props.profileLead ? <div className="mb-2">{props.profileLead.node}</div> : null}
        <DuetProfileCard data-thread-automations-panel>
          {props.unavailable ? (
            <DuetProfileNote role="status">{gt`Scheduled tasks are unavailable.`}</DuetProfileNote>
          ) : tasksQuery.error !== null ? (
            <DuetProfileNote role="status">
              {gt`Could not load automations: ${{ error: tasksQuery.error }}`}
            </DuetProfileNote>
          ) : tasksQuery.data === null ? (
            <DuetProfileNote role="status">{gt`Loading scheduled tasks…`}</DuetProfileNote>
          ) : boundTasks.length === 0 ? (
            <DuetProfileNote>
              {props.profileName
                ? gt`Nothing scheduled. Ask ${{ name: props.profileName }} to do something on a schedule, like "every weekday at 8".`
                : gt`Nothing scheduled for this conversation.`}
            </DuetProfileNote>
          ) : (
            boundTasks.map((task) => {
              const schedule = scheduleLabel(
                task.schedule,
                timestampFormat,
                tasksQuery.data?.timeZone,
                task.nextRunAt,
                m,
              );
              const subtitle =
                task.blockedByPolicy ??
                (!task.enabled ? (
                  gt`${{ schedule }} · Paused`
                ) : task.lastRunStatus === "running" ? (
                  gt`${{ schedule }} · Running`
                ) : task.lastRunStatus === "failed" ? (
                  <span className="text-error-foreground">{gt`${{ schedule }} · Failed`}</span>
                ) : (
                  schedule
                ));
              return (
                <div
                  key={task.id}
                  className="relative flex items-center pe-3 not-first:before:absolute not-first:before:inset-x-3 not-first:before:top-0 not-first:before:h-px not-first:before:bg-(--duet-card-line)"
                >
                  <DuetProfileRow
                    className="min-w-0 flex-1"
                    title={task.title}
                    subtitle={subtitle}
                    chevron={false}
                    ariaLabel={
                      canOperate
                        ? gt`Edit ${{ title: task.title }}`
                        : gt`View ${{ title: task.title }}`
                    }
                    onClick={() =>
                      void navigate({
                        to: "/settings/scheduled-tasks",
                        search: { environmentId: props.environmentId, taskId: task.id },
                      })
                    }
                  />
                  <span
                    data-duet-profile-switch
                    className="flex [--gloss-on-background:var(--primary)] [&_[data-slot=switch]]:h-5.5 [&_[data-slot=switch]]:w-9 [&_[data-slot=switch]]:[--thumb-size:20px]"
                  >
                    <Switch
                      checked={task.enabled}
                      disabled={!canOperate || busyTaskId !== null}
                      aria-label={
                        task.enabled
                          ? gt`Pause ${{ title: task.title }}`
                          : gt`Resume ${{ title: task.title }}`
                      }
                      onCheckedChange={(enabled) => void toggleEnabled(task, enabled)}
                    />
                  </span>
                </div>
              );
            })
          )}
        </DuetProfileCard>
      </DuetProfileSection>
    );
  }

  const rows = (
    <>
      <div className="max-h-[13.5rem] overflow-x-hidden overflow-y-auto">
        {boundTasks.map((task) => (
          <div key={task.id} className={`${THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS} min-h-9`}>
            <ThreadDetailsControl
              className="min-w-0 flex-1"
              multiline
              aria-label={gt`Edit ${{ title: task.title }}`}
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
                aria-label={gt`Run ${{ title: task.title }} now`}
                disabled={!canOperate || busyTaskId !== null || task.lastRunStatus === "running"}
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
                  ? gt`Pause ${{ title: task.title }}`
                  : gt`Resume ${{ title: task.title }}`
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

  return (
    <ThreadDetailsSection
      title={gt`Automations`}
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
          aria-label={gt`Manage scheduled tasks`}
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
