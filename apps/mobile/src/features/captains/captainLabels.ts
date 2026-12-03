import type { CaptainTaskStatus } from "@t3tools/client-runtime/state/captain-tasks";
import type { CaptainInboxItem } from "@t3tools/client-runtime/state/captains";
import { msg, type Msg } from "gt-react-native";

export const CAPTAIN_TASK_STATUS_LABELS: Readonly<Record<CaptainTaskStatus, string | Msg>> = {
  "needs-input": msg({ context: "delegated task status" })`Needs input`,
  working: msg({ context: "delegated task status" })`Working`,
  ready: msg({ context: "delegated task status" })`Ready for you`,
  failed: msg({ context: "delegated task status" })`Failed`,
  stopped: msg({ context: "delegated task status" })`Stopped`,
  scheduled: msg({ context: "delegated task status" })`Scheduled`,
  done: msg({ context: "delegated task status" })`Resolved`,
  unknown: msg({ context: "delegated task status" })`Status unavailable`,
};

export const CAPTAIN_INBOX_KIND_LABELS: Readonly<Record<CaptainInboxItem["kind"], string>> = {
  approval: msg("Approval requested"),
  input: msg("Question waiting"),
  "subagent-request": msg("Delegation request"),
};

export const DUET_WAITING_ICONS = {
  approval: "exclamationmark.shield",
  input: "questionmark.bubble",
  "subagent-request": "arrow.triangle.branch",
} as const satisfies Record<CaptainInboxItem["kind"], string>;
