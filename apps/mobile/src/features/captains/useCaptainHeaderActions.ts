import { useAtomValue } from "@effect/atom-react";
import { captainThreadActivity } from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Atom } from "effect/reactivity";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import { environmentThreadShells } from "../../state/threads";
import { useCaptainOfEarlierConversation, useCaptainOfThread } from "./useCaptainsDirectory";
import { useDuetShell } from "./useDuetShell";

const NO_SHELLS_ATOM = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(
  Atom.withLabel("mobile-captain-header:no-shells"),
);

const NO_ACTIONS = { actions: [], current: false } as const;

/**
 * Brief and Tasks for a Captain's current conversation, as header actions so neither covers the
 * browser float or the messages. An earlier conversation keeps only Tasks, which lists the linked
 * Scratch work it started. Every other thread gets none.
 */
export function useCaptainHeaderActions(
  thread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null,
): { readonly actions: ReadonlyArray<AppBarAction>; readonly current: boolean } {
  const gt = useGT();
  const isDuet = useDuetShell();
  const navigation = useNavigation();
  const captain = useCaptainOfThread(thread?.environmentId ?? null, thread?.threadId ?? null);
  const earlierOf = useCaptainOfEarlierConversation(
    captain === null ? (thread?.environmentId ?? null) : null,
    captain === null ? (thread?.threadId ?? null) : null,
  );
  // Selected as a number so shell updates re-render the header only when the count changes.
  const attention = useAtomValue(
    captain === null || thread === null ? NO_SHELLS_ATOM : environmentThreadShells.threadShellsAtom,
    (shells) =>
      captain === null || thread === null
        ? 0
        : captainThreadActivity(thread.environmentId, captain, shells).attention,
  );
  if (thread === null) return NO_ACTIONS;
  if (captain === null) {
    if (earlierOf === null) return NO_ACTIONS;
    const earlierTasks: AppBarAction = {
      accessibilityLabel: gt("Duet tasks"),
      icon: "list.number",
      separateBackground: false,
      onPress: () =>
        navigation.navigate("CaptainTasks", {
          environmentId: String(thread.environmentId),
          captainId: String(earlierOf.id),
          conversationThreadId: String(thread.threadId),
        }),
    };
    return { actions: [earlierTasks], current: false };
  }
  const params = { environmentId: String(thread.environmentId), captainId: String(captain.id) };
  const tasksParams = { ...params, conversationThreadId: String(thread.threadId) };
  const brief: AppBarAction = {
    accessibilityLabel: gt("{name} brief", { name: captain.name }),
    icon: "doc.text",
    separateBackground: false,
    onPress: () => navigation.navigate("CaptainBrief", params),
  };
  const tasks: AppBarAction = {
    accessibilityLabel:
      attention > 0
        ? gt("Tasks, {count} waiting on you", { count: attention })
        : isDuet
          ? gt("Duet tasks")
          : gt("Duet tasks"),
    icon: attention > 0 ? "bell.badge" : "list.number",
    separateBackground: false,
    onPress: () => navigation.navigate("CaptainTasks", tasksParams),
  };
  // The Duet shell leads with Tasks, as desktop's header does.
  return { actions: isDuet ? [tasks, brief] : [brief, tasks], current: true };
}
