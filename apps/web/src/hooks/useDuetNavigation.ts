import { useClientSettings } from "./useSettings";
import { isDuetShellEnabled } from "./duetShell";

/** Whether the Chorus medallion and the Duets lead the sidebar. Only the Duet shell offers it. */
export function useDuetNavigation(): boolean {
  const enabled = useClientSettings((settings) => settings.duetNavigationEnabled);
  return isDuetShellEnabled() && enabled;
}
