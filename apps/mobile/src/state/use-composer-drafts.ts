import { diffChars } from "diff";
import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-react-native";
import { m } from "../i18n/messages";
import {
  EnvironmentId as EnvironmentIdSchema,
  ModelSelection as ModelSelectionSchema,
  ComposerContextId,
  ComposerContextRecord,
  COMPOSER_CONTEXT_MAX_RECORDS,
  ForwardCompatibleArray,
  OrchestrationMessageContext,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ProjectId as ProjectIdSchema,
  ProviderInteractionMode as ProviderInteractionModeSchema,
  ProviderOptionSelection as ProviderOptionSelectionSchema,
  RuntimeMode as RuntimeModeSchema,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ProviderInteractionMode,
  type ProviderOptionSelection,
  type RuntimeMode,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import * as Option from "effect/Option";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentShellState,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { draftModelPickMatchesThread } from "@t3tools/shared/model";

import {
  loadGenerationalFile,
  stageGeneration,
  UNREADABLE,
  type GenerationalContents,
  type GenerationalFileState,
  type StagedGeneration,
} from "../lib/generational-file";
import { createComposerContextHistory, referencedComposerContext } from "../lib/composerContext";
import { isQueuedEditDraftKey } from "./queued-edit-draft-key";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
  sanitizeComposerContextLabel,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { imageMimeType } from "@t3tools/shared/image";
import { videoMimeType } from "@t3tools/shared/video";
import { DraftComposerAttachmentSchema } from "../lib/composer-image-schema";
import {
  composerAttachmentFileReferenceKey,
  isComposerAttachmentFileRetained,
} from "../lib/composerAttachmentFiles";
import {
  registerComposerAttachmentUnusedHandler,
  retainComposerAttachmentFileForPreview,
} from "../lib/composerAttachmentPreviewRetention";
import type { DraftComposerAttachment, FileBackedComposerAttachment } from "../lib/composerImages";
import { SerializedAsyncQueue } from "../lib/serialized-async-queue";
import { appAtomRegistry } from "./atom-registry";
import {
  abortComposerDraftOperations,
  abortComposerDraftOperationsWhere,
} from "./composerDraftOperations";
import {
  isNewTaskDraftKey,
  newTaskDraftKey,
  parseLegacyNewTaskDraftKey,
} from "./new-task-draft-key";
import {
  decodeQueuedThreadMessage,
  encodeQueuedThreadMessage,
  QueuedThreadMessageSchema,
  type QueuedThreadMessage,
} from "./thread-outbox-model";
import { flushThreadOutbox, threadOutboxManager } from "./thread-outbox";
import { expoThreadOutboxStorage } from "./thread-outbox-storage";
import {
  composerAttachmentUploadKey,
  composerDraftEnvironmentId,
} from "../lib/composerAttachmentUploadQueue";

const COMPOSER_DRAFTS_SCHEMA_VERSION = 1;
const COMPOSER_DRAFTS_DIRECTORY = "composer-drafts";
const COMPOSER_DRAFTS_FILE = "drafts.json";
const PERSIST_DEBOUNCE_MS = 200;

export const composerContextImportsAtom = Atom.make<Record<string, boolean>>({}).pipe(
  Atom.keepAlive,
);

export function setComposerContextImporting(draftKey: string, importing: boolean): void {
  const next = { ...appAtomRegistry.get(composerContextImportsAtom) };
  if (importing) next[draftKey] = true;
  else delete next[draftKey];
  appAtomRegistry.set(composerContextImportsAtom, next);
}

interface ComposerDraftSelection {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

// Keyed by draft so a caret move in one composer neither replaces another draft's caret
// nor notifies its readers. Kept alive so the caret survives the composer unmounting.
const composerDraftSelectionAtom = Atom.family((_draftKey: string) =>
  Atom.make<ComposerDraftSelection | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel("mobile:composer-draft-selection"),
  ),
);
const NO_COMPOSER_DRAFT_SELECTION_ATOM = Atom.make<ComposerDraftSelection | null>(null);

// Never persisted. One counter across drafts, so an editor moved between drafts never
// sees a later reset numbered below one it already applied.
let lastComposerDraftReset = 0;
const composerDraftResetAtom = Atom.family((_draftKey: string) =>
  Atom.make(0).pipe(Atom.withLabel("mobile:composer-draft-reset")),
);
const NO_COMPOSER_DRAFT_RESET_ATOM = Atom.make(0);

function nextComposerDraftReset(): number {
  lastComposerDraftReset += 1;
  return lastComposerDraftReset;
}

/** The minimum reset generation that stamped editor events for `draftKey` must carry. */
export function getComposerDraftResetGeneration(draftKey: string): number {
  return appAtomRegistry.get(composerDraftResetAtom(draftKey));
}

function markComposerDraftReset(draftKey: string): void {
  appAtomRegistry.set(composerDraftResetAtom(draftKey), nextComposerDraftReset());
}

/**
 * Raised when a draft's text is replaced outright (sent, discarded), or when the editor switches
 * drafts. Editor event handlers read it synchronously to reject edits made before the native
 * view applied the reset.
 */
export function useComposerDraftResetGeneration(draftKey: string | null): () => number {
  const atom = draftKey === null ? NO_COMPOSER_DRAFT_RESET_ATOM : composerDraftResetAtom(draftKey);
  // Subscribing re-renders the editor so it sends the reset even when the text did not change.
  const draftReset = useAtomValue(atom);
  // A retained iOS editor needs a new stamp on each draft switch, so a switch takes a
  // fresh generation; the selected draft's own, possibly older, stamp would move it backwards.
  const [selected, setSelected] = useState({ draftKey, generation: 0 });
  if (selected.draftKey !== draftKey) {
    setSelected({ draftKey, generation: nextComposerDraftReset() });
  }
  return () => Math.max(draftReset, selected.generation, appAtomRegistry.get(atom));
}

export function rememberComposerDraftSelection(
  draftKey: string,
  text: string,
  selection: { start: number; end: number },
): void {
  appAtomRegistry.set(composerDraftSelectionAtom(draftKey), { text, ...selection });
}

function matchingComposerDraftSelection(
  selection: ComposerDraftSelection | null,
  text: string,
): { start: number; end: number } | null {
  if (selection?.text !== text) return null;
  return { start: selection.start, end: selection.end };
}

/** Read the post-chip-insertion selection or the editor restores the pre-insert caret before the chip. */
function readComposerDraftSelection(
  draftKey: string,
  text: string,
): { start: number; end: number } | null {
  return matchingComposerDraftSelection(
    appAtomRegistry.get(composerDraftSelectionAtom(draftKey)),
    text,
  );
}

export function useComposerDraftSelection(
  draftKey: string | null,
  text: string,
): { start: number; end: number } | null {
  const selection = useAtomValue(
    draftKey === null ? NO_COMPOSER_DRAFT_SELECTION_ATOM : composerDraftSelectionAtom(draftKey),
  );
  return draftKey === null ? null : matchingComposerDraftSelection(selection, text);
}

export interface ComposerDraftInsertion {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export function captureComposerDraftInsertion(
  draftKey: string,
  selection?: { start: number; end: number },
): ComposerDraftInsertion {
  const { text } = getComposerDraftSnapshot(draftKey);
  return {
    text,
    ...(selection ??
      readComposerDraftSelection(draftKey, text) ?? { start: text.length, end: text.length }),
  };
}

function mapCapturedRange(
  captured: ComposerDraftInsertion,
  text: string,
): { start: number; end: number } | null {
  if (captured.text === text) return captured;
  // A replaced selection is not safe to delete after edits; only a caret follows them.
  if (captured.start !== captured.end) return null;
  const previous = captured.text;
  const shared = Math.min(previous.length, text.length);
  let prefix = 0;
  while (prefix < shared && previous[prefix] === text[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < shared - prefix &&
    previous[previous.length - 1 - suffix] === text[text.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  // Text typed at the caret lands after it, so the insertion stays before that text.
  if (captured.start <= prefix) return captured;
  if (captured.start < previous.length - suffix) return null;
  const caret = captured.start + text.length - previous.length;
  return { start: caret, end: caret };
}

/** Keep a caret after the insertion where it was, or the next keystroke lands before typed text. */
function caretAfterInsertion(
  draftKey: string,
  previousText: string,
  range: { start: number; end: number },
  inserted: number,
): { start: number; end: number } {
  const caret = readComposerDraftSelection(draftKey, previousText);
  if (caret && caret.start > range.end) {
    const delta = range.start + inserted - range.end;
    return { start: caret.start + delta, end: caret.end + delta };
  }
  return { start: range.start + inserted, end: range.start + inserted };
}

function contextInsertionRange(
  draftKey: string,
  draft: ComposerDraft,
  target?: ComposerDraftInsertion,
) {
  const captured = target ?? appAtomRegistry.get(composerDraftSelectionAtom(draftKey));
  // Follow edits made during writes; append when an edit touched the captured range.
  const selection = captured ? mapCapturedRange(captured, draft.text) : null;
  const start = Math.max(0, Math.min(selection?.start ?? draft.text.length, draft.text.length));
  return { start, end: Math.max(start, Math.min(selection?.end ?? start, draft.text.length)) };
}

function draftWithoutInsertionSelection(
  draftKey: string,
  draft: ComposerDraft,
  target?: ComposerDraftInsertion,
) {
  const { start, end } = contextInsertionRange(draftKey, draft, target);
  const text = `${draft.text.slice(0, start)} ${draft.text.slice(end)}`;
  return withReferencedContextFiles(draft, text, referencedComposerContext(text, draft.context));
}

export function countComposerDraftAttachmentsAfterSelection(
  draftKey: string,
  target: ComposerDraftInsertion,
): number {
  return getComposerDraftAfterSelection(draftKey, target).attachments.length;
}

export function getComposerDraftAfterSelection(
  draftKey: string,
  target: ComposerDraftInsertion,
): ComposerDraft {
  return draftWithoutInsertionSelection(draftKey, getComposerDraftSnapshot(draftKey), target);
}

/**
 * Cutting a photo chip keeps the photo in the draft, so a paste that names it reuses it instead of
 * copying it. Maps each id a copied chip can carry for such a photo to its draft attachment id.
 */
export function cutComposerDraftImageIds(
  draft: ComposerDraft,
  environmentId: EnvironmentId | undefined,
): ReadonlyMap<string, string> {
  const referencedIds = new Set(
    draft.context?.records.flatMap((record) =>
      "attachmentId" in record ? [record.attachmentId] : [],
    ),
  );
  const ids = new Map<string, string>();
  for (const attachment of draft.attachments) {
    if (attachment.type !== "image" || referencedIds.has(attachment.id)) continue;
    ids.set(attachment.id, attachment.id);
    if (attachment.uploadedAttachmentId && attachment.uploadEnvironmentId === environmentId)
      ids.set(attachment.uploadedAttachmentId, attachment.id);
  }
  return ids;
}

function withReferencedContextFiles(
  draft: ComposerDraft,
  text: string,
  context: OrchestrationMessageContext | undefined,
): ComposerDraft {
  const previousIds = new Set(
    draft.context?.records.flatMap((record) =>
      "attachmentId" in record ? [record.attachmentId] : [],
    ),
  );
  const retainedIds = new Set(
    context?.records.flatMap((record) => ("attachmentId" in record ? [record.attachmentId] : [])),
  );
  const attachments = draft.attachments.filter(
    (attachment) =>
      attachment.type === "image" ||
      !previousIds.has(attachment.id) ||
      retainedIds.has(attachment.id),
  );
  // Keep the array identity on plain text edits so attachment readers see no change.
  return {
    ...draft,
    text,
    context,
    attachments: attachments.length === draft.attachments.length ? draft.attachments : attachments,
  };
}

type ComposerDraftContextHistoryFiles = Map<
  string,
  { attachment: FileBackedComposerAttachment; uploads: Set<string>; release: () => void }
>;
// A native cut leaves its file only in undo history; a paste must still find it there.
const contextHistoryFiles = new Set<ComposerDraftContextHistoryFiles>();

/** Retains file bytes while native text undo can restore their references. */
export function createComposerDraftContextHistory() {
  const restoreContext = createComposerContextHistory();
  const files: ComposerDraftContextHistoryFiles = new Map();
  contextHistoryFiles.add(files);
  return {
    restore(text: string, draft: ComposerDraft) {
      for (const attachment of draft.attachments) {
        if (attachment.type !== "file") continue;
        const previous = files.get(attachment.id);
        files.delete(attachment.id);
        let entry = previous;
        if (entry?.attachment.fileUri === attachment.fileUri) {
          entry.attachment = attachment;
        } else {
          previous?.release();
          entry = {
            attachment,
            uploads: new Set(),
            release: retainComposerAttachmentFileForPreview(attachment),
          };
        }
        files.set(attachment.id, entry);
        // A chip on the clipboard keeps its upload id after undo restores the file without it,
        // and the file may upload again under a new id before the paste.
        if (attachment.uploadedAttachmentId && attachment.uploadEnvironmentId)
          entry.uploads.add(
            composerAttachmentUploadKey(
              attachment.uploadEnvironmentId,
              attachment.uploadedAttachmentId,
            ),
          );
      }
      const limit = Math.max(COMPOSER_CONTEXT_MAX_RECORDS, draft.attachments.length);
      while (files.size > limit) {
        const oldest = files.keys().next().value!;
        files.get(oldest)!.release();
        files.delete(oldest);
      }
      const context = restoreContext(text, draft.context);
      const liveIds = new Set(draft.attachments.map((attachment) => attachment.id));
      const attachments = (context?.records ?? []).flatMap((record) => {
        if (
          record.kind !== "file" ||
          !("attachmentId" in record) ||
          liveIds.has(record.attachmentId)
        )
          return [];
        const saved = files.get(record.attachmentId)?.attachment;
        liveIds.add(record.attachmentId);
        return saved
          ? [{ ...saved, uploadedAttachmentId: undefined, uploadEnvironmentId: undefined }]
          : [];
      });
      return { context, attachments };
    },
    dispose() {
      for (const file of files.values()) file.release();
      files.clear();
      contextHistoryFiles.delete(files);
    },
  };
}

export function setComposerDraftContext(
  draftKey: string,
  context: OrchestrationMessageContext | undefined,
): void {
  updateComposerDrafts((current) => ({
    ...current,
    [draftKey]: { ...normalizeDraft(current[draftKey]), context },
  }));
}

export function insertComposerDraftContext(
  draftKey: string,
  content: {
    text: string;
    context: OrchestrationMessageContext;
    attachments?: ReadonlyArray<DraftComposerAttachment>;
  },
  target?: ComposerDraftInsertion,
): boolean {
  let inserted = false;
  let removed: ReadonlyArray<DraftComposerAttachment> = [];
  updateComposerDrafts((current) => {
    const draft = normalizeDraft(current[draftKey]);
    const attachments = content.attachments ?? [];
    const retained = draftWithoutInsertionSelection(draftKey, draft, target);
    if (
      attachments.length > 0 &&
      retained.attachments.length + attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS
    )
      return current;
    const nextDraft = draftWithInsertedContext(
      draftKey,
      { ...draft, attachments: [...draft.attachments, ...attachments] },
      content,
      target,
    );
    if (!nextDraft) return current;
    inserted = true;
    removed = draft.attachments.filter((attachment) => !nextDraft.attachments.includes(attachment));
    return { ...current, [draftKey]: nextDraft };
  });
  scheduleUnusedComposerAttachmentCleanup(inserted ? removed : (content.attachments ?? []));
  return inserted;
}

function draftWithInsertedContext(
  draftKey: string,
  draft: ComposerDraft,
  content: { text: string; context: OrchestrationMessageContext },
  target?: ComposerDraftInsertion,
  maxContextRecords = COMPOSER_CONTEXT_MAX_RECORDS,
): ComposerDraft | null {
  const { start, end } = contextInsertionRange(draftKey, draft, target);
  const before = draft.text.slice(0, start);
  const after = draft.text.slice(end);
  const insertion = `${before.length > 0 && !/\s$/.test(before) && !/^\s/.test(content.text) ? " " : ""}${content.text}${!/\s$/.test(content.text) && (after.length === 0 || !/^\s/.test(after)) ? " " : ""}`;
  const text = before + insertion + after;
  const records = new Map(draft.context?.records.map((record) => [record.contextId, record]));
  for (const record of content.context.records) records.set(record.contextId, record);
  const context = referencedComposerContext(text, { version: 1, records: [...records.values()] });
  if ((context?.records.length ?? 0) > maxContextRecords) return null;
  rememberComposerDraftSelection(
    draftKey,
    text,
    caretAfterInsertion(draftKey, draft.text, { start, end }, insertion.length),
  );
  return withReferencedContextFiles(draft, text, context);
}

export class ComposerDraftPersistenceError extends Schema.TaggedError<ComposerDraftPersistenceError>()(
  "ComposerDraftPersistenceError",
  {
    operation: Schema.Literals(["open", "read", "decode", "encode", "write", "hydrate"]),
    directory: Schema.String,
    fileName: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Composer draft persistence operation ${this.operation} failed for ${this.directory}/${this.fileName}.`;
  }
}

const isComposerDraftPersistenceError = Schema.is(ComposerDraftPersistenceError);

export interface ComposerDraft {
  readonly text: string;
  readonly context?: OrchestrationMessageContext;
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly importedShareIds?: ReadonlyArray<string>;
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  /** `/clear` armed this draft: its next message starts a fresh provider session. */
  readonly freshContext?: boolean;
  readonly workspaceSelection?: ComposerDraftWorkspaceSelection;
  readonly project?: ComposerDraftProject;
  readonly recoverySourceKey?: string;
}

export interface ComposerDraftProject {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly createdAt: string;
}

export interface ComposerDraftContent {
  readonly text: string;
  readonly context?: OrchestrationMessageContext;
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly sourceShareId?: string;
}

export interface ComposerDraftWorkspaceSelection {
  readonly mode: "local" | "worktree";
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly startFromOrigin?: boolean;
  readonly pullRequestReference?: string;
  /**
   * Local mode chosen before refs named the current branch. It is never cleared when refs load:
   * a local task runs on the checkout, so the draft keeps following it (a later checkout change
   * included) until the user picks a branch, rather than pinning the first name refs reported.
   */
  readonly followsCurrentCheckout?: boolean;
  /**
   * Tracked repositories a new worktree takes, by path. Absent until the user chooses, so the
   * server's default applies.
   */
  readonly repositories?: ReadonlyArray<string>;
}

export type ComposerDraftSettingsUpdate = Pick<
  ComposerDraft,
  | "modelSelection"
  | "runtimeMode"
  | "interactionMode"
  | "freshContext"
  | "workspaceSelection"
  | "project"
  | "recoverySourceKey"
>;

const ComposerDraftWorkspaceSelectionSchema = Schema.Struct({
  mode: Schema.Literals(["local", "worktree"]),
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  startFromOrigin: Schema.optional(Schema.Boolean),
  pullRequestReference: Schema.optional(Schema.String),
  followsCurrentCheckout: Schema.optional(Schema.Boolean),
  repositories: Schema.optional(Schema.Array(Schema.String)),
});

const ComposerDraftProjectSchema = Schema.Struct({
  environmentId: EnvironmentIdSchema,
  projectId: ProjectIdSchema,
  createdAt: Schema.String,
});

// Recovery can exceed send limits; keep payloads reloadable and let send guards request trimming.
const PersistedComposerContextSchema = Schema.Struct({
  version: Schema.Literal(1),
  records: ForwardCompatibleArray(ComposerContextRecord),
});

const ComposerDraftSchema = Schema.Struct({
  text: Schema.String,
  context: Schema.optional(PersistedComposerContextSchema),
  attachments: Schema.Array(DraftComposerAttachmentSchema),
  importedShareIds: Schema.optional(Schema.Array(Schema.String)),
  modelSelection: Schema.optional(ModelSelectionSchema),
  runtimeMode: Schema.optional(RuntimeModeSchema),
  interactionMode: Schema.optional(ProviderInteractionModeSchema),
  freshContext: Schema.optional(Schema.Boolean),
  workspaceSelection: Schema.optional(ComposerDraftWorkspaceSelectionSchema),
  project: Schema.optional(ComposerDraftProjectSchema),
  recoverySourceKey: Schema.optional(Schema.String),
});

const PersistedComposerDraftsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPOSER_DRAFTS_SCHEMA_VERSION),
  drafts: Schema.Record(Schema.String, ComposerDraftSchema),
  stickyModelSelection: Schema.optional(ModelSelectionSchema),
  modelOptionMemory: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Record(Schema.String, Schema.Array(ProviderOptionSelectionSchema)),
    ),
  ),
  cloudAccountId: Schema.optional(Schema.String),
  commitGeneration: Schema.optional(Schema.Number),
  commitBase: Schema.optional(Schema.String),
  commitParent: Schema.optional(Schema.String),
  recoveryHandoffs: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  signedOutDrafts: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        drafts: Schema.Record(Schema.String, ComposerDraftSchema),
        queuedMessages: Schema.Array(QueuedThreadMessageSchema),
      }),
    ),
  ),
});

const decodePersistedComposerDraftsDocument = Schema.decodeUnknownSync(
  PersistedComposerDraftsSchema,
);

const EMPTY_DRAFT: ComposerDraft = {
  text: "",
  attachments: [],
};

export const composerDraftsAtom = Atom.make<Record<string, ComposerDraft>>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:composer-drafts"),
);

/**
 * Whether persisted drafts have merged in. Hydration starts with the app's
 * attachment upload worker; a failed load stays false until the next
 * `ensureComposerDraftsLoaded` caller retries it.
 */
export const composerDraftsLoadedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:composer-drafts-loaded"),
);

export const stickyComposerModelSelectionAtom = Atom.make<ModelSelection | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:sticky-composer-model-selection"),
);

export type ModelOptionMemoryState = Readonly<
  Record<string, Readonly<Record<string, ReadonlyArray<ProviderOptionSelection>>>>
>;

export const modelOptionMemoryAtom = Atom.make<ModelOptionMemoryState>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:model-option-memory"),
);

interface SignedOutDrafts {
  readonly drafts: Record<string, ComposerDraft>;
  readonly queuedMessages: ReadonlyArray<QueuedThreadMessage>;
}

interface ComposerCloudDraftState {
  readonly accountId: string | null;
  readonly signedOut: Record<string, SignedOutDrafts>;
}

export const composerCloudDraftsAtom = Atom.make<ComposerCloudDraftState>({
  accountId: null,
  signedOut: {},
}).pipe(Atom.keepAlive);

let loadPromise: Promise<void> | null = null;
let committedGeneration = 0;
/** What the drafts file held when this process last saw it; builds without commits may replace it. */
let committedFileBase = "";
let committedRevision: GenerationalFileState["revision"] = null;
let conflictAttachments: ReadonlyArray<DraftComposerAttachment> | null = [];
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistRetryNeeded = false;
const persistenceQueue = new SerializedAsyncQueue();

export function resetComposerDraftsLoadState(): void {
  loadPromise = null;
  appAtomRegistry.set(composerDraftsLoadedAtom, false);
  persistRetryNeeded = false;
}

function isImageDraftAttachment(attachment: DraftComposerAttachment): boolean {
  return attachment.type === "image" || imageMimeType(attachment) !== null;
}

function attachmentContextRecord(
  attachment: DraftComposerAttachment,
  contextId = ComposerContextId.make(attachment.id),
) {
  const common = {
    version: 1 as const,
    contextId,
    label: sanitizeComposerContextLabel(attachment.name, attachment.type),
    attachmentId: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
  };
  // Document pickers label images as files; promote the record so every client can open them as images.
  return isImageDraftAttachment(attachment)
    ? { ...common, kind: "image" as const }
    : { ...common, kind: "file" as const };
}

function restoreMissingComposerFileReferences(
  draft: ComposerDraft,
  attachments = draft.attachments,
): ComposerDraft {
  const records = [...(draft.context?.records ?? [])];
  const usedIds = new Set<string>(records.map((record) => record.contextId));
  const referenced = new Set(
    collectComposerContextReferences(draft.text).map(
      (reference) => `${reference.kind}:${reference.contextId}`,
    ),
  );
  let text = draft.text;
  let changed = false;
  for (const attachment of attachments) {
    if (
      attachment.type === "image" ||
      imageMimeType(attachment) !== null ||
      videoMimeType(attachment) !== null
    )
      continue;
    let record = records.find(
      (candidate) =>
        candidate.kind === "file" &&
        "attachmentId" in candidate &&
        candidate.attachmentId === attachment.id,
    );
    if (!record) {
      const baseId = attachment.id.replace(/[^a-z0-9_-]/gi, "_").slice(0, 110) || "file";
      let contextId = baseId;
      for (let suffix = 2; usedIds.has(contextId); suffix += 1) contextId = `${baseId}_${suffix}`;
      usedIds.add(contextId);
      record = attachmentContextRecord(attachment, ComposerContextId.make(contextId));
      records.push(record);
      changed = true;
    }
    const key = `${record.kind}:${record.contextId}`;
    if (referenced.has(key)) continue;
    text += `${text.length > 0 && !/\s$/.test(text) ? " " : ""}${formatComposerContextReference(record)} `;
    referenced.add(key);
    changed = true;
  }
  return changed ? { ...draft, text, context: { version: 1, records } } : draft;
}

function normalizeDraft(draft: ComposerDraft | undefined): ComposerDraft {
  if (!draft) {
    return EMPTY_DRAFT;
  }
  return {
    ...draft,
    text: draft.text,
    attachments: draft.attachments,
  };
}

/** What the editor for `draftKey` shows; a handed-off source shows its editor session's text. */
export function getComposerDraftSnapshot(draftKey: string): ComposerDraft {
  return withEditorSession(
    draftKey,
    normalizeDraft(appAtomRegistry.get(composerDraftsAtom)[draftKey]),
    appAtomRegistry.get(composerDraftEditorSessionsAtom),
    appAtomRegistry.get(composerDraftHandoffsAtom),
  );
}

export function isComposerDraftEmpty(draft: ComposerDraft): boolean {
  return isEmptyDraft(draft);
}

function isEmptyDraft(draft: ComposerDraft): boolean {
  return (
    draft.text.length === 0 &&
    draft.attachments.length === 0 &&
    draft.modelSelection === undefined &&
    draft.runtimeMode === undefined &&
    draft.interactionMode === undefined &&
    draft.freshContext !== true &&
    draft.workspaceSelection === undefined
  );
}

function withComposerDraft(
  current: Record<string, ComposerDraft>,
  draftKey: string,
  draft: ComposerDraft,
): Record<string, ComposerDraft> {
  if (isEmptyDraft(draft) && draft.project === undefined) {
    const next = { ...current };
    delete next[draftKey];
    return next;
  }
  return { ...current, [draftKey]: draft };
}

export { isNewTaskDraftKey, newTaskDraftKey } from "./new-task-draft-key";

function newDraftId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function migrateLegacyNewTaskDraft(
  key: string,
  draft: ComposerDraft,
  now: string,
): readonly [key: string, draft: ComposerDraft] {
  const restored = restoreMissingComposerFileReferences(draft);
  const legacy = draft.project === undefined ? parseLegacyNewTaskDraftKey(key) : null;
  if (legacy === null) {
    return [key, restored];
  }
  return [
    newTaskDraftKey(newDraftId()),
    {
      ...restored,
      project: {
        environmentId: EnvironmentIdSchema.make(legacy.environmentId),
        projectId: ProjectIdSchema.make(legacy.projectId),
        createdAt: now,
      },
    },
  ];
}

export function decodePersistedComposerState(value: unknown): {
  readonly drafts: Record<string, ComposerDraft>;
  readonly stickyModelSelection: ModelSelection | null;
  readonly modelOptionMemory: ModelOptionMemoryState;
  readonly cloudDrafts: ComposerCloudDraftState;
  readonly handoffs: ComposerDraftHandoffs;
} {
  const parsed = decodePersistedComposerDraftsDocument(value);
  const now = new Date().toISOString();
  return {
    handoffs: parsed.recoveryHandoffs ?? {},
    drafts: Object.fromEntries(
      Object.entries(parsed.drafts)
        .map(([key, draft]) =>
          migrateLegacyNewTaskDraft(
            key,
            isNewTaskDraftKey(key) &&
              draft.modelSelection &&
              draft.text.length === 0 &&
              draft.attachments.length === 0 &&
              draft.runtimeMode === undefined &&
              draft.interactionMode === undefined &&
              draft.workspaceSelection === undefined
              ? { ...draft, modelSelection: undefined }
              : draft,
            now,
          ),
        )
        // Retain contentless drafts with import receipts to prevent re-importing native shares after restart.
        .filter(([, draft]) => !isEmptyDraft(draft) || (draft.importedShareIds?.length ?? 0) > 0)
        // Queued-edit sessions are memory-only; persisted drafts would outlive their run association and become unreachable.
        .filter(([key]) => !isQueuedEditDraftKey(key)),
    ),
    stickyModelSelection: parsed.stickyModelSelection ?? null,
    modelOptionMemory: parsed.modelOptionMemory ?? {},
    cloudDrafts: {
      accountId: parsed.cloudAccountId ?? null,
      signedOut: Object.fromEntries(
        Object.entries(parsed.signedOutDrafts ?? {}).map(([id, saved]) => [
          id,
          {
            drafts: Object.fromEntries(
              Object.entries(saved.drafts).map(([key, draft]) =>
                migrateLegacyNewTaskDraft(key, draft, now),
              ),
            ),
            queuedMessages: saved.queuedMessages.map(decodeQueuedThreadMessage),
          },
        ]),
      ),
    },
  };
}

async function getComposerDraftsFile() {
  const { Directory, File, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.document, COMPOSER_DRAFTS_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  return new File(directory, COMPOSER_DRAFTS_FILE);
}

function describePersistedComposerDrafts(contents: string): GenerationalContents {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    return { kind: "torn" };
  }
  try {
    const document = decodePersistedComposerDraftsDocument(value);
    return {
      kind: "valid",
      generation: document.commitGeneration ?? null,
      base: document.commitBase ?? null,
      parent: document.commitParent ?? null,
    };
  } catch {
    return { kind: "foreign" };
  }
}

async function loadPersistedComposerState() {
  let operation: ComposerDraftPersistenceError["operation"] = "open";
  try {
    const file = await getComposerDraftsFile();
    operation = "read";
    const loaded = await loadGenerationalFile(file, describePersistedComposerDrafts).catch(
      (cause: unknown) => {
        if (cause === UNREADABLE) operation = "decode";
        throw cause;
      },
    );
    committedGeneration = loaded.generation;
    committedFileBase = loaded.base;
    committedRevision = loaded.revision ?? null;
    const conflicts = loaded.conflicts ?? [];
    conflictAttachments = readConflictAttachments(conflicts);
    if (loaded.contents === null) {
      return {
        drafts: {},
        stickyModelSelection: null,
        modelOptionMemory: {},
        cloudDrafts: { accountId: null, signedOut: {} },
        handoffs: {},
        conflicts,
      };
    }
    operation = "decode";
    return { ...decodePersistedComposerState(JSON.parse(loaded.contents) as unknown), conflicts };
  } catch (cause) {
    throw new ComposerDraftPersistenceError({
      operation,
      directory: COMPOSER_DRAFTS_DIRECTORY,
      fileName: COMPOSER_DRAFTS_FILE,
      cause,
    });
  }
}

function readConflictAttachments(
  conflicts: GenerationalFileState["conflicts"],
): ReadonlyArray<DraftComposerAttachment> | null {
  try {
    return conflicts.flatMap(({ contents }) => {
      const document = decodePersistedComposerDraftsDocument(JSON.parse(contents ?? ""));
      return [
        ...Object.values(document.drafts),
        ...Object.values(document.signedOutDrafts ?? {}).flatMap((saved) => [
          ...Object.values(saved.drafts),
          ...saved.queuedMessages,
        ]),
      ].flatMap((owner) => owner.attachments);
    });
  } catch {
    return null;
  }
}

function persistenceError(operation: ComposerDraftPersistenceError["operation"], cause: unknown) {
  return new ComposerDraftPersistenceError({
    operation,
    directory: COMPOSER_DRAFTS_DIRECTORY,
    fileName: COMPOSER_DRAFTS_FILE,
    cause,
  });
}

function commitStagedComposerState(staged: StagedGeneration): void {
  try {
    const committed = staged.commit();
    committedFileBase = committed?.base ?? committedFileBase;
    committedRevision = committed?.revision ?? committedRevision;
  } catch (cause) {
    throw persistenceError("write", cause);
  }
}

/**
 * The only way drafts reach disk outside a recovery move. Run it inside `persistenceQueue`: it
 * reads the state when its turn comes, so a write queued earlier can never commit after, and
 * undo, a newer one. Callers publish their change to the atoms first and then queue this.
 */
async function writeLatestComposerState(): Promise<void> {
  commitStagedComposerState(
    await stagePersistedComposerState(
      appAtomRegistry.get(composerDraftsAtom),
      appAtomRegistry.get(composerDraftHandoffsAtom),
    ),
  );
}

/** Writes the drafts file beside the committed one; nothing changes for readers until commit. */
async function stagePersistedComposerState(
  drafts: Record<string, ComposerDraft>,
  handoffs: ComposerDraftHandoffs,
): Promise<StagedGeneration> {
  let operation: ComposerDraftPersistenceError["operation"] = "open";
  try {
    const stickyModelSelection = appAtomRegistry.get(stickyComposerModelSelectionAtom);
    const cloudDrafts = appAtomRegistry.get(composerCloudDraftsAtom);
    const file = await getComposerDraftsFile();
    operation = "encode";
    committedGeneration += 1;
    const generation = committedGeneration;
    const nonEmptyDrafts = Object.fromEntries(
      Object.entries(drafts).filter(([, draft]) => !isEmptyDraft(draft)),
    );
    const document = {
      schemaVersion: COMPOSER_DRAFTS_SCHEMA_VERSION,
      commitGeneration: generation,
      commitBase: committedFileBase,
      ...(committedRevision && committedRevision.fingerprint !== committedFileBase
        ? { commitParent: committedRevision.fingerprint }
        : {}),
      drafts: nonEmptyDrafts,
      ...(Object.keys(handoffs).length > 0 ? { recoveryHandoffs: handoffs } : {}),
      ...(stickyModelSelection ? { stickyModelSelection } : {}),
      ...(Object.keys(appAtomRegistry.get(modelOptionMemoryAtom)).length > 0
        ? { modelOptionMemory: appAtomRegistry.get(modelOptionMemoryAtom) }
        : {}),
      ...(cloudDrafts.accountId ? { cloudAccountId: cloudDrafts.accountId } : {}),
      ...(Object.keys(cloudDrafts.signedOut).length > 0
        ? {
            signedOutDrafts: Object.fromEntries(
              Object.entries(cloudDrafts.signedOut).map(([id, saved]) => [
                id,
                {
                  drafts: saved.drafts,
                  queuedMessages: saved.queuedMessages.map(encodeQueuedThreadMessage),
                },
              ]),
            ),
          }
        : {}),
    } as const;
    const encoded = JSON.stringify(document);
    operation = "write";
    return await stageGeneration(
      file,
      generation,
      encoded,
      committedRevision?.pending ?? null,
      describePersistedComposerDrafts,
    );
  } catch (cause) {
    throw persistenceError(operation, cause);
  }
}

/** Propagates write failures so callers can decide whether to restart. */
export async function flushComposerDrafts(): Promise<void> {
  // Hydrate before writing or partial atom state would clobber persisted drafts.
  ensureComposerDraftsLoaded();
  if (loadPromise !== null) {
    await loadPromise;
  }
  // Edits during writes schedule more debounces; drain until none remain.
  do {
    while (persistTimer !== null || persistRetryNeeded) {
      if (persistTimer !== null) clearTimeout(persistTimer);
      persistTimer = null;
      persistRetryNeeded = false;
      try {
        await persistenceQueue.run(writeLatestComposerState);
      } catch (error) {
        persistRetryNeeded = true;
        throw error;
      }
    }
    // Draining includes fired debounce writes still awaiting hydration inside the queue.
    await persistenceQueue.run(() => Promise.resolve());
  } while (persistTimer !== null || persistRetryNeeded);
}

function signedOutAttachmentOwners() {
  return Object.values(appAtomRegistry.get(composerCloudDraftsAtom).signedOut).flatMap((saved) => [
    ...Object.values(saved.drafts),
    ...saved.queuedMessages,
  ]);
}

export function findLocalComposerClipboardAttachment(
  knownEnvironmentIds: Iterable<EnvironmentId>,
  environmentId: EnvironmentId,
  id: string,
): DraftComposerAttachment | undefined {
  const queuedMessages = Object.values(
    appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
  ).flat();
  for (const [key, draft] of Object.entries(appAtomRegistry.get(composerDraftsAtom))) {
    if (
      composerDraftEnvironmentId(key, knownEnvironmentIds, queuedMessages, draft) !== environmentId
    )
      continue;
    const attachment = draft.attachments.find((entry) => entry.id === id);
    if (attachment) return attachment;
  }
  const queued = queuedMessages
    .filter((message) => message.environmentId === environmentId)
    .flatMap((message) => message.attachments)
    .find((attachment) => attachment.id === id);
  if (queued) return queued;
  const uploadKey = composerAttachmentUploadKey(environmentId, id);
  for (const files of contextHistoryFiles) {
    for (const { attachment, uploads } of files.values()) {
      if (attachment.id === id || uploads.has(uploadKey)) return attachment;
    }
  }
  return undefined;
}

function isComposerAttachmentFileReferenced(fileUri: string): boolean {
  if (isComposerAttachmentFileRetained(fileUri)) {
    return true;
  }
  const referenceKey = composerAttachmentFileReferenceKey(fileUri);
  if (
    conflictAttachments === null ||
    conflictAttachments.some(
      (attachment) =>
        attachment.fileUri !== undefined &&
        composerAttachmentFileReferenceKey(attachment.fileUri) === referenceKey,
    )
  ) {
    return true;
  }
  const drafts = Object.values(appAtomRegistry.get(composerDraftsAtom));
  const queuedMessages = Object.values(
    appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
  ).flat();
  return [...drafts, ...queuedMessages, ...signedOutAttachmentOwners()].some((owner) =>
    owner.attachments.some(
      (attachment) =>
        attachment.fileUri !== undefined &&
        composerAttachmentFileReferenceKey(attachment.fileUri) === referenceKey,
    ),
  );
}

function isComposerAttachmentUploadReferenced(
  environmentId: EnvironmentId,
  attachmentId: string,
): boolean {
  if (
    conflictAttachments === null ||
    conflictAttachments.some(
      (attachment) =>
        attachment.uploadEnvironmentId === environmentId &&
        attachment.uploadedAttachmentId === attachmentId,
    )
  ) {
    return true;
  }
  const drafts = Object.values(appAtomRegistry.get(composerDraftsAtom));
  const queuedMessages = Object.values(
    appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
  ).flat();
  return [...drafts, ...queuedMessages, ...signedOutAttachmentOwners()].some((owner) =>
    owner.attachments.some(
      (attachment) =>
        attachment.uploadEnvironmentId === environmentId &&
        attachment.uploadedAttachmentId === attachmentId,
    ),
  );
}

export async function releaseUnusedComposerAttachmentFiles(
  attachments: ReadonlyArray<DraftComposerAttachment>,
): Promise<void> {
  const candidates = new Set(
    attachments.flatMap((attachment) =>
      attachment.fileUri !== undefined ? [attachment.fileUri] : [],
    ),
  );
  const uploadCandidates = new Map<EnvironmentId, Set<string>>();
  for (const attachment of attachments) {
    if (
      attachment.uploadEnvironmentId === undefined ||
      attachment.uploadedAttachmentId === undefined
    ) {
      continue;
    }
    const ids = uploadCandidates.get(attachment.uploadEnvironmentId) ?? new Set<string>();
    ids.add(attachment.uploadedAttachmentId);
    uploadCandidates.set(attachment.uploadEnvironmentId, ids);
  }
  if (candidates.size === 0 && uploadCandidates.size === 0) {
    return;
  }

  // Hydrate before scanning references; cold-start atoms would otherwise mark owned files unused.
  await waitForComposerDraftsLoaded();
  await flushComposerDrafts();
  if (!(await threadOutboxManager.load())) {
    // Unreadable outbox stores may still own files; do not treat them as empty.
    return;
  }
  await flushThreadOutbox();

  const allFilesReferenced = [...candidates].every(isComposerAttachmentFileReferenced);
  const allUploadsReferenced = [...uploadCandidates].every(([environmentId, attachmentIds]) =>
    [...attachmentIds].every((attachmentId) =>
      isComposerAttachmentUploadReferenced(environmentId, attachmentId),
    ),
  );
  if (allFilesReferenced && allUploadsReferenced) {
    return;
  }

  let incomingShareFileUris: ReadonlySet<string>;
  try {
    const { loadIncomingShareDrafts } = await import("../features/sharing/incoming-share-storage");
    const incomingShares = await loadIncomingShareDrafts({ strict: true });
    incomingShareFileUris = new Set(
      incomingShares.flatMap((share) =>
        share.attachments.flatMap((attachment) =>
          attachment.fileUri !== undefined
            ? [composerAttachmentFileReferenceKey(attachment.fileUri)]
            : [],
        ),
      ),
    );
  } catch (error) {
    console.warn("[composer-attachments] could not verify incoming share ownership", error);
    return;
  }

  const { removePersistedComposerAttachmentFile } = await import("../lib/composerImages");
  for (const fileUri of candidates) {
    // Re-check immediately before deletion; restores or edits can acquire ownership after scanning.
    if (
      isComposerAttachmentFileReferenced(fileUri) ||
      incomingShareFileUris.has(composerAttachmentFileReferenceKey(fileUri))
    ) {
      continue;
    }
    await removePersistedComposerAttachmentFile(fileUri);
  }

  if (uploadCandidates.size > 0) {
    const { releasePendingAttachmentUploads } = await import("../lib/attachmentUpload");
    for (const [environmentId, attachmentIds] of uploadCandidates) {
      for (const attachmentId of attachmentIds) {
        if (isComposerAttachmentUploadReferenced(environmentId, attachmentId)) {
          continue;
        }
        try {
          await releasePendingAttachmentUploads(environmentId, [attachmentId]);
        } catch (error) {
          // The server expires pending uploads; local discard must survive disconnection or deletion failure.
          console.warn("[composer-attachments] could not remove pending upload", {
            environmentId,
            attachmentId,
            error,
          });
        }
      }
    }
  }
}

export function scheduleUnusedComposerAttachmentCleanup(
  attachments: ReadonlyArray<DraftComposerAttachment>,
): void {
  if (
    !attachments.some(
      (attachment) =>
        attachment.fileUri !== undefined || attachment.uploadedAttachmentId !== undefined,
    )
  ) {
    return;
  }
  void releaseUnusedComposerAttachmentFiles(attachments).catch((error) => {
    console.warn("[composer-attachments] could not remove unused files", error);
  });
}

registerComposerAttachmentUnusedHandler((attachment) => {
  scheduleUnusedComposerAttachmentCleanup([attachment]);
});

export function schedulePersistComposerState(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
  }
  persistTimer = setTimeout(() => {
    persistTimer = null;
    // Enqueue before awaiting hydration so flushComposerDrafts cannot drain ahead of this write.
    void persistenceQueue.run(async () => {
      try {
        await waitForComposerDraftsLoaded();
        await writeLatestComposerState();
        persistRetryNeeded = false;
      } catch (error) {
        // Failed debounces leave no timer; final flush must retry after reading persisted ownership.
        persistRetryNeeded = true;
        console.warn("[composer-drafts] failed to persist drafts", error);
      }
    });
  }, PERSIST_DEBOUNCE_MS);
}

export function ensureComposerDraftsLoaded(): void {
  if (loadPromise !== null) {
    return;
  }
  const loading = loadPersistedComposerState().then(async (persisted) => {
    const handoffs = { ...persisted.handoffs };
    for (const [targetKey, draft] of Object.entries(persisted.drafts)) {
      const sourceKey = draft.recoverySourceKey;
      if (
        sourceKey &&
        handoffs[sourceKey] === undefined &&
        hasTransferableContent(persisted.drafts[sourceKey])
      ) {
        handoffs[sourceKey] = targetKey;
      }
    }
    const recoveredKeys = new Set(Object.values(handoffs));
    const recoveredSends =
      recoveredKeys.size === 0
        ? []
        : (await expoThreadOutboxStorage.load()).messages.filter(
            (message) => message.recoveredDraft && recoveredKeys.has(message.recoveredDraft.key),
          );
    appAtomRegistry.set(composerCloudDraftsAtom, persisted.cloudDrafts);
    appAtomRegistry.set(composerDraftHandoffsAtom, {
      // A target that is gone was sent or discarded; its handoff has nothing left to receive.
      ...Object.fromEntries(
        Object.entries(handoffs).filter(
          ([, targetKey]) => persisted.drafts[targetKey] !== undefined,
        ),
      ),
      ...appAtomRegistry.get(composerDraftHandoffsAtom),
    });
    if (Object.keys(persisted.drafts).length > 0) {
      const current = appAtomRegistry.get(composerDraftsAtom);
      appAtomRegistry.set(composerDraftsAtom, {
        ...persisted.drafts,
        ...current,
      });
    }
    if (
      persisted.stickyModelSelection !== null &&
      appAtomRegistry.get(stickyComposerModelSelectionAtom) === null
    ) {
      appAtomRegistry.set(stickyComposerModelSelectionAtom, persisted.stickyModelSelection);
    }
    if (Object.keys(persisted.modelOptionMemory).length > 0) {
      const current = appAtomRegistry.get(modelOptionMemoryAtom);
      appAtomRegistry.set(modelOptionMemoryAtom, {
        ...persisted.modelOptionMemory,
        ...Object.fromEntries(
          Object.entries(current).map(([instanceId, models]) => [
            instanceId,
            { ...persisted.modelOptionMemory[instanceId], ...models },
          ]),
        ),
      });
    }
    for (const message of recoveredSends) consumeRecoveredDraftSend(message);
    appAtomRegistry.set(composerDraftsLoadedAtom, true);
    startHandoffForwarding();
    if (persisted.conflicts.length > 0) {
      const Dialog = await import("../components/ui/Dialog");
      Dialog.alert(
        m(msg("Other draft versions saved")),
        m(
          msg`Other versions of your saved drafts are still in ${{ directory: COMPOSER_DRAFTS_DIRECTORY }}.\n\n${{ files: persisted.conflicts.map(({ name }) => name).join("\n") }}`,
        ),
      );
    }
  });
  loadPromise = loading;
  void loading.catch((cause) => {
    if (loadPromise === loading) loadPromise = null;
    console.warn(
      "[composer-drafts] failed to hydrate drafts",
      isComposerDraftPersistenceError(cause)
        ? cause
        : new ComposerDraftPersistenceError({
            operation: "hydrate",
            directory: COMPOSER_DRAFTS_DIRECTORY,
            fileName: COMPOSER_DRAFTS_FILE,
            cause,
          }),
    );
  });
}

export async function waitForComposerDraftsLoaded(): Promise<void> {
  ensureComposerDraftsLoaded();
  if (loadPromise !== null) {
    await loadPromise;
  }
}

export async function getComposerCloudAccountId(): Promise<string | null> {
  await waitForComposerDraftsLoaded();
  return appAtomRegistry.get(composerCloudDraftsAtom).accountId;
}

export async function archiveCloudComposerDrafts(
  accountId: string | null,
  environmentIds: ReadonlySet<EnvironmentId>,
  knownEnvironmentIds: Iterable<EnvironmentId>,
): Promise<void> {
  await waitForComposerDraftsLoaded();
  if (!(await threadOutboxManager.load()))
    throw new Error(m(msg("Could not preserve queued messages.")));
  await flushThreadOutbox();
  const cloud = appAtomRegistry.get(composerCloudDraftsAtom);
  const owner = accountId ?? cloud.accountId;
  if (owner === null) return;
  const queued = Object.values(
    appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
  ).flat();
  const current = appAtomRegistry.get(composerDraftsAtom);
  const remaining = { ...current };
  const savedDrafts = { ...cloud.signedOut[owner]?.drafts };
  for (const [key, draft] of Object.entries(current)) {
    const environmentId = composerDraftEnvironmentId(key, knownEnvironmentIds, queued, draft);
    if (environmentId !== null && environmentIds.has(environmentId)) {
      savedDrafts[key] = draft;
      delete remaining[key];
    }
  }
  const savedMessages = new Map(
    (cloud.signedOut[owner]?.queuedMessages ?? []).map((message) => [message.messageId, message]),
  );
  for (const message of queued) {
    if (environmentIds.has(message.environmentId)) savedMessages.set(message.messageId, message);
  }
  appAtomRegistry.set(composerDraftsAtom, remaining);
  appAtomRegistry.set(composerCloudDraftsAtom, {
    // Retain the owner through removal so cold-start cleanup can retry before another account activates.
    accountId: owner,
    signedOut: {
      ...cloud.signedOut,
      [owner]: { drafts: savedDrafts, queuedMessages: [...savedMessages.values()] },
    },
  });
  schedulePersistComposerState();
  await flushComposerDrafts();
}

function sameDraftAttachmentIds(
  left: ReadonlyArray<DraftComposerAttachment>,
  right: ReadonlyArray<DraftComposerAttachment>,
): boolean {
  return (
    left.length === right.length &&
    left.every((attachment, index) => attachment.id === right[index]?.id)
  );
}

/** An in-flight delivery can finish after sign-out took its snapshot. */
export async function removeDeliveredCloudQueuedMessage(
  message: QueuedThreadMessage,
): Promise<void> {
  await waitForComposerDraftsLoaded();
  const cloud = appAtomRegistry.get(composerCloudDraftsAtom);
  const signedOut = { ...cloud.signedOut };
  let changed = false;
  for (const [accountId, saved] of Object.entries(signedOut)) {
    const archived = saved.queuedMessages.find(
      (candidate) =>
        candidate.environmentId === message.environmentId &&
        candidate.messageId === message.messageId,
    );
    if (
      !archived ||
      archived.commandId !== message.commandId ||
      archived.threadId !== message.threadId ||
      archived.text !== message.text ||
      !sameDraftAttachmentIds(archived.attachments, message.attachments)
    )
      continue;
    if (
      JSON.stringify([
        archived.modelSelection,
        archived.runtimeMode,
        archived.interactionMode,
        archived.creation,
      ]) !==
      JSON.stringify([
        message.modelSelection,
        message.runtimeMode,
        message.interactionMode,
        message.creation,
      ])
    )
      continue;
    const editorKey = `pending-task:${message.messageId}`;
    const editor = saved.drafts[editorKey];
    if (
      editor &&
      (editor.text !== message.text ||
        !sameDraftAttachmentIds(editor.attachments, message.attachments) ||
        (editor.modelSelection !== undefined &&
          JSON.stringify(editor.modelSelection) !== JSON.stringify(message.modelSelection)) ||
        (editor.runtimeMode !== undefined && editor.runtimeMode !== message.runtimeMode) ||
        (editor.interactionMode !== undefined &&
          editor.interactionMode !== message.interactionMode) ||
        (editor.workspaceSelection !== undefined &&
          (editor.workspaceSelection.mode !== message.creation?.workspaceMode ||
            editor.workspaceSelection.branch !== message.creation?.branch ||
            editor.workspaceSelection.worktreePath !== message.creation?.worktreePath ||
            editor.workspaceSelection.pullRequestReference !==
              message.creation?.pullRequestReference ||
            (editor.workspaceSelection.startFromOrigin ?? false) !==
              (message.creation?.startFromOrigin ?? false) ||
            JSON.stringify(editor.workspaceSelection.repositories) !==
              JSON.stringify(message.creation?.repositories))))
    )
      continue;
    const drafts = { ...saved.drafts };
    delete drafts[editorKey];
    signedOut[accountId] = {
      drafts,
      queuedMessages: saved.queuedMessages.filter((candidate) => candidate !== archived),
    };
    changed = true;
  }
  if (!changed) return;
  appAtomRegistry.set(composerCloudDraftsAtom, { ...cloud, signedOut });
  schedulePersistComposerState();
  try {
    await flushComposerDrafts();
  } catch (error) {
    // Keep archive updates pending after failure; live outbox removal can still require a later successful flush.
    schedulePersistComposerState();
    throw error;
  }
}

export async function restoreCloudComposerDrafts(accountId: string): Promise<void> {
  await waitForComposerDraftsLoaded();
  const cloud = appAtomRegistry.get(composerCloudDraftsAtom);
  const saved = cloud.signedOut[accountId];
  if (saved) {
    if (!(await threadOutboxManager.load()))
      throw new Error(m(msg("Could not restore queued messages.")));
    for (const message of saved.queuedMessages) {
      const alreadyQueued = Object.values(
        appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
      )
        .flat()
        .some((current) => current.messageId === message.messageId);
      if (!alreadyQueued) await threadOutboxManager.enqueue(message);
    }
    updateComposerDrafts((current) => {
      const restored = { ...current };
      for (const [key, draft] of Object.entries(saved.drafts)) {
        const existing = current[key];
        const attachmentIds = new Set(existing?.attachments.map((attachment) => attachment.id));
        restored[key] = existing
          ? {
              ...draft,
              ...existing,
              text: mergeComposerDraftText(existing.text, draft.text),
              context: mergeReferencedComposerContext(
                mergeComposerDraftText(existing.text, draft.text),
                draft.context,
                existing.context,
              ),
              // A concurrent import must not lose files, even above the send limit.
              attachments: [
                ...existing.attachments,
                ...draft.attachments.filter((attachment) => !attachmentIds.has(attachment.id)),
              ],
              importedShareIds: [
                ...new Set([
                  ...(existing.importedShareIds ?? []),
                  ...(draft.importedShareIds ?? []),
                ]),
              ],
            }
          : draft;
      }
      return restored;
    });
  }
  const signedOut = { ...cloud.signedOut };
  delete signedOut[accountId];
  appAtomRegistry.set(composerCloudDraftsAtom, { accountId, signedOut });
  schedulePersistComposerState();
  await flushComposerDrafts();
}

function updateComposerDrafts(
  update: (current: Record<string, ComposerDraft>) => Record<string, ComposerDraft>,
): void {
  const current = appAtomRegistry.get(composerDraftsAtom);
  const next = update(current);
  if (next === current) {
    return;
  }
  appAtomRegistry.set(composerDraftsAtom, next);
  schedulePersistComposerState();
}

export async function moveThreadComposerDraft(from: string, to: string): Promise<void> {
  await waitForComposerDraftsLoaded();
  updateComposerDrafts((current) => {
    const source = current[from];
    const destination = normalizeDraft(current[to]);
    if (
      source === undefined ||
      destination.text ||
      destination.attachments.length > 0 ||
      destination.context !== undefined
    )
      return current;
    const { text, attachments, context, importedShareIds, ...sourceSettings } = source;
    if (!text && attachments.length === 0 && context === undefined) return current;
    const withSourceCleared = withComposerDraft(current, from, {
      ...sourceSettings,
      text: "",
      attachments: [],
    });
    return withComposerDraft(withSourceCleared, to, {
      ...destination,
      text,
      attachments,
      ...(context === undefined ? {} : { context }),
      ...(importedShareIds === undefined ? {} : { importedShareIds }),
    });
  });
}

export function setStickyComposerModelSelection(modelSelection: ModelSelection): void {
  appAtomRegistry.set(stickyComposerModelSelectionAtom, modelSelection);
  schedulePersistComposerState();
}

export function setComposerDraftText(draftKey: string, value: string): void {
  const session = appAtomRegistry.get(composerDraftEditorSessionsAtom)[draftKey];
  const targetKey =
    session === undefined
      ? null
      : liveHandoffTarget(
          appAtomRegistry.get(composerDraftsAtom),
          appAtomRegistry.get(composerDraftHandoffsAtom),
          draftKey,
        );
  if (session !== undefined && targetKey !== null) {
    applyHandedOffEditorValue(draftKey, targetKey, session, value);
    return;
  }
  if (session !== undefined) endComposerDraftEditorSession(draftKey);
  let removed: ReadonlyArray<DraftComposerAttachment> = [];
  updateComposerDrafts((current) => {
    const existing = normalizeDraft(current[draftKey]);
    const context = referencedComposerContext(value, existing.context);
    const draft = withReferencedContextFiles(existing, value, context);
    removed = existing.attachments.filter((attachment) => !draft.attachments.includes(attachment));
    return withComposerDraft(current, draftKey, draft);
  });
  scheduleUnusedComposerAttachmentCleanup(removed);
}

export function insertComposerDraftText(
  draftKey: string,
  value: string,
  target: ComposerDraftInsertion,
): void {
  const draft = getComposerDraftSnapshot(draftKey);
  const { start, end } = contextInsertionRange(draftKey, draft, target);
  const text = draft.text.slice(0, start) + value + draft.text.slice(end);
  const caret = caretAfterInsertion(draftKey, draft.text, { start, end }, value.length);
  setComposerDraftText(draftKey, text);
  rememberComposerDraftSelection(draftKey, text, caret);
}

export function appendComposerDraftText(draftKey: string, value: string): void {
  updateComposerDrafts((current) => {
    const existing = normalizeDraft(current[draftKey]);
    return {
      ...current,
      [draftKey]: {
        ...existing,
        text: `${existing.text}${value}`,
      },
    };
  });
}

// Pasted images all share one name, so an image's bytes decide whether it is a repeat.
function isSameAttachment(a: DraftComposerAttachment, b: DraftComposerAttachment): boolean {
  if (a.mimeType !== b.mimeType || a.sizeBytes !== b.sizeBytes || a.name !== b.name) return false;
  if (a.type !== "image" || b.type !== "image") return true;
  if (a.contentDigest !== undefined && b.contentDigest !== undefined) {
    return a.contentDigest === b.contentDigest;
  }
  return a.dataUrl === b.dataUrl && a.fileUri === b.fileUri;
}

/**
 * Restore puts back attachments after failed sends, so it skips the duplicate check and the caps.
 * Returns how many attachments the caps rejected.
 */
export function appendComposerDraftAttachments(
  draftKey: string,
  incoming: ReadonlyArray<DraftComposerAttachment>,
  options?: {
    readonly restore?: boolean;
    readonly appendReference?: boolean;
    readonly skipImageReferencesWithoutText?: boolean;
    readonly insertion?: ComposerDraftInsertion;
    readonly maxAttachments?: number;
    /** Leaves the draft unchanged unless every attachment is accepted. */
    readonly allOrNothing?: boolean;
  },
): number {
  if (incoming.length === 0) {
    return 0;
  }
  let rejected: ReadonlyArray<DraftComposerAttachment> = [];
  let removed: ReadonlyArray<DraftComposerAttachment> = [];
  let duplicates: ReadonlyArray<DraftComposerAttachment> = [];
  updateComposerDrafts((current) => {
    const existing = normalizeDraft(current[draftKey]);
    const skipImageReferences =
      options?.skipImageReferencesWithoutText === true &&
      replaceComposerContextReferences(existing.text, () => "").trim().length === 0;
    const needsReference = (attachment: DraftComposerAttachment) =>
      options?.appendReference === true &&
      !(skipImageReferences && isImageDraftAttachment(attachment));
    const plan = (retained: ComposerDraft, allowReferences: boolean) => {
      const seen = [...retained.attachments];
      const unique = options?.restore
        ? incoming
        : incoming.filter((attachment) => {
            if (seen.some((other) => isSameAttachment(other, attachment))) return false;
            seen.push(attachment);
            return true;
          });
      if (options?.restore) {
        return { unique, accepted: unique };
      }
      let slots = Math.max(
        0,
        Math.min(
          PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
          options?.maxAttachments ?? PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
        ) - retained.attachments.length,
      );
      let contextSlots = allowReferences
        ? Math.max(0, COMPOSER_CONTEXT_MAX_RECORDS - (retained.context?.records.length ?? 0))
        : 0;
      const accepted: DraftComposerAttachment[] = [];
      for (const attachment of unique) {
        if (slots === 0) break;
        if (needsReference(attachment)) {
          if (contextSlots === 0) continue;
          contextSlots -= 1;
        }
        slots -= 1;
        accepted.push(attachment);
      }
      return { unique, accepted };
    };
    let planned = incoming.some(needsReference)
      ? plan(draftWithoutInsertionSelection(draftKey, existing, options?.insertion), true)
      : undefined;
    if (!planned?.accepted.some(needsReference)) {
      planned = plan(existing, false);
    }
    const { unique: attachments, accepted } = planned;
    duplicates = incoming.filter((attachment) => !attachments.includes(attachment));
    rejected = attachments.filter((attachment) => !accepted.includes(attachment));
    if (accepted.length === 0 || (options?.allOrNothing && rejected.length > 0)) {
      return current;
    }
    let draft = { ...existing, attachments: [...existing.attachments, ...accepted] };
    const referenced = accepted.filter(needsReference);
    if (referenced.length > 0) {
      const records = referenced.map((attachment) => attachmentContextRecord(attachment));
      const inserted = draftWithInsertedContext(
        draftKey,
        draft,
        {
          text: records.map(formatComposerContextReference).join(" "),
          context: { version: 1, records },
        },
        options?.insertion,
        options?.restore ? Infinity : COMPOSER_CONTEXT_MAX_RECORDS,
      );
      if (!inserted) {
        rejected = attachments;
        return current;
      }
      draft = { ...inserted, attachments: [...inserted.attachments] };
      removed = existing.attachments.filter(
        (attachment) => !draft.attachments.includes(attachment),
      );
    }
    return {
      ...current,
      [draftKey]: draft,
    };
  });
  scheduleUnusedComposerAttachmentCleanup([...rejected, ...removed, ...duplicates]);
  return rejected.length;
}

export function replaceComposerDraftAttachments(
  draftKey: string,
  attachments: ReadonlyArray<DraftComposerAttachment>,
): void {
  const previousAttachments = getComposerDraftSnapshot(draftKey).attachments;
  const retainedIds = new Set(attachments.map((attachment) => attachment.id));
  updateComposerDrafts((current) => {
    const existing = normalizeDraft(current[draftKey]);
    const droppedContextIds = new Set(
      existing.context?.records
        .filter((record) => "attachmentId" in record && !retainedIds.has(record.attachmentId))
        .map((record) => record.contextId),
    );
    const text = replaceComposerContextReferences(existing.text, (ref) =>
      droppedContextIds.has(ref.contextId) ? "" : ref.source,
    );
    const draft = {
      ...existing,
      text,
      context: referencedComposerContext(text, existing.context),
      attachments,
    };
    return withComposerDraft(current, draftKey, draft);
  });
  scheduleUnusedComposerAttachmentCleanup(
    previousAttachments.filter((attachment) => !retainedIds.has(attachment.id)),
  );
}

export function removeComposerDraftAttachment(draftKey: string, imageId: string): void {
  const previousAttachments = getComposerDraftSnapshot(draftKey).attachments;
  updateComposerDrafts((current) => {
    const existing = normalizeDraft(current[draftKey]);
    const removedIds = new Set(
      existing.context?.records
        .filter((record) => "attachmentId" in record && record.attachmentId === imageId)
        .map((record) => record.contextId),
    );
    const text = replaceComposerContextReferences(existing.text, (ref) =>
      removedIds.has(ref.contextId) ? "" : ref.source,
    );
    const draft = {
      ...existing,
      text,
      context: referencedComposerContext(text, existing.context),
      attachments: existing.attachments.filter((image) => image.id !== imageId),
    };
    return withComposerDraft(current, draftKey, draft);
  });
  scheduleUnusedComposerAttachmentCleanup(
    previousAttachments.filter((attachment) => attachment.id === imageId),
  );
}

export function setComposerDraftAttachmentUpload(
  draftKey: string,
  attachment: DraftComposerAttachment,
): boolean {
  let previous: DraftComposerAttachment | undefined;
  updateComposerDrafts((current) => {
    const draft = current[draftKey];
    previous = draft?.attachments.find((candidate) => candidate.id === attachment.id);
    if (!draft || !previous) return current;
    if (
      previous.uploadedAttachmentId === attachment.uploadedAttachmentId &&
      previous.uploadEnvironmentId === attachment.uploadEnvironmentId
    )
      return current;
    return {
      ...current,
      [draftKey]: {
        ...draft,
        attachments: draft.attachments.map((candidate) =>
          candidate.id === attachment.id
            ? {
                ...candidate,
                uploadedAttachmentId: attachment.uploadedAttachmentId,
                uploadEnvironmentId: attachment.uploadEnvironmentId,
              }
            : candidate,
        ),
      },
    };
  });
  if (previous) scheduleUnusedComposerAttachmentCleanup([previous]);
  return previous !== undefined;
}

export function updateComposerDraftSettings(
  draftKey: string,
  settings: Partial<ComposerDraftSettingsUpdate>,
): void {
  updateComposerDrafts((current) => {
    const draft = {
      ...normalizeDraft(current[draftKey]),
      ...settings,
    };
    return withComposerDraft(current, draftKey, draft);
  });
}

/** Lets the thread's model show again once the server accepted this exact pick. */
export function releaseComposerDraftModelSelection(
  draftKey: string,
  modelSelection: ModelSelection,
): void {
  updateComposerDrafts((current) => {
    const existing = current[draftKey];
    // A newer pick, even of the same model, is still waiting for its own reply.
    if (existing?.modelSelection !== modelSelection) return current;
    const { modelSelection: _modelSelection, ...draft } = existing;
    return withComposerDraft(current, draftKey, draft);
  });
}

export function setFreshSessionPending(draftKey: string, pending: boolean): void {
  if ((getComposerDraftSnapshot(draftKey).freshContext === true) === pending) return;
  updateComposerDraftSettings(draftKey, { freshContext: pending ? true : undefined });
}

export function isFreshSessionPending(draftKey: string): boolean {
  return getComposerDraftSnapshot(draftKey).freshContext === true;
}

export function subscribeComposerDraftModelReconciliation(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly threadRefsAtom: Atom.Atom<ReadonlyArray<ScopedThreadRef>>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly shellStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentShellState, unknown>>;
  readonly pendingThreadIdsAtom: (environmentId: EnvironmentId) => Atom.Atom<ReadonlySet<ThreadId>>;
}): () => void {
  const draftsAtom = Atom.make(appAtomRegistry.get(composerDraftsAtom));
  const unsubscribeDrafts = appAtomRegistry.subscribe(composerDraftsAtom, (drafts) =>
    input.registry.set(draftsAtom, drafts),
  );
  const threadKeysAtom = Atom.map(
    input.threadRefsAtom,
    (refs) => new Set(refs.map(scopedThreadKey)),
  );
  const matchesAtom = Atom.make((get) => {
    const threadKeys = get(threadKeysAtom);
    const matches: Array<readonly [string, ComposerDraft]> = [];
    for (const [key, draft] of Object.entries(get(draftsAtom))) {
      if (!draft.modelSelection || isNewTaskDraftKey(key) || isQueuedEditDraftKey(key)) continue;
      const ref = parseScopedThreadKey(key);
      if (!ref || !threadKeys.has(key)) continue;
      const thread = get(input.threadShellAtom(ref));
      if (!thread || !draftModelPickMatchesThread(draft.modelSelection, thread.modelSelection))
        continue;
      // The pick can match an old model while an earlier pick in flight still replaces it.
      if (get(input.pendingThreadIdsAtom(ref.environmentId)).has(ref.threadId)) continue;
      // Status and selection must come from the same emission; derived atoms can update apart.
      const shell = AsyncResult.getOrElse(get(input.shellStateAtom(ref.environmentId)), () => null);
      if (shell?.status !== "live") continue;
      const authoritativeThread = Option.getOrNull(shell.snapshot)?.threads.find(
        (candidate) => candidate.id === ref.threadId,
      );
      if (
        authoritativeThread &&
        draftModelPickMatchesThread(draft.modelSelection, authoritativeThread.modelSelection)
      ) {
        matches.push([key, draft]);
      }
    }
    return matches;
  });
  const unsubscribeMatches = input.registry.subscribe(
    matchesAtom,
    (matches) => {
      if (matches.length === 0) return;
      updateComposerDrafts((current) => {
        let next = current;
        for (const [key, matchedDraft] of matches) {
          if (next[key] !== matchedDraft) continue;
          const { modelSelection: _modelSelection, ...draft } = matchedDraft;
          next = withComposerDraft(next, key, draft);
        }
        return next;
      });
    },
    { immediate: true },
  );
  return () => {
    unsubscribeMatches();
    unsubscribeDrafts();
  };
}

export function clearComposerDraftContentState(
  current: Record<string, ComposerDraft>,
  draftKey: string,
  options?: {
    readonly clearModelSelection?: boolean;
    readonly clearWorkspaceSelection?: boolean;
  },
): Record<string, ComposerDraft> {
  const existing = current[draftKey];
  if (!existing) {
    return current;
  }
  const {
    importedShareIds: _importedShareIds,
    context: _context,
    modelSelection,
    workspaceSelection,
    project: _project,
    recoverySourceKey: _recoverySourceKey,
    ...retained
  } = existing;
  const draft = {
    ...retained,
    ...(options?.clearModelSelection || modelSelection === undefined ? {} : { modelSelection }),
    ...(options?.clearWorkspaceSelection || workspaceSelection === undefined
      ? {}
      : { workspaceSelection }),
    text: "",
    attachments: [],
  };
  if (isEmptyDraft(draft)) {
    const next = { ...current };
    delete next[draftKey];
    return next;
  }
  return {
    ...current,
    [draftKey]: draft,
  };
}

export function restoreComposerDraftSnapshotState(
  current: Record<string, ComposerDraft>,
  draftKey: string,
  snapshot: ComposerDraft,
): Record<string, ComposerDraft> {
  const next = { ...current };
  if (isEmptyDraft(snapshot)) {
    delete next[draftKey];
  } else {
    next[draftKey] = snapshot;
  }
  return next;
}

function stripAttachmentUploadReference(
  attachment: DraftComposerAttachment,
): DraftComposerAttachment {
  const { uploadedAttachmentId: _id, uploadEnvironmentId: _environmentId, ...rest } = attachment;
  return rest;
}

function mergeComposerDraftText(existing: string, incoming: string): string {
  if (incoming.length === 0) {
    return existing;
  }
  if (existing.length === 0) {
    return incoming;
  }
  if (existing === incoming || existing.endsWith(`\n\n${incoming}`)) {
    return existing;
  }
  return `${existing}\n\n${incoming}`;
}

function mergeReferencedComposerContext(
  text: string,
  first?: OrchestrationMessageContext,
  second?: OrchestrationMessageContext,
) {
  const records = new Map((first?.records ?? []).map((record) => [record.contextId, record]));
  for (const record of second?.records ?? []) records.set(record.contextId, record);
  if (records.size === 0) return undefined;
  return referencedComposerContext(text, { version: 1, records: [...records.values()] });
}

export function mergeComposerDraftContentState(
  current: Record<string, ComposerDraft>,
  draftKey: string,
  content: ComposerDraftContent,
): Record<string, ComposerDraft> {
  const existing = normalizeDraft(current[draftKey]);
  if (content.sourceShareId && existing.importedShareIds?.includes(content.sourceShareId)) {
    return current;
  }
  const attachmentIds = new Set(existing.attachments.map((attachment) => attachment.id));
  const incomingAttachments = content.attachments.filter((attachment) => {
    if (attachmentIds.has(attachment.id)) {
      return false;
    }
    attachmentIds.add(attachment.id);
    return true;
  });
  const attachments = [...existing.attachments, ...incomingAttachments].slice(
    0,
    PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  );
  const text = mergeComposerDraftText(existing.text, content.text);
  const context = mergeReferencedComposerContext(text, existing.context, content.context);
  const importedShareIds = content.sourceShareId
    ? [...(existing.importedShareIds ?? []), content.sourceShareId]
    : existing.importedShareIds;
  if (
    text === existing.text &&
    attachments.length === existing.attachments.length &&
    content.context === undefined &&
    importedShareIds === existing.importedShareIds
  ) {
    return current;
  }
  return {
    ...current,
    // The composer shows non-image files only as inline chips, so a shared file
    // merged without one would be attached but invisible until sent. Other
    // merges carry their own text, and appending chips to it would defeat
    // mergeComposerDraftText's duplicate check on a retried merge.
    [draftKey]: restoreMissingComposerFileReferences(
      {
        ...existing,
        text,
        attachments,
        context,
        ...(importedShareIds ? { importedShareIds } : {}),
      },
      content.sourceShareId ? attachments.slice(existing.attachments.length) : [],
    ),
  };
}

/** Persists before the share inbox item can be acknowledged. */
export async function mergeComposerDraftContent(
  draftKey: string,
  content: ComposerDraftContent,
): Promise<{ readonly skippedAttachmentCount: number }> {
  ensureComposerDraftsLoaded();
  if (loadPromise !== null) {
    await loadPromise;
  }
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const current = appAtomRegistry.get(composerDraftsAtom);
  const next = mergeComposerDraftContentState(current, draftKey, content);
  const currentAttachmentIds = new Set(
    normalizeDraft(current[draftKey]).attachments.map((attachment) => attachment.id),
  );
  const nextAttachmentIds = new Set(
    normalizeDraft(next[draftKey]).attachments.map((attachment) => attachment.id),
  );
  const skippedAttachmentCount = content.attachments.filter(
    (attachment) =>
      !currentAttachmentIds.has(attachment.id) && !nextAttachmentIds.has(attachment.id),
  ).length;
  // Publish content and receipt before awaiting disk; concurrent typing then preserves the receipt in later serialized writes.
  if (next !== current) {
    appAtomRegistry.set(composerDraftsAtom, next);
  }
  await persistenceQueue.run(writeLatestComposerState);
  return { skippedAttachmentCount };
}

function transferComposerDraftContentState(
  current: Record<string, ComposerDraft>,
  sourceKey: string,
  targetKey: string,
): Record<string, ComposerDraft> {
  const source = normalizeDraft(current[sourceKey]);
  const target = normalizeDraft(current[targetKey]);
  const merged = mergeComposerDraftContentState(current, targetKey, {
    text: source.text,
    ...(source.context === undefined ? {} : { context: source.context }),
    attachments: [],
  });
  const targetIds = new Set(target.attachments.map((attachment) => attachment.id));
  // Recovery may exceed send caps; keep every file, including the target's, and let the editor ask for trimming.
  const moved = source.attachments.filter((attachment) => !targetIds.has(attachment.id));
  const withTarget = {
    ...merged,
    [targetKey]: {
      ...normalizeDraft(merged[targetKey]),
      attachments: [...target.attachments, ...moved],
    },
  };
  return clearComposerDraftContentState(withTarget, sourceKey);
}

function hasTransferableContent(draft: ComposerDraft | undefined): draft is ComposerDraft {
  return draft !== undefined && (draft.text.length > 0 || draft.attachments.length > 0);
}

/**
 * Recovery hands a draft's input over to another draft: from then on, content reaching the source
 * belongs to the target. Persisted with the move in one commit, so content saved to the source by a
 * late paste is still moved after a restart. Released when the target is sent or discarded.
 */
export type ComposerDraftHandoffs = Readonly<Record<string, string>>;

export const composerDraftHandoffsAtom = Atom.make<ComposerDraftHandoffs>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:composer-draft-handoffs"),
);

/**
 * The source editor may still be mounted, and native editors report whole values relative to the
 * text they show. While a session is open the source shows `base`, the handed-off text, and each
 * reported value replaces `base` where it sits in the target (`offset`), so a late keystroke,
 * deletion or paste applies once. Memory-only: native input does not outlive the process.
 */
interface ComposerDraftEditorSession {
  readonly base: string;
  readonly offset: number;
  readonly targetText: string;
}

const composerDraftEditorSessionsAtom = Atom.make<
  Readonly<Record<string, ComposerDraftEditorSession>>
>({}).pipe(Atom.keepAlive, Atom.withLabel("mobile:composer-draft-editor-sessions"));

function setEditorSession(sourceKey: string, session: ComposerDraftEditorSession | null): void {
  const sessions = { ...appAtomRegistry.get(composerDraftEditorSessionsAtom) };
  if (session === null) {
    if (sessions[sourceKey] === undefined) return;
    delete sessions[sourceKey];
  } else {
    sessions[sourceKey] = session;
  }
  appAtomRegistry.set(composerDraftEditorSessionsAtom, sessions);
}

function withEditorSession(
  draftKey: string,
  draft: ComposerDraft,
  sessions: Readonly<Record<string, ComposerDraftEditorSession>>,
  handoffs: ComposerDraftHandoffs,
): ComposerDraft {
  const session = sessions[draftKey];
  return session === undefined || handoffs[draftKey] === undefined
    ? draft
    : { ...draft, text: session.base };
}

/**
 * Closes the source editor's session, for when it unmounts or its screen stops being the one in
 * use. The editor then shows the source's own, empty, text; the reset makes iOS drop events from
 * before that switch.
 */
export function endComposerDraftEditorSession(sourceKey: string): void {
  if (appAtomRegistry.get(composerDraftEditorSessionsAtom)[sourceKey] === undefined) return;
  setEditorSession(sourceKey, null);
  markComposerDraftReset(sourceKey);
}

function commonEnds(before: string, after: string) {
  const shared = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shared && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < shared - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  )
    suffix += 1;
  return { prefix, suffix };
}

function addedText(before: string, after: string): string {
  const { prefix, suffix } = commonEnds(before, after);
  const removed = before.slice(prefix, before.length - suffix);
  const added = after.slice(prefix, after.length - suffix);
  if (!removed || !added) return added;
  return (
    diffChars(removed, added, { maxEditLength: 1024 })
      ?.filter((part) => part.added)
      .map((part) => part.value)
      .join("") ?? added
  );
}

function remapEditorOffset(session: ComposerDraftEditorSession, targetText: string): number {
  const { base, offset, targetText: previous } = session;
  if (offset < 0 || previous === targetText) return offset;
  if (base === "") return targetText.length;
  let before = 0;
  let after = 0;
  for (const part of diffChars(previous, targetText, { maxEditLength: 1024 }) ?? []) {
    const length = part.value.length;
    if (
      !part.added &&
      !part.removed &&
      before <= offset &&
      offset + base.length <= before + length
    ) {
      return after + offset - before;
    }
    if (!part.added) before += length;
    if (!part.removed) after += length;
  }
  return -1;
}

function applyHandedOffEditorValue(
  sourceKey: string,
  targetKey: string,
  session: ComposerDraftEditorSession,
  value: string,
): void {
  const { base } = session;
  if (value === base) return;
  const targetText = getComposerDraftSnapshot(targetKey).text;
  const offset = remapEditorOffset(session, targetText);
  const text =
    offset < 0
      ? targetText + addedText(base, value)
      : targetText.slice(0, offset) + value + targetText.slice(offset + base.length);
  setEditorSession(sourceKey, { base: value, offset, targetText: text });
  if (text !== targetText) setComposerDraftText(targetKey, text);
}

function liveHandoffTarget(
  drafts: Record<string, ComposerDraft>,
  handoffs: ComposerDraftHandoffs,
  sourceKey: string,
): string | null {
  const targetKey = handoffs[sourceKey];
  return targetKey !== undefined && drafts[targetKey] !== undefined ? targetKey : null;
}

/**
 * Hands `sourceKey`'s input to `targetKey` (or, with `forward`, moves input that arrived since).
 * Commits only if source, target and handoff did not change while staging, else composes again,
 * so disk never holds a cleared source with older text moved, nor a released target recreated.
 * Resolves false, moving nothing, when the target was sent or discarded after the call.
 */
export async function transferComposerDraftContent(
  sourceKey: string,
  targetKey: string,
  options?: { readonly forward?: boolean },
): Promise<boolean> {
  // Send and discard mark a reset; before the handoff exists nothing else stops a retry refilling it.
  const releaseTargetReset = appAtomRegistry.mount(composerDraftResetAtom(targetKey));
  const targetReset = getComposerDraftResetGeneration(targetKey);
  try {
    ensureComposerDraftsLoaded();
    if (loadPromise !== null) {
      await loadPromise;
    }
  } catch (error) {
    releaseTargetReset();
    throw error;
  }
  let cancelled = false;
  const moving = persistenceQueue.run(async () => {
    for (;;) {
      if (getComposerDraftResetGeneration(targetKey) !== targetReset) {
        cancelled = true;
        return null;
      }
      const current = appAtomRegistry.get(composerDraftsAtom);
      const handoffs = appAtomRegistry.get(composerDraftHandoffsAtom);
      const source = current[sourceKey];
      const handedOff = handoffs[sourceKey];
      if (options?.forward && pausedHandoffTargets.has(targetKey)) {
        cancelled = true;
        return null;
      }
      if (options?.forward && liveHandoffTarget(current, handoffs, sourceKey) !== targetKey) {
        return null;
      }
      const content = hasTransferableContent(source);
      if (!content && handedOff === targetKey) return null;
      let next = content
        ? transferComposerDraftContentState(current, sourceKey, targetKey)
        : current;
      const target = next[targetKey];
      if (target?.recoverySourceKey === sourceKey) {
        const { recoverySourceKey: _sourceKey, ...restored } = target;
        next = { ...next, [targetKey]: restored };
      }
      const nextHandoffs = { ...handoffs, [sourceKey]: targetKey };
      const staged = await stagePersistedComposerState(next, nextHandoffs);
      if (
        getComposerDraftResetGeneration(targetKey) !== targetReset ||
        (options?.forward && pausedHandoffTargets.has(targetKey))
      ) {
        staged.discard();
        cancelled = true;
        return null;
      }
      if (
        appAtomRegistry.get(composerDraftsAtom) !== current ||
        appAtomRegistry.get(composerDraftHandoffsAtom) !== handoffs
      ) {
        staged.discard();
        continue;
      }
      commitStagedComposerState(staged);
      // The file contains all drafts, so a concurrent edit or discard anywhere invalidates the stage.
      appAtomRegistry.set(composerDraftsAtom, next);
      appAtomRegistry.set(composerDraftHandoffsAtom, nextHandoffs);
      const session = appAtomRegistry.get(composerDraftEditorSessionsAtom)[sourceKey];
      if (!options?.forward && (session === undefined || handedOff !== targetKey)) {
        // The source editor showed exactly the moved text, which now ends the target.
        const base = source?.text ?? "";
        const targetText = next[targetKey]?.text ?? "";
        setEditorSession(sourceKey, {
          base,
          offset: targetText.endsWith(base) ? targetText.length - base.length : -1,
          targetText,
        });
      }
      return source?.attachments ?? [];
    }
  });
  const moved = await moving.finally(releaseTargetReset);
  if (moved === null) return !cancelled;
  scheduleUnusedComposerAttachmentCleanup(moved);
  return true;
}

function handedOffSourcesWithInput(targetKey: string): string[] {
  const drafts = appAtomRegistry.get(composerDraftsAtom);
  const handoffs = appAtomRegistry.get(composerDraftHandoffsAtom);
  return Object.keys(handoffs).filter(
    (sourceKey) =>
      liveHandoffTarget(drafts, handoffs, sourceKey) === targetKey &&
      hasTransferableContent(drafts[sourceKey]),
  );
}

/** True while input handed to `targetKey`, such as a late paste, still waits in its source. */
function unclaimedRecoverySource(targetKey: string): string | undefined {
  const drafts = appAtomRegistry.get(composerDraftsAtom);
  const sourceKey = drafts[targetKey]?.recoverySourceKey;
  return sourceKey && hasTransferableContent(drafts[sourceKey]) ? sourceKey : undefined;
}

export function composerDraftAwaitsHandedOffInput(targetKey: string): boolean {
  return (
    unclaimedRecoverySource(targetKey) !== undefined ||
    handedOffSourcesWithInput(targetKey).length > 0
  );
}

/**
 * Moves every input still waiting for `targetKey` into it, so a send includes it instead of the
 * send's release dropping it. Rejects, leaving the input in its source, when a move fails.
 */
export async function settleComposerDraftHandoffInput(targetKey: string): Promise<void> {
  const sourceKey = unclaimedRecoverySource(targetKey);
  if (sourceKey && !(await transferComposerDraftContent(sourceKey, targetKey))) return;
  for (
    let sources = handedOffSourcesWithInput(targetKey);
    sources.length > 0;
    sources = handedOffSourcesWithInput(targetKey)
  ) {
    for (const sourceKey of sources) {
      if (!(await transferComposerDraftContent(sourceKey, targetKey, { forward: true }))) return;
    }
  }
}

const forwardsInFlight = new Set<string>();
const pausedHandoffTargets = new Set<string>();

/** Keeps input accepted after the send snapshot in its source until the outbox write settles. */
function pauseComposerDraftHandoffForSend(targetKey: string): (() => void) | undefined {
  if (!Object.values(appAtomRegistry.get(composerDraftHandoffsAtom)).includes(targetKey)) return;
  pausedHandoffTargets.add(targetKey);
  return () => {
    pausedHandoffTargets.delete(targetKey);
    forwardHandedOffInput();
  };
}

/** The outbox file is proof of ownership, even if the app stopped before the draft clear. */
function consumeRecoveredDraftSend(message: QueuedThreadMessage): void {
  const receipt = message.recoveredDraft;
  if (!receipt) return;
  const { key } = receipt;
  const handoffs = appAtomRegistry.get(composerDraftHandoffsAtom);
  if (!Object.values(handoffs).includes(key)) return;
  const current = appAtomRegistry.get(composerDraftsAtom);
  const snapshot = normalizeDraft(current[key]);
  const sentText = receipt.untrimmedText ?? message.text;
  const sentIds = new Set(message.attachments.map((attachment) => attachment.id));
  const sentReferences = new Set(
    collectComposerContextReferences(sentText).map((reference) => reference.contextId),
  );
  // Loading older drafts rebuilds missing file chips. Drop rebuilt chips for files already queued.
  const rebuiltReferences = new Set(
    snapshot.context?.records.flatMap((record) =>
      "attachmentId" in record &&
      sentIds.has(record.attachmentId) &&
      !sentReferences.has(record.contextId)
        ? [record.contextId]
        : [],
    ),
  );
  const before =
    rebuiltReferences.size > 0
      ? replaceComposerContextReferences(snapshot.text, (ref) =>
          rebuiltReferences.has(ref.contextId) ? "" : ref.source,
        ).trimEnd()
      : snapshot.text;
  const text = addedText(sentText, before);
  const context = referencedComposerContext(text, snapshot.context);
  const retainedIds = new Set(
    context?.records.flatMap((record) => ("attachmentId" in record ? [record.attachmentId] : [])),
  );
  const attachments = snapshot.attachments.filter(
    (attachment) => !sentIds.has(attachment.id) || retainedIds.has(attachment.id),
  );
  const cleared = clearComposerDraftContentState(current, key, {
    clearModelSelection: true,
    clearWorkspaceSelection: true,
  });
  const unsent = withComposerDraft(
    cleared,
    key,
    withReferencedContextFiles({ ...normalizeDraft(cleared[key]), attachments }, text, context),
  );
  markComposerDraftReset(key);
  abortComposerDraftOperations(key);
  const { drafts, dropped } = releaseComposerDraftHandoffs(
    unsent,
    (sourceKey, targetKey) => sourceKey === key || targetKey === key,
    key,
  );
  const remaining = drafts[key];
  updateComposerDrafts(() =>
    hasTransferableContent(remaining) && snapshot.project !== undefined
      ? { ...drafts, [key]: { ...remaining, project: snapshot.project } }
      : drafts,
  );
  schedulePersistComposerState();
  scheduleUnusedComposerAttachmentCleanup([...snapshot.attachments, ...dropped]);
}

export async function settleRecoveredDraftSend(message: QueuedThreadMessage): Promise<void> {
  await waitForComposerDraftsLoaded();
  consumeRecoveredDraftSend(message);
  await flushComposerDrafts();
}

export async function enqueueNewTaskDraft(
  draftKey: string,
  message: QueuedThreadMessage,
): Promise<void> {
  const resume = pauseComposerDraftHandoffForSend(draftKey);
  try {
    if (resume) {
      const text = getComposerDraftSnapshot(draftKey).text;
      const queued = {
        ...message,
        recoveredDraft: {
          key: draftKey,
          ...(text === message.text ? {} : { untrimmedText: text }),
        },
      };
      await flushComposerDrafts();
      await threadOutboxManager.enqueue(queued);
      consumeRecoveredDraftSend(queued);
      // Queue ownership is already durable. Delivery will retry a failed draft flush.
      await flushComposerDrafts().catch((error: unknown) => {
        console.warn("[composer-drafts] could not finalize queued draft", error);
      });
      return;
    }
    await threadOutboxManager.enqueue(message);
    abortComposerDraftOperations(draftKey);
    clearComposerDraftContent(draftKey, {
      clearModelSelection: true,
      clearWorkspaceSelection: true,
    });
  } finally {
    resume?.();
  }
}

/** Moves content that reached a handed-off source, such as a paste finishing after recovery. */
function forwardHandedOffInput(): void {
  const drafts = appAtomRegistry.get(composerDraftsAtom);
  const handoffs = appAtomRegistry.get(composerDraftHandoffsAtom);
  for (const sourceKey of Object.keys(handoffs)) {
    const targetKey = liveHandoffTarget(drafts, handoffs, sourceKey);
    if (
      targetKey === null ||
      pausedHandoffTargets.has(targetKey) ||
      forwardsInFlight.has(sourceKey) ||
      !hasTransferableContent(drafts[sourceKey])
    )
      continue;
    forwardsInFlight.add(sourceKey);
    void transferComposerDraftContent(sourceKey, targetKey, { forward: true }).then(
      () => {
        forwardsInFlight.delete(sourceKey);
        forwardHandedOffInput();
      },
      (error: unknown) => {
        // The input stays in the source and its handoff on disk; the next change or launch retries.
        forwardsInFlight.delete(sourceKey);
        console.warn("[composer-drafts] could not move input into the restored draft", error);
      },
    );
  }
}

let unsubscribeHandoffForwarding: (() => void) | null = null;

function startHandoffForwarding(): void {
  unsubscribeHandoffForwarding?.();
  unsubscribeHandoffForwarding = appAtomRegistry.subscribe(
    composerDraftsAtom,
    forwardHandedOffInput,
    { immediate: true },
  );
}

/**
 * Ending a handoff cancels input still on its way to the source. Discard drops the source's
 * content. After a successful send, content left in a paused source belongs to the remaining draft.
 */
function releaseComposerDraftHandoffs(
  current: Record<string, ComposerDraft>,
  isReleased: (sourceKey: string, targetKey: string) => boolean,
  preserveInputFor?: string,
): {
  readonly released: boolean;
  readonly drafts: Record<string, ComposerDraft>;
  readonly dropped: DraftComposerAttachment[];
} {
  const handoffs = appAtomRegistry.get(composerDraftHandoffsAtom);
  const released = Object.entries(handoffs).filter(([sourceKey, targetKey]) =>
    isReleased(sourceKey, targetKey),
  );
  if (released.length === 0) return { released: false, drafts: current, dropped: [] };
  const remaining = { ...handoffs };
  let drafts = current;
  const dropped: DraftComposerAttachment[] = [];
  for (const [sourceKey, targetKey] of released) {
    delete remaining[sourceKey];
    abortComposerDraftOperations(sourceKey);
    endComposerDraftEditorSession(sourceKey);
    dropped.push(...(drafts[sourceKey]?.attachments ?? []));
    drafts =
      targetKey === preserveInputFor && hasTransferableContent(drafts[sourceKey])
        ? transferComposerDraftContentState(drafts, sourceKey, targetKey)
        : clearComposerDraftContentState(drafts, sourceKey);
  }
  appAtomRegistry.set(composerDraftHandoffsAtom, remaining);
  return { released: true, drafts, dropped };
}

function releaseHandoffsOf(draftKey: string): void {
  const current = appAtomRegistry.get(composerDraftsAtom);
  const { released, drafts, dropped } = releaseComposerDraftHandoffs(
    current,
    (sourceKey, targetKey) => sourceKey === draftKey || targetKey === draftKey,
  );
  if (!released) return;
  if (drafts !== current) appAtomRegistry.set(composerDraftsAtom, drafts);
  schedulePersistComposerState();
  scheduleUnusedComposerAttachmentCleanup(dropped);
}

export function sameComposerDraftState(a: ComposerDraft, b: ComposerDraft): boolean {
  return (
    a.text === b.text &&
    a.attachments === b.attachments &&
    a.context === b.context &&
    a.importedShareIds === b.importedShareIds &&
    a.modelSelection === b.modelSelection &&
    a.runtimeMode === b.runtimeMode &&
    a.interactionMode === b.interactionMode &&
    a.freshContext === b.freshContext &&
    a.workspaceSelection === b.workspaceSelection &&
    a.recoverySourceKey === b.recoverySourceKey
  );
}

/** Restore untouched drafts exactly; after concurrent edits, remove only merged text and attachments. */
export function undoComposerDraftMergeState(
  current: Record<string, ComposerDraft>,
  draftKey: string,
  snapshot: ComposerDraft,
  merged: ComposerDraft,
): Record<string, ComposerDraft> {
  const existing = normalizeDraft(current[draftKey]);
  if (sameComposerDraftState(existing, merged)) {
    return restoreComposerDraftSnapshotState(current, draftKey, snapshot);
  }
  const insertedText = merged.text.startsWith(snapshot.text)
    ? merged.text.slice(snapshot.text.length)
    : "";
  const snapshotAttachmentIds = new Set(snapshot.attachments.map((attachment) => attachment.id));
  const insertedAttachmentIds = new Set(
    merged.attachments
      .filter((attachment) => !snapshotAttachmentIds.has(attachment.id))
      .map((attachment) => attachment.id),
  );
  const undoSetting = <
    K extends
      | "modelSelection"
      | "runtimeMode"
      | "interactionMode"
      | "freshContext"
      | "workspaceSelection"
      | "recoverySourceKey",
  >(
    key: K,
  ): ComposerDraft[K] => (existing[key] === merged[key] ? snapshot[key] : existing[key]);
  const text =
    insertedText.length > 0 && existing.text.startsWith(merged.text)
      ? snapshot.text + existing.text.slice(merged.text.length)
      : insertedText.length > 0 && existing.text.endsWith(insertedText)
        ? existing.text.slice(0, existing.text.length - insertedText.length)
        : existing.text;
  const draft = {
    ...existing,
    text,
    context: referencedComposerContext(text, existing.context),
    attachments: existing.attachments.filter(
      (attachment) => !insertedAttachmentIds.has(attachment.id),
    ),
    modelSelection: undoSetting("modelSelection"),
    runtimeMode: undoSetting("runtimeMode"),
    interactionMode: undoSetting("interactionMode"),
    freshContext: undoSetting("freshContext"),
    workspaceSelection: undoSetting("workspaceSelection"),
    recoverySourceKey: undoSetting("recoverySourceKey"),
  };
  return withComposerDraft(current, draftKey, draft);
}

export async function undoComposerDraftMerge(
  draftKey: string,
  snapshot: ComposerDraft,
  merged: ComposerDraft,
): Promise<void> {
  ensureComposerDraftsLoaded();
  if (loadPromise !== null) {
    await loadPromise;
  }
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const next = undoComposerDraftMergeState(
    appAtomRegistry.get(composerDraftsAtom),
    draftKey,
    snapshot,
    merged,
  );
  appAtomRegistry.set(composerDraftsAtom, next);
  await persistenceQueue.run(writeLatestComposerState);
}

export function clearComposerDraftContent(
  draftKey: string,
  options?: {
    readonly clearModelSelection?: boolean;
    readonly clearWorkspaceSelection?: boolean;
    // Defer sweeping during enqueue; rollback can briefly remove ownership before restoring attachments.
    readonly deferAttachmentCleanup?: boolean;
  },
): void {
  const previous = getComposerDraftSnapshot(draftKey);
  markComposerDraftReset(draftKey);
  releaseHandoffsOf(draftKey);
  updateComposerDrafts((current) => clearComposerDraftContentState(current, draftKey, options));
  if (!options?.deferAttachmentCleanup) {
    scheduleUnusedComposerAttachmentCleanup(previous.attachments);
  }
}

export function clearComposerDraft(
  draftKey: string,
  options?: { readonly deferAttachmentCleanup?: boolean },
): void {
  abortComposerDraftOperations(draftKey);
  markComposerDraftReset(draftKey);
  releaseHandoffsOf(draftKey);
  const previousAttachments = getComposerDraftSnapshot(draftKey).attachments;
  updateComposerDrafts((current) => {
    if (!current[draftKey]) {
      return current;
    }
    const next = { ...current };
    delete next[draftKey];
    return next;
  });
  if (!options?.deferAttachmentCleanup) {
    scheduleUnusedComposerAttachmentCleanup(previousAttachments);
  }
}

export function removeComposerDraftsForEnvironment(
  drafts: Record<string, ComposerDraft>,
  environmentId: EnvironmentId,
): Record<string, ComposerDraft> {
  const environmentPrefix = `${environmentId}:`;
  return Object.fromEntries(
    Object.entries(drafts).filter(
      ([draftKey, draft]) =>
        !draftKey.startsWith(environmentPrefix) && draft.project?.environmentId !== environmentId,
    ),
  );
}

export function createNewTaskDraft(project: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}): string {
  const draftKey = newTaskDraftKey(newDraftId());
  const stamp: ComposerDraftProject = {
    environmentId: project.environmentId,
    projectId: project.projectId,
    createdAt: new Date().toISOString(),
  };
  updateComposerDrafts((current) => ({
    ...current,
    [draftKey]: { ...EMPTY_DRAFT, project: stamp },
  }));
  return draftKey;
}

/** The branch a new worktree starts from, when the draft chose one. */
export function newWorktreeBase(selection: ComposerDraftWorkspaceSelection | undefined) {
  return selection?.mode === "worktree" &&
    selection.worktreePath === null &&
    selection.pullRequestReference === undefined
    ? selection.branch
    : null;
}

export function retargetNewTaskDraft(
  draftKey: string,
  project: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  options?: { readonly keepPullRequestWorkspace?: boolean; readonly keepWorktreeBase?: boolean },
): void {
  updateComposerDrafts((current) => {
    const existing = current[draftKey];
    const stamp = existing?.project;
    if (
      stamp !== undefined &&
      stamp.environmentId === project.environmentId &&
      stamp.projectId === project.projectId
    ) {
      return current;
    }
    const { workspaceSelection, ...retained } = normalizeDraft(existing);
    // The PR checkout is recreated on the target machine, so only the old local path is dropped.
    const base = options?.keepWorktreeBase ? newWorktreeBase(workspaceSelection) : null;
    const keptWorkspaceSelection =
      options?.keepPullRequestWorkspace && workspaceSelection?.pullRequestReference !== undefined
        ? { ...workspaceSelection, worktreePath: null }
        : base !== null
          ? // Tracked repositories are paths on the old machine, so only the base goes along.
            {
              mode: "worktree" as const,
              branch: base,
              worktreePath: null,
              ...(workspaceSelection?.startFromOrigin !== undefined
                ? { startFromOrigin: workspaceSelection.startFromOrigin }
                : {}),
            }
          : undefined;
    // Keep bytes across environment moves but drop server-specific upload stamps.
    const attachments = retained.attachments.map((attachment) =>
      attachment.uploadEnvironmentId !== undefined &&
      attachment.uploadEnvironmentId !== project.environmentId
        ? stripAttachmentUploadReference(attachment)
        : attachment,
    );
    return {
      ...current,
      [draftKey]: {
        ...retained,
        ...(keptWorkspaceSelection ? { workspaceSelection: keptWorkspaceSelection } : {}),
        attachments,
        project: {
          environmentId: project.environmentId,
          projectId: project.projectId,
          createdAt: stamp?.createdAt ?? new Date().toISOString(),
        },
      },
    };
  });
}

/** Retargets a saved draft after loading. Returns false if absent or cancelled before the write. */
export async function retargetSavedNewTaskDraft(
  draftKey: string,
  project: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  signal?: AbortSignal,
): Promise<boolean> {
  await waitForComposerDraftsLoaded();
  if (signal?.aborted || appAtomRegistry.get(composerDraftsAtom)[draftKey] === undefined)
    return false;
  retargetNewTaskDraft(draftKey, project);
  return true;
}

export function findNewTaskDraftKeys(
  drafts: Readonly<Record<string, ComposerDraft>>,
  project: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
): ReadonlyArray<string> {
  return Object.entries(drafts)
    .filter(
      ([key, draft]) =>
        isNewTaskDraftKey(key) &&
        draft.project?.environmentId === project.environmentId &&
        draft.project.projectId === project.projectId,
    )
    .sort(([, left], [, right]) =>
      (right.project?.createdAt ?? "").localeCompare(left.project?.createdAt ?? ""),
    )
    .map(([key]) => key);
}

export async function clearComposerDraftsEnvironment(environmentId: EnvironmentId): Promise<void> {
  ensureComposerDraftsLoaded();
  if (loadPromise !== null) {
    await loadPromise;
  }

  const retained = removeComposerDraftsForEnvironment(
    appAtomRegistry.get(composerDraftsAtom),
    environmentId,
  );
  const current = appAtomRegistry.get(composerDraftsAtom);
  const { drafts: next } = releaseComposerDraftHandoffs(
    retained,
    (sourceKey, targetKey) =>
      retained[sourceKey] === undefined || retained[targetKey] === undefined,
  );
  const removedAttachments = Object.entries(current)
    .filter(([draftKey]) => next[draftKey] === undefined)
    .flatMap(([, draft]) => draft.attachments);
  // Keys with no stored draft yet (an empty thread composer) can still have a pick running.
  const environmentPrefix = `${environmentId}:`;
  abortComposerDraftOperationsWhere(
    (draftKey) =>
      draftKey.startsWith(environmentPrefix) ||
      (current[draftKey] !== undefined && next[draftKey] === undefined),
  );

  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  appAtomRegistry.set(composerDraftsAtom, next);
  await persistenceQueue.run(writeLatestComposerState);
  await releaseUnusedComposerAttachmentFiles(removedAttachments);
}

const composerDraftAtom = Atom.family((draftKey: string) =>
  Atom.make((get) =>
    withEditorSession(
      draftKey,
      get(composerDraftsAtom)[draftKey] ?? EMPTY_DRAFT,
      get(composerDraftEditorSessionsAtom),
      get(composerDraftHandoffsAtom),
    ),
  ),
);
const EMPTY_DRAFT_ATOM = Atom.make(EMPTY_DRAFT);

type ComposerDraftsByKey = Readonly<Record<string, ComposerDraft>>;
const EMPTY_DRAFTS: ComposerDraftsByKey = {};
function sameDrafts(a: ComposerDraftsByKey, b: ComposerDraftsByKey): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}
export const questionAttachmentDraftsAtom = Atom.family((prefix: string) =>
  Atom.make((get): ComposerDraftsByKey => {
    if (prefix === "") return EMPTY_DRAFTS;
    const matching = Object.entries(get(composerDraftsAtom)).filter(([key]) =>
      key.startsWith(prefix),
    );
    return matching.length === 0 ? EMPTY_DRAFTS : Object.fromEntries(matching);
  }).pipe(Atom.withEquality(sameDrafts)),
);

export const newTaskComposerDraftsAtom = Atom.make((get): ComposerDraftsByKey => {
  const matching = Object.entries(get(composerDraftsAtom)).filter(([key]) =>
    isNewTaskDraftKey(key),
  );
  return matching.length === 0 ? EMPTY_DRAFTS : Object.fromEntries(matching);
}).pipe(Atom.withEquality(sameDrafts));

type ComposerDraftUploadSource = Pick<ComposerDraft, "attachments" | "project">;
type ComposerDraftUploadSources = Readonly<Record<string, ComposerDraftUploadSource>>;
export const composerDraftUploadSourcesAtom = Atom.make((get): ComposerDraftUploadSources =>
  Object.fromEntries(
    Object.entries(get(composerDraftsAtom)).map(([key, draft]) => [
      key,
      { attachments: draft.attachments, project: draft.project },
    ]),
  ),
).pipe(
  Atom.withEquality((a: ComposerDraftUploadSources, b: ComposerDraftUploadSources) => {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        (key) => a[key]?.attachments === b[key]?.attachments && a[key]?.project === b[key]?.project,
      )
    );
  }),
);

type ComposerDraftSettings = Pick<
  ComposerDraft,
  "modelSelection" | "runtimeMode" | "interactionMode" | "freshContext"
>;
const EMPTY_DRAFT_SETTINGS: ComposerDraftSettings = {};
const composerDraftSettingsAtom = Atom.family((draftKey: string) =>
  Atom.make((get): ComposerDraftSettings => {
    const draft = get(composerDraftAtom(draftKey));
    return {
      modelSelection: draft.modelSelection,
      runtimeMode: draft.runtimeMode,
      interactionMode: draft.interactionMode,
      freshContext: draft.freshContext,
    };
  }).pipe(
    Atom.withEquality(
      (a: ComposerDraftSettings, b: ComposerDraftSettings) =>
        a.modelSelection === b.modelSelection &&
        a.runtimeMode === b.runtimeMode &&
        a.interactionMode === b.interactionMode &&
        a.freshContext === b.freshContext,
    ),
  ),
);
const EMPTY_DRAFT_SETTINGS_ATOM = Atom.make(EMPTY_DRAFT_SETTINGS);

export function useComposerDraftSettings(draftKey: string | null): ComposerDraftSettings {
  const settings = useAtomValue(
    draftKey ? composerDraftSettingsAtom(draftKey) : EMPTY_DRAFT_SETTINGS_ATOM,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts loading persisted composer drafts from native storage on first use
  useEffect(() => {
    ensureComposerDraftsLoaded();
  }, []);
  return settings;
}

export function useComposerDraft(draftKey: string | null): ComposerDraft {
  const draft = useAtomValue(draftKey ? composerDraftAtom(draftKey) : EMPTY_DRAFT_ATOM);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts loading persisted composer drafts from native storage on first use
  useEffect(() => {
    ensureComposerDraftsLoaded();
  }, []);
  return draft;
}

export function useStickyComposerModelSelection(): ModelSelection | null {
  const selection = useAtomValue(stickyComposerModelSelectionAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts loading persisted composer drafts from native storage on first use
  useEffect(() => {
    ensureComposerDraftsLoaded();
  }, []);
  return selection;
}
