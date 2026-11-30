import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom } from "../../state/preferences";
import { useDuetShell } from "./useDuetShell";

/** Whether Home leads with the Chorus medallion and a short Duet roster. Only the Duet shell offers it. */
export function useDuetNavigation(): boolean {
  const preferences = useAtomValue(mobilePreferencesAtom);
  // Unloaded reads as the default, so Home does not change layout once preferences arrive.
  const enabled =
    !AsyncResult.isSuccess(preferences) || preferences.value.duetNavigationEnabled !== false;
  return useDuetShell() && enabled;
}
