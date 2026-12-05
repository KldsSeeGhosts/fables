import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { Pressable, type ColorValue } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentPresentation } from "../../state/presentation";
import { ThreadDisclosureChevron } from "./thread-work-log";

/** Messages from other agents fold to one line so the user's own messages stay easy to find. */
export function AgentMessageFoldHeader(props: {
  readonly environmentId: EnvironmentId;
  readonly senderThreadId?: ThreadId;
  /** A linked environment's sender title, for when this client cannot reach it. */
  readonly senderTitle?: string;
  readonly summary: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly iconSubtleColor: ColorValue;
  readonly bubbleForeground?: string;
  /** Another Duet's work handoff; one from a linked machine names that machine. */
  readonly handoff?: { readonly linked: boolean };
}) {
  const senderShell = useQuietThreadShell(
    props.senderThreadId ? scopeThreadRef(props.environmentId, props.senderThreadId) : null,
  );
  const linkedEnvironment = useEnvironmentPresentation(
    props.handoff?.linked ? props.environmentId : null,
  );
  const gt = useGT();
  const sender = senderShell?.title.trim() || props.senderTitle?.trim() || gt`Agent`;
  const machine = linkedEnvironment.presentation?.entry.target.label;
  const label = machine
    ? gt({
        context: "sender of a work handoff and the machine it was sent from",
      })`${{ sender }} on ${{ machine }}`
    : sender;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`${{ label }}: ${{ summary: props.summary }}`}
      accessibilityHint={
        props.expanded ? gt`Double tap to hide the message.` : gt`Double tap to show the message.`
      }
      accessibilityState={{ expanded: props.expanded }}
      hitSlop={4}
      className="min-h-10 flex-row items-center gap-1.5 px-3.5 py-2"
      onPress={() => {
        void Haptics.selectionAsync();
        props.onToggle();
      }}
    >
      <SymbolView
        name={props.handoff ? "arrow.uturn.forward" : "bubble.left.and.bubble.right"}
        size={14}
        weight="medium"
        {...(props.bubbleForeground
          ? { tintColor: props.bubbleForeground }
          : { tintColorClassName: "accent-user-bubble-foreground-muted" })}
        type="monochrome"
      />
      <Text
        numberOfLines={1}
        className={cn(
          "max-w-[50%] shrink-0 font-t3-medium text-sm",
          !props.bubbleForeground && "text-user-bubble-foreground-muted",
        )}
        style={{ color: props.bubbleForeground }}
      >
        {label}
      </Text>
      <Text
        numberOfLines={1}
        className={cn(
          "min-w-0 shrink text-sm",
          !props.bubbleForeground && "text-user-bubble-foreground",
        )}
        style={{ color: props.bubbleForeground }}
      >
        {props.summary}
      </Text>
      <ThreadDisclosureChevron
        expanded={props.expanded}
        collapsedDirection="down"
        size={11}
        tintColor={props.bubbleForeground ?? props.iconSubtleColor}
      />
    </Pressable>
  );
}
