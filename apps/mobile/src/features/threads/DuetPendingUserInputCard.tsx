import type { Captain } from "@t3tools/contracts";
import { isPendingUserInputOptionSelected } from "@t3tools/client-runtime/state/pending-user-input";
import { markdownProseDirection } from "@t3tools/shared/textDirection";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { DuetCreature } from "../captains/DuetCreature";
import { DuetRequestCard, DuetRequestPill } from "../captains/DuetRequestCard";
import { useDuetTokens } from "../captains/useDuetTokens";
import { QuestionText, type PendingUserInputCardProps } from "./PendingUserInputCard";
import { QuestionAttachments } from "./QuestionAttachments";

export function DuetPendingUserInputCard(
  props: Pick<
    PendingUserInputCardProps,
    | "environmentId"
    | "threadId"
    | "workspaceRoot"
    | "pendingUserInput"
    | "canOperateThread"
    | "maxHeight"
    | "drafts"
    | "answers"
    | "respondingUserInputId"
    | "onInputFocusChange"
    | "onSelectOption"
    | "onChangeCustomAnswer"
    | "onSubmit"
    | "onDismiss"
    | "onToggleCollapsed"
    | "collapsed"
  > & { readonly captain: Captain },
) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const { pendingUserInput, maxHeight } = props;
  const { requestId, questions } = pendingUserInput;
  const unavailable = pendingUserInput.responseCapability === "not_resumable";
  const sending = props.respondingUserInputId === requestId;
  const disabled = unavailable || sending || !props.canOperateThread;
  const inlineSend = questions.length === 1 && questions[0]?.allowCustomAnswer !== false;
  const scrollStyle = useAnimatedStyle(() => ({ maxHeight: maxHeight.value, flexShrink: 1 }));
  const send = (
    <DuetRequestPill
      label={gt("Send", { $context: "verb, sends the answer" })}
      compact={inlineSend}
      tone="primary"
      disabled={disabled || props.answers === null}
      onPress={() => void props.onSubmit()}
    />
  );
  return (
    <DuetRequestCard>
      <View className="flex-row items-center gap-3">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: !props.collapsed }}
          accessibilityLabel={gt("{name} asks", { name: props.captain.name })}
          accessibilityHint={props.collapsed ? gt("Expand user input") : gt("Collapse user input")}
          className="min-h-[20px] min-w-0 flex-1 flex-row items-center gap-2"
          hitSlop={{ top: 12, bottom: 12 }}
          onPress={props.onToggleCollapsed}
        >
          <DuetCreature captain={props.captain} size={18} state="waiting" visible={false} />
          <Text
            className="min-w-0 flex-1"
            style={{ color: tokens.cardMuted, fontSize: 13 }}
            accessibilityLiveRegion="polite"
          >
            {gt("{name} asks", { name: props.captain.name })}
          </Text>
          <SymbolView
            name={props.collapsed ? "chevron.up" : "chevron.down"}
            size={13}
            tintColor={tokens.icon}
          />
        </Pressable>
        {!unavailable && pendingUserInput.dismissible ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Dismiss without answering")}
            accessibilityState={{ disabled: sending }}
            className="size-[24px] items-center justify-center rounded-full active:opacity-60"
            hitSlop={10}
            disabled={sending}
            onPress={() => void props.onDismiss()}
          >
            <SymbolView name="xmark" size={13} tintColor={tokens.icon} />
          </Pressable>
        ) : null}
      </View>
      {props.collapsed ? null : (
        <Animated.ScrollView
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
          contentContainerClassName="gap-3"
          style={scrollStyle}
        >
          {questions.map((question) => {
            const draft = props.drafts[question.id];
            const descriptions = question.options.flatMap((option) =>
              option.description && option.description !== option.label ? [option.description] : [],
            );
            const anySelected = question.options.some((option) =>
              isPendingUserInputOptionSelected(
                question,
                draft,
                option.value ?? option.label.trim(),
              ),
            );
            const setDirection = markdownProseDirection(question.question);
            return (
              <View key={question.id} className="gap-2">
                {questions.length > 1 && question.header ? (
                  <Text className="font-t3-medium text-xs text-foreground-muted">
                    {question.header}
                  </Text>
                ) : null}
                <QuestionText
                  duetLayout
                  markdown={question.question}
                  environmentId={props.environmentId}
                  threadId={props.threadId}
                  workspaceRoot={props.workspaceRoot}
                  setDirection={setDirection}
                  preserveSoftBreaks
                />
                {unavailable ? null : (
                  <>
                    <View className="flex-row flex-wrap gap-1.5">
                      {question.options.map((option, index) => {
                        const value = option.value ?? option.label.trim();
                        const checked = isPendingUserInputOptionSelected(question, draft, value);
                        const emphasized =
                          checked ||
                          (!question.multiSelect &&
                            !anySelected &&
                            !draft?.customAnswer &&
                            index === 0);
                        return (
                          <DuetRequestPill
                            key={value}
                            label={option.label}
                            role={question.multiSelect ? "checkbox" : "radio"}
                            checked={checked}
                            hint={option.description}
                            tone={emphasized ? "primary" : "soft"}
                            disabled={disabled}
                            onPress={() =>
                              props.onSelectOption(requestId, question, value, {
                                submitSingleChoice: true,
                              })
                            }
                          />
                        );
                      })}
                    </View>
                    {descriptions.length > 0 ? (
                      <Text style={{ color: tokens.cardMuted, fontSize: 13 }}>
                        {descriptions.join(" · ")}
                      </Text>
                    ) : null}
                    {question.options.map((option) =>
                      option.preview ? (
                        <QuestionText
                          key={option.value ?? option.label}
                          markdown={option.preview}
                          environmentId={props.environmentId}
                          threadId={props.threadId}
                          workspaceRoot={props.workspaceRoot}
                          setDirection={setDirection}
                          preserveSoftBreaks
                        />
                      ) : null,
                    )}
                    {question.allowCustomAnswer !== false ? (
                      <QuestionAttachments
                        key={`${requestId}:${question.id}`}
                        requestId={requestId}
                        question={question}
                        questions={questions}
                        disabled={disabled}
                        value={draft?.customAnswer ?? ""}
                        onChangeText={(value) =>
                          props.onChangeCustomAnswer(requestId, question.id, value)
                        }
                        onInputFocusChange={props.onInputFocusChange}
                        duetLayout
                        answerAction={inlineSend ? send : undefined}
                      />
                    ) : null}
                  </>
                )}
              </View>
            );
          })}
          {!unavailable && !inlineSend ? <View className="items-end">{send}</View> : null}
          {unavailable || !props.canOperateThread ? (
            <Text className="text-sm text-foreground-muted">
              {unavailable
                ? gt(
                    "The provider process for this request is no longer available. Interrupt or restart the run to continue.",
                  )
                : gt("This connection cannot submit answers.")}
            </Text>
          ) : null}
        </Animated.ScrollView>
      )}
    </DuetRequestCard>
  );
}
