import { useLeaveDuetDetails } from "./duet-details-navigation";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadFamilyRead, type ThreadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { ThreadId, type Captain, type EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadDetails, threadFamilies } from "../../state/threads";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import type { CaptainEnvironment } from "./useCaptainsDirectory";

const NO_DELEGATIONS = [] as const;
const EMPTY_THREAD_ATOM = Atom.make(null);

export function useCaptainDelegations(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
) {
  return useAtomValue(
    environmentId !== null && threadId !== null
      ? environmentThreadDetails.quietThreadAtom(scopeThreadRef(environmentId, threadId))
      : EMPTY_THREAD_ATOM,
    (thread) => thread?.projection.subagents ?? NO_DELEGATIONS,
  );
}

/**
 * Closes the sheet, then selects the thread as Home's rows do, so a split view keeps its list
 * and replaces only the detail column.
 */
export function useOpenThreadFromSheet(closeSheet?: () => void) {
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const leaveInspector = useLeaveDuetDetails();
  /** `request` is a pending request the thread shows first. */
  return (environmentId: EnvironmentId, threadId: ThreadId, request?: string | null) => {
    const open = () =>
      selectDetail({
        name: "Thread",
        params: {
          environmentId: String(environmentId),
          threadId: String(threadId),
          ...(request ? { request } : {}),
        },
      });
    if (leaveInspector) leaveInspector(open);
    else {
      if (closeSheet) closeSheet();
      else if (navigation.canGoBack()) navigation.goBack();
      open();
    }
  };
}

/**
 * One line for the environments still loading and one for those that failed, so neither reads as
 * empty. Several connections to one machine share a label, so each name appears once.
 */
export function CaptainEnvironmentNotices(props: {
  readonly environments: ReadonlyArray<CaptainEnvironment>;
}) {
  const gt = useGT();
  const named = props.environments.length > 1;
  const labels = (status: CaptainEnvironment["status"]) => [
    ...new Set(props.environments.filter((entry) => entry.status === status).map((e) => e.label)),
  ];
  const loading = labels("loading");
  const failed = labels("failed");
  if (loading.length === 0 && failed.length === 0) return null;
  return (
    <View className="gap-1 px-3 pb-2">
      {failed.length === 0 ? null : (
        <Text className="text-xs text-danger-foreground">
          {named
            ? gt`Could not load Duets from ${{ environment: failed.join(", ") }}.`
            : gt`Could not load Duets.`}
        </Text>
      )}
      {loading.length === 0 ? null : (
        <Text className="text-xs text-foreground-muted">
          {named
            ? gt`Loading Duets from ${{ environment: loading.join(", ") }}…`
            : gt`Loading Duets…`}
        </Text>
      )}
    </View>
  );
}

const familyReadsAtom = Atom.family((joined: string) =>
  Atom.make((get): ReadonlyArray<ThreadFamilyRead> =>
    joined === ""
      ? []
      : joined.split("\n").map((line) => {
          const [environmentId, threadId] = JSON.parse(line) as [EnvironmentId, ThreadId];
          return threadFamilyRead(get(threadFamilies.familyAtom(environmentId, threadId)));
        }),
  ).pipe(Atom.withLabel(`mobile-captain-family-reads:${joined}`)),
);

/**
 * The shell leaves out idle crew threads, so this loads the families of the listed Captains'
 * conversations for as long as the list shows, as desktop's Tasks drawer does.
 */
export function useCaptainFamilies(
  groups: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly captains: ReadonlyArray<Pick<Captain, "primaryThreadId" | "earlierThreadIds">>;
  }>,
): ThreadFamilyRead {
  const joined = groups
    .flatMap(({ environmentId, captains }) =>
      captains.flatMap((captain) =>
        [captain.primaryThreadId, ...captain.earlierThreadIds].map((threadId) =>
          JSON.stringify([environmentId, threadId]),
        ),
      ),
    )
    .join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds each listed conversation's family rows in the shared shell while the list shows
  useEffect(() => {
    if (joined === "") return;
    const releases = joined.split("\n").map((line) => {
      const [environmentId, threadId] = JSON.parse(line) as [EnvironmentId, string];
      return threadFamilies.mount(appAtomRegistry, environmentId, ThreadId.make(threadId));
    });
    return () => {
      for (const release of releases) release();
    };
  }, [joined]);
  const reads = useAtomValue(familyReadsAtom(joined));
  if (reads.includes("pending")) return "pending";
  return reads.includes("failed") ? "failed" : "settled";
}
