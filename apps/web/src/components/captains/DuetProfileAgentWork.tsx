import {
  deriveDuetPendingBackgroundTasks,
  findLatestTaskList,
  presentPendingBackgroundWork,
} from "@t3tools/client-runtime/state/thread-execution";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ClockIcon, TerminalIcon, UsersIcon } from "lucide-react";

import { useClientSettings } from "../../hooks/useSettings";
import { useThreadDetailsHosted } from "../../layout/threadDetailsSlot";
import { useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { ThreadDetailsTasks } from "../chat/ThreadDetailsTasks";
import { resolveThreadDetailsVisibility } from "../chat/threadDetailsItems";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { DuetProfileCard, DuetProfileRow, DuetProfileSection } from "./DuetProfileCards";

export function DuetProfileAgentWork({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const visible = useClientSettings((settings) => resolveThreadDetailsVisibility(settings).tasks);
  return visible ? <AgentWork threadRef={threadRef} /> : null;
}

function AgentWork({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const hosted = useThreadDetailsHosted(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const shell = useQuietThreadShell(threadRef);
  const plan = hosted ? null : findLatestTaskList(projection);
  const work = presentPendingBackgroundWork(
    deriveDuetPendingBackgroundTasks(projection, shell),
    m,
    "solo",
  );
  return (
    <>
      {plan ? <ThreadDetailsTasks plan={plan} compact={false} hosted /> : null}
      {work ? (
        <DuetProfileSection title={gt`Background work`}>
          <DuetProfileCard>
            <div className="max-h-48 overflow-y-auto">
              {work.items.map((item) => {
                const Icon =
                  item.kind === "subagent"
                    ? UsersIcon
                    : item.kind === "monitor"
                      ? ClockIcon
                      : TerminalIcon;
                return (
                  <DuetProfileRow
                    key={item.taskId}
                    icon={<Icon aria-hidden className="size-3.5" />}
                    title={
                      <SharedTooltipTrigger
                        label={item.label}
                        render={<span className="block truncate" />}
                      >
                        {item.label}
                      </SharedTooltipTrigger>
                    }
                    titleDetail={gt({ context: "status of background work" })`Running`}
                    subtitle={<code className="block break-all">{item.taskId}</code>}
                  />
                );
              })}
            </div>
          </DuetProfileCard>
        </DuetProfileSection>
      ) : null}
    </>
  );
}
