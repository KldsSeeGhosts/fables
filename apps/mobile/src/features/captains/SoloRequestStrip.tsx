import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type CaptainId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  createSoloRequestCardsAtom,
  selectSoloRequestTargets,
  SOLO_REQUEST_KIND_LABEL,
  type SoloRequestCard,
} from "@t3tools/client-runtime/state/captains";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  approvalTextParts,
  seedUserInputDraftAnswers,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { formatModelSlugName } from "@t3tools/shared/model";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { ScrollView, TextInput, View } from "react-native";
import Animated, { useAnimatedStyle, type DerivedValue } from "react-native-reanimated";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenDuetNeedsYouEntry } from "./DuetNeedsYouSection";
import { useCaptainAssignments } from "./useCaptainsDirectory";

export function SoloRequestStrip({
  parent,
  captainId,
  maxHeight,
}: {
  readonly parent: ScopedThreadRef;
  readonly captainId: CaptainId;
  readonly maxHeight: DerivedValue<number>;
}) {
  const assignments = useCaptainAssignments();
  const children = useAtomValue(environmentThreadShells.childThreadInputsAtom(parent));
  const cardsAtom = createSoloRequestCardsAtom({
    targets: Atom.make(selectSoloRequestTargets({ parent, captainId, assignments, children })),
    viaEnvironmentId: parent.environmentId,
    connectionPhase: environmentPresentations.connectionPhaseAtom,
    pendingRequests: orchestrationEnvironment.v2.pendingRequests,
    linkedPendingRequests: orchestrationEnvironment.v2.linkedPendingRequests,
  });
  const cards = useAtomValue(cardsAtom);
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: Math.min(330, maxHeight.value / 2) }));
  if (cards.length === 0) return null;
  return (
    <Animated.View style={heightStyle} className="overflow-hidden">
      <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
        <View className="mx-3.5 my-2 gap-2">
          {cards.map((card) => (
            <SoloRequest
              key={JSON.stringify([
                card.thread.environmentId,
                card.thread.threadId,
                card.request.id,
              ])}
              captainId={captainId}
              parent={parent}
              card={card}
            />
          ))}
        </View>
      </ScrollView>
    </Animated.View>
  );
}

function SoloRequest({
  parent,
  captainId,
  card,
}: {
  readonly parent: ScopedThreadRef;
  readonly captainId: CaptainId;
  readonly card: SoloRequestCard;
}) {
  const gt = useGT();
  const m = useMessages();
  const { thread, request } = card;
  const open = useOpenDuetNeedsYouEntry(
    {
      kind: request.kind === "user_input" ? "input" : "approval",
      key: request.id,
      environmentId: parent.environmentId,
      captainId,
      threadRef: thread,
      requestId: request.id,
      title: card.title,
      updatedAt: request.createdAt,
      createdAt: request.createdAt,
    },
    parent.environmentId,
    false,
  );
  const hasPermission = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const approve = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const answer = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = { threadId: thread.threadId, requestId: request.id };
  const send = async (run: () => ReturnType<typeof approve>) => {
    if (!hasPermission || sending) return;
    setSending(true);
    setError(null);
    const result = await run();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : gt("Couldn't send the response."));
    }
    setSending(false);
    return result;
  };
  const available =
    !card.linked &&
    (card.state === "approval"
      ? card.approval.responseCapability === "live"
      : card.state === "question" && card.question.responseCapability !== "not_resumable");
  const options =
    card.state === "approval"
      ? (card.approval.options ?? [
          { decision: "accept" as const, label: gt("Allow once") },
          { decision: "acceptForSession" as const, label: gt("Allow session") },
          {
            decision: "decline" as const,
            label: gt("Decline", { $context: "verb, rejects the approval request" }),
          },
        ])
      : [];
  const warning =
    card.state === "approval"
      ? card.approval.options?.find((option) => option.warning)?.warning
      : undefined;
  return (
    <View className="gap-1.5 rounded-2xl border border-border bg-card-alt p-2.5">
      <View className="flex-row items-center gap-2">
        <View className="min-w-0 flex-1">
          <AppText numberOfLines={1} className="font-t3-semibold text-sm text-foreground">
            {card.title}
          </AppText>
          <AppText numberOfLines={1} className="font-sans text-xs text-foreground-muted">
            {m(SOLO_REQUEST_KIND_LABEL[request.kind])}
            {card.model ? ` · ${formatModelSlugName(card.model)}` : null}
          </AppText>
        </View>
        <Button size="compact" tone="text" label={gt("Open Solo")} onPress={() => open?.()} />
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
            <View className="flex-row flex-wrap gap-1.5">
              {options.map(({ decision, label }) => (
                <Button
                  key={decision}
                  label={label}
                  size="compact"
                  tone={
                    decision === "accept"
                      ? "primary"
                      : decision === "decline"
                        ? "danger"
                        : "secondary"
                  }
                  disabled={sending}
                  onPress={() =>
                    void send(() =>
                      approve({
                        environmentId: thread.environmentId,
                        input: { ...input, decision },
                      }),
                    )
                  }
                />
              ))}
            </View>
          ) : null}
        </>
      ) : card.state === "question" ? (
        <QuestionFields
          question={card.question}
          disabled={sending || !available || !hasPermission}
          canAnswer={available && hasPermission}
          onSubmit={(answers) =>
            void send(() =>
              answer({
                environmentId: thread.environmentId,
                input: { ...input, answers },
              }),
            )
          }
        />
      ) : null}
      {card.linked ||
      card.state === "unavailable" ||
      card.state === "loading" ||
      !available ||
      !hasPermission ? (
        <AppText className="font-sans text-xs text-foreground-muted">
          {card.linked ? (
            <T>Connect to the Solo's machine to reply.</T>
          ) : card.state === "loading" ? (
            <T>Loading request…</T>
          ) : card.state === "unavailable" ? (
            <T>Open Solo to view this request.</T>
          ) : !available ? (
            <T>The provider process for this request is no longer available.</T>
          ) : (
            <T>This connection cannot respond to this request.</T>
          )}
        </AppText>
      ) : null}
      {error ? (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-xs text-danger-foreground"
        >
          {error}
        </AppText>
      ) : null}
    </View>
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
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const { parts, tail, hiddenLength } = command
    ? approvalTextParts(text)
    : { parts: [{ text }], tail: [], hiddenLength: 0 };
  const displayedText = parts.map((part) => part.text).join("");
  return (
    <View>
      <AppText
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
            {gt(
              "{count, plural, one {… {hidden} character in the middle is not shown.} other {… {hidden} characters in the middle are not shown.}} The text ends with:",
              { count: hiddenLength, hidden: hiddenLength.toLocaleString() },
            )}
          </AppText>
          <AppText className="font-mono text-xs text-foreground-secondary">
            {tail.map((part) => part.text).join("")}
          </AppText>
        </>
      ) : null}
      {overflows || hiddenLength > 0 ? (
        <Button
          size="compact"
          tone="text"
          label={expanded ? gt("Show less") : gt("Show more")}
          onPress={() => setExpanded(!expanded)}
        />
      ) : null}
    </View>
  );
}

function QuestionFields({
  question,
  disabled,
  canAnswer,
  onSubmit,
}: {
  readonly question: ThreadPendingUserInput;
  readonly disabled: boolean;
  readonly canAnswer: boolean;
  readonly onSubmit: (
    answers: NonNullable<ReturnType<typeof buildPendingUserInputAnswers>>,
  ) => void;
}) {
  const gt = useGT();
  const [drafts, setDrafts] = useState(() => seedUserInputDraftAnswers(question.questions, {}));
  const answers = buildPendingUserInputAnswers(question.questions, drafts);
  return (
    <View className="gap-2">
      {question.questions.map((item, index) => (
        <View key={item.id} className="gap-1.5">
          <RequestText text={item.question} />
          {canAnswer ? (
            <>
              <View className="flex-row flex-wrap gap-1.5">
                {item.options.map((option) => {
                  const value = option.value ?? option.label;
                  const selected = isPendingUserInputOptionSelected(item, drafts[item.id], value);
                  return (
                    <Button
                      key={value}
                      label={option.label}
                      size="compact"
                      tone={selected ? "primary" : "secondary"}
                      disabled={disabled}
                      accessibilityHint={option.description}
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
              {item.allowCustomAnswer !== false ? (
                <TextInput
                  accessibilityLabel={gt("Custom answer for question {number}", {
                    number: index + 1,
                  })}
                  placeholder={gt("Type an answer")}
                  className="min-h-10 rounded-xl border border-border px-2.5 font-sans text-sm text-foreground"
                  editable={!disabled}
                  value={drafts[item.id]?.customAnswer ?? ""}
                  onChangeText={(value) =>
                    setDrafts((current) => ({
                      ...current,
                      [item.id]: setPendingUserInputCustomAnswer(item, current[item.id], value),
                    }))
                  }
                />
              ) : null}
            </>
          ) : null}
        </View>
      ))}
      {canAnswer ? (
        <Button
          size="compact"
          tone="primary"
          label={gt("Send answer")}
          disabled={disabled || answers === null}
          onPress={() => {
            if (answers !== null) onSubmit(answers);
          }}
        />
      ) : null}
    </View>
  );
}
