import { StackActions } from "@react-navigation/native";

import type { CaptainBriefParams } from "../captains/CaptainBriefSheet";

export function openDuetHistoryFromAgents(
  dispatch: (action: ReturnType<typeof StackActions.push>) => void,
  profile: Pick<CaptainBriefParams, "environmentId" | "captainId" | "conversationThreadId">,
  closeInspectorSheet: ((then: () => void) => void) | null,
) {
  const present = () =>
    dispatch(
      StackActions.push("CaptainBrief", {
        ...profile,
        lineage: true,
        ...(closeInspectorSheet === null ? {} : { returnToAgents: true }),
      } satisfies CaptainBriefParams),
    );
  if (closeInspectorSheet === null) present();
  else closeInspectorSheet(present);
}
