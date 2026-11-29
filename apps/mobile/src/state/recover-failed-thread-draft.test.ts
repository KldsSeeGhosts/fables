import {
  CommandId,
  ComposerContextId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Alert } from "react-native";

/**
 * A drafts directory like the device's: an overwriting move removes the destination before
 * renaming, as expo-file-system does on iOS, and `afterRemove` can kill or fail it there.
 */
const disk = vi.hoisted(() => {
  const files = new Map<string, string>();
  const hooks = {
    onWrite: null as null | ((uri: string) => Promise<void>),
    afterRemove: null as null | ((destination: string) => void),
    installs: [] as Array<ReadonlyMap<string, string>>,
  };
  const name = (uri: string) => uri.slice(uri.lastIndexOf("/") + 1);
  const parent = (uri: string) => uri.slice(0, uri.lastIndexOf("/"));
  const join = (base: string | { readonly uri: string }, child?: string) => {
    const root = typeof base === "string" ? base : base.uri;
    return child === undefined ? root : `${root}/${child}`;
  };
  class Directory {
    readonly uri: string;
    constructor(base: string | { readonly uri: string }, child?: string) {
      this.uri = join(base, child);
    }
    create() {}
    list() {
      return [...files.keys()]
        .filter((uri) => parent(uri) === this.uri)
        .map((uri) => new File(this.uri, name(uri)));
    }
  }
  class File {
    readonly uri: string;
    constructor(base: string | { readonly uri: string }, child?: string) {
      this.uri = join(base, child);
    }
    get name() {
      return name(this.uri);
    }
    get parentDirectory() {
      return new Directory(parent(this.uri));
    }
    get exists() {
      return files.has(this.uri);
    }
    get size() {
      return files.get(this.uri)?.length ?? null;
    }
    create() {
      files.set(this.uri, "");
    }
    async write(text: string) {
      await hooks.onWrite?.(this.uri);
      files.set(this.uri, text);
    }
    textSync() {
      const text = files.get(this.uri);
      if (text === undefined) throw new Error(`missing ${this.uri}`);
      return text;
    }
    async text() {
      return this.textSync();
    }
    copySync(destination: { readonly uri: string }, options?: { readonly overwrite?: boolean }) {
      if (files.has(destination.uri) && !options?.overwrite) throw new Error("destination exists");
      files.set(destination.uri, this.textSync());
    }
    moveSync(destination: { readonly uri: string }, options?: { readonly overwrite?: boolean }) {
      const text = files.get(this.uri);
      if (text === undefined) throw new Error("missing staged file");
      if (files.has(destination.uri)) {
        if (!options?.overwrite) throw new Error("destination exists");
        files.delete(destination.uri);
        hooks.afterRemove?.(destination.uri);
      }
      files.set(destination.uri, text);
      files.delete(this.uri);
      hooks.installs.push(new Map(files));
    }
    delete() {
      files.delete(this.uri);
    }
  }
  return { files, hooks, Directory, File };
});

const harness = vi.hoisted(() => ({
  removePersistedFile: vi.fn(async (_uri: string) => undefined),
}));

vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("expo-file-system", () => ({
  Directory: disk.Directory,
  File: disk.File,
  Paths: { document: "/documents" },
}));
vi.mock("../lib/composerImages", () => ({
  removePersistedComposerAttachmentFile: harness.removePersistedFile,
}));
vi.mock("../lib/uuid", () => ({
  uuidv4: () => "00000000-0000-4000-8000-000000000000",
  randomHex: () => "abcd",
}));
vi.mock("../lib/attachmentUpload", () => ({ prepareTurnAttachments: vi.fn() }));
vi.mock("./composer-attachment-uploads", () => ({ uploadComposerAttachmentShared: vi.fn() }));
vi.mock("./projects", () => ({ environmentProjects: {} }));
vi.mock("./workspace", () => ({ workspaceConnections: {} }));
vi.mock("./server", async () => {
  const { Atom } = await import("effect/reactivity");
  return { serverEnvironment: { configValueAtom: Atom.family(() => Atom.make(null)) } };
});
vi.mock("./git", () => ({ gitEnvironment: {} }));
vi.mock("./threads", () => ({ threadEnvironment: {}, environmentThreadDetails: {} }));
vi.mock("./session", () => ({
  environmentSession: {},
  readEnvironmentScope: () => true,
  sessionHasScope: () => true,
}));
vi.mock("./use-thread-outbox", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    editingQueuedMessageIdsAtom: Atom.make<Record<string, boolean>>({}).pipe(Atom.keepAlive),
    dispatchingQueuedMessageIdsAtom: Atom.make({}).pipe(Atom.keepAlive),
    retryingQueuedMessageIdsAtom: Atom.make({}).pipe(Atom.keepAlive),
    threadOutboxShellStatusesAtom: Atom.make(new Map()),
  };
});

import type { DraftComposerAttachment } from "../lib/composerImages";
import { acknowledgeComposerNativeEvent } from "../native/composerEditorRevision";
import { appAtomRegistry } from "./atom-registry";
import { startComposerDraftOperation } from "./composerDraftOperations";
import { writeFileAtomically } from "../lib/atomic-file";
import { recoverFailedThreadDraft } from "./recover-failed-thread-draft";
import { threadOutboxManager } from "./thread-outbox";
import type { QueuedThreadMessage } from "./thread-outbox-model";
import * as composerDrafts from "./use-composer-drafts";

const DRAFTS_DIRECTORY = "/documents/composer-drafts";
const DRAFTS_URI = `${DRAFTS_DIRECTORY}/drafts.json`;
const RELAUNCHED_AT = 8_000_000_000_000;

function failedMessage(id: string, text = "Original prompt"): QueuedThreadMessage {
  return {
    environmentId: EnvironmentId.make("environment-1"),
    threadId: ThreadId.make(`thread-${id}`),
    messageId: MessageId.make(id),
    commandId: CommandId.make(`command-${id}`),
    text,
    attachments: [],
    createdAt: "2026-11-28T12:00:00.000Z",
  };
}

function keysOf(message: QueuedThreadMessage) {
  return {
    sourceKey: `${message.environmentId}:${message.threadId}`,
    targetKey: `new-task:restored-${message.messageId}`,
  };
}

function fileAttachment(id: string): DraftComposerAttachment {
  return {
    id,
    type: "file",
    name: `${id}.pdf`,
    mimeType: "application/pdf",
    sizeBytes: 42,
    fileUri: `file:///documents/${id}.pdf`,
  };
}

/** Seeds live drafts and commits them, as if the app had saved them before the task failed. */
async function seed(drafts: Record<string, composerDrafts.ComposerDraft>) {
  await composerDrafts.waitForComposerDraftsLoaded();
  appAtomRegistry.set(composerDrafts.composerDraftsAtom, drafts);
  composerDrafts.schedulePersistComposerState();
  await composerDrafts.flushComposerDrafts();
  disk.hooks.installs.length = 0;
}

/** Holds the next staged write after it starts, while the committed file is untouched. */
function pauseNextStagedWrite() {
  const reached = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  disk.hooks.onWrite = async () => {
    disk.hooks.onWrite = null;
    reached.resolve();
    await resume.promise;
  };
  return { reached: reached.promise, resume: () => resume.resolve() };
}

function decode(text: string | undefined) {
  return text === undefined
    ? {}
    : composerDrafts.decodePersistedComposerState(JSON.parse(text) as unknown).drafts;
}

/** Runs `body` in a fresh process whose disk starts as `files`, then restores this process's disk. */
async function inRelaunchedProcess<T>(
  files: ReadonlyMap<string, string>,
  body: (fresh: typeof composerDrafts) => Promise<T>,
): Promise<T> {
  const live = new Map(disk.files);
  const installs = disk.hooks.installs.length;
  disk.files.clear();
  for (const [uri, text] of files) disk.files.set(uri, text);
  vi.resetModules();
  // The relaunched process starts after every staged file this test process wrote.
  const now = vi.spyOn(Date, "now").mockReturnValue(RELAUNCHED_AT);
  try {
    return await body(await import("./use-composer-drafts"));
  } finally {
    now.mockRestore();
    disk.files.clear();
    for (const [uri, text] of live) disk.files.set(uri, text);
    disk.hooks.installs.length = installs;
  }
}

/** What a relaunch would read if the process were killed with the disk in this state. */
async function relaunch(
  files: ReadonlyMap<string, string>,
  options?: { readonly drain?: boolean; readonly edit?: readonly [string, string] },
) {
  return inRelaunchedProcess(files, async (fresh) => {
    await fresh.waitForComposerDraftsLoaded();
    if (options?.edit) fresh.setComposerDraftText(...options.edit);
    if (options?.drain || options?.edit) await fresh.flushComposerDrafts();
    const { appAtomRegistry: freshRegistry } = await import("./atom-registry");
    return {
      drafts: freshRegistry.get(fresh.composerDraftsAtom),
      handoffs: freshRegistry.get(fresh.composerDraftHandoffsAtom),
      files: new Map(disk.files),
    };
  });
}

async function relaunchUnreadable(contents: string) {
  return inRelaunchedProcess(new Map([[DRAFTS_URI, contents]]), async (fresh) => {
    const loadError = await fresh.waitForComposerDraftsLoaded().then(
      () => undefined,
      (error: unknown) => error,
    );
    fresh.setComposerDraftText("environment-1:typed", "Typed while unreadable");
    const flushError = await fresh.flushComposerDrafts().then(
      () => undefined,
      (error: unknown) => error,
    );
    return { loadError, flushError, files: new Map(disk.files) };
  });
}

beforeEach(() => {
  disk.files.clear();
  disk.hooks.onWrite = null;
  disk.hooks.afterRemove = null;
  disk.hooks.installs.length = 0;
  harness.removePersistedFile.mockClear();
  vi.mocked(Alert.alert).mockClear();
});

afterEach(async () => {
  disk.hooks.onWrite = null;
  disk.hooks.afterRemove = null;
  await composerDrafts.flushComposerDrafts();
  appAtomRegistry.set(composerDrafts.composerDraftsAtom, {});
  appAtomRegistry.set(composerDrafts.composerDraftHandoffsAtom, {});
});

describe("failed-task recovery on disk", () => {
  it("never commits a cleared source while newer text and context exist only in memory", async () => {
    const message = failedMessage("stale-staged");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const committedBefore = new Map(disk.files);
    const write = pauseNextStagedWrite();
    const recovering = recoverFailedThreadDraft(message);
    await write.reached;
    composerDrafts.setComposerDraftText(sourceKey, "Follow-up typed late");
    composerDrafts.insertComposerDraftContext(sourceKey, {
      text: "[Skill](t3-context://v1/skill/late-skill)",
      context: {
        version: 1,
        records: [
          {
            version: 1,
            contextId: ComposerContextId.make("late-skill"),
            kind: "skill",
            label: "Skill",
            name: "skill",
          },
        ],
      },
    });
    // Killed while the stale move is staged: the committed file is still the pre-move state.
    const killedWhileStaging = await relaunch(new Map(disk.files));
    expect(killedWhileStaging.drafts[sourceKey]?.text).toBe("Follow-up");
    expect(killedWhileStaging.drafts[targetKey]?.text).toBe(message.text);
    expect(disk.files.get(DRAFTS_URI)).toBe(committedBefore.get(DRAFTS_URI));

    write.resume();
    expect(await recovering).toBe(true);
    // Every committed state either predates the move or carries the late text and context.
    for (const installed of disk.hooks.installs) {
      const drafts = decode(installed.get(DRAFTS_URI));
      if ((drafts[sourceKey]?.text ?? "") !== "") continue;
      expect(drafts[targetKey]?.text).toContain("Follow-up typed late");
      expect(drafts[targetKey]?.context?.records.map((record) => record.contextId)).toEqual([
        "late-skill",
      ]);
    }
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
    const restored = reloaded.drafts[targetKey];
    expect(restored?.text).toMatch(
      /^Original prompt\n\nFollow-up typed late \[Skill\]\(t3-context:\/\/v1\/skill\/late-skill\) ?$/,
    );
    expect(restored?.context?.records.map((record) => record.contextId)).toEqual(["late-skill"]);
  });

  it("commits nothing stale when the source is cleared while the move is staged", async () => {
    const message = failedMessage("cleared-source");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Deleted on purpose", attachments: [] },
    });
    const write = pauseNextStagedWrite();
    const recovering = recoverFailedThreadDraft(message);
    await write.reached;
    composerDrafts.setComposerDraftText(sourceKey, "");
    write.resume();
    await recovering;
    // Only the handoff is committed; the deleted text never reaches the restored draft.
    for (const installed of disk.hooks.installs) {
      for (const [uri, text] of installed) {
        if (uri.endsWith(".tmp")) continue;
        expect(decode(text)[targetKey]?.text).toBe(message.text);
      }
    }
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(message.text);
    await composerDrafts.flushComposerDrafts();
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[targetKey]?.text).toBe(message.text);
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
  });

  it("resumes failed-task recovery after relaunch before the first transfer commits", async () => {
    const message = failedMessage("restart-before-commit");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [], recoverySourceKey: sourceKey },
      [sourceKey]: { text: "Follow-up saved before recovery", attachments: [] },
    });
    const write = pauseNextStagedWrite();
    const recovering = recoverFailedThreadDraft(message);
    await write.reached;
    const interrupted = new Map(disk.files);
    write.resume();
    await recovering;
    const reloaded = await relaunch(interrupted, { drain: true });
    expect(reloaded.drafts[targetKey]?.text).toBe(
      `${message.text}\n\nFollow-up saved before recovery`,
    );
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
  });

  it("does not commit a draft discarded while another recovery is staged", async () => {
    const message = failedMessage("recover-with-other-discard");
    const { sourceKey, targetKey } = keysOf(message);
    const other = "new-task:unrelated";
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
      [other]: { text: "Discard me", attachments: [] },
    });
    const write = pauseNextStagedWrite();
    const recovery = recoverFailedThreadDraft(message);
    await write.reached;
    composerDrafts.clearComposerDraft(other);
    write.resume();
    expect(await recovery).toBe(true);
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[other]).toBeUndefined();
    expect(reloaded.drafts[targetKey]?.text).toBe(`${message.text}\n\nFollow-up`);
  });

  it("keeps two independent recoveries on disk when the second starts during the first", async () => {
    const first = failedMessage("recovery-a");
    const second = failedMessage("recovery-b");
    const a = keysOf(first);
    const b = keysOf(second);
    await seed({
      [a.targetKey]: { text: first.text, attachments: [] },
      [a.sourceKey]: { text: "Follow-up A", attachments: [] },
      [b.targetKey]: { text: second.text, attachments: [] },
      [b.sourceKey]: { text: "Follow-up B", attachments: [] },
    });
    const write = pauseNextStagedWrite();
    const recoveringA = recoverFailedThreadDraft(first);
    await write.reached;
    const recoveringB = recoverFailedThreadDraft(second);
    write.resume();
    expect(await recoveringA).toBe(true);
    const diskAtA = new Map(disk.files);
    expect(await recoveringB).toBe(true);
    // Read before the debounced save, so only the recoveries' own writes are on disk.
    const diskAtB = new Map(disk.files);
    const afterA = await relaunch(diskAtA);
    expect(afterA.drafts[a.targetKey]?.text).toBe(`${first.text}\n\nFollow-up A`);
    const afterBoth = await relaunch(diskAtB);
    expect(afterBoth.drafts[a.targetKey]?.text).toBe(`${first.text}\n\nFollow-up A`);
    expect(afterBoth.drafts[a.sourceKey]).toBeUndefined();
    expect(afterBoth.drafts[b.targetKey]?.text).toBe(`${second.text}\n\nFollow-up B`);
    expect(afterBoth.drafts[b.sourceKey]).toBeUndefined();
  });

  it("recovers the staged move when the process dies after the old file is removed", async () => {
    const message = failedMessage("remove-then-move");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
      "environment-1:other": { text: "Unrelated draft", attachments: [] },
    });
    let killed: Map<string, string> | null = null;
    disk.hooks.afterRemove = () => {
      disk.hooks.afterRemove = null;
      killed = new Map(disk.files);
    };
    await recoverFailedThreadDraft(message);
    expect(killed).not.toBeNull();
    expect(killed!.has(DRAFTS_URI)).toBe(false);
    const reloaded = await relaunch(killed!);
    expect(reloaded.drafts[targetKey]?.text).toBe(`${message.text}\n\nFollow-up`);
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
    expect(reloaded.drafts["environment-1:other"]?.text).toBe("Unrelated draft");
    expect([...reloaded.files.keys()]).toEqual([DRAFTS_URI]);
  });

  it("keeps a committed recovery when promotion removes both the old file and its input", async () => {
    const message = failedMessage("destructive-promotion");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [sourceKey]: { text: "Follow-up", attachments: [] },
      [targetKey]: { text: message.text, attachments: [] },
    });
    const move = disk.File.prototype.moveSync;
    using _promotion = vi.spyOn(disk.File.prototype, "moveSync").mockImplementation(function (
      this: InstanceType<typeof disk.File>,
      destination,
      options,
    ) {
      if (destination.uri !== DRAFTS_URI) return move.call(this, destination, options);
      disk.files.delete(destination.uri);
      disk.files.delete(this.uri);
      throw new Error("promotion removed both files");
    });
    await expect(recoverFailedThreadDraft(message)).resolves.toBe(true);
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[targetKey]?.text).toBe(`${message.text}\n\nFollow-up`);
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
  });

  it("keeps an acknowledged recovery when the move over the drafts file removes it and fails", async () => {
    const message = failedMessage("remove-then-throw");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
      "environment-1:other": { text: "Unrelated draft", attachments: [] },
    });
    disk.hooks.afterRemove = (destination) => {
      if (destination !== DRAFTS_URI) return;
      disk.hooks.afterRemove = null;
      throw new Error("rename failed after removing the destination");
    };
    expect(await recoverFailedThreadDraft(message)).toBe(true);
    expect(disk.files.has(DRAFTS_URI)).toBe(false);
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[targetKey]?.text).toBe(`${message.text}\n\nFollow-up`);
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
    expect(reloaded.drafts["environment-1:other"]?.text).toBe("Unrelated draft");
    expect([...reloaded.files.keys()]).toEqual([DRAFTS_URI]);
    // Later writes still commit and supersede the leftover commit.
    composerDrafts.setComposerDraftText("environment-1:other", "Edited later");
    await composerDrafts.flushComposerDrafts();
    const later = await relaunch(new Map(disk.files));
    expect(later.drafts["environment-1:other"]?.text).toBe("Edited later");
    expect(later.drafts[targetKey]?.text).toBe(`${message.text}\n\nFollow-up`);
  });

  it("never installs an uncommitted staged file, however new", async () => {
    const message = failedMessage("abandoned-stage");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const committed = disk.files.get(DRAFTS_URI)!;
    const abandoned = JSON.stringify({ schemaVersion: 1, commitGeneration: 99, drafts: {} });
    const stagedOnly = await relaunch(
      new Map([
        [`${DRAFTS_DIRECTORY}/drafts.json.1000.1.tmp`, abandoned],
        [`${DRAFTS_DIRECTORY}/drafts.json.99.k3j2.tmp`, abandoned],
      ]),
    );
    expect(stagedOnly.drafts).toEqual({});
    expect([...stagedOnly.files.keys()]).toEqual([]);
    const withCommitted = await relaunch(
      new Map([
        [DRAFTS_URI, committed],
        [`${DRAFTS_DIRECTORY}/drafts.json.99.k3j2.tmp`, abandoned],
      ]),
    );
    expect(withCommitted.drafts[sourceKey]?.text).toBe("Follow-up");
    expect([...withCommitted.files.keys()]).toEqual([DRAFTS_URI]);
  });

  it("reads the newest valid commit and never writes over an unreadable drafts file", async () => {
    const message = failedMessage("corrupt-destination");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const predecessor = disk.files.get(DRAFTS_URI)!;
    await recoverFailedThreadDraft(message);
    const recovered = disk.files.get(DRAFTS_URI)!;
    const generation = (JSON.parse(recovered) as { commitGeneration: number }).commitGeneration;
    const commit = (value: number) => `${DRAFTS_DIRECTORY}/drafts.json.${value}.commit`;
    // A cut-short drafts file and a torn newer commit lose to the newest readable commit.
    const repaired = await relaunch(
      new Map([
        [DRAFTS_URI, '{"schemaVersion":1,"dra'],
        [commit(generation), recovered],
        [commit(generation + 5), '{"schemaVersion":1,"commitGen'],
      ]),
    );
    expect(repaired.drafts[targetKey]?.text).toBe(`${message.text}\n\nFollow-up`);
    expect([...repaired.files.keys()]).toEqual([DRAFTS_URI]);
    // An older leftover commit never replaces a newer drafts file.
    const stale = await relaunch(
      new Map([
        [DRAFTS_URI, recovered],
        [commit(generation - 1), predecessor],
      ]),
    );
    expect(stale.drafts[targetKey]?.text).toBe(`${message.text}\n\nFollow-up`);
    expect([...stale.files.keys()]).toEqual([DRAFTS_URI]);
    // With nothing readable, hydration fails and leaves the file for a later launch.
    const unreadable = await relaunchUnreadable("{corrupt");
    expect(unreadable.loadError).toBeDefined();
    expect(unreadable.flushError).toBeDefined();
    expect([...unreadable.files.entries()]).toEqual([[DRAFTS_URI, "{corrupt"]]);
  });

  it("commits under a fresh name after a restart that left commits behind", async () => {
    const message = failedMessage("generation-names");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const committed = disk.files.get(DRAFTS_URI)!;
    // Unreadable leftovers above the drafts file's generation, as a killed process leaves them.
    const reloaded = await relaunch(
      new Map([
        [DRAFTS_URI, committed],
        [`${DRAFTS_DIRECTORY}/drafts.json.40.commit`, "{torn"],
        [`${DRAFTS_DIRECTORY}/drafts.json.41.x.tmp`, "{torn"],
      ]),
      { edit: [sourceKey, "Written after restart"] },
    );
    const written = JSON.parse(reloaded.files.get(DRAFTS_URI)!) as { commitGeneration: number };
    expect(written.commitGeneration).toBeGreaterThan(40);
    expect([...reloaded.files.keys()]).toEqual([DRAFTS_URI]);
    expect((await relaunch(reloaded.files)).drafts[sourceKey]?.text).toBe("Written after restart");
  });

  it("keeps the source and the committed file when installing the move fails", async () => {
    const message = failedMessage("install-fails");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const committedBefore = disk.files.get(DRAFTS_URI);
    const move = vi.spyOn(disk.File.prototype, "moveSync").mockImplementationOnce(() => {
      throw new Error("rename failed");
    });
    try {
      await expect(recoverFailedThreadDraft(message)).rejects.toThrow(
        "Composer draft persistence operation write failed",
      );
    } finally {
      move.mockRestore();
    }
    expect(disk.files.get(DRAFTS_URI)).toBe(committedBefore);
    expect([...disk.files.keys()]).toEqual([DRAFTS_URI]);
    expect(composerDrafts.getComposerDraftSnapshot(sourceKey).text).toBe("Follow-up");
    expect(await recoverFailedThreadDraft(message)).toBe(true);
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(
      `${message.text}\n\nFollow-up`,
    );
  });
});

describe("failed-task recovery input", () => {
  it("applies a late full editor value to the restored draft once", async () => {
    const message = failedMessage("late-full-value");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    await recoverFailedThreadDraft(message);
    // Native editors report the whole text they show, which still includes the moved text.
    composerDrafts.setComposerDraftText(sourceKey, "Follow-up typed late");
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(
      `${message.text}\n\nFollow-up typed late`,
    );
    expect(composerDrafts.getComposerDraftSnapshot(sourceKey).text).toBe("Follow-up typed late");
    // A deletion and a replacement apply in place rather than appending another copy.
    composerDrafts.setComposerDraftText(sourceKey, "Follow-up late");
    composerDrafts.setComposerDraftText(sourceKey, "Follow");
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(
      `${message.text}\n\nFollow`,
    );
    await composerDrafts.flushComposerDrafts();
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[targetKey]?.text).toBe(`${message.text}\n\nFollow`);
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
  });

  it("follows the moved text after the restored draft is edited elsewhere", async () => {
    const message = failedMessage("late-after-edit");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    await recoverFailedThreadDraft(message);
    composerDrafts.setComposerDraftText(targetKey, "Edited prompt\n\nFollow-up\n\nNotes");
    composerDrafts.setComposerDraftText(sourceKey, "Follow-up!");
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(
      "Edited prompt\n\nFollow-up!\n\nNotes",
    );
    // Once the moved text is gone from the restored draft, only what the editor adds is kept.
    composerDrafts.setComposerDraftText(targetKey, "Rewritten");
    composerDrafts.setComposerDraftText(sourceKey, "Follow-up! more");
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe("Rewritten more");
  });

  it("does not apply late input to an unrelated copy of the moved text", async () => {
    const message = failedMessage("repeated-text");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: "Follow-up elsewhere", attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    await recoverFailedThreadDraft(message);
    composerDrafts.setComposerDraftText(targetKey, "Follow-up elsewhere");
    composerDrafts.setComposerDraftText(sourceKey, "Follow-up late");
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(
      "Follow-up elsewhere late",
    );
  });

  it("keeps the iOS reset stamp across the handoff so in-flight events still apply", async () => {
    const message = failedMessage("ios-reset");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const stamp = composerDrafts.getComposerDraftResetGeneration(sourceKey);
    await recoverFailedThreadDraft(message);
    // An event the editor sent before it heard of the recovery carries the old stamp.
    expect(
      acknowledgeComposerNativeEvent(
        0,
        1,
        composerDrafts.getComposerDraftResetGeneration(sourceKey),
        stamp,
      ),
    ).toBe(1);
    composerDrafts.setComposerDraftText(sourceKey, "Follow-up!");
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(
      `${message.text}\n\nFollow-up!`,
    );
    // When the editor stops mirroring the restored draft, iOS drops what it sent before.
    composerDrafts.endComposerDraftEditorSession(sourceKey);
    expect(composerDrafts.getComposerDraftResetGeneration(sourceKey)).toBeGreaterThan(stamp);
    expect(composerDrafts.getComposerDraftSnapshot(sourceKey).text).toBe("");
  });

  it("lets a pending paste finish and shows it in the restored draft", async () => {
    const message = failedMessage("pending-paste");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const paste = startComposerDraftOperation(sourceKey);
    await recoverFailedThreadDraft(message);
    expect(paste.signal.aborted).toBe(false);
    const pasted = fileAttachment("pasted-late");
    composerDrafts.appendComposerDraftAttachments(sourceKey, [pasted], { appendReference: true });
    paste.finish();
    await composerDrafts.flushComposerDrafts();
    const restored = composerDrafts.getComposerDraftSnapshot(targetKey);
    expect(restored.attachments.map((attachment) => attachment.id)).toEqual(["pasted-late"]);
    expect(restored.text).toContain("t3-context://v1/file/pasted-late");
    expect(composerDrafts.getComposerDraftSnapshot(sourceKey).attachments).toEqual([]);
  });

  it("transfers once and navigates once when Edit task is tapped repeatedly", async () => {
    const message = failedMessage("repeat-taps");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const write = pauseNextStagedWrite();
    const taps = [recoverFailedThreadDraft(message)];
    await write.reached;
    taps.push(recoverFailedThreadDraft(message), recoverFailedThreadDraft(message));
    write.resume();
    expect(await Promise.all(taps)).toEqual([true, false, false]);
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(
      `${message.text}\n\nFollow-up`,
    );
  });
});

describe("failed-task recovery attachments", () => {
  it("keeps every file of an over-cap restored draft and owns the moved files", async () => {
    const message = failedMessage("over-cap");
    const { sourceKey, targetKey } = keysOf(message);
    const existing = Array.from({ length: 101 }, (_, index) => fileAttachment(`existing-${index}`));
    const added = fileAttachment("added");
    await seed({
      [targetKey]: { text: message.text, attachments: existing },
      // One file is already in the restored draft under the same id.
      [sourceKey]: { text: "Follow-up", attachments: [existing[7]!, added] },
    });
    await recoverFailedThreadDraft(message);
    await composerDrafts.flushComposerDrafts();
    const expected = [...existing, added].map((attachment) => attachment.id);
    expect(
      composerDrafts.getComposerDraftSnapshot(targetKey).attachments.map((entry) => entry.id),
    ).toEqual(expected);
    await composerDrafts.releaseUnusedComposerAttachmentFiles([...existing, added]);
    expect(harness.removePersistedFile).not.toHaveBeenCalled();
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[targetKey]?.attachments.map((entry) => entry.id)).toEqual(expected);
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
  });
});

describe("failed-task recovery and other draft writers", () => {
  async function recoverWhile(
    message: QueuedThreadMessage,
    write: () => Promise<unknown>,
  ): Promise<void> {
    const staged = pauseNextStagedWrite();
    const recovering = recoverFailedThreadDraft(message);
    await staged.reached;
    // Queued behind the recovery's move, with its change already published.
    const writing = write();
    staged.resume();
    expect(await recovering).toBe(true);
    await writing;
  }

  async function expectRecoveredAfterRestart(message: QueuedThreadMessage) {
    const { sourceKey, targetKey } = keysOf(message);
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[targetKey]?.text).toBe(`${message.text}\n\nFollow-up`);
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
    return reloaded;
  }

  it("keeps the recovery when a share merge saves right after it", async () => {
    const message = failedMessage("then-share");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    await recoverWhile(message, () =>
      composerDrafts.mergeComposerDraftContent("environment-1:other", {
        text: "Shared text",
        attachments: [],
        sourceShareId: "share-1",
      }),
    );
    const reloaded = await expectRecoveredAfterRestart(message);
    expect(reloaded.drafts["environment-1:other"]?.text).toBe("Shared text");
    expect(reloaded.drafts["environment-1:other"]?.importedShareIds).toEqual(["share-1"]);
  });

  it("keeps the recovery when undoing a share merge saves right after it", async () => {
    const message = failedMessage("then-undo");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const snapshot = composerDrafts.getComposerDraftSnapshot("environment-1:other");
    await composerDrafts.mergeComposerDraftContent("environment-1:other", {
      text: "Shared text",
      attachments: [],
    });
    const merged = composerDrafts.getComposerDraftSnapshot("environment-1:other");
    await recoverWhile(message, () =>
      composerDrafts.undoComposerDraftMerge("environment-1:other", snapshot, merged),
    );
    const reloaded = await expectRecoveredAfterRestart(message);
    expect(reloaded.drafts["environment-1:other"]).toBeUndefined();
  });

  it("keeps the recovery when another environment's drafts are cleared right after it", async () => {
    const message = failedMessage("then-clear");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
      "environment-2:thread": { text: "Other machine", attachments: [] },
    });
    await recoverWhile(message, () =>
      composerDrafts.clearComposerDraftsEnvironment(EnvironmentId.make("environment-2")),
    );
    const reloaded = await expectRecoveredAfterRestart(message);
    expect(reloaded.drafts["environment-2:thread"]).toBeUndefined();
  });
});

describe("failed-task recovery after the restored draft is sent or discarded", () => {
  async function recoverWithQueuedPaste(message: QueuedThreadMessage) {
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    await recoverFailedThreadDraft(message);
    const paste = startComposerDraftOperation(sourceKey);
    const staged = pauseNextStagedWrite();
    // A paste lands in the hidden composer; its move into the restored draft is staging.
    composerDrafts.appendComposerDraftAttachments(sourceKey, [fileAttachment("late-file")], {
      appendReference: true,
    });
    await staged.reached;
    return { paste, resume: staged.resume };
  }

  async function expectNothingRecreated(message: QueuedThreadMessage) {
    const { sourceKey, targetKey } = keysOf(message);
    const restored = composerDrafts.getComposerDraftSnapshot(targetKey);
    expect(restored.text).toBe("");
    expect(restored.attachments).toEqual([]);
    expect(composerDrafts.getComposerDraftSnapshot(sourceKey)).toMatchObject({
      text: "",
      attachments: [],
    });
    const reloaded = await relaunch(new Map(disk.files), { drain: true });
    expect(reloaded.drafts[targetKey]?.text ?? "").toBe("");
    expect(reloaded.drafts[targetKey]?.attachments ?? []).toEqual([]);
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
    expect(reloaded.handoffs).toEqual({});
    return reloaded;
  }

  it("does not refill a sent draft that keeps its fresh-session setting", async () => {
    const message = failedMessage("send-during-forward");
    const { targetKey } = keysOf(message);
    const { paste, resume } = await recoverWithQueuedPaste(message);
    composerDrafts.setFreshSessionPending(targetKey, true);
    composerDrafts.clearComposerDraftContent(targetKey, { deferAttachmentCleanup: true });
    resume();
    await composerDrafts.flushComposerDrafts();
    expect(paste.signal.aborted).toBe(true);
    const reloaded = await expectNothingRecreated(message);
    expect(reloaded.drafts[targetKey]?.freshContext).toBe(true);
  });

  it("does not recreate a discarded draft", async () => {
    const message = failedMessage("discard-during-forward");
    const { targetKey } = keysOf(message);
    const { paste, resume } = await recoverWithQueuedPaste(message);
    composerDrafts.clearComposerDraft(targetKey);
    resume();
    await composerDrafts.flushComposerDrafts();
    expect(paste.signal.aborted).toBe(true);
    const reloaded = await expectNothingRecreated(message);
    expect(reloaded.drafts[targetKey]).toBeUndefined();
  });

  it("moves a late file saved to the hidden composer after its move failed and the app died", async () => {
    const message = failedMessage("late-file-restart");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    await recoverFailedThreadDraft(message);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const move = vi.spyOn(disk.File.prototype, "moveSync").mockImplementationOnce(() => {
      throw new Error("rename failed");
    });
    try {
      composerDrafts.appendComposerDraftAttachments(sourceKey, [fileAttachment("late-file")], {
        appendReference: true,
      });
      await composerDrafts.flushComposerDrafts();
    } finally {
      move.mockRestore();
      warn.mockRestore();
    }
    // The move failed, so the file is saved in the hidden composer, which only the handoff reaches.
    const killed = new Map(disk.files);
    expect(decode(killed.get(DRAFTS_URI))[sourceKey]?.attachments.map((file) => file.id)).toEqual([
      "late-file",
    ]);
    const reloaded = await relaunch(killed, { drain: true });
    expect(reloaded.drafts[targetKey]?.attachments.map((file) => file.id)).toEqual(["late-file"]);
    expect(reloaded.drafts[targetKey]?.text).toContain("t3-context://v1/file/late-file");
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
  });
});

describe("failed-task recovery when the restored draft is sent or discarded early", () => {
  it("waits for a paste still moving from the failed screen and sends it with the task", async () => {
    const message = failedMessage("send-waits-for-forward");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    await recoverFailedThreadDraft(message);
    const file = fileAttachment("late-sent");
    const staged = pauseNextStagedWrite();
    composerDrafts.appendComposerDraftAttachments(sourceKey, [file], { appendReference: true });
    await staged.reached;
    // Send is tapped while the paste's move into the restored draft is still staging.
    expect(composerDrafts.composerDraftAwaitsHandedOffInput(targetKey)).toBe(true);
    let settled = false;
    const settling = composerDrafts
      .settleComposerDraftHandoffInput(targetKey)
      .then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    staged.resume();
    await settling;
    const sent = composerDrafts.getComposerDraftSnapshot(targetKey);
    expect(sent.attachments).toEqual([file]);
    expect(composerDrafts.composerDraftAwaitsHandedOffInput(targetKey)).toBe(false);
    // The outbox owns the sent file, so the send's cleanup keeps it.
    await threadOutboxManager.enqueue({
      ...failedMessage("sent-task"),
      attachments: sent.attachments,
    });
    composerDrafts.clearComposerDraftContent(targetKey, { deferAttachmentCleanup: true });
    await composerDrafts.releaseUnusedComposerAttachmentFiles(sent.attachments);
    expect(harness.removePersistedFile).not.toHaveBeenCalled();
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
    expect(reloaded.handoffs).toEqual({});
  });

  it.each([true, false])(
    "cancels an initial transfer on discard (target exists: %s)",
    async (exists) => {
      const message = failedMessage("discard-initial");
      const { sourceKey, targetKey } = keysOf(message);
      await seed({
        ...(exists ? { [targetKey]: { text: message.text, attachments: [] } } : {}),
        [sourceKey]: { text: "Follow-up", attachments: [] },
      });
      const staged = pauseNextStagedWrite();
      const recovering = recoverFailedThreadDraft(message);
      await staged.reached;
      composerDrafts.clearComposerDraft(targetKey);
      staged.resume();
      // Nothing to open: the screen stays and keeps its own edits.
      expect(await recovering).toBe(false);
      await composerDrafts.flushComposerDrafts();
      expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe("");
      expect(composerDrafts.getComposerDraftSnapshot(sourceKey).text).toBe("Follow-up");
      const reloaded = await relaunch(new Map(disk.files));
      expect(reloaded.drafts[targetKey]).toBeUndefined();
      expect(reloaded.drafts[sourceKey]?.text).toBe("Follow-up");
      expect(reloaded.handoffs).toEqual({});
    },
  );

  it.each([true, false])(
    "retains a paste accepted during outbox enqueue (enqueue succeeds: %s)",
    async (succeeds) => {
      const message = failedMessage("paste-during-enqueue");
      const { sourceKey, targetKey } = keysOf(message);
      const original = fileAttachment("sent-file");
      const late = fileAttachment("late-enqueue");
      const project = {
        environmentId: message.environmentId,
        projectId: ProjectId.make("project-1"),
        createdAt: message.createdAt,
      };
      await seed({
        [targetKey]: { text: message.text, attachments: [original], project },
        [sourceKey]: { text: "Follow-up", attachments: [] },
      });
      await recoverFailedThreadDraft(message);
      const snapshot = composerDrafts.getComposerDraftSnapshot(targetKey);
      const queued = {
        ...failedMessage("queued-task"),
        text: snapshot.text,
        attachments: snapshot.attachments,
      };
      const writing = Promise.withResolvers<void>();
      const resumeWrite = Promise.withResolvers<void>();
      disk.hooks.onWrite = async (uri) => {
        if (!uri.startsWith("/documents/thread-outbox/")) return;
        disk.hooks.onWrite = null;
        writing.resolve();
        await resumeWrite.promise;
        if (!succeeds) throw new Error("outbox unavailable");
      };
      const sending = composerDrafts.enqueueNewTaskDraft(targetKey, queued).then(
        () => true,
        () => false,
      );
      await writing.promise;
      expect(
        composerDrafts.appendComposerDraftAttachments(sourceKey, [late], { appendReference: true }),
      ).toBe(0);
      await composerDrafts.flushComposerDrafts();
      resumeWrite.resolve();
      expect(await sending).toBe(succeeds);
      await composerDrafts.flushComposerDrafts();
      const outboxPath = `/documents/thread-outbox/${queued.messageId}.json`;
      const afterEnqueue = disk.hooks.installs.find((files) => files.has(outboxPath));
      if (succeeds) expect(afterEnqueue).toBeDefined();
      const reloaded = await relaunch(afterEnqueue ?? new Map(disk.files), { drain: true });
      expect(reloaded.drafts[targetKey]?.attachments).toEqual(succeeds ? [late] : [original, late]);
      expect(reloaded.drafts[targetKey]?.project).toEqual(project);
      expect(reloaded.drafts[targetKey]?.text).toContain("t3-context://v1/file/late-enqueue");
      if (succeeds) {
        const outbox = Object.values(
          appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
        ).flat();
        expect(outbox).toContainEqual({
          ...queued,
          recoveredDraft: { key: targetKey },
        });
        expect(queued.attachments).toEqual([original]);
        expect(reloaded.drafts[targetKey]?.text).not.toContain("Follow-up");
        expect(reloaded.handoffs).toEqual({});
        await composerDrafts.releaseUnusedComposerAttachmentFiles([original, late]);
        expect(harness.removePersistedFile).not.toHaveBeenCalled();
      } else {
        expect(reloaded.drafts[targetKey]?.text).toContain("Follow-up");
        expect(reloaded.handoffs[sourceKey]).toBe(targetKey);
      }
    },
  );
});

describe("drafts file shared with older app versions and failing storage", () => {
  const commitUri = (generation: number) => `${DRAFTS_DIRECTORY}/drafts.json.${generation}.commit`;
  const archiveContents = (files: ReadonlyMap<string, string>) =>
    [...files].filter(([uri]) => uri.endsWith(".preserved")).map(([, contents]) => contents);

  /** Recovers with the move over the drafts file failing, so the commit stays beside it. */
  async function recoverLeavingCommit(message: QueuedThreadMessage) {
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const move = disk.File.prototype.moveSync;
    const spy = vi.spyOn(disk.File.prototype, "moveSync").mockImplementation(function (
      this: InstanceType<typeof disk.File>,
      destination,
      options,
    ) {
      if (destination.uri === DRAFTS_URI) throw new Error("rename failed");
      return move.call(this, destination, options);
    });
    try {
      expect(await recoverFailedThreadDraft(message)).toBe(true);
    } finally {
      spy.mockRestore();
    }
    const commits = [...disk.files.keys()].filter((uri) => uri.endsWith(".commit"));
    expect(commits).toHaveLength(1);
    return { sourceKey, targetKey, commit: commits[0]! };
  }

  it("keeps a newer write by an older app over a commit left from before the downgrade", async () => {
    const message = failedMessage("downgrade");
    const { sourceKey, targetKey, commit } = await recoverLeavingCommit(message);
    const confirmed = disk.files.get(commit)!;
    // Without a downgrade, the leftover commit is the newest copy.
    const upgraded = await relaunch(new Map(disk.files));
    expect(upgraded.drafts[targetKey]?.text).toBe(`${message.text}\n\nFollow-up`);

    // An older build reads only drafts.json, still holding the source text, and saves an edit.
    const legacy = JSON.stringify({
      schemaVersion: 1,
      drafts: { [sourceKey]: { text: "Edited after downgrade", attachments: [] } },
    });
    const downgraded = new Map(disk.files);
    await inRelaunchedProcess(downgraded, async () => {
      await writeFileAtomically(new disk.File(DRAFTS_URI) as never, legacy);
      downgraded.clear();
      for (const [uri, text] of disk.files) downgraded.set(uri, text);
    });
    expect(downgraded.has(commit)).toBe(true);

    const reupgraded = await relaunch(downgraded, { drain: true });
    expect(reupgraded.drafts[sourceKey]?.text).toBe("Edited after downgrade");
    expect(reupgraded.drafts[targetKey]).toBeUndefined();
    // The copy the older build never saw is kept beside it, and no later write removes it.
    expect(archiveContents(reupgraded.files)).toEqual([confirmed]);
    const later = await relaunch(reupgraded.files, { edit: [sourceKey, "Edited again"] });
    expect(archiveContents(later.files)).toEqual([confirmed]);
    expect((await relaunch(later.files)).drafts[sourceKey]?.text).toBe("Edited again");

    const move = disk.File.prototype.moveSync;
    const second = await inRelaunchedProcess(reupgraded.files, async (fresh) => {
      await fresh.waitForComposerDraftsLoaded();
      const spy = vi.spyOn(disk.File.prototype, "moveSync").mockImplementation(function (
        this: InstanceType<typeof disk.File>,
        destination,
        options,
      ) {
        if (destination.uri === DRAFTS_URI) throw new Error("rename failed again");
        return move.call(this, destination, options);
      });
      try {
        fresh.setComposerDraftText(sourceKey, "First save after re-upgrade");
        await fresh.flushComposerDrafts();
        fresh.setComposerDraftText(sourceKey, "Second confirmed revision");
        await fresh.flushComposerDrafts();
      } finally {
        spy.mockRestore();
      }
      return new Map(disk.files);
    });
    const secondConfirmed = [...second.values()].find((text) =>
      text.includes("Second confirmed revision"),
    )!;
    expect(secondConfirmed).not.toBe(confirmed);
    second.set(
      DRAFTS_URI,
      legacy.replace("Edited after downgrade", "Edited after second downgrade"),
    );
    const upgradedAgain = await relaunch(second);
    expect(upgradedAgain.drafts[sourceKey]?.text).toBe("Edited after second downgrade");
    expect(archiveContents(upgradedAgain.files)).toEqual([confirmed, secondConfirmed]);
    for (const [uri, contents] of reupgraded.files) {
      if (uri.endsWith(".preserved")) expect(upgradedAgain.files.get(uri)).toBe(contents);
    }
  });

  it("promotes proven descendants and keeps older and newer independent commits", async () => {
    const { sourceKey } = keysOf(failedMessage("competing-commits"));
    await seed({ [sourceKey]: { text: "Primary", attachments: [] } });
    const primary = disk.files.get(DRAFTS_URI)!;
    composerDrafts.setComposerDraftText(sourceKey, "Proven child");
    await composerDrafts.flushComposerDrafts();
    const child = disk.files.get(DRAFTS_URI)!;
    composerDrafts.setComposerDraftText(sourceKey, "Proven grandchild");
    await composerDrafts.flushComposerDrafts();
    const grandchild = disk.files.get(DRAFTS_URI)!;
    const generation = (contents: string) =>
      (JSON.parse(contents) as { commitGeneration: number }).commitGeneration;
    const attach = fileAttachment("independent");
    const independent = (commitGeneration: number, text: string) =>
      JSON.stringify({
        schemaVersion: 1,
        commitGeneration,
        drafts: { [sourceKey]: { text, attachments: [attach] } },
      });
    const older = independent(generation(primary), "Independent older commit");
    const newer = independent(generation(grandchild) + 1, "Independent newer commit");
    const files = new Map([
      [DRAFTS_URI, primary],
      [commitUri(generation(primary)), older],
      [commitUri(generation(child)), child],
      [commitUri(generation(grandchild)), grandchild],
      [commitUri(generation(newer)), newer],
    ]);
    const reloaded = await relaunch(files, { edit: ["other", "Another save"] });
    expect(reloaded.drafts[sourceKey]?.text).toBe("Proven grandchild");
    expect(archiveContents(reloaded.files)).toEqual(expect.arrayContaining([older, newer]));
    expect([...reloaded.files.values()]).not.toContain(child);
    const restarted = await relaunch(reloaded.files);
    expect(restarted.drafts[sourceKey]?.text).toBe("Proven grandchild");
    expect(archiveContents(restarted.files)).toEqual(archiveContents(reloaded.files));
    await inRelaunchedProcess(restarted.files, async (fresh) => {
      await fresh.releaseUnusedComposerAttachmentFiles([attach]);
      expect(harness.removePersistedFile).not.toHaveBeenCalled();
    });
  });

  it("keeps an older-format commit with unprovable ordering and reports the conflict", async () => {
    const { sourceKey } = keysOf(failedMessage("unstamped-primary"));
    const legacy = JSON.stringify({
      schemaVersion: 1,
      drafts: { [sourceKey]: { text: "Older app draft", attachments: [] } },
    });
    const unstampedCommit = JSON.stringify({
      schemaVersion: 1,
      commitGeneration: 1,
      drafts: { [sourceKey]: { text: "Earlier recovery protocol", attachments: [] } },
    });
    const reloaded = await relaunch(
      new Map([
        [DRAFTS_URI, legacy],
        [commitUri(1), unstampedCommit],
      ]),
    );
    expect(reloaded.drafts[sourceKey]?.text).toBe("Older app draft");
    expect(archiveContents(reloaded.files)).toEqual([unstampedCommit]);
    expect(Alert.alert).toHaveBeenCalledOnce();
    expect(vi.mocked(Alert.alert).mock.calls[0]?.[1]).toContain(".preserved");
  });

  it("keeps the only confirmed copy through a failed read and loads it on retry", async () => {
    const message = failedMessage("transient-read");
    const { targetKey } = keysOf(message);
    await seed({ [targetKey]: { text: message.text, attachments: [] } });
    const confirmed = disk.files.get(DRAFTS_URI)!;
    const generation = (JSON.parse(confirmed) as { commitGeneration: number }).commitGeneration;
    const files = new Map([[commitUri(generation), confirmed]]);
    await inRelaunchedProcess(files, async (fresh) => {
      const text = disk.File.prototype.text;
      const failRead = vi
        .spyOn(disk.File.prototype, "text")
        .mockImplementationOnce(() => Promise.reject(new Error("temporary I/O error")));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        await expect(fresh.waitForComposerDraftsLoaded()).rejects.toThrow("read failed");
      } finally {
        failRead.mockRestore();
        warn.mockRestore();
      }
      expect(disk.File.prototype.text).toBe(text);
      expect([...disk.files.entries()]).toEqual([[commitUri(generation), confirmed]]);
      await fresh.waitForComposerDraftsLoaded();
      expect(fresh.getComposerDraftSnapshot(targetKey).text).toBe(message.text);
    });
  });

  it("treats an Android copy whose source could not be deleted as committed", async () => {
    const message = failedMessage("android-copy-delete");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const move = vi.spyOn(disk.File.prototype, "moveSync").mockImplementationOnce(function (
      this: InstanceType<typeof disk.File>,
      destination,
    ) {
      disk.files.set(destination.uri, disk.files.get(this.uri)!);
      throw new Error("Failed to delete source after move");
    });
    try {
      expect(await recoverFailedThreadDraft(message)).toBe(true);
    } finally {
      move.mockRestore();
    }
    // The failed screen's editor still mirrors the moved text, but the source draft is empty.
    expect(appAtomRegistry.get(composerDrafts.composerDraftsAtom)[sourceKey]).toBeUndefined();
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(
      `${message.text}\n\nFollow-up`,
    );
    expect([...disk.files.keys()]).toEqual([DRAFTS_URI]);
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[targetKey]?.text).toBe(`${message.text}\n\nFollow-up`);
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
  });

  it("rejects an equal-length collision and leaves the independent commit intact", async () => {
    const message = failedMessage("android-copy-collision");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const before = disk.files.get(DRAFTS_URI);
    let collision: readonly [string, string] | undefined;
    const move = vi.spyOn(disk.File.prototype, "moveSync").mockImplementationOnce(function (
      this: InstanceType<typeof disk.File>,
      destination,
    ) {
      const staged = disk.files.get(this.uri)!;
      const competing = staged.replace("Follow-up", "Elsewhere");
      expect(competing).not.toBe(staged);
      expect(competing).toHaveLength(staged.length);
      collision = [destination.uri, competing];
      disk.files.set(...collision);
      throw new Error("Destination already exists");
    });
    try {
      await expect(recoverFailedThreadDraft(message)).rejects.toThrow("operation write failed");
    } finally {
      move.mockRestore();
    }
    expect(composerDrafts.getComposerDraftSnapshot(sourceKey).text).toBe("Follow-up");
    expect([...disk.files.entries()]).toEqual([[DRAFTS_URI, before], collision]);
  });

  it("loads an older build's staged save when it died after removing the drafts file", async () => {
    const legacy = (text: string) =>
      JSON.stringify({
        schemaVersion: 1,
        drafts: { "environment-1:legacy": { text, attachments: [] } },
      });
    // An older build's iOS move removed drafts.json and was killed before renaming its stage.
    const loaded = await relaunch(
      new Map([[`${DRAFTS_URI}.3.tmp`, legacy("Typed before upgrade")]]),
      {
        drain: true,
      },
    );
    expect(loaded.drafts["environment-1:legacy"]?.text).toBe("Typed before upgrade");
    expect(decode(loaded.files.get(DRAFTS_URI))["environment-1:legacy"]?.text).toBe(
      "Typed before upgrade",
    );

    // With the drafts file present, an older build's leftover stage was never installed.
    const kept = await relaunch(
      new Map([
        [DRAFTS_URI, legacy("Installed")],
        [`${DRAFTS_URI}.4.tmp`, legacy("Never installed")],
      ]),
    );
    expect(kept.drafts["environment-1:legacy"]?.text).toBe("Installed");
    expect([...kept.files.keys()]).toEqual([DRAFTS_URI]);

    // If installing that stage fails, it still loads and stays on disk for the next launch.
    const stage = `${DRAFTS_URI}.3.tmp`;
    const failed = await inRelaunchedProcess(
      new Map([[stage, legacy("Typed before upgrade")]]),
      async (fresh) => {
        const move = vi.spyOn(disk.File.prototype, "moveSync").mockImplementation(() => {
          throw new Error("rename failed");
        });
        try {
          await fresh.waitForComposerDraftsLoaded();
        } finally {
          move.mockRestore();
        }
        return {
          text: fresh.getComposerDraftSnapshot("environment-1:legacy").text,
          files: new Map(disk.files),
        };
      },
    );
    expect(failed.text).toBe("Typed before upgrade");
    expect([...failed.files.keys()]).toEqual([stage]);
  });

  it("reports a cut-short Android copy as failed and leaves nothing of it to load", async () => {
    const message = failedMessage("android-torn-copy");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const before = disk.files.get(DRAFTS_URI);
    const move = vi.spyOn(disk.File.prototype, "moveSync").mockImplementationOnce(function (
      this: InstanceType<typeof disk.File>,
      destination,
    ) {
      disk.files.set(destination.uri, disk.files.get(this.uri)!.slice(0, 10));
      throw new Error("No space left on device");
    });
    try {
      await expect(recoverFailedThreadDraft(message)).rejects.toThrow("operation write failed");
    } finally {
      move.mockRestore();
    }
    expect(composerDrafts.getComposerDraftSnapshot(sourceKey).text).toBe("Follow-up");
    expect([...disk.files.entries()]).toEqual([[DRAFTS_URI, before]]);
  });
});
