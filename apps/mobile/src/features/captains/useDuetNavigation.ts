import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom } from "../../state/preferences";
import { duetShellEnabled } from "./duetShell";

/** Only the Duet shell offers the Chorus medallion and per-Duet inbox counts on Home. */
export function useDuetNavigation(): boolean {
  const preferences = useAtomValue(mobilePreferencesAtom);
  // Unloaded reads as the default, so Home does not change layout once preferences arrive.
  const enabled =
    !AsyncResult.isSuccess(preferences) || preferences.value.duetNavigationEnabled !== false;
  return duetShellEnabled && enabled;
}
