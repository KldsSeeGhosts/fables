import { useNavigation } from "@react-navigation/native";
import type { CaptainId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import {
  captainPeerMessages,
  unreadCaptainPeerCount,
  useCaptainPeerMailbox,
} from "./captainPeerMailbox";
import { DuetProfileRoundButton } from "./DuetProfileChrome";
import { useDuetTokens } from "./useDuetTokens";

/** Duet header inbox button; its red count is incoming peer mail not yet marked read. */
export function CaptainPeerInboxButton(props: {
  readonly captainId: CaptainId;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const tokens = useDuetTokens();
  const mailbox = useCaptainPeerMailbox(props.threadRef, true, { poll: true });
  const unreadCount = unreadCaptainPeerCount(
    captainPeerMessages(mailbox.data),
    props.threadRef.environmentId,
    props.captainId,
  );
  const label = unreadCount > 0 ? gt`Inbox, ${{ count: unreadCount }} unread` : gt`Inbox`;
  return (
    <View className="relative">
      <DuetProfileRoundButton
        icon="envelope.badge"
        label={label}
        onPress={() =>
          navigation.navigate("CaptainPeerInbox", {
            environmentId: props.threadRef.environmentId,
            threadId: props.threadRef.threadId,
          })
        }
        content={
          <View className="flex-row items-center gap-0.5">
            <SymbolView name="envelope.badge" size={17} tintColor={tokens.foreground} />
          </View>
        }
      />
      {unreadCount > 0 ? (
        <View
          pointerEvents="none"
          className="absolute -right-0.5 -top-0.5 min-w-4 items-center rounded-full px-0.5"
          style={{ backgroundColor: tokens.needsInput }}
        >
          <Text
            allowFontScaling={false}
            className="font-t3-bold text-[10px]"
            style={{ color: tokens.badgeForeground }}
          >
            {unreadCount}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
