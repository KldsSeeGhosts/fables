import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScheduledTask,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { describeSchedule } from "../settings/SettingsScheduledTasksRouteScreen";
import { formatNextScheduledTaskRun } from "../settings/scheduledTaskPresentation";
import { openSettings } from "../settings/settings-navigation";
import { useDuetTokens } from "./useDuetTokens";

/**
 * The Brief's scheduled tasks for the Duet's current conversation, matching the web profile:
 * pause, resume and run now, with management in Settings.
 */
export function DuetBriefAutomations(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const tokens = useDuetTokens();
  const navigation = useNavigation();
  const [now] = useState(Date.now);
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.runScheduledTaskNow.permissionAtom(props.environmentId),
  );
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "duet brief automation toggle",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "duet brief automation run",
    reportFailure: false,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const bound = (tasks.data?.tasks ?? []).filter((task) => task.threadId === props.threadId);

  const act = async (task: ScheduledTask, action: "run" | "toggle") => {
    if (busy !== null || !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope))
      return;
    setBusy(task.id);
    const result =
      action === "run"
        ? await runNow({ environmentId: props.environmentId, input: { id: task.id } })
        : await setEnabled({
            environmentId: props.environmentId,
            input: { id: task.id, enabled: !task.enabled },
          });
    setBusy(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(
        action === "run" ? gt("Could not run task") : gt("Could not update task"),
        String(squashAtomCommandFailure(result)),
      );
    }
  };

  return (
    <View className="gap-1">
      {tasks.error !== null && tasks.data === null ? (
        <Text style={{ fontSize: 14, lineHeight: 20, color: tokens.muted }}>
          {gt("Could not load scheduled tasks.")}
        </Text>
      ) : bound.length === 0 ? (
        <Text style={{ fontSize: 14, lineHeight: 21, color: tokens.muted }}>
          {gt(
            "Nothing scheduled for this conversation. Ask the Duet to do something on a schedule, or add a task in Settings.",
          )}
        </Text>
      ) : (
        bound.map((task) => {
          const schedule = describeSchedule(task, tasks.data?.timeZone, m, locale);
          return (
            <View key={task.id} className="min-h-12 flex-row items-center gap-3 py-1">
              <View className="min-w-0 flex-1">
                <Text
                  style={{ fontSize: 15, lineHeight: 20, color: tokens.foreground }}
                  numberOfLines={1}
                >
                  {task.title}
                </Text>
                <Text
                  style={{ fontSize: 13, lineHeight: 18, color: tokens.muted }}
                  numberOfLines={1}
                >
                  {!task.enabled
                    ? gt("{schedule} · Paused", { schedule })
                    : task.nextRunAt
                      ? gt("{schedule} · {nextRun}", {
                          schedule,
                          nextRun: formatNextScheduledTaskRun(task.nextRunAt, now, m),
                        })
                      : schedule}
                </Text>
              </View>
              {task.schedule.type !== "webhook" ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt("Run {title} now", { title: task.title })}
                  disabled={!canOperate || busy !== null || task.lastRunStatus === "running"}
                  onPress={() => void act(task, "run")}
                  hitSlop={8}
                  style={({ pressed }) => ({ opacity: !canOperate ? 0.4 : pressed ? 0.6 : 1 })}
                >
                  <SymbolView name="play" size={15} tintColor={tokens.icon} />
                </Pressable>
              ) : null}
              <ThemedSwitch
                accessibilityLabel={
                  task.enabled
                    ? gt("Pause {title}", { title: task.title })
                    : gt("Resume {title}", { title: task.title })
                }
                disabled={!canOperate || busy !== null}
                value={task.enabled}
                onValueChange={() => void act(task, "toggle")}
              />
            </View>
          );
        })
      )}
      <Pressable
        accessibilityRole="link"
        onPress={() => openSettings(navigation, "SettingsScheduledTasks")}
        className="self-start py-1.5"
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <Text className="font-t3-medium" style={{ fontSize: 14, color: tokens.foreground }}>
          {gt("Manage in Settings")}
        </Text>
      </Pressable>
    </View>
  );
}
