import { useAtomValue } from "@effect/atom-react";
import {
  captainAssignmentState,
  captainAssignmentStateLabel,
  captainAssignmentTaskStatus,
  soloJobGroups,
  soloReviewTargets,
  type CaptainAssignmentCard,
} from "@t3tools/client-runtime/state/captains";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import type {
  CaptainId,
  RunId,
  ScopedThreadRef,
  OrchestrationV2RpcSchemas,
} from "@t3tools/contracts";
import type { Atom, AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { InlineReviewDiff } from "../review/ReviewCommentCard";
import { Pressable, View } from "react-native";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import { useLinkedThreadView } from "../../state/linkedThread";
import { linkedSoloEvidence, exactSoloDiff, type SoloPatch } from "./soloEvidence";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { AppText as Text } from "../../components/ui/AppText";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentPresentation } from "../../state/presentation";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { useOpenDuetSolo } from "../threads/useOpenDuetSolo";
import { useOpenSoloReview } from "../threads/thread-inspector-navigation";
import { useAssignmentThreadTargets } from "./useAssignmentThreadTargets";
import { useCaptainAssignments } from "./useCaptainsDirectory";
import { SoloRequest, useDuetRequests, SoloAnswer } from "./SoloRequestStrip";
import { matchesSoloRun } from "./soloDecision";
import { SoloMoon } from "./SoloMoon";
import { DuetRequestCard, DuetRequestPill } from "./DuetRequestCard";

export function DuetJob({
  parent,
  captainId,
  runId,
}: {
  parent: ScopedThreadRef;
  captainId: CaptainId;
  runId: RunId;
}) {
  const assignments = useCaptainAssignments()
    ?.byEnvironment.get(parent.environmentId)
    ?.get(captainId);
  const jobs = soloJobGroups(
    assignments?.filter((a) => a.sourceThreadId === parent.threadId && a.sourceRunId === runId) ??
      [],
  );
  return Array.from(jobs, ([key, rows]) => (
    <View key={key} className="my-2">
      <DuetRequestCard>
        {rows.map((row) => (
          <SoloRow
            key={row.cardKey}
            row={row}
            parent={parent}
            uniqueThread={
              !assignments?.some(
                (other) =>
                  other.cardKey !== row.cardKey &&
                  other.environmentId === row.environmentId &&
                  other.threadId === row.threadId,
              )
            }
          />
        ))}
      </DuetRequestCard>
    </View>
  ));
}

function SoloRow({
  row,
  parent,
  uniqueThread,
}: {
  row: CaptainAssignmentCard;
  parent: ScopedThreadRef;
  uniqueThread: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const open = useOpenDuetSolo();
  const openReview = useOpenSoloReview();
  const openPR = useNavigateToPullRequest();
  const { environmentId, threadId, captainId, runId } = row;
  const thread = threadId ? { environmentId, threadId } : null;
  const target = useAssignmentThreadTargets(parent.environmentId, [thread])(thread);
  const shell = useQuietThreadShell(thread);
  const host = useEnvironmentPresentation(environmentId).presentation;
  const cards = useDuetRequests(parent, captainId);
  const requests = cards.filter(
    (c) =>
      c.request &&
      c.thread.environmentId === environmentId &&
      c.thread.threadId === threadId &&
      matchesSoloRun(runId, c.decisionTarget?.runId ?? null, uniqueThread),
  );
  const state = captainAssignmentState(row);
  const review = soloReviewTargets(
    row,
    shell && !target?.linked
      ? { environmentId: shell.environmentId, thread: shell, checkpoints: [] }
      : null,
  );
  const status = requests.some((c) => c.request)
    ? gt`Needs you`
    : captainAssignmentStateLabel(state, m);
  const label = target?.linked?.label ?? host?.entry.target.label ?? environmentId;
  const showDiff = () => {
    if (!thread || !runId) return;
    const solo = {
      ownerEnvironmentId: parent.environmentId,
      captainId,
      cardKey: row.cardKey,
      runId,
    };
    openReview(parent, thread, solo);
  };
  return (
    <View className="gap-1">
      <Pressable
        accessibilityRole="button"
        disabled={!target}
        onPress={() => target && open(target, row.title)}
        className="min-h-11 flex-row items-center gap-2 active:opacity-60"
      >
        <SoloMoon
          driver={shell?.providerInstanceId}
          state={soloMoonState(captainAssignmentTaskStatus(state))}
          size={32}
          disc
        />
        <View className="min-w-0 flex-1">
          <Text className="font-t3-medium text-sm text-foreground" numberOfLines={2}>
            {row.title}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {label} · {status}
          </Text>
        </View>
      </Pressable>
      {requests.map((card) =>
        card.request ? (
          <SoloRequest
            key={card.request.id}
            card={card}
            parent={parent}
            captainId={captainId}
            inline
          />
        ) : null,
      )}
      {thread && target ? (
        <SoloAnswers
          thread={thread}
          via={parent.environmentId}
          linked={!!target?.linked}
          runId={runId}
          uniqueThread={uniqueThread}
        />
      ) : null}
      {row.resultPreview ? (
        <Text className="text-sm text-foreground-secondary">{row.resultPreview}</Text>
      ) : null}
      {review.tests?.length ? (
        <Text className="font-mono text-xs text-foreground-muted">
          {review.tests.map((test) => `${test.command} · ${test.outcome}`).join("\n")}
        </Text>
      ) : null}
      {review.testsOmitted ? (
        <Text className="text-xs text-foreground-muted">{gt`More tests omitted: ${{ count: review.testsOmitted }}`}</Text>
      ) : null}
      {review.review ? (
        <Text className="text-xs text-foreground-muted">{review.review}</Text>
      ) : null}
      {target?.linked && runId && row.execution === "completed" ? (
        <LinkedReview
          row={row}
          target={{ ...target.linked, environmentId, threadId: target.threadId, title: row.title }}
        />
      ) : shell?.worktreePath ? (
        <Text className="font-mono text-xs text-foreground-muted">{shell.worktreePath}</Text>
      ) : null}
      <View className="flex-row flex-wrap gap-1">
        {shell?.worktreePath && runId && row.execution === "completed" && !target?.linked ? (
          <DuetRequestPill compact label={gt`Review diff`} onPress={showDiff} />
        ) : null}
        {review.threadPullRequests.map((pr) => (
          <DuetRequestPill
            key={pr.url}
            compact
            label={pr.repository + " #" + pr.number}
            onPress={() => void openPR(pr.url, shell ?? null)}
          />
        ))}
      </View>
    </View>
  );
}

function LinkedReview({ row, target }: { row: CaptainAssignmentCard; target: LinkedThreadTarget }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { view, error } = useLinkedThreadView(target, expanded);
  const openPR = useNavigateToPullRequest();
  const projection = view?.thread.projection;
  const evidence =
    expanded && !error && projection ? linkedSoloEvidence(row, target, projection) : null;
  const result = row.linkedResult;
  const branch =
    result?.environmentId === row.environmentId && result.runId === row.runId
      ? result.branch
      : null;
  return (
    <View className="items-start gap-1">
      {branch || evidence?.worktreePath ? (
        <Text className="font-mono text-xs text-foreground-muted">
          {[branch, evidence?.worktreePath].filter(Boolean).join(" · ")}
        </Text>
      ) : null}
      <DuetRequestPill
        compact
        label={expanded ? gt`Show less` : gt`Review changes`}
        onPress={() => setExpanded(!expanded)}
      />
      {evidence?.pullRequests.map((pr) => (
        <DuetRequestPill
          key={pr.url}
          compact
          label={`${pr.repository} #${pr.number}`}
          onPress={() => void openPR(pr.url, null)}
        />
      ))}
      {evidence?.patches.map((patch) => (
        <LinkedPatch key={patch.id} target={target} patch={patch} />
      ))}
      {expanded && !evidence?.patches.length && !evidence?.pullRequests.length ? (
        <Text className="text-xs text-foreground-muted">
          {!projection && !error ? gt`Loading…` : gt`Diff unavailable`}
        </Text>
      ) : null}
    </View>
  );
}

function LinkedPatch({ target, patch }: { target: LinkedThreadTarget; patch: SoloPatch }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const detail = useEnvironmentQuery(
    open && !patch.diffStr
      ? peerLinkEnvironment.threadItem({
          environmentId: target.viaEnvironmentId,
          input: {
            environmentId: target.environmentId,
            threadId: target.threadId,
            itemId: patch.id,
            revision: turnItemDetailRevision(patch),
          },
        })
      : null,
  );
  const diff = patch.diffStr ?? exactSoloDiff(patch, detail.data?.item ?? null);
  return (
    <View className="w-full">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="min-h-11 justify-center"
      >
        <Text className="font-mono text-xs text-primary-text">{patch.fileName}</Text>
      </Pressable>
      {open && diff ? (
        <InlineReviewDiff diff={diff} itemId={patch.id} />
      ) : open ? (
        <Text className="text-xs text-foreground-muted">
          {detail.isPending ? gt`Loading…` : gt`Diff unavailable`}
        </Text>
      ) : null}
    </View>
  );
}

type AnswerProps = {
  thread: ScopedThreadRef;
  via: ScopedThreadRef["environmentId"];
  linked: boolean;
  runId: RunId | null;
  uniqueThread: boolean;
};
function SoloAnswers({ thread, via, linked, runId, uniqueThread }: AnswerProps) {
  const source: Atom.Atom<
    AsyncResult.AsyncResult<
      typeof OrchestrationV2RpcSchemas.subscribePendingRequests.output.Type,
      unknown
    >
  > = linked
    ? orchestrationEnvironment.v2.linkedPendingRequests({ environmentId: via, input: thread })
    : orchestrationEnvironment.v2.pendingRequests({
        environmentId: thread.environmentId,
        input: { threadId: thread.threadId },
      });
  const result = useAtomValue(source);
  if (result._tag !== "Success") return null;
  return result.value.recentAnswers?.map((receipt) =>
    matchesSoloRun(runId, receipt.runId, uniqueThread) ? (
      <SoloAnswer key={receipt.itemId} receipt={receipt} />
    ) : null,
  );
}
