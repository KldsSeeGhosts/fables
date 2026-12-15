import {
  captainAssignmentState,
  captainAssignmentStateLabel,
  captainAssignmentTaskStatus,
  soloJobGroups,
  soloReviewTargets,
  type CaptainAssignmentCard,
} from "@t3tools/client-runtime/state/captains";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import type { CaptainId, ScopedThreadRef, OrchestrationV2Subagent } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { useDiffPanelStore } from "../../diffPanelStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadProjection } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { buildThreadRouteParams } from "../../threadRoutes";
import { SoloMoon } from "../chat/SoloMoon";
import { ContentButton, InlineButton } from "../ui/button";
import { useCaptainAssignments } from "./captainsDirectory";
import { useAtomValue } from "@effect/atom-react";
import { soloFocus } from "../../state/soloInbox";
import { SoloRequestStrip } from "./SoloRequestStrip";
import { useDuetThreadTrigger } from "./useDuetThreadTrigger";

export function useSoloTimeline(
  parent: ScopedThreadRef | null,
  captainId: CaptainId | undefined,
  agents: readonly OrchestrationV2Subagent[] | undefined,
) {
  const assignments = useCaptainAssignments(!!parent && !!captainId);
  const focus = useAtomValue(soloFocus(JSON.stringify([parent?.environmentId, parent?.threadId])));
  if (!parent || !captainId) return null;
  const rows = assignments?.byEnvironment.get(parent.environmentId)?.get(captainId) ?? [];
  return {
    parent,
    captainId,
    focus,
    agents,
    rows: rows.filter((row) => row.sourceThreadId === parent.threadId),
  };
}

export function SoloJobs({
  timeline,
  anchors,
  anchor,
}: {
  timeline: NonNullable<ReturnType<typeof useSoloTimeline>>;
  anchors: ReadonlyMap<string, string>;
  anchor: string | null;
}) {
  const { parent, captainId, rows: all } = timeline;
  const anchorOf = (row: CaptainAssignmentCard) =>
    row.sourceRunId ? (anchors.get(row.sourceRunId) ?? null) : null;
  const groups = soloJobGroups(all.filter((row) => anchorOf(row) === anchor));
  const belongs = (thread: ScopedThreadRef) => {
    const row = all.find(
      (candidate) =>
        candidate.threadId === thread.threadId && candidate.environmentId === thread.environmentId,
    );
    return (row ? anchorOf(row) : null) === anchor;
  };
  return (
    <>
      <JobCards groups={groups} parent={parent} agents={timeline.agents} />
      <SoloRequestStrip inline duet parent={parent} captainId={captainId} belongs={belongs} />
    </>
  );
}

function JobCards({
  groups,
  parent,
  agents,
}: {
  agents: readonly OrchestrationV2Subagent[] | undefined;
  groups: ReturnType<typeof soloJobGroups>;
  parent: ScopedThreadRef;
}) {
  return Array.from(groups, ([key, rows]) => {
    const ready =
      rows.every(
        (row) =>
          row.statusAvailable &&
          row.execution === "completed" &&
          !row.changesRequested &&
          (row.settlement === "result_produced" ||
            row.settlement === "reviewed" ||
            row.settlement === "integrated"),
      ) && rows.some((row) => row.settlement === "result_produced");
    return (
      <section
        key={key}
        className="my-2 divide-y divide-(--duet-hairline) overflow-hidden rounded-2xl border border-(--duet-hairline) bg-(--duet-card)"
      >
        {rows.map((row) => (
          <SoloRow
            key={row.cardKey}
            row={row}
            parent={parent}
            agent={agents?.find(
              (agent) =>
                agent.runId === row.sourceRunId &&
                row.threadId !== null &&
                (agent.remoteChild
                  ? agent.remoteChild.environmentId === row.environmentId &&
                    agent.remoteChild.threadId === row.threadId
                  : row.environmentId === parent.environmentId &&
                    agent.childThreadId === row.threadId),
            )}
          />
        ))}
        {ready && (
          <div className="space-y-2 px-4 py-3 text-meta">
            <h3 className="text-label">
              <T>Ready to review</T>
            </h3>
            {rows.map((row) => (
              <SoloResult key={row.cardKey} row={row} parent={parent} />
            ))}
          </div>
        )}
      </section>
    );
  });
}

function SoloRow({
  row,
  parent,
  agent,
}: {
  row: CaptainAssignmentCard;
  parent: ScopedThreadRef;
  agent: OrchestrationV2Subagent | undefined;
}) {
  const resolve = useMessages();
  const { environmentId, threadId, title } = row;
  const label = useEnvironment(environmentId)?.label ?? environmentId;
  const local = environmentId === parent.environmentId;
  const linked = useLinkedThreadOpener(
    parent,
    local || !threadId ? undefined : { environmentId, threadId, label },
    title,
    { offerLinkedPanel: true },
  );
  const trigger = useDuetThreadTrigger(parent, local ? threadId : null, local ? undefined : linked);
  const state = captainAssignmentState(row);
  return (
    <ContentButton
      disabled={!threadId}
      {...trigger}
      variant="card-row"
      className="w-full text-left"
    >
      <SoloMoon
        driver={agent?.driver ?? null}
        state={soloMoonState(captainAssignmentTaskStatus(state))}
        disc
        size={22}
        className="size-5.5"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-label">{title}</span>
        <span className="block truncate text-meta text-(--duet-meta)">{label}</span>
        {state === "running" && agent?.progress && (
          <span className="block truncate text-meta text-muted-foreground">{agent.progress}</span>
        )}
      </span>
      <span className="text-meta text-(--duet-meta)">
        {captainAssignmentStateLabel(state, resolve)}
      </span>
      <ChevronRightIcon aria-hidden className="size-4 text-(--duet-meta)" />
    </ContentButton>
  );
}

function SoloResult({ row, parent }: { row: CaptainAssignmentCard; parent: ScopedThreadRef }) {
  const targets = soloReviewTargets(row, null);
  const [inspect, setInspect] = useState(false);
  const connected = useEnvironment(row.environmentId)?.connection.phase === "connected";
  return (
    <div className="space-y-1 wrap-anywhere">
      <p>{row.title}</p>
      {row.resultPreview && <p>{row.resultPreview}</p>}
      {targets.tests?.map(({ command, outcome }) => (
        <p key={`${command}:${outcome}`}>
          <code>{command}</code> {outcome}
        </p>
      ))}
      {targets.review && <p>{targets.review}</p>}
      {row.threadId &&
        connected &&
        (inspect ? (
          <SoloReview
            parent={parent}
            row={row}
            worker={{ environmentId: row.environmentId, threadId: row.threadId }}
          />
        ) : (
          <InlineButton onClick={() => setInspect(true)}>
            <T>Review changes</T>
          </InlineButton>
        ))}
    </div>
  );
}

function SoloReview({
  row,
  parent,
  worker,
}: {
  row: CaptainAssignmentCard;
  parent: ScopedThreadRef;
  worker: ScopedThreadRef;
}) {
  const detail = useQuietThreadProjection(worker);
  const navigate = useNavigate();
  if (!detail) return <T>Loading…</T>;
  const targets = soloReviewTargets(row, {
    environmentId: detail.environmentId,
    thread: detail.projection.thread,
    checkpoints: detail.projection.checkpoints,
  });
  const diff = targets.diffs[0];
  if (!diff && !targets.threadPullRequests.length)
    return (
      <p>
        <T>No changes available</T>
      </p>
    );
  return (
    <div className="flex flex-wrap gap-2">
      {diff && (
        <InlineButton
          onClick={() => {
            useDiffPanelStore.getState().selectTurn(worker, diff.runId);
            useRightPanelStore.getState().open(worker, "diff");
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(worker),
            });
          }}
        >
          {diff.worktreePath}
        </InlineButton>
      )}
      {targets.threadPullRequests.map((pr) => (
        <InlineButton
          key={pr.url}
          onClick={() =>
            useRightPanelStore.getState().openPullRequest(parent, {
              ...pr,
              projectId: detail.projection.thread.projectId,
              environmentId: worker.environmentId,
            })
          }
        >
          {pr.url}
        </InlineButton>
      ))}
    </div>
  );
}
