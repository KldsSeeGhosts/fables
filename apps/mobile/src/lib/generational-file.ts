import type { File } from "expo-file-system";

/**
 * Expo's overwriting move is not crash-safe, so a write commits as `<name>.<generation>.commit`
 * and readers take the newest valid copy. Builds without commits write only `file`; each commit
 * records the fingerprint of the `file` it replaces, so a later write by such a build wins.
 */
/** Thrown when no copy can be used, or a copy that may be newest could not be read or understood. */
export const UNREADABLE: unique symbol = Symbol("generational-file.unreadable");

/**
 * How the caller reads one copy. `torn` is a cut-short copy, which only an interrupted or failed
 * move leaves, so it was never confirmed. `foreign` is complete but not understood (a newer
 * version), and is never deleted or replaced.
 */
export type GenerationalContents =
  | { readonly kind: "valid"; readonly generation: number | null; readonly base: string | null }
  | { readonly kind: "torn" }
  | { readonly kind: "foreign" };

export interface GenerationalFileState {
  /** Newest valid contents, or null when there is no file. */
  readonly contents: string | null;
  /** Highest generation seen on disk; the next write must use a larger one. */
  readonly generation: number;
  /** Fingerprint of what `file` holds now; the next commit records it as its base. */
  readonly base: string;
}

export interface StagedGeneration {
  /**
   * Makes the staged contents current. Throws, leaving the previous state current, on failure.
   * Returns the new fingerprint of `file`, or null when the commit still waits beside it.
   */
  readonly commit: () => string | null;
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

function removeCommitsUpTo(entries: ReturnType<typeof siblings>, generation: number): void {
  for (const sibling of entries) {
    if (sibling.kind === "commit" && sibling.generation <= generation) {
      deleteQuietly(sibling.entry);
    }
  }
}

type ReadCopy =
  | { readonly kind: "valid"; readonly contents: string; readonly description: ValidContents }
  | { readonly kind: "torn" }
  | { readonly kind: "foreign" };
type ValidContents = Extract<GenerationalContents, { kind: "valid" }>;

/**
 * Reads the newest valid copy, promoting a leftover commit over `file`, and deletes staged,
 * torn and superseded copies. Nothing that might be the newest confirmed copy is deleted or
 * replaced: a read error rethrows and a foreign copy throws `UNREADABLE`, so a later load can
 * retry. Call before this process writes.
 */
export async function loadGenerationalFile(
  file: File,
  describe: (contents: string) => GenerationalContents,
): Promise<GenerationalFileState> {
  const { File: FileConstructor } = await import("expo-file-system");
  const entries = siblings(file, FileConstructor);
  const read = async (candidate: File, expected: number | null): Promise<ReadCopy> => {
    // A read error propagates: the copy may be the only confirmed one.
    const contents = await candidate.text();
    const description = describe(contents);
    if (description.kind !== "valid") return description;
    if (expected !== null && description.generation !== expected) return { kind: "foreign" };
    return { kind: "valid", contents, description };
  };

  const fileExists = file.exists;
  const current = fileExists ? await read(file, null) : null;
  if (current?.kind === "foreign") throw UNREADABLE;
  const fileGeneration = current?.kind === "valid" ? current.description.generation : null;
  let highest = 0;
  const commits = entries
    .flatMap((sibling) => (sibling.kind === "commit" ? [sibling] : []))
    .sort((a, b) => b.generation - a.generation);
  let newest: { contents: string; generation: number; base: string | null; entry: File } | null =
    null;
  for (const sibling of commits) {
    highest = Math.max(highest, sibling.generation);
    // Superseded by a newer copy, so never read; removed below.
    if (newest !== null || (fileGeneration !== null && sibling.generation <= fileGeneration)) {
      continue;
    }
    const copy = await read(sibling.entry, sibling.generation);
    if (copy.kind === "foreign") throw UNREADABLE;
    if (copy.kind === "torn") {
      deleteQuietly(sibling.entry);
      continue;
    }
    newest = {
      contents: copy.contents,
      generation: sibling.generation,
      base: copy.description.base,
      entry: sibling.entry,
    };
  }

  for (const sibling of entries) if (sibling.kind === "staged") deleteQuietly(sibling.entry);

  const fileCopy = current?.kind === "valid" ? current : null;
  if (fileCopy?.description.generation != null) {
    highest = Math.max(highest, fileCopy.description.generation);
  }
  const keepFile = (copy: NonNullable<typeof fileCopy>): GenerationalFileState => {
    removeCommitsUpTo(siblings(file, FileConstructor), copy.description.generation ?? highest);
    return {
      contents: copy.contents,
      generation: highest,
      base: fingerprintContents(copy.contents),
    };
  };

  if (newest === null) {
    if (fileCopy !== null) return keepFile(fileCopy);
    // Only a torn `file` is left, and nothing confirmed replaces it.
    if (fileExists) throw UNREADABLE;
    return { contents: null, generation: highest, base: ABSENT };
  }
  if (fileCopy !== null) {
    if (fileGeneration !== null && fileGeneration >= newest.generation) return keepFile(fileCopy);
    if (fileGeneration === null && newest.base !== fingerprintContents(fileCopy.contents)) {
      // An older build wrote `file` after this commit; keep the commit beside it, never read again.
      newest.entry.moveSync(
        new FileConstructor(file.parentDirectory, `${file.name}.${newest.generation}.preserved`),
        { overwrite: true },
      );
      console.warn(
        `[generational-file] kept ${file.name} written by an older app version; the newer copy is saved as ${file.name}.${newest.generation}.preserved`,
      );
      return keepFile(fileCopy);
    }
  }
  let base = fileExists ? (fileCopy ? fingerprintContents(fileCopy.contents) : null) : ABSENT;
  try {
    newest.entry.moveSync(file, { overwrite: true });
    base = fingerprintContents(newest.contents);
    removeCommitsUpTo(siblings(file, FileConstructor), newest.generation);
  } catch {
    // The commit stays the newest candidate; the next load or write promotes it again.
    for (const sibling of siblings(file, FileConstructor)) {
      if (sibling.kind === "commit" && sibling.generation < newest.generation) {
        deleteQuietly(sibling.entry);
      }
    }
  }
  return { contents: newest.contents, generation: highest, base: base ?? ABSENT };
}

/** Writes `contents`, which must record `generation`, beside `file` without changing what readers see. */
export async function stageGeneration(
  file: File,
  generation: number,
  contents: string,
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
        // Android falls back to copy then delete; a complete copy whose source survived committed.
        if (!(committed.exists && staged.exists && committed.size === staged.size)) {
          try {
            if (committed.exists) committed.delete();
          } catch {
            // Leave the staged file too, so a load sees the move never finished.
            throw error;
          }
          deleteQuietly(staged);
          throw error;
        }
        deleteQuietly(staged);
      }
      try {
        committed.moveSync(file, { overwrite: true });
      } catch {
        // Durable already: the commit outranks `file` until a later write or load replaces it.
        return null;
      }
      try {
        removeCommitsUpTo(siblings(file, FileConstructor), generation - 1);
      } catch {}
      return fingerprintContents(contents);
    },
    discard: () => deleteQuietly(staged),
  };
}
