import type { ReactNode } from "react";
import { Pressable, View, type AccessibilityRole } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useDuetTokens } from "./useDuetTokens";

export function DuetRequestCard(props: {
  readonly approval?: boolean;
  readonly children: ReactNode;
}) {
  const tokens = useDuetTokens();
  return (
    <View
      className="gap-2 rounded-[18px] border px-3.5 py-3"
      style={{
        backgroundColor: tokens.composer,
        borderColor: props.approval ? tokens.needsInputRing : tokens.panelBorder,
        boxShadow: tokens.panelShadow,
      }}
    >
      {props.children}
    </View>
  );
}

export function DuetRequestPill(props: {
  readonly label: string;
  readonly tone?: "primary" | "soft" | "ghost";
  readonly role?: AccessibilityRole;
  readonly checked?: boolean;
  readonly hint?: string | undefined;
  readonly disabled?: boolean;
  readonly compact?: boolean;
  readonly end?: boolean;
  readonly onPress: () => void;
}) {
  const tokens = useDuetTokens();
  const tone = props.tone ?? "soft";
  return (
    <Pressable
      accessibilityRole={props.role ?? "button"}
      accessibilityState={{ checked: props.checked, disabled: props.disabled }}
      accessibilityHint={props.hint}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={{ top: props.compact ? 7 : 4, bottom: props.compact ? 7 : 4 }}
      className={cn(
        "justify-center rounded-full",
        props.compact ? "min-h-[30px] px-3.5" : "min-h-9 px-3.5",
        props.end && "ml-auto",
        tone === "primary" && "bg-primary",
      )}
      style={({ pressed }) => ({
        ...(tone === "soft" ? { backgroundColor: pressed ? tokens.cardHover : tokens.card } : {}),
        opacity: props.disabled ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      <Text
        className={cn("font-t3-medium", tone === "primary" && "text-primary-foreground")}
        style={{ fontSize: 15 }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
