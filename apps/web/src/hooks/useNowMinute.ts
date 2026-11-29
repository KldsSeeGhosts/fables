import { minuteTick } from "@t3tools/client-runtime/clock";
import { useSyncExternalStore } from "react";

const noopSubscribe = () => () => {};
const disabledSnapshot = () => "1970-01-01T00:00";

export function useNowMinute(enabled = true): string {
  return useSyncExternalStore(
    enabled ? minuteTick.subscribe : noopSubscribe,
    enabled ? minuteTick.getSnapshot : disabledSnapshot,
    enabled ? minuteTick.getSnapshot : disabledSnapshot,
  );
}
