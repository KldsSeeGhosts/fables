import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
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
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentPresentation } from "../../state/presentation";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { useOpenDuetSolo } from "../threads/useOpenDuetSolo";
import { useOpenThreadInspector } from "../threads/thread-inspector-navigation";
import { useAssignmentThreadTargets } from "./useAssignmentThreadTargets";
import { useCaptainAssignments } from "./useCaptainsDirectory";
import { SoloRequest, useDuetRequests, soloAnswersAtom } from "./SoloRequestStrip";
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
          <SoloRow key={row.cardKey} row={row} parent={parent} />
        ))}
      </DuetRequestCard>
    </View>
  ));
}

function SoloRow({ row, parent }: { row: CaptainAssignmentCard; parent: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const open = useOpenDuetSolo();
  const inspect = useOpenThreadInspector();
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
      (!c.decisionTarget || !runId || c.decisionTarget.runId === runId),
  );
  const state = captainAssignmentState(row);
  const review = soloReviewTargets(
    row,
    shell ? { environmentId: shell.environmentId, thread: shell, checkpoints: [] } : null,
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
    if (!inspect(parent, { type: "thread", ...thread, solo })) {
      navigation.dispatch(StackActions.push("ThreadReview", { ...thread, solo }));
    }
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
      {thread && runId ? (
        <SoloAnswers
          thread={thread}
          via={parent.environmentId}
          linked={!!target?.linked}
          runId={runId}
          live={!!target && (row.execution === "running" || row.execution === "blocked")}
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

type AnswerProps = {
  thread: ScopedThreadRef;
  via: ScopedThreadRef["environmentId"];
  linked: boolean;
  runId: RunId;
};
function SoloAnswers(props: AnswerProps & { live: boolean }) {
  const saved = useAtomValue(soloAnswersAtom(props.thread, props.runId));
  return (
    <>
      {Array.from(saved, ([id, answer]) => (
        <View key={id}>
          <Text className="text-sm text-foreground">{answer.prompt}</Text>
          <Text className="font-t3-medium text-sm text-foreground-muted">{answer.choice}</Text>
        </View>
      ))}
      {props.live ? <RecentAnswers {...props} saved={saved} /> : null}
    </>
  );
}
function RecentAnswers({
  thread,
  via,
  linked,
  runId,
  saved,
}: AnswerProps & { saved: ReadonlyMap<string, unknown> }) {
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
  return result.value.recentAnswers?.map(({ request, itemId, runId: source }) => {
    if (source !== runId || saved.has(request.id)) return null;
    return (
      <View key={itemId}>
        <Text className="font-t3-medium text-sm text-foreground-muted">
          {request.decision ??
            Object.values(request.answers ?? {})
              .flat()
              .join(", ")}
        </Text>
      </View>
    );
  });
}
