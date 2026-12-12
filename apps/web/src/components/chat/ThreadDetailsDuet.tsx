import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  isOrchestrationV2WorkActive,
  type Captain,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  deriveDuetPendingBackgroundTasks,
  presentPendingBackgroundWork,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  BookOpenTextIcon,
  BrainIcon,
  ClockIcon,
  NotebookPenIcon,
  ScrollTextIcon,
  TerminalIcon,
  UsersIcon,
} from "lucide-react";

import { useClientSettings } from "../../hooks/useSettings";
import {
  useQuietThreadProjection,
  useQuietThreadShell,
  useServerConfigs,
} from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import {
  CaptainProfileDialogs,
  useCaptainProfile,
  type CaptainProfileFocus,
} from "../captains/CaptainBriefPanel";
import { CaptainMorningBriefControl, captainMorningBriefTask } from "../captains/CaptainDigest";
import { captainMorningBriefTaskId } from "../captains/captainMorningBrief";
import { openSoloHistory } from "./threadDetailsTab";
import { ThreadAutomationsPanel } from "./ThreadAutomationsPanel";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadDetailsDuetSolos } from "./ThreadRelationshipsControl";
import { resolveThreadDetailsVisibility } from "./threadDetailsItems";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { ThreadDetailsStopButton } from "./ThreadDetailsStopButton";
import { useBackgroundWorkStop } from "./useBackgroundWorkStop";

/** What a Duet adds to the details every thread shares: its Solos, schedule and documents. */
export function ThreadDetailsDuet({
  captain,
  threadRef,
}: {
  captain: Captain;
  threadRef: ScopedThreadRef;
}) {
  const navigate = useNavigate();
  const environment = useEnvironment(threadRef.environmentId);
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const unavailable = environment?.connection.phase !== "connected" || !canRead;
  const profile = useCaptainProfile({
    captain,
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    onDelete: () => void navigate({ to: "/captains" }),
  });
  return (
    <>
      {unavailable ? null : <DuetBackgroundWork threadRef={threadRef} />}
      <ThreadDetailsDuetSolos
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        captain={captain}
        unavailable={unavailable}
        onOpenHistory={() => openSoloHistory(threadRef)}
      />
      {unavailable ? null : (
        <ThreadAutomationsPanel
          environmentId={threadRef.environmentId}
          threadId={captain.primaryThreadId}
          flat
          lead={{
            taskId: captainMorningBriefTaskId(captain.id),
            node: <DuetRecap key={captain.id} captain={captain} primaryRef={threadRef} />,
          }}
        />
      )}
      <DuetLibrary unavailable={unavailable} onOpen={(focus) => profile.edit("memory", focus)} />
      {profile.editing !== null || profile.error !== null || profile.confirmDelete ? (
        <CaptainProfileDialogs profile={profile} />
      ) : null}
    </>
  );
}

/** Commands and monitors the Duet left running between turns. */
export function DuetBackgroundWork({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const visible = useClientSettings((settings) => resolveThreadDetailsVisibility(settings).tasks);
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const shell = useQuietThreadShell(threadRef);
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const tasks = deriveDuetPendingBackgroundTasks(projection, shell);
  const { environmentId, threadId } = threadRef;
  const provider = projection?.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  const supportsStop =
    useServerConfigs().get(environmentId)?.environment.capabilities.stopBackgroundCommand ===
      true && provider?.driver === "codex";
  const permitted = useAtomValue(
    orchestrationEnvironment.stopBackgroundCommand.permissionAtom(environmentId),
  );
  const stopCommand = useAtomCommand(orchestrationEnvironment.stopBackgroundCommand, {
    reportFailure: false,
  });
  const [pending, setPending] = useState<{ ref: ScopedThreadRef; ids: readonly string[] } | null>(
    null,
  );
  const stopping =
    pending?.ref.environmentId === environmentId && pending.ref.threadId === threadId
      ? pending.ids
      : [];
  const stop = useBackgroundWorkStop({
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    tasks,
    onError: (_threadId, message) => toastManager.add({ type: "error", title: message }),
  });
  const work = visible ? presentPendingBackgroundWork(tasks, m, "solo") : null;
  if (!work) return null;
  const byId = new Map(tasks.map((task) => [task.taskId, task]));
  const commands = work.items.filter((item) => item.kind === "command" && supportsStop);
  const disabled = !canOperate || !permitted || stop.stopping || stopping.length > 0;
  const stopCommands = async (targets: typeof commands) => {
    if (disabled || !provider) return;
    const request = { ref: threadRef, ids: targets.map((item) => item.taskId) };
    setPending(request);
    for (const { taskId, label } of targets) {
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) break;
      const result = await stopCommand({
        environmentId,
        input: { threadId, providerThreadId: provider.id, taskId },
      });
      if (result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt`Could not stop command`,
          description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? label,
        });
      }
    }
    setPending((current) => (current === request ? null : current));
  };
  const stopsSolos =
    projection?.subagents.some(
      (subagent) => subagent.origin === "app_owned" && isOrchestrationV2WorkActive(subagent.status),
    ) ?? false;
  const stopTooltip = stopsSolos
    ? gt`Stops all background work and running Solos`
    : gt`Stops all background work`;
  // An interrupt during a live run stops that run first, so the composer owns Stop then.
  const stopDisabled =
    stop.stopping ||
    stopping.length > 0 ||
    !canOperate ||
    shell?.runtime?.activeRunId != null ||
    shell?.runtime?.status === "queued";
  const interrupt = (
    <ThreadDetailsStopButton
      label={stopsSolos ? gt`Stop all work and Solos` : gt`Stop all work`}
      tooltip={stopTooltip}
      showLabel
      disabled={stopDisabled}
      onStop={() => void stop.stop()}
    />
  );
  return (
    <ThreadDetailsSection
      title={gt`Background work`}
      flat
      action={
        commands.length > 1 ? (
          <ThreadDetailsStopButton
            label={gt`Stop commands`}
            tooltip={gt`Stop only the listed commands`}
            showLabel
            disabled={disabled}
            onStop={() => void stopCommands(commands)}
          />
        ) : commands.length === 0 ? (
          interrupt
        ) : null
      }
    >
      <div className="flex max-h-48 flex-col overflow-y-auto">
        {work.items.map((item) => {
          const command = item.kind === "command" && supportsStop;
          const detail = `${byId.get(item.taskId)?.command ?? byId.get(item.taskId)?.description ?? item.label} (${item.taskId})`;
          const Icon =
            item.kind === "subagent"
              ? UsersIcon
              : item.kind === "monitor"
                ? ClockIcon
                : TerminalIcon;
          return (
            <div
              key={item.taskId}
              className="flex min-h-9 items-center gap-2.5 ps-2.5 pe-1 text-meta"
              data-background-work-row
            >
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <SharedTooltipTrigger
                label={detail}
                render={<span className="min-w-0 flex-1 truncate" />}
              >
                {item.label}
              </SharedTooltipTrigger>
              {command && commands.length > 1 ? (
                <span className="shrink-0 font-mono text-caption text-muted-foreground">
                  {item.taskId.slice(-5)}
                </span>
              ) : null}
              <span className="shrink-0 rounded-full bg-(--duet-working-text,var(--info-foreground))/10 px-2 py-0.5 text-caption [--text-caption--font-weight:500] text-(--duet-working-text,var(--info-foreground))">
                {stop.stopping || stopping.includes(item.taskId)
                  ? gt({ context: "status of background work" })`Stopping`
                  : gt({ context: "status of background work" })`Running`}
              </span>
              {command ? (
                <ThreadDetailsStopButton
                  label={gt`Stop command ${{ detail }}`}
                  tooltip={detail}
                  disabled={disabled}
                  onStop={() => void stopCommands([item])}
                />
              ) : null}
            </div>
          );
        })}
      </div>
      {commands.length > 0 &&
      shell?.runtime?.activeRunId == null &&
      shell?.runtime?.status !== "queued" ? (
        <div className="flex justify-end p-1">{interrupt}</div>
      ) : null}
    </ThreadDetailsSection>
  );
}

/** The Duet's daily recap, which writes DIGEST.md on its own schedule. */
function DuetRecap({ captain, primaryRef }: { captain: Captain; primaryRef: ScopedThreadRef }) {
  const m = useMessages();
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: primaryRef.environmentId, input: {} }),
    m,
  );
  const thread = useQuietThreadShell(primaryRef);
  return (
    <CaptainMorningBriefControl
      captain={captain}
      environmentId={primaryRef.environmentId}
      thread={thread ?? undefined}
      task={captainMorningBriefTask(tasks.data?.tasks ?? [], captain)}
    />
  );
}

function DuetLibrary({
  unavailable,
  onOpen,
}: {
  unavailable: boolean;
  onOpen: (focus: CaptainProfileFocus) => void;
}) {
  const gt = useGT();
  const documents = [
    {
      title: gt({ context: "Duet document" })`Instructions`,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- This is a filename.
      detail: "AGENTS.md",
      focus: "AGENTS.md",
      icon: ScrollTextIcon,
    },
    {
      title: gt({ context: "Duet document" })`Notes`,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- This is a filename.
      detail: "NOTES.md",
      focus: "NOTES.md",
      icon: NotebookPenIcon,
    },
    {
      title: gt({ context: "Duet document" })`Memories`,
      detail: null,
      focus: "memories",
      icon: BrainIcon,
    },
    {
      title: gt({ context: "Duet document" })`Digest`,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- This is a filename.
      detail: "DIGEST.md",
      focus: "DIGEST.md",
      icon: BookOpenTextIcon,
    },
  ] satisfies ReadonlyArray<{
    title: string;
    detail: string | null;
    focus: CaptainProfileFocus;
    icon: typeof BrainIcon;
  }>;
  return (
    <ThreadDetailsSection title={gt({ context: "Duet documents" })`Library`} flat>
      <div className="flex flex-col">
        {documents.map(({ title, detail, focus, icon: Icon }) => (
          <ThreadDetailsControl
            key={focus}
            part="choice"
            disabled={unavailable}
            onClick={() => onOpen(focus)}
          >
            <Icon aria-hidden className="size-4" />
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {detail ? (
              <span className="shrink-0 text-caption text-muted-foreground">{detail}</span>
            ) : null}
          </ThreadDetailsControl>
        ))}
      </div>
    </ThreadDetailsSection>
  );
}
