import { selectDuetProfile } from "@t3tools/client-runtime/state/duet-profile";
import type { Captain, EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { describeSchedule } from "../settings/SettingsScheduledTasksRouteScreen";
import { formatNextScheduledTaskRun } from "../settings/scheduledTaskPresentation";
import { openSettings } from "../settings/settings-navigation";
import { useDuetTokens } from "./useDuetTokens";

export function DuetBriefAutomations(props: {
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly hostAvailable: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const tokens = useDuetTokens();
  const navigation = useNavigation();
  const [now] = useState(Date.now);
  const { environmentId, captain, hostAvailable } = props;
  const tasks = useEnvironmentQuery(
    hostAvailable ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
  );
  const profile = selectDuetProfile({
    environmentId,
    captainId: captain.id,
    access: hostAvailable ? "read-only" : "unavailable",
    captains: [captain],
    shells: null,
    continuity: null,
    scheduledTasks: tasks.data,
  }).profile;
  const automations = profile?.automations;
  const bound = automations?.tasks ?? [];

  return (
    <View className="gap-1">
      {!hostAvailable || tasks.error !== null ? (
        <Text style={{ fontSize: 14, lineHeight: 20, color: tokens.muted }}>
          {gt("Scheduled tasks are unavailable.")}
        </Text>
      ) : tasks.data === null ? (
        <Text style={{ fontSize: 14, lineHeight: 20, color: tokens.muted }}>
          {gt("Loading scheduled tasks…")}
        </Text>
      ) : bound.length === 0 ? (
        <Text style={{ fontSize: 14, lineHeight: 21, color: tokens.muted }}>
          {gt("Nothing scheduled for this conversation.")}
        </Text>
      ) : (
        bound.map((task) => {
          const schedule = describeSchedule(task, automations?.timeZone, m, locale);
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
                  {task.blockedByPolicy ??
                    (!task.enabled
                      ? gt("{schedule} · Paused", { schedule })
                      : task.nextRunAt
                        ? gt("{schedule} · {nextRun}", {
                            schedule,
                            nextRun: formatNextScheduledTaskRun(task.nextRunAt, now, m),
                          })
                        : schedule)}
                </Text>
              </View>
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
