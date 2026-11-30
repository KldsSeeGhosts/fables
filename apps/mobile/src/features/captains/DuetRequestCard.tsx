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
      className="gap-[8px] rounded-[18px] border px-[14px] py-[12px]"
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
  readonly accessibilityLabel?: string;
  readonly tone?: "primary" | "soft" | "ghost";
  readonly role?: AccessibilityRole;
  readonly checked?: boolean;
  readonly expanded?: boolean;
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
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityRole={props.role ?? "button"}
      accessibilityState={{
        checked: props.checked,
        disabled: props.disabled,
        expanded: props.expanded,
      }}
      accessibilityHint={props.hint}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn("justify-center", props.end && "ml-auto")}
      style={({ pressed }) => ({
        minHeight: 44,
        minWidth: 44,
        opacity: props.disabled ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      <View
        pointerEvents="none"
        className={cn(
          "items-center justify-center rounded-full px-[14px]",
          props.compact ? "min-h-[30px]" : "min-h-[36px]",
          tone === "primary" && "bg-primary",
        )}
        style={tone === "soft" ? { backgroundColor: tokens.card } : undefined}
      >
        <Text
          className={cn("font-t3-medium", tone === "primary" && "text-primary-foreground")}
          style={{ fontSize: 15 }}
        >
          {props.label}
        </Text>
      </View>
    </Pressable>
  );
}
