import { useAtomValue } from "@effect/atom-react";
import {
  captainThreadActivity,
  duetRowStatus,
  type DuetRowStatus,
} from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { Captain, EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT, plural, part } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentThreadShells } from "../../state/threads";
import { useDuetTokens } from "./useDuetTokens";
import { useDuetSolos } from "./useDuetSolos";

const noShells = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);
export const duetProfileWorkspaceMenuAtom = Atom.family((_threadKey: string) =>
  Atom.make<AppBarMenu | null>(null),
);

export function useDuetProfileStatus(environmentId: EnvironmentId, captain: Captain) {
  const gt = useGT();
  const connected = useAtomValue(connectedEnvironmentIdsAtom, (ids) => ids.includes(environmentId));
  const solos = useDuetSolos(environmentId, captain);
  const row = useAtomValue(
    connected ? environmentThreadShells.threadShellsAtom : noShells,
    (shells) => {
      const activity = captainThreadActivity(
        environmentId,
        { ...captain, earlierThreadIds: [] },
        shells,
      );
      return duetRowStatus(activity);
    },
  );
  const kind = !connected ? "offline" : captain.archivedAt !== null ? "archived" : row;
  const working = solos?.working ?? 0;
  const workingLabel =
    working > 0
      ? gt`${plural({ count: working }, { one: part`Working on ${{ count: working }} Solo`, other: part`Working on ${{ count: working }} Solos` })}`
      : null;
  const status = useDuetStatusAppearance(kind, workingLabel);
  return {
    ...status,
    count: kind === "archived" ? 0 : (solos?.active ?? 0),
    attention: kind === "archived" ? 0 : (solos?.needsInput ?? 0),
  };
}

export function useDuetStatusAppearance(
  kind: DuetRowStatus | "archived" | "offline",
  workingLabel: string | null,
) {
  const gt = useGT();
  const tokens = useDuetTokens();
  switch (kind) {
    case "offline":
      return {
        state: "offline",
        label: gt`Offline · last known information`,
        color: tokens.cardMuted,
        dot: tokens.icon,
        badge: "wifi.slash",
      } as const;
    case "archived":
      return {
        state: "idle",
        label: gt`Archived`,
        color: tokens.cardMuted,
        dot: tokens.icon,
        badge: null,
      } as const;
    case "approval":
    case "input":
      return {
        state: "waiting",
        label: gt({ context: "Duet state" })`Needs you`,
        color: tokens.needsInputText,
        dot: tokens.needsInput,
        badge: "exclamationmark.circle",
      } as const;
    case "working":
      return {
        state: "working",
        label: workingLabel ?? gt({ context: "Duet state" })`Working`,
        color: tokens.workingText,
        dot: tokens.working,
        badge: "ellipsis",
      } as const;
    case "done":
      return {
        state: "idle",
        label: gt({ context: "Duet state" })`Done`,
        color: tokens.readyText,
        dot: tokens.ready,
        badge: "checkmark",
      } as const;
    case "failed":
      return {
        state: "failed",
        label: gt({ context: "Duet state" })`Failed`,
        color: tokens.failedText,
        dot: tokens.failed,
        badge: "xmark",
      } as const;
    case "quiet":
      return {
        state: "idle",
        label: gt({ context: "Duet state" })`Ready`,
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
