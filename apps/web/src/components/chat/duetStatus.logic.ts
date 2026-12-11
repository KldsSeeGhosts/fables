import { msg } from "gt-react";
import {
  presentDuetActivity,
  type DuetActivityIcon,
  type DuetActivity,
} from "@t3tools/client-runtime/state/duet-activity";

import { m, type MessageResolver } from "../../i18n/messages";

export type DuetOrbState = "idle" | "working" | "waiting" | "failed" | "offline";

/** A Duet's latest turn ended in error; the next turn clears it. */
export function duetTurnFailed(latestRun: { readonly status: string } | null | undefined): boolean {
  return latestRun?.status === "failed";
}

/**
 * The creature's precedence everywhere it shows: connection first, then user attention, then
 * active work, then a failed latest turn.
 */
export function resolveDuetOrbState(input: {
  connected: boolean;
  runtimeActive: boolean;
  backgroundTasks: number;
  attention: number;
  activeChildren: number;
  failed?: boolean;
}): DuetOrbState {
  if (!input.connected) return "offline";
  if (input.attention > 0) return "waiting";
  if (input.runtimeActive || input.backgroundTasks > 0 || input.activeChildren > 0) {
    return "working";
  }
  return input.failed === true ? "failed" : "idle";
}

interface DuetLiveStep {
  readonly label: string;
  readonly icon: DuetActivityIcon | null;
}

export function resolveDuetActivityStep(
  input: DuetActivity & { readonly state: DuetOrbState },
  resolve: MessageResolver = m,
): DuetLiveStep {
  if (input.state === "offline") return { label: resolve(msg("Offline")), icon: null };
  if (input.state === "waiting" && !input.pendingApproval && !input.pendingQuestion) {
    return { label: resolve(msg("Waiting for you")), icon: "message" };
  }
  if (input.state === "idle" || input.state === "failed") {
    return { label: resolve(msg("Idle")), icon: null };
  }
  const { message, icon } = presentDuetActivity(input);
  return { label: resolve(message), icon };
}

export const DUET_LIVE_LABEL_HOLD_MS = 1_000;
export const DUET_LIVE_HIDE_DELAY_MS = 1_500;
export const DUET_LIVE_FADE_MS = 220;
export const DUET_LIVE_CELEBRATE_MS = 620;

export interface DuetLiveStatusInput extends DuetLiveStep {
  readonly visible: boolean;
  /** Idle uses a hold so the pill does not flash out and back between runs. */
  readonly retainOnHide: boolean;
  readonly waiting: boolean;
}

interface LiveSnapshot extends DuetLiveStep {
  readonly waiting: boolean;
  readonly shownAt: number;
}

interface OutgoingSnapshot extends DuetLiveStep {
  readonly until: number;
}

export interface DuetLiveStatusMachine {
  readonly current: LiveSnapshot | null;
  readonly outgoing: OutgoingSnapshot | null;
  readonly hideRequestedAt: number | null;
  readonly celebrateUntil: number | null;
}

export const initialDuetLiveStatusMachine: DuetLiveStatusMachine = {
  current: null,
  outgoing: null,
  hideRequestedAt: null,
  celebrateUntil: null,
};

export interface DuetLiveStatusOutput extends DuetLiveStep {
  readonly visible: boolean;
  readonly outgoing: DuetLiveStep | null;
  readonly celebrating: boolean;
}

interface DuetLiveStatusStep {
  readonly machine: DuetLiveStatusMachine;
  readonly output: DuetLiveStatusOutput;
  /** The next timestamp at which the machine must be advanced, or null when settled. */
  readonly wakeAt: number | null;
}

/**
 * Advances the pill's hold/cross-fade state. Labels younger than one second stay on screen, hiding
 * after work waits 1.5 seconds, and replacement text fades out over `DUET_LIVE_FADE_MS`.
 */
export function advanceDuetLiveStatus(
  machine: DuetLiveStatusMachine,
  desired: DuetLiveStatusInput,
  now: number,
): DuetLiveStatusStep {
  let outgoing =
    machine.outgoing !== null && machine.outgoing.until > now ? machine.outgoing : null;
  let current = machine.current;
  let hideRequestedAt = machine.hideRequestedAt;
  let celebrateUntil =
    machine.celebrateUntil !== null && machine.celebrateUntil > now ? machine.celebrateUntil : null;

  if (desired.visible) {
    hideRequestedAt = null;
    celebrateUntil = null;
    if (current === null) {
      current = {
        label: desired.label,
        icon: desired.icon,
        waiting: desired.waiting,
        shownAt: now,
      };
    } else if (current.label === desired.label) {
      if (current.waiting !== desired.waiting || current.icon !== desired.icon) {
        current = { ...current, waiting: desired.waiting, icon: desired.icon };
      }
    } else if (now - current.shownAt >= DUET_LIVE_LABEL_HOLD_MS) {
      outgoing = { label: current.label, icon: current.icon, until: now + DUET_LIVE_FADE_MS };
      current = {
        label: desired.label,
        icon: desired.icon,
        waiting: desired.waiting,
        shownAt: now,
      };
    }
  } else if (current !== null) {
    if (!desired.retainOnHide) {
      current = null;
      outgoing = null;
      hideRequestedAt = null;
    } else {
      const enteringHideHold = hideRequestedAt === null;
      hideRequestedAt ??= now;
      if (enteringHideHold && !current.waiting) {
        celebrateUntil ??= now + DUET_LIVE_CELEBRATE_MS;
      }
      if (now - hideRequestedAt >= DUET_LIVE_HIDE_DELAY_MS) {
        current = null;
        outgoing = null;
        hideRequestedAt = null;
      }
    }
  }

  const wakeTimes = [
    outgoing?.until ?? null,
    current !== null && desired.visible && current.label !== desired.label
      ? current.shownAt + DUET_LIVE_LABEL_HOLD_MS
      : null,
    current !== null && !desired.visible && hideRequestedAt !== null
      ? hideRequestedAt + DUET_LIVE_HIDE_DELAY_MS
      : null,
    celebrateUntil,
  ].filter((time): time is number => time !== null && time > now);
  const wakeAt = wakeTimes.length > 0 ? Math.min(...wakeTimes) : null;
  const visible = current !== null;

  return {
    machine: { current, outgoing, hideRequestedAt, celebrateUntil },
    output: {
      visible,
      label: current?.label ?? desired.label,
      icon: current === null ? desired.icon : current.icon,
      outgoing: visible ? outgoing : null,
      celebrating: celebrateUntil !== null,
    },
    wakeAt,
  };
}
