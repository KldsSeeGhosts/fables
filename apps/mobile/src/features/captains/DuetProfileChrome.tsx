import { useAtomValue } from "@effect/atom-react";
import { captainThreadActivity, duetRowStatus } from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { Captain, EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { AppText as Text } from "../../components/ui/AppText";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentThreadShells } from "../../state/threads";
import { duetCreatureState } from "./duetHomeRow";
import { useDuetTokens } from "./useDuetTokens";

const noShells = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);
export const duetProfileWorkspaceMenuAtom = Atom.family((_threadKey: string) =>
  Atom.make<AppBarMenu | null>(null),
);

export function useDuetProfileStatus(
  environmentId: EnvironmentId,
  captain: Captain,
  machine?: string,
) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const connected = useAtomValue(connectedEnvironmentIdsAtom, (ids) => ids.includes(environmentId));
  const summary = useAtomValue(
    connected ? environmentThreadShells.threadShellsAtom : noShells,
    (shells) => {
      const activity = captainThreadActivity(
        environmentId,
        { ...captain, earlierThreadIds: [] },
        shells,
      );
      return `${duetRowStatus(activity)}:${activity.children.length}`;
    },
  );
  const [row, childCount] = summary.split(":") as [ReturnType<typeof duetRowStatus>, string];
  const count = Number(childCount);
  const state = duetCreatureState({
    offline: !connected,
    kind: row,
    latestRun: row === "failed" ? { status: "failed" } : null,
  });
  if (!connected) {
    return {
      state,
      count,
      label: gt("Offline · last known information"),
      dot: tokens.icon,
      badge: "wifi.slash",
    } as const;
  }
  if (captain.archivedAt !== null) {
    return {
      state: "idle",
      count: 0,
      label: gt("Archived"),
      dot: tokens.icon,
      badge: null,
    } as const;
  }
  switch (row) {
    case "approval":
    case "input":
      return {
        state,
        count,
        label: gt("Needs you", { $context: "Duet state" }),
        dot: tokens.needsInput,
        badge: "exclamationmark.circle",
      } as const;
    case "working":
      return {
        state,
        count,
        label:
          count > 0
            ? gt(
                "{count, plural, one {Working on {count} Solo} other {Working on {count} Solos}}",
                { count },
              )
            : gt("Working", { $context: "Duet state" }),
        dot: tokens.working,
        badge: "ellipsis",
      } as const;
    case "done":
      return {
        state,
        count,
        label: gt("Done", { $context: "Duet state" }),
        dot: tokens.ready,
        badge: "checkmark",
      } as const;
    case "failed":
      return {
        state,
        count,
        label: gt("Failed", { $context: "Duet state" }),
        dot: tokens.failed,
        badge: "xmark",
      } as const;
    case "quiet":
      return {
        state,
        count,
        label:
          captain.kind === "chorus" && machine
            ? gt("Ready · home on {machine}", { machine })
            : gt("Ready", { $context: "Duet state" }),
        dot: tokens.icon,
        badge: null,
      } as const;
  }
}

export function DuetProfileStatusLine(props: {
  readonly label: string;
  readonly dot: string;
  readonly size: number;
}) {
  const tokens = useDuetTokens();
  return (
    <View className="shrink flex-row items-center gap-[6px]">
      <View className="size-[6px] shrink-0 rounded-full" style={{ backgroundColor: props.dot }} />
      <Text
        className="shrink"
        numberOfLines={1}
        style={{ fontSize: props.size, color: tokens.cardMuted }}
      >
        {props.label}
      </Text>
    </View>
  );
}

export function DuetProfileRoundButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly onPress: () => void;
}) {
  const tokens = useDuetTokens();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      hitSlop={2}
      className="size-[40px] items-center justify-center rounded-full"
      style={({ pressed }) => ({ backgroundColor: pressed ? tokens.cardHover : tokens.card })}
    >
      <SymbolView name={props.icon} size={19} tintColor={tokens.foreground} />
    </Pressable>
  );
}
