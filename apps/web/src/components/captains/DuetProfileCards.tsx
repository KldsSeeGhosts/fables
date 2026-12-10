export type DuetProfileStatus =
  | "archived"
  | "unavailable"
  | "offline"
  | "quiet"
  | "working"
  | "approval"
  | "input"
  | "done"
  | "failed"
  | "stopped";

const STATUS_DOT_CLASS = {
  archived: "bg-dim-foreground",
  unavailable: "bg-dim-foreground",
  offline: "bg-dim-foreground",
  quiet: "bg-dim-foreground",
  stopped: "bg-dim-foreground",
  working: "bg-(--duet-working,var(--primary))",
  approval: "bg-(--duet-needs-input,var(--warning-foreground))",
  input: "bg-(--duet-needs-input,var(--warning-foreground))",
  done: "bg-(--duet-ready,var(--success-foreground))",
  failed: "bg-error-foreground",
} satisfies Record<DuetProfileStatus, string>;

export function duetStatusDotClass(status: DuetProfileStatus): string {
  return STATUS_DOT_CLASS[status];
}
