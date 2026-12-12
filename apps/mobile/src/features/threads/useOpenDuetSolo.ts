import { useNavigation } from "@react-navigation/native";

import { useLeaveDuetDetails } from "../captains/duet-details-navigation";
import { rootStackState } from "../../lib/root-stack-reset";
import { drillIntoDuetThread } from "../layout/workspace/workspace-detail-selection";
import { startOpeningDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { linkedThreadRouteParams } from "./linkedThreadRoute";
import type { SubagentThreadTarget } from "@t3tools/client-runtime/state/thread-subagents";

export function useOpenDuetSolo() {
  const navigation = useNavigation();
  const leaveInspector = useLeaveDuetDetails();
  return (thread: SubagentThreadTarget, title: string | null = null, request?: string | null) => {
    const state = rootStackState(navigation);
    if (state === undefined) return false;
    const destination =
      thread.linked === undefined
        ? {
            name: "Thread" as const,
            params: {
              environmentId: thread.environmentId,
              threadId: thread.threadId,
              ...(request ? { request } : {}),
            },
          }
        : {
            name: "LinkedThread" as const,
            params: linkedThreadRouteParams(thread, thread.linked, title),
          };
    const action = drillIntoDuetThread(state, destination);
    if (!action) return false;
    const open = () => {
      if (destination.name === "Thread") startOpeningDetail(destination);
      navigation.dispatch(action);
    };
    if (leaveInspector) leaveInspector(open);
    else open();
    return true;
  };
}
