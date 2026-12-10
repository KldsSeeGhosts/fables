import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useDuetTokens } from "./useDuetTokens";

export function Section(props: {
  readonly title: string;
  readonly detail?: string;
  /** A control at the heading's end, such as a section-wide Stop. */
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  const tokens = useDuetTokens();
  return (
    <View className="mt-5 gap-1.5">
      <View className="flex-row items-center justify-between gap-2 px-1">
        <Text accessibilityRole="header" style={{ color: tokens.cardMuted, fontSize: 13.5 }}>
          {props.title}
        </Text>
        {props.detail ? (
          <Text style={{ color: tokens.cardMuted, fontSize: 12.5 }}>{props.detail}</Text>
        ) : null}
        {props.action}
      </View>
      {props.children}
    </View>
  );
}

export function ProfileCard(props: { readonly children: ReactNode }) {
  const tokens = useDuetTokens();
  return (
    <View className="overflow-hidden rounded-2xl" style={{ backgroundColor: tokens.card }}>
      {props.children}
    </View>
  );
}

export function ProfileRow(props: {
  readonly label: string;
  readonly accessibilityLabel?: string | undefined;
  readonly detail?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly expanded?: boolean | undefined;
  readonly timestamp?: string | undefined;
  /** Replaces the relative timestamp with another time, such as a Solo's run time. */
  readonly time?: ReactNode;
  readonly quiet?: boolean | undefined;
  readonly status?: ReactNode;
  readonly leading?: ReactNode;
  readonly icon?: AppSymbolName | undefined;
  readonly trailing?: ReactNode;
  readonly separated?: boolean | undefined;
  readonly current?: boolean;
  readonly disabled?: boolean | undefined;
  readonly onPress?: (() => void) | undefined;
  readonly onPressIn?: (() => void) | undefined;
}) {
  const tokens = useDuetTokens();
  const content = (
    <>
      {props.leading ??
        (props.icon ? (
          <SymbolView name={props.icon} size={20} tintColor={tokens.cardMuted} />
        ) : null)}
      <View className="min-w-0 flex-1">
        <Text
          numberOfLines={1}
          className={props.quiet ? "font-t3-medium" : "font-t3-semibold"}
          style={{
            fontSize: props.quiet ? 14 : 15,
            color: props.quiet ? tokens.cardMuted : tokens.foreground,
          }}
        >
          {props.label}
        </Text>
        {props.subtitle || props.status ? (
          <View className="flex-row items-center gap-1.5">
            {props.status}
            {props.subtitle ? (
              <Text
                className="min-w-0 flex-1"
                numberOfLines={1}
                style={{ fontSize: 13, color: tokens.cardMuted }}
              >
                {props.subtitle}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
      {props.detail ? (
        <Text
          numberOfLines={1}
          className="max-w-[45%] shrink"
          style={{ fontSize: 15, color: tokens.cardMuted }}
        >
          {props.detail}
        </Text>
      ) : null}
      {props.time || props.timestamp ? (
        <Text className="text-xs" style={{ color: tokens.cardMuted }}>
          {props.time ?? (props.timestamp ? <RelativeTime timestamp={props.timestamp} /> : null)}
        </Text>
      ) : null}
      {props.trailing}
      {props.onPress ? (
        <SymbolView
          name={
            props.expanded === undefined
              ? "chevron.right"
              : props.expanded
                ? "chevron.up"
                : "chevron.down"
          }
          size={16}
          tintColor={tokens.icon}
        />
      ) : null}
    </>
  );
  const rowClass = props.current
    ? "mx-1 mt-1 min-h-[52px] flex-row items-center gap-2.5 rounded-xl px-3 py-2"
    : "min-h-[52px] flex-row items-center gap-2.5 px-3 py-2";
  const style = {
    ...(props.current ? { backgroundColor: tokens.cardActive } : {}),
    ...(props.separated ? { borderTopWidth: 1, borderColor: tokens.hairline } : {}),
    ...(props.disabled ? { opacity: 0.45 } : {}),
  };
  return props.onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        props.accessibilityLabel ??
        [props.label, props.subtitle, props.detail].filter(Boolean).join(", ")
      }
      accessibilityState={{ disabled: props.disabled, expanded: props.expanded }}
      className={rowClass}
      disabled={props.disabled}
      onPress={props.onPress}
      onPressIn={props.onPressIn}
      style={({ pressed }) => ({
        ...style,
        ...(pressed ? { backgroundColor: tokens.cardHover } : {}),
      })}
    >
      {content}
    </Pressable>
  ) : (
    <View className={rowClass} style={style}>
      {content}
    </View>
  );
}
