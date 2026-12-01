import {
  isListedThreadLineage,
  isCaptainThreadId,
  type CaptainPeerContact,
  type CaptainPeerMessage,
  type CaptainId,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ScopedThreadRef,
  type ThreadId,
  type ThreadContextRecord,
} from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  threadContextRecord,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { foldSearchQuery, rankSearchItems, scoreThreadSearch } from "@t3tools/shared/paletteSearch";

import type { EnvironmentThreadShell } from "./state/models.ts";
import { threadSearchSubject, type ThreadSearchShell } from "./state/threadSearch.ts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

const COMPOSER_THREAD_RESULT_LIMIT = 5;

export type ComposerThreadCandidate = ThreadSearchShell &
  Pick<EnvironmentThreadShell, "archivedAt" | "lineage">;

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
  resolve: MFunctionType = mFallback,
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

export function isIncomingCaptainPeerMessage(
  message: CaptainPeerMessage,
  environmentId: EnvironmentId,
  captainId: CaptainId,
) {
  return (
    message.recipientEnvironmentId === environmentId && message.recipientCaptainId === captainId
  );
}

export function unreadCaptainPeerMessages(
  messages: ReadonlyArray<CaptainPeerMessage> | undefined,
  environmentId: EnvironmentId,
  captainId: CaptainId,
) {
  return (
    messages?.filter(
      (message) =>
        message.status === "delivered" &&
        isIncomingCaptainPeerMessage(message, environmentId, captainId),
    ) ?? []
  );
}

export type CaptainPeerDraft = Pick<CaptainPeerMessage, "id" | "intent" | "text"> & {
  readonly environmentId: EnvironmentId;
  readonly captainId: CaptainId;
  readonly label: string;
  readonly resend: boolean;
  readonly attempted: boolean;
};

export function editCaptainPeerDraft(
  draft: CaptainPeerDraft,
  text: string,
  newId: () => string,
): CaptainPeerDraft {
  if (draft.text === text) return draft;
  return {
    ...draft,
    text,
    ...(draft.attempted && draft.text.trim() !== text.trim()
      ? { id: newId(), attempted: false }
      : {}),
  };
}

export function captainMentionRecord(contact: CaptainPeerContact): ThreadContextRecord {
  const ref = { environmentId: contact.environmentId, threadId: contact.threadId };
  return {
    ...threadContextRecord(ref, `@${contact.name}`),
    contextId: toKindScopedComposerContextId("thread", `${ref.environmentId}:${ref.threadId}`),
    captain: { id: contact.id, avatar: contact.avatar, kind: contact.kind },
  };
}

export function composerCaptainMentions(
  text: string,
  records: ReadonlyArray<ThreadContextRecord>,
): Array<ThreadContextRecord & { readonly captain: NonNullable<ThreadContextRecord["captain"]> }> {
  const references = new Set(
    collectComposerContextReferences(text)
      .filter(({ kind }) => kind === "thread")
      .map(({ contextId }) => contextId),
  );
  return records.flatMap((record) =>
    record.captain !== undefined &&
    isCaptainThreadId(record.threadId) &&
    references.has(record.contextId)
      ? [{ ...record, captain: record.captain }]
      : [],
  );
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
  resolve: MFunctionType = mFallback,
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
          ? (description ?? resolve(msg("Thread", { $context: "noun, search result type" })))
          : description === undefined
            ? resolve(msg("Thread on {machine}", { machine }))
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
  resolve: MFunctionType = mFallback,
): ComposerEnvironmentItem[] {
  const query = input.query.trim().toLowerCase();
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
        environment.label.toLowerCase().includes(query),
    )
    .map((environment) => ({
      id: `environment:${environment.environmentId}`,
      type: "environment",
      environmentId: environment.environmentId,
      machine: environment.machine,
      label: environment.label,
      description: resolve(msg("Machine", { $context: "noun, search result type" })),
    }));
}
