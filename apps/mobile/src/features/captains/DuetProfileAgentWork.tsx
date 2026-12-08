import {
  currentTaskListStep,
  deriveDuetPendingBackgroundTasks,
  findLatestTaskList,
  presentPendingBackgroundWork,
  providerTaskStepId,
  TASK_STEP_STATUS_LABELS,
  type TaskListPlan,
} from "@t3tools/client-runtime/state/thread-execution";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import { useQuietThreadShell } from "../../state/entities";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { ProfileCard, ProfileRow, Section } from "./DuetProfileRows";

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
        <Section title={gt`Background work`}>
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
