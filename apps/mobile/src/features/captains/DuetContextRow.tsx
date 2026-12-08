import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  type Captain,
  type EnvironmentId,
} from "@t3tools/contracts";
import { msg, useGT } from "gt-react-native";
import { Pressable, useWindowDimensions, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import { makeQueuedMessageMetadata } from "../../lib/commandMetadata";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import {
  dispatchingQueuedMessageIdsAtom,
  useThreadOutboxMessages,
} from "../../state/use-thread-outbox";
import { ProfileCard } from "./DuetProfileRows";
import { duetCompactionState, duetContextWindow, hasQueuedCompactCommand } from "./duetContext";
import { useDuetTokens } from "./useDuetTokens";

/**
 * The Duet conversation's context window and its Compact action, under the profile in the
 * brief's Now tab. Compact follows the composer's standalone `/compact` path, and the state
 * the composer tracks for the thread is read here so the button reflects it from anywhere.
 */
export function DuetContextRow(props: {
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly hostAvailable: boolean;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  // Matches ListRowLayout: large text puts Compact on its own line so the usage keeps room.
  const stacked = useWindowDimensions().fontScale >= 1.5;
  const { environmentId, captain } = props;
  const threadRef = scopeThreadRef(environmentId, captain.primaryThreadId);
  const structure = useQuietThreadStructure(threadRef);
  const shell = useQuietThreadShell(threadRef);
  const context = duetContextWindow(structure);
  const queuedMessages = useThreadOutboxMessages();
  const dispatchingIds = useAtomValue(dispatchingQueuedMessageIdsAtom);
  // Creation messages are the thread's own setup, not part of its queue.
  const queue = (
    queuedMessages[scopedThreadKey(environmentId, captain.primaryThreadId)] ?? []
  ).filter((message) => message.creation === undefined);
  const dispatchingMessageId =
    queue.find((message) => dispatchingIds[message.messageId])?.messageId ?? null;
  const { isCompacting, hasCompactableConversation } = duetCompactionState({
    structure,
    queuedMessages: queue,
    dispatchingMessageId,
  });
  // A `/compact` still waiting its turn is not delivering, so it reads as idle yet must not
  // be asked for twice.
  const compactQueued = hasQueuedCompactCommand(queue);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const enabled =
    props.hostAvailable &&
    canOperate &&
    shell !== null &&
    !isCompacting &&
    !compactQueued &&
    hasCompactableConversation;

  const compact = () => {
    if (shell === null) return;
    // Goal commands belong to the thread itself, not the model or modes picked in a draft.
    const metadata = makeQueuedMessageMetadata();
    void enqueueThreadOutboxMessage({
      environmentId,
      threadId: captain.primaryThreadId,
      messageId: MessageId.make(metadata.messageId),
      commandId: CommandId.make(metadata.commandId),
      text: "/compact",
      restoreToDraft: false,
      attachments: [],
      modelSelection: shell.modelSelection,
      runtimeMode: shell.runtimeMode,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      createdAt: metadata.createdAt,
    }).catch((error: unknown) => {
      Dialog.alert(
        gt`Failed to compact context.`,
        error instanceof Error ? error.message : gt`Try again.`,
      );
    });
  };

  const maxTokens = context?.maxTokens != null && context.maxTokens > 0 ? context.maxTokens : null;
  const used =
    context !== null && maxTokens !== null
      ? Math.max(0, Math.min(100, context.usedPercentage ?? 0))
      : null;
  const usageLabel =
    context === null
      ? gt`The provider has not reported context usage.`
      : maxTokens !== null
        ? gt`Context: ${{ used: context.usedTokens.toLocaleString() }} / ${{ max: maxTokens.toLocaleString() }} tokens, ${{ percent: Math.round(used ?? 0) }}% used`
        : gt`Context: ${{ used: context.usedTokens.toLocaleString() }} tokens used`;

  return (
    <View className="mt-5">
      <ProfileCard>
        <View
          className={cn(
            "min-h-[52px] px-3 py-2",
            stacked ? "gap-2" : "flex-row items-center gap-2.5",
          )}
        >
          <View className={cn("flex-row items-center gap-2.5", stacked ? "" : "min-w-0 flex-1")}>
            <Text
              numberOfLines={1}
              className="font-t3-medium text-sm"
              style={{ color: tokens.cardMuted }}
            >
              {gt({ context: "context window row label" })`Context`}
            </Text>
            <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
              {used !== null ? (
                <View
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  className="h-1 flex-1 overflow-hidden rounded-full"
                  style={{ backgroundColor: tokens.hairline }}
                >
                  <View
                    className="h-1 rounded-full"
                    style={{ width: `${used}%`, backgroundColor: tokens.foreground }}
                  />
                </View>
              ) : null}
              <Text
                accessibilityLabel={usageLabel}
                numberOfLines={1}
                className="shrink-0 text-xs"
                style={{ color: tokens.cardMuted }}
              >
                {context === null
                  ? gt({ context: "context usage not reported" })`N/A`
                  : used !== null
                    ? `${Math.round(used)}%`
                    : ""}
              </Text>
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Compact context`}
            {...(enabled || hasCompactableConversation
              ? {}
              : { accessibilityHint: gt`Nothing to compact yet` })}
            accessibilityState={{ disabled: !enabled, busy: isCompacting }}
            disabled={!enabled}
            onPress={compact}
            className={cn("min-h-[44px] justify-center rounded-xl px-3", stacked && "items-center")}
            style={({ pressed }) => ({
              backgroundColor: pressed ? tokens.cardHover : tokens.cardActive,
              opacity: enabled ? 1 : 0.45,
            })}
          >
            <Text className="font-t3-medium text-sm">
              {isCompacting ? m(msg("Compacting…")) : gt`Compact`}
            </Text>
          </Pressable>
        </View>
      </ProfileCard>
    </View>
  );
}
