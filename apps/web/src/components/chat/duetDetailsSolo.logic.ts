import { formatSoloTime, type SoloTimeInput } from "@t3tools/client-runtime/soloRowMeta";
import type { CaptainTaskStatus } from "@t3tools/client-runtime/state/captain-tasks";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import type { useMessages } from "gt-react";

import { formatShortTimestamp } from "../../timestampFormat";
import { soloStatusLabel } from "./DuetSoloRow";

type Resolve = ReturnType<typeof useMessages>;

/**
 * The details pane's Solo status, as the sidebar reads it: "Working 4m" counts from when the work
 * started, "Queued" and "Needs you" stand alone, and a finished Solo gives the clock time it finished.
 */
export function duetDetailsSoloStatusText(
  time: SoloTimeInput & { readonly status: Exclude<CaptainTaskStatus, "unknown"> },
  nowMs: number,
  timestampFormat: TimestampFormat,
  resolve: Resolve,
  resultReady = false,
): string {
  const label = soloStatusLabel(time.status, resolve, resultReady);
  if (time.status === "working") {
    const elapsed = formatSoloTime(time, nowMs, resolve);
    return elapsed === null ? label : `${label} ${elapsed}`;
  }
  if (time.status === "needs-input" || time.status === "scheduled" || time.finishedAtMs === null)
    return label;
  return `${label} ${formatShortTimestamp(new Date(time.finishedAtMs).toISOString(), timestampFormat)}`;
}

/** Tokens the client already knows a Solo spent: its goal's count, or its workflow's total. */
export function duetSoloTokens(input: {
  readonly thread?: {
    readonly goal?: { readonly tokensUsed?: number | undefined } | null | undefined;
  } | null;
  readonly subagent?:
    | { readonly workflow?: { readonly totalTokens?: number | undefined } | undefined }
    | null
    | undefined;
}): number | null {
  return input.thread?.goal?.tokensUsed ?? input.subagent?.workflow?.totalTokens ?? null;
}
