import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useDuetTokens } from "./useDuetTokens";

export function DuetConversationFileCard(props: {
  readonly name: string;
  readonly detail: string;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("Open {name}", { name: props.name })}
      accessibilityHint={props.detail}
      onPress={props.onOpen}
      className="min-h-[64px] w-full flex-row items-center gap-[12px] rounded-2xl px-[12px] py-2"
      style={({ pressed }) => ({ backgroundColor: pressed ? tokens.cardHover : tokens.card })}
    >
      <View
        className="size-[40px] items-center justify-center rounded-xl border"
        style={{ backgroundColor: tokens.background, borderColor: tokens.hairline }}
      >
        <SymbolView
          name={/\.(?:png|jpe?g|webp|gif)$/i.test(props.name) ? "photo" : "doc.text"}
          size={18}
          tintColor={tokens.cardMuted}
        />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="font-t3-medium" numberOfLines={1} style={{ fontSize: 14 }}>
          {props.name}
        </Text>
        <Text numberOfLines={1} style={{ fontSize: 12, color: tokens.cardMuted }}>
          {props.detail}
        </Text>
      </View>
      <SymbolView name="chevron.right" size={15} tintColor={tokens.icon} />
    </Pressable>
  );
}
