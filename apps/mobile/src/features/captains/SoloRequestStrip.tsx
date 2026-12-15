import { useAtom, useAtomValue, RegistryContext } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import * as Cause from "effect/Cause";
import {
  CommandId,
  type SoloDecisionInput,
  type SoloDecisionTarget,
  type CaptainId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import { uuidv4 } from "../../lib/uuid";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { use, useMemo } from "react";
import {
  soloDecision,
  soloFailure,
  soloApprovalAllowed,
  receiptLines,
  type SoloReceipt,
  type Drafts,
  type DecisionState,
} from "./soloDecision";
import { createSoloRequestCardsAtom } from "@t3tools/client-runtime/state/solo-requests";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  selectedPendingUserInputOptionDescriptions,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  getSoloRequestCardsAtom,
  SOLO_REQUEST_KIND_LABEL,
  type SoloRequestCard,
} from "@t3tools/client-runtime/state/solo-requests";
import {
  approvalTextParts,
  seedUserInputDraftAnswers,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { useGT, useMessages, plural, part as gtPart } from "gt-react-native";
import { useState } from "react";
import { ScrollView, TextInput, View } from "react-native";
import Animated, { useAnimatedStyle, type DerivedValue } from "react-native-reanimated";

import { AppText } from "../../components/ui/AppText";
import { DuetRequestCard, DuetRequestPill } from "./DuetRequestCard";
import { useDuetTokens } from "./useDuetTokens";
import { useEnvironmentServerConfig, useQuietThreadShell } from "../../state/entities";
import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentPresentations } from "../../state/presentation";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenDuetNeedsYouEntry } from "./DuetNeedsYouSection";
import { useCaptainAssignmentsAtom } from "./useCaptainsDirectory";

export function useDuetRequests(parent: ScopedThreadRef, captainId: CaptainId) {
  const { environmentId } = parent;
  const assignments = useCaptainAssignmentsAtom();
  const cardsAtom = getSoloRequestCardsAtom({
    parent,
    captainId,
    children: environmentThreadShells.childThreadInputsAtom(parent),
    assignments,
    viaEnvironmentId: environmentId,
    connectionPhase: environmentPresentations.connectionPhaseAtom,
    pendingRequests: orchestrationEnvironment.v2.pendingRequests,
    linkedPendingRequests: orchestrationEnvironment.v2.linkedPendingRequests,
  });
  return useAtomValue(cardsAtom);
}

export function SoloRequestStrip({
  parent,
  captainId,
  chorus,
  maxHeight,
}: {
  readonly parent: ScopedThreadRef;
  readonly captainId: CaptainId;
  readonly chorus?: boolean;
  readonly maxHeight: DerivedValue<number>;
}) {
  const gt = useGT();
  const cards = useDuetRequests(parent, captainId);
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: Math.min(330, maxHeight.value / 2) }));
  if (cards.length === 0) return null;
  return (
    <Animated.View style={heightStyle} className="overflow-hidden">
      <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
        <View className="mx-3 my-1 gap-2">
          {cards.map((card) => {
            const key = JSON.stringify([
              card.thread.environmentId,
              card.thread.threadId,
              card.request?.id,
            ]);
            return card.state === "stream-unavailable" ? (
              <AppText
                key={key}
                accessibilityLiveRegion="polite"
                className="px-2.5 py-1 font-sans text-xs text-foreground-muted"
              >
                {gt`Couldn't load requests from ${{ name: card.title }}.`}
              </AppText>
            ) : (
              <SoloRequest
                key={key}
                captainId={captainId}
                parent={parent}
                card={card}
                inline={!!chorus}
              />
            );
          })}
        </View>
      </ScrollView>
    </Animated.View>
  );
}

const decisionState = Atom.family((key: string) =>
  Atom.make<DecisionState>({}).pipe(Atom.setIdleTTL("30 minutes"), Atom.withLabel(key)),
);

export function SoloAnswer({ receipt }: { receipt: SoloReceipt }) {
  const gt = useGT();
  const decisions = {
    accept: gt`Allow once`,
    acceptForSession: gt`Allow session`,
    acceptAlways: gt`Allow`,
    decline: gt({ context: "verb, rejects the approval request" })`Decline`,
    cancel: gt`Cancel`,
  };
  return receiptLines(receipt).map(({ id, prompt, choice, decision }) => (
    <View key={id}>
      <AppText className="text-sm text-foreground">
        {prompt || gt`This request is unavailable.`}
      </AppText>
      <AppText className="font-t3-medium text-sm text-foreground-muted">
        {choice || (decision ? decisions[decision] : gt`Already answered`)}
      </AppText>
    </View>
  ));
}

export function LinkedSoloDecision({ target }: { target: LinkedThreadTarget }) {
  const gt = useGT();
  const { viaEnvironmentId, environmentId, threadId, requestId, decisionTarget, title, label } =
    target;
  const source = useMemo(
    () =>
      createSoloRequestCardsAtom({
        targets: Atom.make([
          {
            thread: { environmentId, threadId },
            viaEnvironmentId,
            title: title ?? label,
            request: null,
            model: null,
          },
        ]),
        viaEnvironmentId,
        connectionPhase: environmentPresentations.connectionPhaseAtom,
        pendingRequests: orchestrationEnvironment.v2.pendingRequests,
        linkedPendingRequests: orchestrationEnvironment.v2.linkedPendingRequests,
      }),
    [environmentId, threadId, viaEnvironmentId, title, label],
  );
  const cards = useAtomValue(source);
  const snapshot = useAtomValue(
    orchestrationEnvironment.v2.linkedPendingRequests({
      environmentId: viaEnvironmentId,
      input: { environmentId, threadId },
    }),
  );
  const card = cards.find((c) => c.request?.id === requestId);
  const answered =
    snapshot._tag === "Success" &&
    snapshot.value.recentAnswers?.find(
      (a) => a.request.id === requestId && (!decisionTarget || a.runId === decisionTarget.runId),
    );
  if (answered) return <SoloAnswer receipt={answered} />;
  if (!card?.request)
    return (
      <AppText className="text-sm text-foreground-muted">
        {snapshot._tag === "Initial" ? gt`Loading request…` : gt`This request is unavailable.`}
      </AppText>
    );
  return (
    <SoloRequest
      key={JSON.stringify([environmentId, threadId, requestId, decisionTarget?.revision])}
      parent={{ environmentId: viaEnvironmentId, threadId }}
      card={card}
      initial={decisionTarget}
      inline
    />
  );
}

export function SoloRequest({
  parent,
  captainId,
  card,
  initial,
  inline = false,
}: {
  readonly parent: ScopedThreadRef;
  readonly captainId?: CaptainId;
  readonly card: SoloRequestCard;
  readonly initial?: SoloDecisionTarget | undefined;
  readonly inline?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const tokens = useDuetTokens();
  const { thread, request } = card;
  const shell = useQuietThreadShell(thread);
  const config = useEnvironmentServerConfig(thread.environmentId);
  const provider = config?.providers.find(
    (entry) => entry.instanceId === shell?.modelSelection.instanceId,
  );
  const stateAtom = decisionState(
    JSON.stringify([parent.environmentId, thread.environmentId, thread.threadId, request.id]),
  );
  const [state, setState] = useAtom(stateAtom);
  const registry = use(RegistryContext);
  const [firstTarget, setFirstTarget] = useState(initial ?? card.decisionTarget);
  if (!firstTarget && card.decisionTarget) setFirstTarget(card.decisionTarget);
  const opened = state.opened ?? firstTarget;
  const open = useOpenDuetNeedsYouEntry(
    captainId
      ? {
          kind: request.kind === "user_input" ? "input" : "approval",
          key: request.id,
          environmentId: parent.environmentId,
          captainId,
          threadRef: thread,
          requestId: request.id,
          title: card.title,
          updatedAt: request.createdAt,
          createdAt: request.createdAt,
          ...(card.decisionTarget ? { decisionTarget: card.decisionTarget } : {}),
        }
      : undefined,
    parent.environmentId,
    false,
    true,
  );
  const via = parent.environmentId;
  const relayConfig = useEnvironmentServerConfig(via);
  const permission = useAtomValue(
    card.linked
      ? peerLinkEnvironment.answerSolo.permissionAtom(via)
      : threadEnvironment.respondToRequestPermissionAtom(thread.environmentId),
  );
  const hasPermission =
    permission &&
    (!card.linked || relayConfig?.environment.capabilities.linkSoloDecisions === true);
  const relay = useAtomCommand(peerLinkEnvironment.answerSolo, { reportFailure: false });
  const dispatch = useAtomCommand(orchestrationEnvironment.v2.dispatchCommand, {
    reportFailure: false,
  });
  const responseStatus = state.status ?? "idle";
  const { changed, available, review, sendTarget } = soloDecision(
    card,
    state,
    firstTarget,
    hasPermission,
  );
  const send = async (
    response: Pick<SoloDecisionInput, "decision" | "answers"> | { decision: "acceptForSession" },
    choice: string,
  ) => {
    if (!opened || !sendTarget || registry.get(stateAtom) !== state) return;
    const linkedResponse = response.decision === "acceptForSession" ? null : response;
    if (card.linked && !linkedResponse) return;
    setState({ ...state, opened, status: "sending", choice });
    const result =
      card.linked && linkedResponse
        ? await relay({ environmentId: via, input: { ...opened, ...linkedResponse } })
        : await dispatch({
            environmentId: thread.environmentId,
            input: {
              type: "runtime-request.respond",
              commandId: CommandId.make(uuidv4()),
              threadId: thread.threadId,
              requestId: request.id,
              expectedRevision: opened.revision,
              ...response,
            },
          });
    const failure = result._tag === "Failure" ? Cause.squash<unknown>(result.cause) : null;
    const status =
      result._tag !== "Success"
        ? soloFailure(failure, card.linked)
        : "status" in result.value
          ? result.value.status
          : "accepted";
    const peerLabel =
      status === "incompatible" &&
      failure &&
      typeof failure === "object" &&
      "label" in failure &&
      typeof failure.label === "string"
        ? failure.label
        : undefined;
    registry.set(stateAtom, {
      ...state,
      opened,
      status,
      choice,
      ...(peerLabel ? { peerLabel } : {}),
    });
  };
  const options =
    card.state === "approval"
      ? (card.approval.options ?? [
          { decision: "accept" as const, label: gt`Allow once` },
          { decision: "acceptForSession" as const, label: gt`Allow session` },
          {
            decision: "decline" as const,
            label: gt({ context: "verb, rejects the approval request" })`Decline`,
          },
        ])
      : [];
  if (!inline)
    return (
      <DuetRequestPill
        tone="ghost"
        compact
        label={[
          gt`Needs you`,
          card.title,
          card.state === "question"
            ? card.question.questions[0]?.header
            : m(SOLO_REQUEST_KIND_LABEL[request.kind]),
        ]
          .filter(Boolean)
          .join(" · ")}
        onPress={() => open?.()}
        disabled={!open}
      />
    );
  const warning =
    card.state === "approval"
      ? card.approval.options?.find((option) => option.warning)?.warning
      : undefined;
  const question = request.kind === "user_input";
  return (
    <DuetRequestCard approval={!question}>
      <View className="flex-row items-center gap-2">
        <View
          className="items-center justify-center rounded-[7px]"
          style={{
            width: question ? 18 : 22,
            height: question ? 18 : 22,
            backgroundColor: tokens.card,
          }}
        >
          {shell ? (
            <ProviderIcon
              provider={provider?.driver ?? shell.modelSelection.instanceId}
              iconUrl={provider?.iconUrl}
              size={14}
            />
          ) : (
            <SymbolView name="robot" size={13} tintColor={tokens.cardMuted} />
          )}
        </View>
        <AppText
          numberOfLines={2}
          className="min-w-0 flex-1"
          accessibilityLiveRegion="polite"
          style={{ color: tokens.cardMuted, fontSize: 13 }}
        >
          {question
            ? gt`${{ name: card.title }} asks`
            : request.kind === "command"
              ? gt`${{ name: card.title }} wants to run a command`
              : gt`${{ name: card.title }} · ${{ request: m(SOLO_REQUEST_KIND_LABEL[request.kind]) }}`}
        </AppText>
        {open ? (
          <DuetRequestPill tone="ghost" compact label={gt`Open Solo`} onPress={open} />
        ) : null}
      </View>
      {card.state === "approval" ? (
        <>
          {card.approval.detail ? <RequestText text={card.approval.detail} command /> : null}
          {card.approval.files?.length ? (
            <RequestText text={card.approval.files.map((file) => file.path).join("\n")} command />
          ) : null}
          {card.approval.reason ? <RequestText text={card.approval.reason} /> : null}
          {warning ? (
            <AppText className="font-sans text-xs text-warning-foreground">{warning}</AppText>
          ) : null}
          {available && hasPermission ? (
            <View className="mt-1 flex-row flex-wrap gap-1.5">
              {options.map(({ decision, label }) =>
                soloApprovalAllowed(decision, card.linked) ? (
                  <DuetRequestPill
                    key={decision}
                    label={label}
                    tone={decision === "accept" ? "primary" : "ghost"}
                    disabled={responseStatus !== "idle" || changed}
                    onPress={() => void send({ decision }, label)}
                  />
                ) : null,
              )}
            </View>
          ) : null}
        </>
      ) : card.state === "question" ? (
        <QuestionFields
          question={card.question}
          disabled={responseStatus !== "idle" || !available || !hasPermission || changed}
          canAnswer={hasPermission || !!state.drafts}
          saved={state.drafts}
          save={(drafts) => setState({ ...state, ...(opened ? { opened } : {}), drafts })}
          onSubmit={(answers) =>
            void send(
              { answers },
              receiptLines({ questions: card.question.questions, request: { answers } })
                .map((line) => line.choice)
                .join("\n"),
            )
          }
        />
      ) : null}
      {changed || state.status === "unavailable" || state.status === "incompatible" ? (
        <AppText className="text-sm text-warning-foreground">
          {changed
            ? gt`This request changed. Review it before answering.`
            : state.status === "incompatible"
              ? gt`Update T3 Code on ${{ environment: state.peerLabel ?? thread.environmentId }}`
              : gt`Couldn't send the response.`}
        </AppText>
      ) : null}
      {review ? (
        <DuetRequestPill
          label={changed ? gt`Review request` : gt`Retry`}
          tone="soft"
          onPress={() => setState(review)}
        />
      ) : null}
      {!hasPermission || (!available && !changed) || state.status === "incompatible" ? (
        <AppText className="text-sm text-foreground-muted">
          {card.linked
            ? gt`Connect to the Solo's machine to reply.`
            : gt`This connection cannot respond to this request.`}
        </AppText>
      ) : null}
      {responseStatus === "accepted" ? (
        <AppText>{state.choice}</AppText>
      ) : responseStatus === "resolved" ? (
        <AppText>{gt`Already answered`}</AppText>
      ) : null}
    </DuetRequestCard>
  );
}

function RequestText({
  text,
  command = false,
}: {
  readonly text: string;
  readonly command?: boolean;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const { parts, tail, hiddenLength } = command
    ? approvalTextParts(text)
    : { parts: [{ text }], tail: [], hiddenLength: 0 };
  const displayedText = parts.map((part) => part.text).join("");
  return (
    <View
      className={command ? "rounded-[10px] px-2.5 py-2" : undefined}
      style={command ? { backgroundColor: tokens.codeBackground } : undefined}
    >
      <AppText
        style={
          command
            ? { fontSize: 12.5, lineHeight: 18 }
            : { fontSize: 13, lineHeight: 18, color: tokens.cardMuted }
        }
        numberOfLines={expanded ? undefined : 2}
        onTextLayout={(event) => {
          if (!expanded && event.nativeEvent.lines.length >= 2) setOverflows(true);
        }}
        className={
          command
            ? "font-mono text-xs text-foreground-secondary"
            : "font-sans text-sm text-foreground"
        }
      >
        {displayedText}
      </AppText>
      {expanded && hiddenLength > 0 ? (
        <>
          <AppText className="font-sans text-xs text-warning-foreground">
            {gt`${plural({ count: hiddenLength }, { one: gtPart`… ${{ hidden: hiddenLength.toLocaleString() }} character in the middle is not shown.`, other: gtPart`… ${{ hidden: hiddenLength.toLocaleString() }} characters in the middle are not shown.` })} The text ends with:`}
          </AppText>
          <AppText className="font-mono text-xs text-foreground-secondary">
            {tail.map((part) => part.text).join("")}
          </AppText>
        </>
      ) : null}
      {overflows || hiddenLength > 0 ? (
        <DuetRequestPill
          tone="ghost"
          compact
          label={expanded ? gt`Show less` : gt`Show more`}
          expanded={expanded}
          onPress={() => setExpanded(!expanded)}
        />
      ) : null}
    </View>
  );
}

function QuestionFields({
  saved,
  save,
  question,
  disabled,
  canAnswer,
  onSubmit,
}: {
  readonly saved: Drafts | undefined;
  readonly save: (drafts: Drafts) => void;
  readonly question: ThreadPendingUserInput;
  readonly disabled: boolean;
  readonly canAnswer: boolean;
  readonly onSubmit: (
    answers: NonNullable<ReturnType<typeof buildPendingUserInputAnswers>>,
  ) => void;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const drafts = seedUserInputDraftAnswers(question.questions, saved ?? {});
  const setDrafts = (update: (current: Drafts) => Drafts) => save(update(drafts));
  const answers = buildPendingUserInputAnswers(question.questions, drafts);
  const submit = () => {
    if (answers !== null) onSubmit(answers);
  };
  const inlineSend =
    question.questions.length === 1 && question.questions[0]?.allowCustomAnswer !== false;
  return (
    <View className="gap-2">
      {question.questions.map((item, index) => {
        const draft = drafts[item.id];
        const descriptions = selectedPendingUserInputOptionDescriptions(item, draft);
        return (
          <View key={item.id} className="gap-2">
            <AppText className="font-t3-medium" style={{ fontSize: 16, lineHeight: 22 }}>
              {item.question}
            </AppText>
            {canAnswer ? (
              <>
                <View className="flex-row flex-wrap gap-1.5">
                  {item.options.map((option) => {
                    const value = option.value ?? option.label;
                    const checked = isPendingUserInputOptionSelected(item, draft, value);
                    return (
                      <DuetRequestPill
                        key={value}
                        label={option.label}
                        tone={checked ? "primary" : "soft"}
                        role={item.multiSelect ? "checkbox" : "radio"}
                        checked={checked}
                        disabled={disabled}
                        hint={option.description}
                        onPress={() =>
                          setDrafts((current) => ({
                            ...current,
                            [item.id]: togglePendingUserInputOptionSelection(
                              item,
                              current[item.id],
                              value,
                            ),
                          }))
                        }
                      />
                    );
                  })}
                </View>
                {descriptions.map(({ value, description }) => (
                  <AppText key={value} style={{ color: tokens.cardMuted, fontSize: 13 }}>
                    {description}
                  </AppText>
                ))}
                {item.allowCustomAnswer !== false ? (
                  <View className="gap-1 pt-1">
                    <AppText style={{ color: tokens.cardMuted, fontSize: 13 }}>
                      {gt`Your answer`}
                    </AppText>
                    <View
                      className="min-h-[44px] flex-row items-center rounded-xl px-1"
                      style={{ backgroundColor: tokens.card }}
                    >
                      <TextInput
                        accessibilityLabel={gt`Custom answer for question ${{ number: index + 1 }}`}
                        placeholder={gt`Something else…`}
                        placeholderTextColor={tokens.placeholder}
                        className="min-h-[44px] min-w-0 flex-1 px-2 font-sans text-foreground"
                        style={{ fontSize: 15.5 }}
                        editable={!disabled}
                        value={draft?.customAnswer ?? ""}
                        onChangeText={(value) =>
                          setDrafts((current) => ({
                            ...current,
                            [item.id]: setPendingUserInputCustomAnswer(
                              item,
                              current[item.id],
                              value,
                            ),
                          }))
                        }
                      />
                      {inlineSend ? (
                        <DuetRequestPill
                          compact
                          tone="primary"
                          label={gt({ context: "verb, sends the answer" })`Send`}
                          disabled={disabled || answers === null}
                          onPress={submit}
                        />
                      ) : null}
                    </View>
                  </View>
                ) : null}
              </>
            ) : null}
          </View>
        );
      })}
      {canAnswer && !inlineSend ? (
        <View className="items-end">
          <DuetRequestPill
            tone="primary"
            label={gt`Send answer`}
            disabled={disabled || answers === null}
            onPress={submit}
          />
        </View>
      ) : null}
    </View>
  );
}
