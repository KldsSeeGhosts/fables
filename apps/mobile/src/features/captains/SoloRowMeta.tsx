import {
  formatModelSpeed,
  formatSoloTime,
  modelSelectionSpeed,
  soloTimeAnchor,
  type SoloTimeInput,
} from "@t3tools/client-runtime/soloRowMeta";
import {
  captainTaskFinishedMs,
  captainTaskRunStartedMs,
  type CaptainTaskRow,
} from "@t3tools/client-runtime/state/captain-tasks";
import { formatModelSlugName } from "@t3tools/shared/model";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useNowMinuteMs } from "../../lib/clock";

/** A working row's activity time is its start, a waiting one's its last change. */
const soloTimeInput = (row: CaptainTaskRow): SoloTimeInput => ({
  status: row.status,
  activityAtMs:
    row.status === "working"
      ? captainTaskRunStartedMs({ thread: row.thread, subagent: row.subagent })
      : row.updatedAtMs || null,
  finishedAtMs:
    captainTaskFinishedMs({ thread: row.thread, subagent: row.subagent }) ??
    (row.updatedAtMs || null),
});

function SoloTime(props: SoloTimeInput) {
  const m = useMessages();
  return formatSoloTime(props, useNowMinuteMs(), m);
}

/** `12m` while working, `12m ago` once waiting or finished, matching web. */
export function SoloRowTime({ row }: { readonly row: CaptainTaskRow }) {
  const time = soloTimeInput(row);
  if (soloTimeAnchor(time)) return <SoloTime {...time} />;
  if (row.status === "working") return null;
  return row.updatedAtMs > 0 ? (
    <RelativeTime timestamp={new Date(row.updatedAtMs).toISOString()} />
  ) : null;
}

/** The model a Solo runs, shown in place of a status word its section heading already says. */
export function soloRowModelName(row: CaptainTaskRow): string | undefined {
  const selection = row.thread?.modelSelection ?? row.subagent?.modelSelection;
  return selection ? formatModelSlugName(selection.model) : undefined;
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
