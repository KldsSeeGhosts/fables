import { duetRowStatus, type DuetRowStatus } from "@t3tools/client-runtime/state/captains";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { Captain, EnvironmentId } from "@t3tools/contracts";

import type { DuetCreatureState } from "./DuetCreature";

type ActivityThread = Pick<
  EnvironmentThreadShell,
  "hasPendingApprovals" | "hasPendingUserInput" | "pendingSubagentRequest"
>;
type PrimaryThread = ActivityThread &
  Pick<EnvironmentThreadShell, "latestRun" | "lastVisitedAt" | "updatedAt">;

/**
 * What a Duet row shows where desktop puts the time, in the thread list's words: Approval, Input,
 * Working, Done, or Failed. A quiet row shows its last activity time.
 */
export type DuetRowTrail =
  | { readonly kind: Exclude<DuetRowStatus, "quiet"> }
  | { readonly kind: "quiet"; readonly at: string };

export function duetRowTrail(input: {
  readonly captain: Pick<Captain, "updatedAt" | "archivedAt">;
  readonly activity: {
    readonly primary: PrimaryThread | undefined;
    readonly children: ReadonlyArray<ActivityThread & Pick<EnvironmentThreadShell, "runtime">>;
    readonly attention: number;
    readonly working: boolean;
  };
}): DuetRowTrail {
  const status = duetRowStatus(input.activity);
  // An archived Duet keeps its requests and work visible but never claims an unseen reply.
  if (
    status === "quiet" ||
    (input.captain.archivedAt !== null && (status === "done" || status === "failed"))
  ) {
    return { kind: "quiet", at: input.activity.primary?.updatedAt ?? input.captain.updatedAt };
  }
  return { kind: status };
}

/**
 * The creature's pose for a row: offline first, then a request, then work, then a failed latest turn
 * that holds until the next turn starts, as on desktop.
 */
export function duetCreatureState(input: {
  readonly offline: boolean;
  readonly kind: DuetRowStatus;
  readonly latestRun: { readonly status: string } | null | undefined;
}): DuetCreatureState {
  if (input.offline) return "offline";
  if (input.kind === "approval" || input.kind === "input") return "waiting";
  if (input.kind === "working") return "working";
  return input.latestRun?.status === "failed" ? "failed" : "idle";
}

/** The second line's scope: one project with its badge, several, or every project. */
export type DuetRowScope =
  | { readonly kind: "project"; readonly title: string; readonly badge: string }
  | { readonly kind: "projects"; readonly count: number }
  | { readonly kind: "all" };

export function duetRowScope(
  environmentId: EnvironmentId,
  captain: Pick<Captain, "scopedProjectIds">,
  projects: ReadonlyArray<Pick<EnvironmentProject, "environmentId" | "id" | "title">>,
): DuetRowScope {
  const ids = captain.scopedProjectIds;
  if (ids.length === 0) return { kind: "all" };
  if (ids.length > 1) return { kind: "projects", count: ids.length };
  const project = projects.find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === ids[0],
  );
  if (project === undefined) return { kind: "projects", count: 1 };
  return { kind: "project", title: project.title, badge: projectBadge(project.title) };
}

/** A Duet's projects, in scope order, for its row's icons and details. Empty scope is every project. */
export type DuetRowProjects<P> =
  | { readonly kind: "all" }
  | { readonly kind: "projects"; readonly projects: ReadonlyArray<P>; readonly total: number };

export function duetRowProjects<P extends Pick<EnvironmentProject, "environmentId" | "id">>(
  environmentId: EnvironmentId,
  captain: Pick<Captain, "scopedProjectIds">,
  projects: ReadonlyArray<P>,
): DuetRowProjects<P> {
  const ids = captain.scopedProjectIds;
  if (ids.length === 0) return { kind: "all" };
  return {
    kind: "projects",
    projects: ids.flatMap((id) =>
      projects.filter((project) => project.environmentId === environmentId && project.id === id),
    ),
    total: ids.length,
  };
}

/** Two letters for the project badge: the initials of a multi-word title, else its first two. */
export function projectBadge(title: string): string {
  const words = title.split(/[\s_\-./]+/).filter((word) => word !== "");
  const letters =
    words.length > 1 ? `${words[0]![0]}${words[1]![0]}` : (words[0] ?? title).slice(0, 2);
  return letters.toUpperCase();
}

export const DUET_HOME_STATUS_RANK = {
  attention: 0,
  working: 1,
  failed: 2,
  done: 3,
  quiet: 4,
  offline: 5,
} as const;

export function duetHomeStatus(
  trail: DuetRowStatus,
  offline: boolean,
  waiting: number,
): keyof typeof DUET_HOME_STATUS_RANK {
  if (offline) return "offline";
  if (waiting > 0 || trail === "approval" || trail === "input") return "attention";
  return trail;
}
