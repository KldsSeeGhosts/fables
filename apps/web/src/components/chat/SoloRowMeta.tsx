import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  formatModelSpeed,
  formatSoloTime,
  soloStatusNamedBySection,
  soloTimeAnchor,
  type ModelSpeed,
  type SoloSection,
  type SoloTimeInput,
} from "@t3tools/client-runtime/soloRowMeta";
import { useMessages } from "gt-react";
import { BrainIcon, ZapIcon } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { UltrafastIcon } from "../Icons";

/** Re-renders on the shared minute tick, so only this label updates, not the list around it. */
function SoloTime(props: SoloTimeInput) {
  const m = useMessages();
  const minute = useSyncExternalStore(minuteTick.subscribe, minuteTick.getSnapshot);
  const time = formatSoloTime(props, Date.parse(`${minute}Z`), m);
  return time === null ? null : <span className="shrink-0 tabular-nums">{time}</span>;
}

/**
 * A Solo row's right-hand slot: its time, led by the status word only when the row's section
 * heading does not already name that status.
 */
export function SoloStatusTime(props: {
  readonly time: SoloTimeInput;
  readonly status: ReactNode;
  readonly section: SoloSection | null;
}) {
  const showStatus = !soloStatusNamedBySection(props.time.status, props.section);
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {showStatus ? props.status : null}
      <SoloTime {...props.time} />
    </span>
  );
}

function SoloSpeed({
  speed,
  iconOnly,
}: {
  readonly speed: ModelSpeed;
  readonly iconOnly: boolean;
}) {
  const m = useMessages();
  const Icon = speed === "ultrafast" ? UltrafastIcon : ZapIcon;
  const label = formatModelSpeed(speed, m);
  return iconOnly ? (
    <span role="img" aria-label={label} className="flex shrink-0">
      <Icon aria-hidden className="size-3" />
    </span>
  ) : (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      <Icon aria-hidden className="size-3" />
      {label}
    </span>
  );
}

/** Model, effort, speed and run time, each only when known; only the model name truncates. */
export function SoloMetaParts(props: {
  readonly model: string | null;
  readonly effort: string | null;
  readonly speed: ModelSpeed | null;
  readonly time?: SoloTimeInput | undefined;
  /** Speed as a bolt alone, for the narrow Lineage card. */
  readonly compact?: boolean;
  readonly showEffortIcon?: boolean;
}) {
  const showTime = props.time !== undefined && soloTimeAnchor(props.time) !== null;
  if (!props.model && !props.effort && !props.speed && !showTime) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {props.model ? <span className="min-w-0 truncate">{props.model}</span> : null}
      {props.effort ? (
        <span className="inline-flex shrink-0 items-center gap-0.5">
          {props.showEffortIcon ? <BrainIcon aria-hidden className="size-3" /> : null}
          {props.effort}
        </span>
      ) : null}
      {props.speed ? <SoloSpeed speed={props.speed} iconOnly={props.compact === true} /> : null}
      {showTime && props.time ? <SoloTime {...props.time} /> : null}
    </span>
  );
}
