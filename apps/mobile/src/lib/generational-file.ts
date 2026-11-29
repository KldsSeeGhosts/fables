import type { File } from "expo-file-system";

/**
 * Expo's overwriting move is not crash-safe, so a write commits as `<name>.<generation>.commit`
 * before replacing the primary file. Builds without commits write only the primary, so
 * generation numbers alone cannot order copies across downgrades.
 */
/** Thrown when no copy can be used, or a copy that may be newest could not be read or understood. */
export const UNREADABLE: unique symbol = Symbol("generational-file.unreadable");

/**
 * How the caller reads one copy. `torn` is a cut-short copy, which only an interrupted or failed
 * move leaves, so it was never confirmed. `foreign` is complete but not understood (a newer
 * version), and is never deleted or replaced.
 */
export type GenerationalContents =
  | {
      readonly kind: "valid";
      readonly generation: number | null;
      readonly base: string | null;
      readonly parent: string | null;
    }
  | { readonly kind: "torn" }
  | { readonly kind: "foreign" };

interface PendingGeneration {
  readonly generation: number;
  readonly contents: string;
}

interface GenerationRevision {
  readonly fingerprint: string;
  readonly pending: PendingGeneration | null;
}

export interface GenerationalFileState {
  readonly contents: string | null;
  readonly generation: number;
  readonly base: string;
  readonly revision: GenerationRevision | null;
  readonly conflicts: ReadonlyArray<{ readonly name: string; readonly contents: string | null }>;
}

export interface StagedGeneration {
  /** Makes the staged contents durable. A null base means promotion to the primary failed. */
  readonly commit: () => { readonly base: string | null; readonly revision: GenerationRevision };
  readonly discard: () => void;
}

const ABSENT = "absent";

/** Identifies contents well enough to tell whether another writer replaced them. */
function fingerprintContents(contents: string): string {
  // cyrb53
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < contents.length; index += 1) {
    const code = contents.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${contents.length}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}

function deleteQuietly(file: File): void {
  try {
    if (file.exists) file.delete();
  } catch {}
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function commitFileName(file: File, generation: number): string {
  return `${file.name}.${generation}.commit`;
}

function parseSibling(file: File, name: string) {
  const prefix = `^${escapeRegExp(file.name)}\\.`;
  const commit = new RegExp(`${prefix}(\\d+)\\.commit$`).exec(name);
  if (commit) return { kind: "commit" as const, generation: Number(commit[1]) };
  const preserved = new RegExp(`${prefix}(\\d+)(?:\\.\\d+)?\\.preserved$`).exec(name);
  if (preserved) return { kind: "preserved" as const, generation: Number(preserved[1]) };
  const staged = new RegExp(`${prefix}(\\d+)\\.[a-z0-9]+\\.tmp$`).exec(name);
  if (staged) return { kind: "staged" as const, generation: Number(staged[1]) };
  // Staging names written by earlier app versions.
  return new RegExp(`${prefix}.+\\.tmp$`).test(name)
    ? { kind: "staged" as const, generation: null }
    : null;
}

type FileClass = typeof import("expo-file-system").File;

function siblings(file: File, FileConstructor: FileClass) {
  return file.parentDirectory.list().flatMap((entry) => {
    if (!(entry instanceof FileConstructor)) return [];
    const parsed = parseSibling(file, entry.name);
    return parsed ? [{ entry, ...parsed }] : [];
  });
}

type ValidCopy = {
  readonly entry: File;
  readonly contents: string;
  readonly fingerprint: string;
  readonly description: Extract<GenerationalContents, { kind: "valid" }>;
};

type CommitCopy = ValidCopy & { readonly generation: number };

function readTextSync(file: File): string | null {
  try {
    return file.exists ? file.textSync() : null;
  } catch {
    return null;
  }
}

function promoteCommit(
  file: File,
  committed: File,
  contents: string,
  FileConstructor: FileClass,
): boolean {
  // A failed overwriting move can remove both participants. Move a copy and keep the receipt.
  const candidate = new FileConstructor(file.parentDirectory, `${committed.name}.promotion.tmp`);
  try {
    committed.copySync(candidate, { overwrite: true });
    candidate.moveSync(file, { overwrite: true });
  } catch {
    if (readTextSync(file) !== contents) return false;
  } finally {
    if (candidate.uri !== file.uri) deleteQuietly(candidate);
  }
  deleteQuietly(committed);
  return true;
}

function preserveCommit(file: File, copy: CommitCopy, FileConstructor: FileClass): string {
  let suffix = 1;
  const destination = () =>
    new FileConstructor(
      file.parentDirectory,
      `${file.name}.${copy.generation}.${suffix}.preserved`,
    );
  let archive = destination();
  while (archive.exists) {
    suffix += 1;
    archive = destination();
  }
  const sourceName = copy.entry.name;
  try {
    copy.entry.copySync(archive, { overwrite: false });
  } catch {
    if (readTextSync(archive) !== copy.contents) return sourceName;
  }
  deleteQuietly(copy.entry);
  return archive.name;
}

/** Loads one working copy and retains independent revisions under collision-safe names. */
export async function loadGenerationalFile(
  file: File,
  describe: (contents: string) => GenerationalContents,
): Promise<GenerationalFileState> {
  const { File: FileConstructor } = await import("expo-file-system");
  const entries = siblings(file, FileConstructor);
  const read = async (entry: File, expected: number | null): Promise<ValidCopy | null> => {
    const contents = await entry.text();
    const description = describe(contents);
    if (description.kind === "torn") return null;
    if (
      description.kind === "foreign" ||
      (expected !== null && description.generation !== expected)
    ) {
      throw UNREADABLE;
    }
    return { entry, contents, description, fingerprint: fingerprintContents(contents) };
  };

  const fileExists = file.exists;
  let primary = fileExists ? await read(file, null) : null;
  let generation = primary?.description.generation ?? 0;
  const commits: CommitCopy[] = [];
  const cleanup: File[] = [];
  const conflicts: Array<{ name: string; contents: string | null }> = [];
  const legacyStaged: File[] = [];
  for (const sibling of entries) {
    generation = Math.max(generation, sibling.generation ?? 0);
    if (sibling.kind === "staged") {
      if (sibling.generation === null) legacyStaged.push(sibling.entry);
      else cleanup.push(sibling.entry);
    } else if (sibling.kind === "preserved") {
      // The working copy is independent of the archive. A temporarily unreadable archive still
      // appears in the conflict alert and keeps its attachments from being swept.
      const contents = await sibling.entry.text().catch(() => null);
      conflicts.push({ name: sibling.entry.name, contents });
    } else {
      const copy = await read(sibling.entry, sibling.generation);
      if (copy === null || copy.contents === primary?.contents) cleanup.push(sibling.entry);
      else commits.push({ ...copy, generation: sibling.generation });
    }
  }
  commits.sort((a, b) => a.generation - b.generation);
  // Older builds moved their stage over the file, which iOS does by removing the file first.
  // Killed in between, the stage is the only copy.
  const legacyCopies: ValidCopy[] = [];
  for (const entry of legacyStaged) {
    const copy =
      fileExists || commits.length > 0 ? null : await read(entry, null).catch(() => undefined);
    if (copy === undefined) continue;
    if (copy === null) cleanup.push(entry);
    else legacyCopies.push(copy);
  }
  const legacy = legacyCopies.pop();
  for (const copy of legacyCopies) {
    conflicts.push({
      name: preserveCommit(file, { ...copy, generation: 0 }, FileConstructor),
      contents: copy.contents,
    });
  }
  if (legacy !== undefined && promoteCommit(file, legacy.entry, legacy.contents, FileConstructor)) {
    primary = legacy;
  }

  const copies = primary === null ? commits : [primary, ...commits];
  const byFingerprint = new Map<string, ValidCopy | null>();
  for (const copy of copies) {
    // If the fingerprint itself is ambiguous, it cannot establish ancestry.
    byFingerprint.set(copy.fingerprint, byFingerprint.has(copy.fingerprint) ? null : copy);
  }
  const superseded = new Set<ValidCopy>();
  const fromPrimary = new Set<ValidCopy>(primary === null ? [] : [primary]);
  for (const copy of copies) {
    const writtenGeneration = copy.description.generation;
    if (writtenGeneration === null) continue;
    for (const fingerprint of [copy.description.base, copy.description.parent]) {
      if (fingerprint === null) continue;
      const parent = byFingerprint.get(fingerprint);
      if (!parent || (parent.description.generation ?? 0) >= writtenGeneration) continue;
      superseded.add(parent);
      if (fromPrimary.has(parent)) fromPrimary.add(copy);
    }
  }
  const heads = commits.filter((copy) => !superseded.has(copy));
  const selectedCommit = heads.findLast((copy) => primary === null || fromPrimary.has(copy));
  // An unpromoted legacy copy stays on disk until a write lands, so the next launch still has it.
  const active = selectedCommit ?? primary ?? legacy ?? null;
  if (active === null && fileExists) throw UNREADABLE;

  for (const copy of heads) {
    if (copy === active) continue;
    conflicts.push({ name: preserveCommit(file, copy, FileConstructor), contents: copy.contents });
  }
  let base = primary?.fingerprint ?? ABSENT;
  let pending: PendingGeneration | null = null;
  if (selectedCommit !== undefined) {
    if (promoteCommit(file, selectedCommit.entry, selectedCommit.contents, FileConstructor)) {
      base = selectedCommit.fingerprint;
    } else {
      pending = { generation: selectedCommit.generation, contents: selectedCommit.contents };
    }
  }
  for (const copy of superseded) if (copy !== primary) cleanup.push(copy.entry);
  for (const entry of cleanup) deleteQuietly(entry);
  return {
    contents: active?.contents ?? null,
    generation,
    base,
    revision: active === null ? null : { fingerprint: active.fingerprint, pending },
    conflicts,
  };
}

/** Writes `contents`, which must record `generation`, beside `file` without changing what readers see. */
export async function stageGeneration(
  file: File,
  generation: number,
  contents: string,
  previous: PendingGeneration | null,
  describe: (contents: string) => GenerationalContents,
): Promise<StagedGeneration> {
  const { File: FileConstructor } = await import("expo-file-system");
  const random = Math.random().toString(36).slice(2, 10) || "0";
  const staged = new FileConstructor(
    file.parentDirectory,
    `${file.name}.${generation}.${random}.tmp`,
  );
  try {
    staged.create({ intermediates: true, overwrite: true });
    await staged.write(contents);
  } catch (error) {
    deleteQuietly(staged);
    throw error;
  }
  return {
    commit: () => {
      const committed = new FileConstructor(file.parentDirectory, commitFileName(file, generation));
      try {
        staged.moveSync(committed, { overwrite: false });
      } catch (error) {
        // Android may finish copying and then fail to delete the staged file.
        const copied = readTextSync(committed);
        if (copied !== contents) {
          if (copied !== null && contents.startsWith(copied) && describe(copied).kind === "torn") {
            deleteQuietly(committed);
          }
          if (staged.uri !== committed.uri) deleteQuietly(staged);
          throw error;
        }
        if (staged.uri !== committed.uri) deleteQuietly(staged);
      }
      const fingerprint = fingerprintContents(contents);
      const base = promoteCommit(file, committed, contents, FileConstructor) ? fingerprint : null;
      if (previous !== null) {
        const prior = new FileConstructor(
          file.parentDirectory,
          commitFileName(file, previous.generation),
        );
        if (readTextSync(prior) === previous.contents) deleteQuietly(prior);
      }
      return {
        base,
        revision: { fingerprint, pending: base === null ? { generation, contents } : null },
      };
    },
    discard: () => deleteQuietly(staged),
  };
}
