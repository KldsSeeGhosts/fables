import { useAtomValue } from "@effect/atom-react";
import { captainLocalTaskStatus } from "@t3tools/client-runtime/state/captain-tasks";
import { captainThreadActivity, duetRowStatus } from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { Captain, EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentThreadShells } from "../../state/threads";
import { duetCreatureState } from "./duetHomeRow";
import { useDuetTokens } from "./useDuetTokens";

const noShells = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);
export const duetProfileWorkspaceMenuAtom = Atom.family((_threadKey: string) =>
  Atom.make<AppBarMenu | null>(null),
);

export function useDuetProfileStatus(environmentId: EnvironmentId, captain: Captain) {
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
      const solosNeedingInput = activity.children.filter(
        (thread) => captainLocalTaskStatus(thread, null) === "needs-input",
      ).length;
      return `${duetRowStatus(activity)}:${activity.children.length}:${solosNeedingInput}`;
    },
  );
  const [row, childCount, waitingCount] = summary.split(":") as [
    ReturnType<typeof duetRowStatus>,
    string,
    string,
  ];
  const attention = Number(waitingCount);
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
      attention,
      label: gt("Offline · last known information"),
      color: tokens.cardMuted,
      dot: tokens.icon,
      badge: "wifi.slash",
    } as const;
  }
  if (captain.archivedAt !== null) {
    return {
      state: "idle",
      count: 0,
      attention: 0,
      label: gt("Archived"),
      color: tokens.cardMuted,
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
        attention,
        label: gt("Needs you", { $context: "Duet state" }),
        color: tokens.needsInputText,
        dot: tokens.needsInput,
        badge: "exclamationmark.circle",
      } as const;
    case "working":
      return {
        state,
        count,
        attention,
        label:
          count > 0
            ? gt(
                "{count, plural, one {Working on {count} Solo} other {Working on {count} Solos}}",
                { count },
              )
            : gt("Working", { $context: "Duet state" }),
        color: tokens.workingText,
        dot: tokens.working,
        badge: "ellipsis",
      } as const;
    case "done":
      return {
        state,
        count,
        attention,
        label: gt("Done", { $context: "Duet state" }),
        color: tokens.ready,
        dot: tokens.ready,
        badge: "checkmark",
      } as const;
    case "failed":
      return {
        state,
        count,
        attention,
        label: gt("Failed", { $context: "Duet state" }),
        color: tokens.failed,
        dot: tokens.failed,
        badge: "xmark",
      } as const;
    case "quiet":
      return {
        state,
        count,
        attention,
        label: gt("Ready", { $context: "Duet state" }),
        color: tokens.cardMuted,
        dot: tokens.icon,
        badge: null,
      } as const;
  }
}

export function DuetProfileRoundButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly onPress: () => void;
  readonly content?: ReactNode;
}) {
  const tokens = useDuetTokens();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      className="size-[44px] items-center justify-center rounded-full"
      style={({ pressed }) => ({ backgroundColor: pressed ? tokens.cardHover : tokens.card })}
    >
      {props.content ?? <SymbolView name={props.icon} size={19} tintColor={tokens.foreground} />}
    </Pressable>
  );
}
