import type { ModelSelection } from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import type { CaptainTaskStatus } from "./state/captainTasks.ts";

export type ModelSpeed = "fast" | "ultrafast";

/**
 * The speed a saved selection asks for: Claude's `fastMode`, or a Codex `serviceTier` of
 * `priority` (Fast) or `ultrafast`. A tier left at the provider's configured default reads as normal.
 */
export function modelSelectionSpeed(
  selection: Pick<ModelSelection, "options"> | null | undefined,
): ModelSpeed | null {
  for (const option of selection?.options ?? []) {
    if (option.id === "fastMode" && option.value === true) return "fast";
    if (option.id !== "serviceTier") continue;
    if (option.value === "ultrafast") return "ultrafast";
    if (option.value === "priority" || option.value === "fast") return "fast";
  }
  return null;
}

export function formatModelSpeed(speed: ModelSpeed, resolve: M = mFallback): string {
  return speed === "ultrafast"
    ? resolve(msg({ context: "model speed" })`Ultrafast`)
    : resolve(msg({ context: "model speed" })`Fast`);
}

/** Minute-granularity duration: `<1m`, `12m`, `1h 5m`, `3d`. */
export function formatSoloDuration(ms: number, resolve: M = mFallback): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return resolve(msg({ context: "compact elapsed time, under one minute" })`<1m`);
  if (minutes < 60) {
    return resolve(msg({ context: "compact elapsed minutes" })`${{ count: String(minutes) }}m`);
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0
      ? resolve(msg({ context: "compact elapsed hours" })`${{ count: String(hours) }}h`)
      : resolve(
          msg({
            context: "compact elapsed hours and minutes",
          })`${{ hours: String(hours) }}h ${{ minutes: String(rest) }}m`,
        );
  }
  return resolve(
    msg({ context: "compact elapsed days" })`${{ count: String(Math.floor(hours / 24)) }}d`,
  );
}

// The shared minute tick is wall-clock aligned. Wake at the Solo's own minute boundary too.
export function soloWorkingDeadline(startMs: number, minuteMs: number): number | null {
  if (startMs <= 0) return null;
  const completed = Math.floor((minuteMs - startMs) / 60_000);
  return startMs + Math.max(2, completed + 1) * 60_000;
}

export function formatSoloWorkingTime(startMs: number, nowMs: number, resolve: M = mFallback) {
  const elapsed = nowMs - startMs;
  return startMs > 0 && elapsed >= 120_000 ? formatSoloDuration(elapsed, resolve) : null;
}

export interface SoloTimeInput {
  readonly status: CaptainTaskStatus | undefined;
  /** When a working Solo started, or when one waiting on the user last changed. */
  readonly activityAtMs: number | null;
  readonly finishedAtMs: number | null;
}

/**
 * What a Solo row's time counts from: a working Solo's start, a waiting one's last change, or a
 * finished one's finish. Rows without a known time have none.
 */
export function soloTimeAnchor(
  input: SoloTimeInput,
): { readonly kind: "elapsed" | "ago"; readonly atMs: number } | null {
  if (input.status === "working") {
    return input.activityAtMs ? { kind: "elapsed", atMs: input.activityAtMs } : null;
  }
  if (input.status === "needs-input") {
    return input.activityAtMs ? { kind: "ago", atMs: input.activityAtMs } : null;
  }
  if (
    input.status === "ready" ||
    input.status === "done" ||
    input.status === "failed" ||
    input.status === "stopped"
  ) {
    return input.finishedAtMs ? { kind: "ago", atMs: input.finishedAtMs } : null;
  }
  return null;
}

/** `12m` for a working Solo, `12m ago` for a waiting or finished one. */
export function formatSoloTime(
  input: SoloTimeInput,
  nowMs: number,
  resolve: M = mFallback,
): string | null {
  const anchor = soloTimeAnchor(input);
  if (anchor === null) return null;
  const duration = formatSoloDuration(nowMs - anchor.atMs, resolve);
  return anchor.kind === "elapsed"
    ? duration
    : resolve(
        msg({
          context: "how long ago a Solo finished, such as 12m ago",
        })`${{ time: duration }} ago`,
      );
}

/** A Solo list section whose heading names a status: Needs you, Working (or Running), finished. */
export type SoloSection = "needs-you" | "working" | "finished";

/** The section a Duet's Lineage files a Solo under. */
export const soloSectionFor = (status: CaptainTaskStatus | undefined): SoloSection =>
  status === "needs-input"
    ? "needs-you"
    : status === "working" || status === "scheduled"
      ? "working"
      : "finished";

/**
 * Whether the row's section heading already names its status, so the row shows its time in place
 * of the status word. Failed or stopped rows among finished ones, a waiting row among running
 * ones, and rows outside any section keep their word.
 */
export function soloStatusNamedBySection(
  status: CaptainTaskStatus | undefined,
  section: SoloSection | null,
): boolean {
  if (section === "needs-you") return status === "needs-input";
  if (section === "working") return status === "working";
  if (section === "finished") return status === "ready" || status === "done";
  return false;
}
