import {
  scheduledTaskKind,
  scheduledTaskThreadMode,
  type CaptainContinuityResult,
  type CaptainId,
  type CaptainSnapshot,
  type EnvironmentId,
  type ScheduledTaskListResult,
} from "@t3tools/contracts";

import { scopeThreadRef } from "../environment/scoped.ts";
import { captainThreadActivity, duetRowStatus, type CaptainConversationIndex } from "./captains.ts";

/** Pass only live subscription data for the named environment. The roster can be cached. */
export function selectDuetProfile(input: {
  readonly environmentId: EnvironmentId;
  readonly captainId: CaptainId;
  readonly access: "read-write" | "read-only" | "unavailable";
  readonly captains: CaptainSnapshot["captains"] | null;
  readonly shells: CaptainConversationIndex | null;
  readonly continuity: CaptainContinuityResult | null;
  readonly scheduledTasks: ScheduledTaskListResult | null;
}) {
  const { environmentId, captainId, access } = input;
  const captain = input.captains?.find(
    (candidate) => candidate.id === captainId && candidate.kind === "duet",
  );
  if (captain === undefined) {
    return {
      environmentId,
      captainId,
      access,
      state: access === "unavailable" || input.captains === null ? "unavailable" : "missing",
      profile: null,
    } as const;
  }

  const { primaryThreadId, name, role, avatar, archivedAt } = captain;
  const currentConversation = scopeThreadRef(environmentId, primaryThreadId);
  const available = access !== "unavailable";
  const currentShells = available ? input.shells?.get(environmentId, primaryThreadId) : undefined;
  const activity =
    currentShells === undefined
      ? null
      : captainThreadActivity(
          environmentId,
          { primaryThreadId, earlierThreadIds: [] },
          currentShells,
        );
  const summary = available ? input.continuity?.summary : null;
  const scheduledTasks = available ? input.scheduledTasks : null;
  const canOperate = access === "read-write";

  return {
    environmentId,
    captainId,
    access,
    state: "found",
    profile: {
      name,
      role,
      avatar,
      currentConversation,
      status: !available
        ? "unavailable"
        : archivedAt !== null
          ? "archived"
          : activity?.primary === undefined
            ? "unavailable"
            : duetRowStatus(activity),
      continuity:
        summary?.captainId === captainId
          ? {
              ...summary,
              documentCount: summary.documents.filter(({ hasContent }) => hasContent).length,
            }
          : null,
      automations:
        scheduledTasks === null
          ? null
          : {
              timeZone: scheduledTasks.timeZone,
              canOperate,
              tasks: scheduledTasks.tasks
                .filter((task) => task.threadId === primaryThreadId)
                .map((task) => ({
                  id: task.id,
                  kind: scheduledTaskKind(task),
                  title: task.title,
                  enabled: task.enabled,
                  schedule: task.schedule,
                  nextRunAt: task.nextRunAt,
                  lastRunStatus: task.lastRunStatus,
                  blockedByPolicy: task.blockedByPolicy,
                  destination: {
                    ...currentConversation,
                    projectId: task.projectId,
                    mode: scheduledTaskThreadMode(task),
                  },
                  canRunNow:
                    canOperate &&
                    archivedAt === null &&
                    task.schedule.type !== "webhook" &&
                    task.lastRunStatus !== "running" &&
                    task.blockedByPolicy === undefined,
                })),
            },
    },
  } as const;
}
