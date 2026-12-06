import {
  isListedThreadLineage,
  type CaptainPeerContact,
  type CaptainId,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ScopedThreadRef,
  type ThreadId,
  type ThreadContextRecord,
} from "@t3tools/contracts";
import {
  threadContextRecord,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { foldSearchQuery, rankSearchItems, scoreThreadSearch } from "@t3tools/shared/paletteSearch";
import { fileBasename } from "@t3tools/shared/path";

import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";
import { threadSearchSubject, type ThreadSearchShell } from "./state/threadSearch.ts";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

const COMPOSER_THREAD_RESULT_LIMIT = 5;

export type ComposerProjectCandidate = Pick<
  EnvironmentProject,
  "id" | "environmentId" | "title" | "workspaceRoot" | "archivedAt" | "isScratch"
>;

export function matchComposerProjectItems(input: {
  projects: ReadonlyArray<ComposerProjectCandidate>;
  environmentId: EnvironmentId;
  query: string;
}) {
  const query = foldSearchQuery(input.query);
  if (query.length === 0) return [];
  return input.projects
    .filter(
      (project) =>
        project.environmentId === input.environmentId &&
        !project.archivedAt &&
        !project.isScratch &&
        // Match the project's own folder; its parent folders are shared with every other project.
        (foldSearchQuery(project.title).includes(query) ||
          foldSearchQuery(fileBasename(project.workspaceRoot)).includes(query)),
    )
    .slice(0, 5)
    .map((project) => ({
      id: `project:${project.environmentId}:${project.id}`,
      type: "path" as const,
      path: project.workspaceRoot,
      label: project.title,
      description: project.workspaceRoot,
    }));
}

export type ComposerThreadCandidate = ThreadSearchShell &
  Pick<EnvironmentThreadShell, "archivedAt" | "lineage"> &
  Partial<Pick<EnvironmentThreadShell, "delegatedFrom" | "handoff">>;

export interface ComposerThreadItem {
  readonly id: string;
  readonly type: "thread";
  readonly thread: ScopedThreadRef;
  readonly label: string;
  readonly description: string;
}

export function matchComposerCaptainItems(
  contacts: ReadonlyArray<CaptainPeerContact>,
  query: string,
  current: ScopedThreadRef | null,
  resolve: M = mFallback,
): Array<ComposerThreadItem & { readonly captain: CaptainPeerContact }> {
  const needle = foldSearchQuery(query);
  return contacts
    .filter(
      (contact) =>
        (contact.environmentId !== current?.environmentId ||
          contact.threadId !== current.threadId) &&
        foldSearchQuery(`${contact.name} ${contact.environmentLabel}`).includes(needle),
    )
    .sort(
      (a, b) =>
        Number(foldSearchQuery(b.name).startsWith(needle)) -
          Number(foldSearchQuery(a.name).startsWith(needle)) ||
        a.name.localeCompare(b.name) ||
        a.environmentLabel.localeCompare(b.environmentLabel),
    )
    .slice(0, needle ? 8 : 3)
    .map((captain) => ({
      id: `captain:${captain.environmentId}:${captain.threadId}`,
      type: "thread",
      thread: { environmentId: captain.environmentId, threadId: captain.threadId },
      label: `@${captain.name}`,
      description: captain.kind === "chorus" ? resolve(msg("Chorus")) : resolve(msg("Duet")),
      captain,
    }));
}

export function findCaptainMentionContact(
  contacts: ReadonlyArray<CaptainPeerContact> | undefined,
  environmentId: EnvironmentId,
  captainId: CaptainId,
) {
  return contacts?.find(
    (contact) => contact.environmentId === environmentId && contact.id === captainId,
  );
}

export function captainMentionRecord(contact: CaptainPeerContact): ThreadContextRecord {
  const ref = { environmentId: contact.environmentId, threadId: contact.threadId };
  return {
    ...threadContextRecord(ref, `@${contact.name}`),
    contextId: toKindScopedComposerContextId("thread", `${ref.environmentId}:${ref.threadId}`),
    captain: { id: contact.id, avatar: contact.avatar, kind: contact.kind },
  };
}

/**
 * Threads to reference from the composer, excluding subagents and other threads' side chats.
 * Candidates come from the composer's server and its linked machines; `#` lists recent threads.
 */
export function matchComposerThreadItems<Candidate extends ComposerThreadCandidate>(
  input: {
    shells: ReadonlyArray<Candidate>;
    environmentId: EnvironmentId;
    /** The machines the composer's environment links to, by name. */
    linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    excludeThreadId: ThreadId | null;
    query: string;
    allowEmptyQuery?: boolean;
    describe?: (shell: Candidate) => string;
    /** Recency is measured against this time. */
    now: number;
  },
  resolve: M = mFallback,
): ComposerThreadItem[] {
  const query = foldSearchQuery(input.query);
  if (query.length === 0 && !input.allowEmptyQuery) return [];
  // Closing an unused side chat deletes it, so only one with a message is offered.
  const isOwnSideChat = (shell: ComposerThreadCandidate) =>
    shell.lineage.sideChat === true &&
    shell.environmentId === input.environmentId &&
    shell.lineage.parentThreadId === input.excludeThreadId &&
    shell.latestUserMessageAt !== null;
  const candidates = input.shells.filter(
    (shell) =>
      (shell.environmentId === input.environmentId ||
        input.linkedEnvironments.has(shell.environmentId)) &&
      !(shell.environmentId === input.environmentId && shell.id === input.excludeThreadId) &&
      shell.archivedAt === null &&
      shell.handoff?.state !== "departed" &&
      shell.delegatedFrom == null &&
      (isListedThreadLineage(shell.lineage) || isOwnSideChat(shell)),
  );
  const matches =
    query.length === 0
      ? candidates
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
          .map((item) => ({ item }))
      : rankSearchItems(candidates, (shell, options) =>
          scoreThreadSearch(query, threadSearchSubject(shell, null), input.now, {
            ...options,
            picks: false,
          }),
        );
  return matches.slice(0, COMPOSER_THREAD_RESULT_LIMIT).map(({ item: shell }) => {
    const machine =
      shell.environmentId === input.environmentId
        ? undefined
        : input.linkedEnvironments.get(shell.environmentId);
    const description = input.describe?.(shell);
    return {
      id: `thread:${shell.environmentId}:${shell.id}`,
      type: "thread",
      thread: { environmentId: shell.environmentId, threadId: shell.id },
      label: shell.title,
      description: isOwnSideChat(shell)
        ? resolve(msg("Side chat"))
        : machine === undefined
          ? (description ?? resolve(msg({ context: "noun, search result type" })`Thread`))
          : description === undefined
            ? resolve(msg`Thread on ${{ machine }}`)
            : `${description} · ${machine}`,
    };
  });
}

export interface ComposerEnvironmentCandidate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machine: EnvironmentMachineKind;
}

export interface ComposerEnvironmentItem {
  readonly id: string;
  readonly type: "environment";
  readonly environmentId: EnvironmentId;
  readonly machine: EnvironmentMachineKind;
  readonly label: string;
  readonly description: string;
}

/**
 * The machines the `@` picker offers, so the agent can link or work there: the client's paired
 * machines and those the composer's environment links to. The composer's own environment is
 * left out. Like threads, they need a query: bare `@` stays a file picker.
 */
export function matchComposerEnvironmentItems(
  input: {
    environments: ReadonlyArray<ComposerEnvironmentCandidate>;
    /** The machines the composer's environment links to, by name. */
    linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    environmentId: EnvironmentId;
    query: string;
  },
  resolve: M = mFallback,
): ComposerEnvironmentItem[] {
  const query = input.query.trim().toLowerCase().normalize("NFC");
  if (query.length === 0) return [];
  const paired = new Set(input.environments.map((environment) => environment.environmentId));
  const linkedOnly = Array.from(input.linkedEnvironments, ([environmentId, label]) => ({
    environmentId,
    label,
    machine: "server" as const,
  })).filter((environment) => !paired.has(environment.environmentId));
  return [...input.environments, ...linkedOnly]
    .filter(
      (environment) =>
        environment.environmentId !== input.environmentId &&
        environment.label.toLowerCase().normalize("NFC").includes(query),
    )
    .map((environment) => ({
      id: `environment:${environment.environmentId}`,
      type: "environment",
      environmentId: environment.environmentId,
      machine: environment.machine,
      label: environment.label,
      description: resolve(msg({ context: "noun, search result type" })`Machine`),
    }));
}
