import {
  currentTaskListStep,
  deriveDuetPendingBackgroundTasks,
  findLatestTaskList,
  presentPendingBackgroundWork,
  providerTaskStepId,
  TASK_STEP_STATUS_LABELS,
  type TaskListPlan,
} from "@t3tools/client-runtime/state/thread-execution";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

import { useQuietThreadShell } from "../../state/entities";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { ProfileCard, ProfileRow, Section } from "./DuetProfileRows";
import { useDuetTokens } from "./useDuetTokens";

export function DuetProfileAgentWork({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const projection = useQuietThreadStructure(threadRef)?.projection ?? null;
  const shell = useQuietThreadShell(threadRef);
  const plan = findLatestTaskList(projection);
  const work = presentPendingBackgroundWork(
    deriveDuetPendingBackgroundTasks(projection, shell),
    m,
    "solo",
  );
  return (
    <>
      {plan ? <AgentTaskList plan={plan} /> : null}
      {work ? (
        <Section
          title={gt`Background work`}
          action={<BackgroundWorkStopAll threadRef={threadRef} />}
        >
          <ProfileCard>
            {work.items.map((item, index) => (
              <ProfileRow
                key={item.taskId}
                icon={
                  item.kind === "subagent"
                    ? "person.2"
                    : item.kind === "monitor"
                      ? "clock"
                      : "terminal"
                }
                label={item.label}
                subtitle={item.taskId}
                detail={gt({ context: "status of background work" })`Running`}
                separated={index > 0}
              />
            ))}
          </ProfileCard>
        </Section>
      ) : null}
    </>
  );
}

function AgentTaskList({ plan }: { readonly plan: TaskListPlan }) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const current = currentTaskListStep(plan.steps);
  const completed = plan.steps.filter((step) => step.status === "completed").length;
  return (
    <Section
      title={gt`Agent tasks`}
      detail={gt`${{ completed }} of ${{ total: plan.steps.length }} completed`}
    >
      <ProfileCard>
        <ProfileRow
          icon="list.number"
          label={expanded ? gt`Collapse tasks` : (current?.text ?? gt`All done`)}
          subtitle={!expanded && current ? providerTaskStepId(current) : undefined}
          detail={!expanded && current ? m(TASK_STEP_STATUS_LABELS[current.status]) : undefined}
          expanded={expanded}
          onPress={() => setExpanded(!expanded)}
        />
        {expanded
          ? plan.steps.map((step) => (
              <ProfileRow
                key={step.id}
                label={step.text}
                subtitle={providerTaskStepId(step)}
                detail={m(TASK_STEP_STATUS_LABELS[step.status])}
                separated
              />
            ))
          : null}
      </ProfileCard>
    </Section>
  );
}

/**
 * The Duet's one Stop for background work. Mobile's only stop is the thread interrupt, which ends
 * every background command and every running Solo at once, so it says so.
 */
function BackgroundWorkStopAll(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const canOperate = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthOrchestrationOperateScope,
  );
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const [stopping, setStopping] = useState(false);
  if (!canOperate) return null;
  const stop = async () => {
    setStopping(true);
    const result = await interruptTurn({
      environmentId: props.threadRef.environmentId,
      input: { threadId: props.threadRef.threadId },
    }).finally(() => setStopping(false));
    if (result._tag === "Failure") Dialog.alert(gt`Could not stop background work`);
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Stop all background work and running Solos`}
      accessibilityState={{ disabled: stopping, busy: stopping }}
      disabled={stopping}
      onPress={() => void stop()}
      className="-my-2.5 min-h-[44px] flex-row items-center gap-1.5 pl-2"
      style={({ pressed }) => ({ opacity: stopping ? 0.45 : pressed ? 0.7 : 1 })}
    >
      <View className="size-[24px] items-center justify-center rounded-full bg-danger">
        <SymbolView name="stop.fill" size={10} tintColorClassName="accent-danger-foreground" />
      </View>
      <Text className="font-t3-medium" style={{ fontSize: 13.5, color: tokens.foreground }}>
        {gt({ context: "stops all background work and running Solos" })`Stop all`}
      </Text>
    </Pressable>
  );
}
