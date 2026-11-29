import {
  CommandId,
  ComposerContextId,
  EnvironmentId,
  MessageId,
  ThreadId,
} from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

/**
 * A drafts directory that keeps staged and committed files apart, like the device: a staged write
 * is invisible to a relaunch until it is moved over the committed file, and an overwriting move
 * removes the destination before renaming, as expo-file-system does on iOS.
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
    create() {
      files.set(this.uri, "");
    }
    async write(text: string) {
      await hooks.onWrite?.(this.uri);
      files.set(this.uri, text);
    }
    async text() {
      const text = files.get(this.uri);
      if (text === undefined) throw new Error(`missing ${this.uri}`);
      return text;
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
vi.mock("./thread-outbox", async () => {
  const { createThreadOutboxManager } = await import("./thread-outbox-manager");
  const { appAtomRegistry } = await import("./atom-registry");
  const manager = createThreadOutboxManager({
    registry: appAtomRegistry,
    storage: {
      load: async () => ({ messages: [], errors: [] }),
      write: async () => undefined,
      remove: async () => undefined,
    },
  });
  return {
    threadOutboxManager: manager,
    flushThreadOutbox: async () => undefined,
    confirmThreadOutboxMessageQueued: (message: never) => manager.confirmQueued(message),
    updateThreadOutboxMessage: (message: never, expectedRevision?: number) =>
      manager.update(message, expectedRevision),
    threadOutboxRevision: (messageId: never) => manager.revisionOf(messageId),
  };
});

import type { DraftComposerAttachment } from "../lib/composerImages";
import { appAtomRegistry } from "./atom-registry";
import { startComposerDraftOperation } from "./composerDraftOperations";
import { recoverFailedThreadDraft } from "./recover-failed-thread-draft";
import type { QueuedThreadMessage } from "./thread-outbox-model";
import * as composerDrafts from "./use-composer-drafts";

const DRAFTS_URI = "/documents/composer-drafts/drafts.json";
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

/** What a relaunch would read if the process were killed with the disk in this state. */
async function relaunch(files: ReadonlyMap<string, string>) {
  const live = new Map(disk.files);
  const installs = disk.hooks.installs.length;
  disk.files.clear();
  for (const [uri, text] of files) disk.files.set(uri, text);
  vi.resetModules();
  // The relaunched process starts after every staged file this test process wrote.
  const now = vi.spyOn(Date, "now").mockReturnValue(RELAUNCHED_AT);
  try {
    const fresh = await import("./use-composer-drafts");
    await fresh.waitForComposerDraftsLoaded();
    const { appAtomRegistry: freshRegistry } = await import("./atom-registry");
    return {
      drafts: freshRegistry.get(fresh.composerDraftsAtom),
      files: new Map(disk.files),
    };
  } finally {
    now.mockRestore();
    disk.files.clear();
    for (const [uri, text] of live) disk.files.set(uri, text);
    disk.hooks.installs.length = installs;
  }
}

beforeEach(() => {
  disk.files.clear();
  disk.hooks.onWrite = null;
  disk.hooks.afterRemove = null;
  disk.hooks.installs.length = 0;
  harness.removePersistedFile.mockClear();
});

afterEach(async () => {
  disk.hooks.onWrite = null;
  disk.hooks.afterRemove = null;
  await composerDrafts.flushComposerDrafts();
  appAtomRegistry.set(composerDrafts.composerDraftsAtom, {});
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
    expect(disk.hooks.installs).toEqual([]);
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(message.text);
    await composerDrafts.flushComposerDrafts();
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[targetKey]?.text).toBe(message.text);
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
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

  it("skips an unreadable staged file and drops an earlier process's leftovers", async () => {
    const message = failedMessage("staged-leftovers");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    const committed = disk.files.get(DRAFTS_URI)!;
    const staged = (order: string) => `/documents/composer-drafts/drafts.json.${order}.tmp`;
    // Gap crash: the older staged file is complete, the newer one was cut short.
    const gap = await relaunch(
      new Map([
        [staged("1000.1"), committed],
        [staged("2000.1"), '{"schemaVersion":1,"dra'],
      ]),
    );
    expect(gap.drafts[sourceKey]?.text).toBe("Follow-up");
    expect([...gap.files.keys()]).toEqual([DRAFTS_URI]);
    // With a committed file present, staged leftovers are never installed.
    const leftover = await relaunch(
      new Map([
        [DRAFTS_URI, committed],
        [staged("3000.1"), JSON.stringify({ schemaVersion: 1, drafts: {} })],
      ]),
    );
    expect(leftover.drafts[sourceKey]?.text).toBe("Follow-up");
    expect([...leftover.files.keys()]).toEqual([DRAFTS_URI]);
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
  it("moves a keyboard commit that reaches the hidden composer after recovery", async () => {
    const message = failedMessage("late-ime");
    const { sourceKey, targetKey } = keysOf(message);
    await seed({
      [targetKey]: { text: message.text, attachments: [] },
      [sourceKey]: { text: "Follow-up", attachments: [] },
    });
    await recoverFailedThreadDraft(message);
    composerDrafts.setComposerDraftText(sourceKey, "composed late");
    await composerDrafts.flushComposerDrafts();
    expect(composerDrafts.getComposerDraftSnapshot(sourceKey).text).toBe("");
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(
      `${message.text}\n\nFollow-up\n\ncomposed late`,
    );
    const reloaded = await relaunch(new Map(disk.files));
    expect(reloaded.drafts[targetKey]?.text).toContain("composed late");
    expect(reloaded.drafts[sourceKey]).toBeUndefined();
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
