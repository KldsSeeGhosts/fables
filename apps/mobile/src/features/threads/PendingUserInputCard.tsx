import { Button } from "../../components/ui/Button";
import { QuestionAttachments } from "./QuestionAttachments";
import type { Captain, EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import {
  markdownProseDirection,
  textDirection,
  type TextDirection,
} from "@t3tools/shared/textDirection";
import { useNavigation } from "@react-navigation/native";
import { Plural, T, useGT, Var } from "gt-react-native";
import { useRef } from "react";
import { DuetRequestCard, DuetRequestPill } from "../captains/DuetRequestCard";
import { DuetCreature } from "../captains/DuetCreature";
import { useDuetTokens } from "../captains/useDuetTokens";
import { Platform, Pressable, ScrollView, View, type LayoutChangeEvent } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { cn } from "../../lib/cn";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import {
  fileRoutePathSegments,
  resolveFileLinkPath,
  resolveWorkspaceRelativeFilePath,
} from "../files/filePath";
import { useLiveThreadLinkLabels } from "../../state/entities";
import {
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { PendingUserInput } from "../../lib/threadActivity";

export interface PendingUserInputCardProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly canOperateThread: boolean;
  readonly pendingUserInput: PendingUserInput;
  readonly maxHeight: DerivedValue<number>;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onStopThread?: () => void;
  readonly cardProgress: SharedValue<number>;
  readonly cardCoverage: SharedValue<number>;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
  readonly onInputFocusChange?: (focused: boolean) => void;
  readonly drafts: Record<string, PendingUserInputDraftAnswer>;
  readonly answers: Record<string, string | ReadonlyArray<string>> | null;
  readonly respondingUserInputId: RuntimeRequestId | null;
  readonly onSelectOption: (
    requestId: RuntimeRequestId,
    question: ThreadUserInputQuestion,
    value: string,
  ) => void;
  readonly onChangeCustomAnswer: (
    requestId: RuntimeRequestId,
    questionId: string,
    customAnswer: string,
  ) => void;
  readonly onSubmit: () => Promise<unknown>;
  readonly onDismiss: () => Promise<unknown>;
}

function proseDirectionStyle(text: string, setDirection: TextDirection | undefined) {
  const direction = textDirection(text);
  return {
    ...(direction ? { direction, writingDirection: direction } : null),
    textAlign: (direction === "rtl") === (setDirection === "rtl") ? "left" : "right",
  } as const;
}

function QuestionText(props: {
  readonly markdown: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly setDirection: TextDirection | undefined;
  readonly preserveSoftBreaks?: boolean;
  readonly duetLayout?: boolean;
}) {
  const styles = useMarkdownPreviewStyles();
  const markdown = useLiveThreadLinkLabels(props.markdown, props.environmentId);
  const navigation = useNavigation();
  const openPullRequest = useOpenPullRequest();
  const openLink = (href: string) => {
    const link = resolveMarkdownLinkPresentation(href);
    if (link.kind !== "file") {
      void openPullRequest(href);
      return;
    }
    const path = resolveFileLinkPath(props.workspaceRoot, link.path);
    if (path === null) return;
    navigation.navigate("ThreadFile", {
      environmentId: String(props.environmentId),
      threadId: String(props.threadId),
      path: fileRoutePathSegments(
        resolveWorkspaceRelativeFilePath(props.workspaceRoot, path) ?? path,
      ),
      ...(link.line ? { line: String(link.line) } : {}),
    });
  };
  return (
    <SelectableMarkdownText
      markdown={markdown}
      textStyle={
        props.duetLayout
          ? {
              ...styles.nativeTextStyle,
              fontSize: 16,
              lineHeight: 22,
              fontFamily: styles.nativeTextStyle.boldFontFamily,
            }
          : styles.nativeTextStyle
      }
      writingDirection={markdownProseDirection(markdown)}
      // Android's renderer aligns relative to each paragraph's direction.
      textAlign={
        Platform.OS === "android" ? undefined : props.setDirection === "rtl" ? "right" : "left"
      }
      onLinkPress={openLink}
      preserveSoftBreaks={props.preserveSoftBreaks}
    />
  );
}

export function PendingUserInputCard(props: PendingUserInputCardProps) {
  const gt = useGT();
  const questionCount = props.pendingUserInput.questions.length;
  const canRespond = props.pendingUserInput.responseCapability !== "not_resumable";
  const isResponding = props.respondingUserInputId === props.pendingUserInput.requestId;
  const responseDisabled = !canRespond || isResponding;
  const setDirection = markdownProseDirection(
    props.pendingUserInput.questions
      .flatMap((question) => [
        question.header,
        question.question,
        ...question.options.flatMap((option) => [option.label, option.description ?? ""]),
      ])
      .join(" "),
  );

  const { cardCoverage, cardProgress, maxHeight } = props;
  const barHeightRef = useRef(0);
  const cardHeightRef = useRef(0);
  const cardHeight = useSharedValue(0);
  const notifyCoverage = () => {
    // The card resizes with the keyboard every frame, so easing each sample would leave the
    // feed inset and floating controls trailing it.
    cardCoverage.set(Math.max(0, cardHeightRef.current - barHeightRef.current));
  };
  const handleBarLayout = (event: LayoutChangeEvent) => {
    barHeightRef.current = event.nativeEvent.layout.height;
    notifyCoverage();
  };
  const handleCardLayout = (event: LayoutChangeEvent) => {
    cardHeightRef.current = event.nativeEvent.layout.height;
    cardHeight.set(event.nativeEvent.layout.height);
    notifyCoverage();
  };
  const cardAnimatedStyle = useAnimatedStyle(() => {
    const progress = cardProgress.value;
    const travel = Platform.OS === "android" ? cardCoverage.value : cardHeight.value;
    return {
      maxHeight: maxHeight.value,
      opacity:
        Platform.OS === "android"
          ? Math.min(1, (progress * cardHeight.value) / Math.max(1, cardHeight.value - travel))
          : 1,
      transform: [{ translateY: (1 - progress) * travel }],
    };
  });
  // Android hit-tests inside the parent; its height is also the space the card takes below the feed.
  const androidBoundsStyle = useAnimatedStyle(() => ({
    paddingTop: cardCoverage.value * cardProgress.value,
  }));
  const overlayHeightStyle = useAnimatedStyle(() => ({ height: maxHeight.value }));

  const stopButton = props.onStopThread ? (
    <ControlPill
      accessibilityLabel={gt("Stop", { $context: "verb, stops the thread" })}
      icon="stop.fill"
      variant="danger"
      disabled={!props.canOperateThread}
      onPress={props.onStopThread}
    />
  ) : null;
  const bar = (
    <View
      onLayout={handleBarLayout}
      pointerEvents={props.collapsed ? "auto" : "none"}
      accessibilityElementsHidden={!props.collapsed}
      importantForAccessibility={props.collapsed ? "auto" : "no-hide-descendants"}
      className="flex-row items-center gap-2 rounded-full border border-border bg-card-alt py-1.5 pl-4 pr-1.5"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt(
          "{count, plural, one {Expand user input, {count} question} other {Expand user input, {count} questions}}",
          { count: questionCount },
        )}
        onPress={props.onToggleCollapsed}
        className="min-h-[44px] flex-1 flex-row items-center gap-2 active:opacity-70"
      >
        <Text className="font-t3-bold text-2xs text-foreground-secondary">
          <T>User input needed</T>
        </Text>
        <Text className="font-sans text-xs text-foreground-muted">
          <T>
            <Plural
              n={questionCount}
              one={
                <>
                  <Var>{questionCount}</Var> question
                </>
              }
              other={
                <>
                  <Var>{questionCount}</Var> questions
                </>
              }
            />
          </T>
        </Text>
        <View className="flex-1" />
        <SymbolView
          name="chevron.up"
          size={12}
          tintColorClassName={"accent-icon-subtle"}
          type="monochrome"
        />
      </Pressable>
      {stopButton}
    </View>
  );
  const card = (
    <Animated.View
      onLayout={handleCardLayout}
      pointerEvents={props.collapsed ? "none" : "auto"}
      accessibilityElementsHidden={props.collapsed}
      importantForAccessibility={props.collapsed ? "no-hide-descendants" : "auto"}
      className="overflow-hidden gap-1.5 rounded-[20px] border border-border bg-card-alt p-3"
      style={cardAnimatedStyle}
    >
      <View className="flex-row items-center gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Collapse user input")}
          onPress={props.onToggleCollapsed}
          className="min-h-[44px] flex-1 flex-row items-center gap-2 active:opacity-70"
        >
          <Text className="min-w-0 flex-1 font-t3-bold text-sm text-foreground">
            <T>User input needed</T>
          </Text>
          <View className="h-8 w-8 items-center justify-center rounded-full bg-subtle-strong">
            <SymbolView
              name="chevron.down"
              size={13}
              tintColorClassName={"accent-icon-subtle"}
              type="monochrome"
            />
          </View>
        </Pressable>
        {stopButton}
      </View>
      <ScrollView
        bounces={false}
        className="min-h-0"
        contentContainerClassName="gap-2.5"
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        showsVerticalScrollIndicator
        style={{ flexShrink: 1 }}
      >
        {!canRespond ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted">
            <T>
              The provider process for this request is no longer available. Interrupt or restart the
              run to continue.
            </T>
          </Text>
        ) : null}
        {props.pendingUserInput.questions.map((question) => {
          const draft = props.drafts[question.id];
          return (
            <View key={question.id} className="gap-2 pt-1">
              <Text
                className="font-t3-bold text-xs text-foreground-muted"
                style={proseDirectionStyle(question.header, setDirection)}
              >
                {question.header}
              </Text>
              <QuestionText
                markdown={question.question}
                environmentId={props.environmentId}
                threadId={props.threadId}
                workspaceRoot={props.workspaceRoot}
                setDirection={setDirection}
                preserveSoftBreaks
              />
              <View className="gap-1.5">
                {question.options.map((option) => {
                  const optionValue = option.value ?? option.label.trim();
                  const selected = isPendingUserInputOptionSelected(question, draft, optionValue);
                  const description =
                    option.description !== option.label ? option.description : undefined;
                  return (
                    <View key={optionValue} className="gap-1.5">
                      <Pressable
                        accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                        accessibilityState={{ checked: selected, disabled: responseDisabled }}
                        disabled={responseDisabled}
                        className={cn(
                          "min-h-[44px] w-full flex-row items-center gap-2.5 rounded-xl border px-3 py-2 active:bg-subtle-strong",
                          selected
                            ? "border-primary bg-primary/10"
                            : "border-input-border bg-input",
                          responseDisabled && "opacity-60",
                        )}
                        style={{ direction: setDirection }}
                        onPress={() =>
                          props.onSelectOption(
                            props.pendingUserInput.requestId,
                            question,
                            optionValue,
                          )
                        }
                      >
                        <View
                          className={cn(
                            "size-4 shrink-0 items-center justify-center border",
                            question.multiSelect ? "rounded" : "rounded-full",
                            selected ? "border-primary" : "border-icon-subtle",
                          )}
                        >
                          {selected &&
                            (question.multiSelect ? (
                              <SymbolView
                                name="checkmark"
                                size={11}
                                tintColorClassName="accent-primary"
                              />
                            ) : (
                              <View className="size-2 rounded-full bg-primary" />
                            ))}
                        </View>
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text
                            className="font-t3-bold text-sm text-foreground"
                            style={proseDirectionStyle(option.label, setDirection)}
                          >
                            {option.label}
                          </Text>
                          {description ? (
                            <Text
                              className="font-sans text-sm leading-5 text-foreground-muted"
                              style={proseDirectionStyle(description, setDirection)}
                            >
                              {description}
                            </Text>
                          ) : null}
                        </View>
                      </Pressable>
                      {option.preview ? (
                        <View className="px-3.5">
                          <QuestionText
                            markdown={option.preview}
                            environmentId={props.environmentId}
                            threadId={props.threadId}
                            workspaceRoot={props.workspaceRoot}
                            setDirection={setDirection}
                            preserveSoftBreaks
                          />
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
              {question.allowCustomAnswer !== false ? (
                <QuestionAttachments
                  key={`${props.pendingUserInput.requestId}:${question.id}`}
                  requestId={props.pendingUserInput.requestId}
                  question={question}
                  questions={props.pendingUserInput.questions}
                  disabled={responseDisabled}
                  value={draft?.customAnswer ?? ""}
                  onChangeText={(value) =>
                    props.onChangeCustomAnswer(props.pendingUserInput.requestId, question.id, value)
                  }
                  onInputFocusChange={props.onInputFocusChange}
                />
              ) : null}
            </View>
          );
        })}
        <View className="flex-row flex-wrap justify-end gap-1">
          {props.pendingUserInput.dismissible ? (
            <Button
              label={gt("Dismiss without answering")}
              tone="text"
              disabled={isResponding}
              onPress={() => void props.onDismiss()}
            />
          ) : null}
          <Button
            label={gt("Submit answers")}
            tone="primary"
            disabled={!props.canOperateThread || responseDisabled || props.answers === null}
            onPress={() => void props.onSubmit()}
          />
        </View>
        {!props.canOperateThread ? (
          <Text className="font-sans text-xs text-foreground-tertiary">
            <T>This connection cannot submit answers.</T>
          </Text>
        ) : null}
      </ScrollView>
    </Animated.View>
  );
  return (
    <Animated.View
      className="relative"
      style={Platform.OS === "android" ? androidBoundsStyle : undefined}
      onLayout={props.onLayout}
    >
      {bar}
      <Animated.View
        pointerEvents={props.collapsed ? "none" : "box-none"}
        className="absolute inset-x-0 bottom-0 justify-end overflow-hidden"
        style={overlayHeightStyle}
      >
        {card}
      </Animated.View>
    </Animated.View>
  );
}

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
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: !props.collapsed }}
        accessibilityLabel={gt("{name} asks", { name: props.captain.name })}
        accessibilityHint={props.collapsed ? gt("Expand user input") : gt("Collapse user input")}
        className="min-h-5 flex-row items-center gap-2"
        hitSlop={{ top: 10, bottom: 10 }}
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
                            onPress={() => props.onSelectOption(requestId, question, value)}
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
          {!unavailable && (!inlineSend || pendingUserInput.dismissible) ? (
            <View className="flex-row flex-wrap justify-end gap-1">
              {pendingUserInput.dismissible ? (
                <DuetRequestPill
                  tone="ghost"
                  label={gt("Dismiss without answering")}
                  disabled={sending}
                  onPress={() => void props.onDismiss()}
                />
              ) : null}
              {inlineSend ? null : send}
            </View>
          ) : null}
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
