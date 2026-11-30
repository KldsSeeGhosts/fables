import type { Captain } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import type { DuetNeedsYouEntry } from "./duetNavigation";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";
import { useOpenThreadFromSheet } from "./captainSheetSupport";
import { useAssignmentThreadTargets } from "./useAssignmentThreadTargets";
import { useDuetTokens } from "./useDuetTokens";

const ENTRY_SYMBOL = {
  approval: "exclamationmark.shield",
  input: "questionmark.bubble",
  review: "checkmark.circle",
} as const;

/** Home's attention queue: what waits on the user, each opening its exact request or result. */
export function DuetNeedsYouSection(props: {
  readonly full?: boolean;
  readonly settled?: boolean;
  readonly entries: ReadonlyArray<DuetNeedsYouEntry>;
  readonly total: number;
  /** The total is a lower bound: a server left some open work unloaded. */
  readonly partial?: boolean;
  readonly duetName: (entry: DuetNeedsYouEntry) => Captain["name"] | undefined;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const navigation = useNavigation();
  const count = props.partial ? `${props.total}+` : String(props.total);
  return (
    <View className="pb-1">
      {props.full ? null : (
        <View className="min-h-11 flex-row items-center gap-1.5 ps-4 pe-1.5">
          <Text
            accessibilityRole="header"
            className="min-w-0 flex-1 font-t3-medium"
            style={{ fontSize: 13, color: props.total > 0 ? tokens.needsInputText : tokens.muted }}
          >
            {props.total > 0
              ? gt("Needs you · {count}", { count })
              : gt("Needs you", { $context: "Home section of requests and results waiting" })}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Show everything that needs you")}
            onPress={() => navigation.navigate("CaptainsInbox")}
            className="min-h-11 justify-center px-2.5"
          >
            <Text className="font-t3-medium" style={{ fontSize: 13, color: tokens.pillForeground }}>
              {gt("See all", { $context: "button, opens the full list" })}
            </Text>
          </Pressable>
        </View>
      )}
      {props.entries.length === 0 ? (
        props.settled === false || props.partial ? null : (
          <Text className="px-4 pb-2" style={{ fontSize: 13, lineHeight: 18, color: tokens.meta }}>
            {gt("Nothing is waiting on you.")}
          </Text>
        )
      ) : (
        props.entries.map((entry) => (
          <DuetNeedsYouRow
            key={entry.key}
            entry={entry}
            full={props.full === true}
            duet={props.duetName(entry)}
          />
        ))
      )}
    </View>
  );
}

/**
 * Opens one waiting item. A request opens its thread with that request first; a worker this app
 * can't reach opens read through the Duet host's link, like a Tasks row. A result opens its details.
 */
export function useOpenDuetNeedsYouEntry(
  entry: DuetNeedsYouEntry | undefined,
  viaEnvironmentId: DuetNeedsYouEntry["environmentId"],
  full: boolean,
) {
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const openFromSheet = useOpenThreadFromSheet();
  const openLinkedRead = useOpenLinkedThreadRead();
  const remote =
    entry !== undefined &&
    entry.kind !== "review" &&
    entry.threadRef.environmentId !== entry.environmentId
      ? entry.threadRef
      : null;
  const target = useAssignmentThreadTargets(entry?.environmentId ?? viaEnvironmentId, [remote]);
  if (entry === undefined) return undefined;
  return () => {
    if (entry.kind === "review") {
      navigation.navigate("CaptainTasks", {
        environmentId: String(entry.environmentId),
        captainId: String(entry.captainId),
        assignmentCardKey: entry.cardKey,
      });
      return;
    }
    const linked = remote === null ? undefined : target(remote)?.linked;
    if (linked !== undefined) {
      openLinkedRead(entry.threadRef, linked, entry.title, { replace: full });
      return;
    }
    if (full) {
      openFromSheet(entry.threadRef.environmentId, entry.threadRef.threadId, entry.requestId);
      return;
    }
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(entry.threadRef.environmentId),
        threadId: String(entry.threadRef.threadId),
        ...(entry.requestId === null ? {} : { request: entry.requestId }),
      },
    });
  };
}

/** One waiting item in the full Needs you list. */
export function DuetNeedsYouRow(props: {
  readonly entry: DuetNeedsYouEntry;
  readonly full: boolean;
  readonly duet: Captain["name"] | undefined;
}) {
  const { entry } = props;
  const gt = useGT();
  const tokens = useDuetTokens();
  const open = useOpenDuetNeedsYouEntry(entry, entry.environmentId, props.full)!;
  const kindLabel =
    entry.kind === "approval"
      ? gt("Approval", { $context: "a request waiting for the user's approval" })
      : entry.kind === "input"
        ? gt("Question", { $context: "a question waiting for the user's answer" })
        : gt("Result to review");
  const detail = props.duet === undefined ? kindLabel : `${kindLabel} · ${props.duet}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${entry.title}, ${detail}`}
      onPress={open}
      className="mx-2 min-h-11 flex-row items-center gap-3 rounded-[10px] px-2 py-1.5"
      style={({ pressed }) => ({ backgroundColor: pressed ? tokens.row : undefined })}
    >
      <SymbolView
        name={ENTRY_SYMBOL[entry.kind]}
        size={16}
        tintColor={entry.kind === "review" ? tokens.icon : tokens.needsInputText}
      />
      <View className="min-w-0 flex-1">
        <Text
          numberOfLines={1}
          className="font-t3-medium"
          style={{ fontSize: 15, lineHeight: 20, color: tokens.foreground }}
        >
          {entry.title}
        </Text>
        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: tokens.meta }}>
          {detail}
        </Text>
      </View>
    </Pressable>
  );
}
