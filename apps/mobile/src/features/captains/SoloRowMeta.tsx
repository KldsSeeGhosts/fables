import {
  formatModelSpeed,
  formatSoloTime,
  modelSelectionSpeed,
  soloTimeAnchor,
  type SoloTimeInput,
} from "@t3tools/client-runtime/soloRowMeta";
import { captainTaskFinishedMs } from "@t3tools/client-runtime/state/captain-tasks";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useNowMinuteMs } from "../../lib/clock";
import type { CaptainTaskRow } from "./captainTaskList";

/** A working row's activity time is its start; a finished one counts from its finish. */
const soloTimeInput = (row: CaptainTaskRow): SoloTimeInput => ({
  status: row.status,
  startedAtMs: row.updatedAtMs || null,
  finishedAtMs:
    captainTaskFinishedMs({ thread: row.thread, subagent: row.subagent }) ??
    (row.updatedAtMs || null),
});

function SoloTime(props: SoloTimeInput) {
  const m = useMessages();
  return formatSoloTime(props, useNowMinuteMs(), m);
}

/**
 * `12m` while working, `12m ago` once finished, matching web. Rows waiting on the user keep
 * their last-change age.
 */
export function SoloRowTime({ row }: { readonly row: CaptainTaskRow }) {
  const time = soloTimeInput(row);
  if (soloTimeAnchor(time)) return <SoloTime {...time} />;
  return row.updatedAtMs > 0 ? (
    <RelativeTime timestamp={new Date(row.updatedAtMs).toISOString()} />
  ) : null;
}

/** A bolt for a Solo whose model runs in fast mode; nothing otherwise. */
export function SoloSpeedBolt(props: {
  readonly row: CaptainTaskRow;
  readonly tint: string;
  readonly className?: string;
}) {
  const m = useMessages();
  const speed = modelSelectionSpeed(
    props.row.thread?.modelSelection ?? props.row.subagent?.modelSelection,
  );
  if (speed === null) return null;
  return (
    <View
      accessible
      accessibilityLabel={formatModelSpeed(speed, m)}
      className={`shrink-0 ${props.className ?? ""}`}
    >
      <SymbolView name={{ ios: "bolt.fill", android: "bolt" }} size={11} tintColor={props.tint} />
    </View>
  );
}
