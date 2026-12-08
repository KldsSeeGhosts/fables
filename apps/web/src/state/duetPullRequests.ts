import { visibleThreadPullRequests } from "@t3tools/client-runtime/thread-pull-requests";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { PullRequestChecksState, ScopedThreadRef } from "@t3tools/contracts";

export interface DuetPullRequest {
  readonly key: string;
  readonly url: string;
  readonly number: number;
  readonly repository: string;
  readonly title: string | null;
  readonly isDraft: boolean;
  readonly checks: PullRequestChecksState | null;
  readonly threadRef: ScopedThreadRef;
}

const CHECKS_ORDER: Record<PullRequestChecksState | "none", number> = {
  failing: 0,
  pending: 1,
  none: 2,
  passing: 3,
};

/** Open pull requests across a Duet and its Solos, the ones that need a look first. A link
 * that has never synced counts as open, since it was usually just created. */
export function duetOpenPullRequests(
  shells: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "id" | "pullRequests">>,
): ReadonlyArray<DuetPullRequest> {
  const byKey = new Map<string, DuetPullRequest>();
  for (const shell of shells) {
    for (const link of visibleThreadPullRequests(shell.pullRequests)) {
      if (link.snapshot !== null && link.snapshot.state !== "open") continue;
      const key = `${link.host}/${link.repository}#${link.number}`;
      if (byKey.has(key)) continue;
      byKey.set(key, {
        key,
        url: link.url,
        number: link.number,
        repository: link.repository,
        title: link.snapshot?.title ?? null,
        isDraft: link.snapshot?.isDraft ?? false,
        checks: link.snapshot?.checksState ?? null,
        threadRef: { environmentId: shell.environmentId, threadId: shell.id },
      });
    }
  }
  return [...byKey.values()].sort(
    (a, b) => CHECKS_ORDER[a.checks ?? "none"] - CHECKS_ORDER[b.checks ?? "none"],
  );
}

export function sameDuetPullRequests(
  a: ReadonlyArray<DuetPullRequest>,
  b: ReadonlyArray<DuetPullRequest>,
): boolean {
  return (
    a.length === b.length &&
    a.every((pr, index) => {
      const other = b[index]!;
      return (
        pr.key === other.key &&
        pr.title === other.title &&
        pr.isDraft === other.isDraft &&
        pr.checks === other.checks
      );
    })
  );
}
