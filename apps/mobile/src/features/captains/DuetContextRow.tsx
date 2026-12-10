import { useAtomValue } from "@effect/atom-react";
import { deriveLatestCaptainContextDiagnostics } from "@t3tools/client-runtime/state/context-window";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  type Captain,
  type EnvironmentId,
  type OrchestrationV2CaptainContextDiagnostics,
} from "@t3tools/contracts";
import { msg, useGT } from "gt-react-native";
import { Pressable, useWindowDimensions, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { SymbolView } from "../../components/ui/AppSymbol";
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
import { duetCompactionState, duetContextWindow, hasQueuedCompactCommand } from "./duetContext";
import { useDuetDetailsSky, useDuetTokens } from "./useDuetTokens";

/**
 * The Duet conversation's context window and its Compact action, with its latest briefing, in
 * the tinted meters card under the profile's head. Compact follows the composer's standalone `/compact` path, and the state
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
  const briefing = deriveLatestCaptainContextDiagnostics(structure?.projection);
  const sky = useDuetDetailsSky();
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
    <View
      className="mt-1 overflow-hidden rounded-2xl"
      style={{ backgroundColor: sky.meters, borderWidth: 1, borderColor: sky.metersRim }}
    >
      <View
        className={cn(
          "min-h-[52px] py-1.5 pl-3 pr-1.5",
          stacked ? "gap-2" : "flex-row items-center gap-2.5",
        )}
      >
        <View className={cn("flex-row items-center gap-2.5", stacked ? "" : "min-w-0 flex-1")}>
          <SymbolView
            name={{ ios: "gauge.with.dots.needle.33percent", android: "bolt" }}
            size={17}
            tintColor={tokens.cardMuted}
          />
          <Text numberOfLines={1} className="font-t3-medium text-sm">
            {gt({ context: "context window row label" })`Context`}
          </Text>
          <View className="min-w-0 flex-1 flex-row items-center gap-2">
            {used !== null ? <MeterBar percent={used} fill={tokens.foreground} /> : null}
            <Text
              accessibilityLabel={usageLabel}
              numberOfLines={1}
              className={cn("shrink-0 text-xs", used === null && "ml-auto")}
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
          className={cn("min-h-[44px] justify-center", stacked && "items-center")}
          style={({ pressed }) => ({ opacity: enabled ? (pressed ? 0.6 : 1) : 0.45 })}
        >
          <View className="rounded-full px-3 py-1.5" style={{ backgroundColor: sky.chip }}>
            <Text className="font-t3-medium text-sm">
              {isCompacting ? m(msg("Compacting…")) : gt`Compact`}
            </Text>
          </View>
        </Pressable>
      </View>
      {briefing ? <DuetBriefingRow diagnostics={briefing} /> : null}
    </View>
  );
}

function MeterBar(props: { readonly percent: number; readonly fill: string }) {
  const tokens = useDuetTokens();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="h-1 min-w-8 flex-1 overflow-hidden rounded-full"
      style={{ backgroundColor: tokens.hairline }}
    >
      {props.percent > 0 ? (
        <View
          className="h-1 rounded-full"
          style={{ width: `${Math.max(props.percent, 2)}%`, backgroundColor: props.fill }}
        />
      ) : null}
    </View>
  );
}

/**
 * The Duet briefing sent with the latest run, as desktop's details show it: its share of the
 * byte budget, or how its delivery fell short. A tap says the rest.
 */
function DuetBriefingRow(props: {
  readonly diagnostics: OrchestrationV2CaptainContextDiagnostics;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const { mode, complete, totalBytes, maxBytes, transportOutcome } = props.diagnostics;
  const used = maxBytes > 0 ? Math.max(0, Math.min(100, (totalBytes / maxBytes) * 100)) : null;
  const undelivered = transportOutcome !== "delivered";
  const modeLabel =
    mode === "full"
      ? gt({ context: "Duet briefing mode" })`Full`
      : gt({ context: "Duet briefing mode" })`Unchanged`;
  const statusLabel = complete
    ? gt({ context: "Duet briefing status" })`Complete`
    : gt({ context: "Duet briefing status" })`Trimmed`;
  const deliveryLabel =
    transportOutcome === "dropped"
      ? gt({ context: "Duet briefing delivery" })`Dropped`
      : transportOutcome === "fallback"
        ? gt({ context: "Duet briefing delivery" })`Fallback`
        : gt({ context: "Duet briefing delivery" })`Delivered`;
  const budget = gt`${{ used: formatBytes(totalBytes) }} / ${{ max: formatBytes(maxBytes) }}`;
  const label = gt({ context: "Duet briefing row label" })`Briefing`;
  const rim = useDuetDetailsSky().metersRim;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Briefing: ${{ budget }}, ${{ mode: modeLabel }}, ${{ status: statusLabel }}, ${{ delivery: deliveryLabel }}`}
      onPress={() =>
        Dialog.alert(label, [budget, modeLabel, statusLabel, deliveryLabel].join("\n"))
      }
      className="min-h-[44px] flex-row items-center gap-2.5 border-t pl-3 pr-3"
      style={({ pressed }) => ({ borderTopColor: rim, opacity: pressed ? 0.6 : 1 })}
    >
      <SymbolView name="doc.text" size={17} tintColor={tokens.cardMuted} />
      <Text numberOfLines={1} className="font-t3-medium text-sm">
        {label}
      </Text>
      <View className="min-w-0 flex-1 flex-row items-center gap-2">
        {used !== null ? (
          <MeterBar percent={used} fill={undelivered ? tokens.needsInput : tokens.foreground} />
        ) : null}
        <Text
          numberOfLines={1}
          className={cn("shrink-0 text-xs", used === null && "ml-auto")}
          style={{ color: undelivered ? tokens.needsInputText : tokens.cardMuted }}
        >
          {undelivered ? deliveryLabel : used !== null ? `${Math.round(used)}%` : ""}
        </Text>
      </View>
    </Pressable>
  );
}
