import { useAtomValue } from "@effect/atom-react";
import { type CaptainId, type ScopedThreadRef } from "@t3tools/contracts";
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
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages, plural, part as gtPart } from "gt-react-native";
import { useMemo, useRef, useState } from "react";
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
  const gt = useGT();
  const { environmentId, threadId } = parent;
  const assignments = useCaptainAssignments();
  const children = useAtomValue(environmentThreadShells.childThreadInputsAtom(parent));
  const cardsAtom = useMemo(
    () =>
      createSoloRequestCardsAtom({
        targets: Atom.make(
          selectSoloRequestTargets({
            parent: { environmentId, threadId },
            captainId,
            assignments,
            children,
          }),
        ),
        viaEnvironmentId: environmentId,
        connectionPhase: environmentPresentations.connectionPhaseAtom,
        pendingRequests: orchestrationEnvironment.v2.pendingRequests,
        linkedPendingRequests: orchestrationEnvironment.v2.linkedPendingRequests,
      }),
    [environmentId, threadId, captainId, assignments, children],
  );
  const cards = useAtomValue(cardsAtom);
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
              <SoloRequest key={key} captainId={captainId} parent={parent} card={card} />
            );
          })}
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
  const tokens = useDuetTokens();
  const { thread, request } = card;
  const shell = useQuietThreadShell(thread);
  const config = useEnvironmentServerConfig(thread.environmentId);
  const provider = config?.providers.find(
    (entry) => entry.instanceId === shell?.modelSelection.instanceId,
  );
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
    true,
  );
  const hasPermission = useAtomValue(
    threadEnvironment.respondToRequestPermissionAtom(thread.environmentId),
  );
  const approve = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const answer = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  const responseLocked = useRef(false);
  const [responseStatus, setResponseStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const input = { threadId: thread.threadId, requestId: request.id };
  const send = async (run: () => ReturnType<typeof approve>) => {
    if (!hasPermission || responseLocked.current) return;
    responseLocked.current = true;
    setResponseStatus("sending");
    setError(null);
    const result = await run();
    if (result._tag === "Success") {
      setResponseStatus("sent");
    } else {
      responseLocked.current = false;
      setResponseStatus("idle");
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(failure instanceof Error ? failure.message : gt`Couldn't send the response.`);
      }
    }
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
          { decision: "accept" as const, label: gt`Allow once` },
          { decision: "acceptForSession" as const, label: gt`Allow session` },
          {
            decision: "decline" as const,
            label: gt({ context: "verb, rejects the approval request" })`Decline`,
          },
        ])
      : [];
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
        <DuetRequestPill
          tone="ghost"
          compact
          label={gt`Open Solo`}
          accessibilityLabel={gt`Open Solo ${{ name: card.title }}`}
          onPress={() => open?.()}
          disabled={!open}
        />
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
              {options.map(({ decision, label }) => (
                <DuetRequestPill
                  key={decision}
                  label={label}
                  tone={
                    decision === "accept" ? "primary" : decision === "decline" ? "ghost" : "soft"
                  }
                  end={decision === "decline"}
                  disabled={responseStatus !== "idle"}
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
          disabled={responseStatus !== "idle" || !available || !hasPermission}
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
        <AppText
          accessibilityLiveRegion="polite"
          className="font-sans text-xs text-foreground-muted"
        >
          {card.state === "loading" ? (
            <T>Loading request…</T>
          ) : card.state === "unavailable" ? (
            <T>Couldn't load this request. Open Solo to view it.</T>
          ) : card.linked ? (
            <T>Connect to the Solo's machine to reply.</T>
          ) : !available ? (
            <T>The provider process for this request is no longer available.</T>
          ) : (
            <T>This connection cannot respond to this request.</T>
          )}
        </AppText>
      ) : null}
      {responseStatus === "sent" ? (
        <AppText
          accessibilityLiveRegion="polite"
          className="font-sans text-xs text-foreground-muted"
        >
          <T>Response sent. Waiting for the Solo.</T>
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
  const tokens = useDuetTokens();
  const [drafts, setDrafts] = useState(() => seedUserInputDraftAnswers(question.questions, {}));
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
        const descriptions = item.options.flatMap((option) =>
          option.description && option.description !== option.label ? [option.description] : [],
        );
        const selected = item.options.some((option) =>
          isPendingUserInputOptionSelected(item, draft, option.value ?? option.label),
        );
        return (
          <View key={item.id} className="gap-2">
            <AppText className="font-t3-medium" style={{ fontSize: 16, lineHeight: 22 }}>
              {item.question}
            </AppText>
            {canAnswer ? (
              <>
                <View className="flex-row flex-wrap gap-1.5">
                  {item.options.map((option, optionIndex) => {
                    const value = option.value ?? option.label;
                    const checked = isPendingUserInputOptionSelected(item, draft, value);
                    const emphasized =
                      checked ||
                      (!item.multiSelect && !selected && !draft?.customAnswer && optionIndex === 0);
                    return (
                      <DuetRequestPill
                        key={value}
                        label={option.label}
                        tone={emphasized ? "primary" : "soft"}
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
                {descriptions.length > 0 ? (
                  <AppText style={{ color: tokens.cardMuted, fontSize: 13 }}>
                    {descriptions.join(" · ")}
                  </AppText>
                ) : null}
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
