import type { File } from "expo-file-system";

/**
 * Overwriting moves are not crash-safe (expo removes the destination first), so a write commits by
 * renaming its staged file to the unused `<name>.<generation>.commit`; readers take the valid copy
 * with the highest generation, recorded in the contents. Staged files are never read. One writer.
 */
/** Thrown when `file` was read but neither it nor any commit holds valid contents. */
export const UNREADABLE: unique symbol = Symbol("generational-file.unreadable");

export interface GenerationalFileState {
  /** Newest valid contents, or null when there is no file. */
  readonly contents: string | null;
  /** Highest generation seen on disk; the next write must use a larger one. */
  readonly generation: number;
}

export interface StagedGeneration {
  /** Makes the staged contents current. Throws, leaving the previous state current, on failure. */
  readonly commit: () => void;
  readonly discard: () => void;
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
  // Includes staging names written by earlier app versions.
  return new RegExp(`${prefix}.+\\.tmp$`).test(name) ? { kind: "staged" as const } : null;
}

type FileClass = typeof import("expo-file-system").File;

function siblings(file: File, FileConstructor: FileClass) {
  return file.parentDirectory.list().flatMap((entry) => {
    if (!(entry instanceof FileConstructor)) return [];
    const parsed = parseSibling(file, entry.name);
    return parsed ? [{ entry, ...parsed }] : [];
  });
}

function removeCommitsBelow(entries: ReturnType<typeof siblings>, generation: number): void {
  for (const sibling of entries) {
    if (sibling.kind === "commit" && sibling.generation < generation) deleteQuietly(sibling.entry);
  }
}

/**
 * Reads the newest valid copy, promoting a leftover commit over `file`, and deletes staged and
 * superseded files but never `file`. If `file` exists and no copy is valid, rethrows its read
 * error or throws `UNREADABLE`, so callers never replace what they could not read. Call before
 * this process writes.
 */
export async function loadGenerationalFile(
  file: File,
  generationOf: (contents: string) => number | null,
): Promise<GenerationalFileState> {
  const { File: FileConstructor } = await import("expo-file-system");
  const entries = siblings(file, FileConstructor);
  let highest = 0;
  let best: { contents: string; generation: number; commit: File | null } | null = null;
  let fileReadError: unknown = null;
  const read = async (candidate: File, expected: number | null) => {
    try {
      const contents = await candidate.text();
      const generation = generationOf(contents);
      if (generation === null || (expected !== null && generation !== expected)) return false;
      highest = Math.max(highest, generation);
      // A tie means `file` already holds that commit.
      if (best === null || generation > best.generation) {
        best = { contents, generation, commit: expected === null ? null : candidate };
      }
      return true;
    } catch (error) {
      if (expected === null) fileReadError = error;
      return false;
    }
  };
  const fileExists = file.exists;
  if (fileExists) await read(file, null);
  for (const sibling of entries) {
    if (sibling.kind === "staged") {
      deleteQuietly(sibling.entry);
      continue;
    }
    highest = Math.max(highest, sibling.generation);
    if (!(await read(sibling.entry, sibling.generation))) deleteQuietly(sibling.entry);
  }
  const chosen = best as { contents: string; generation: number; commit: File | null } | null;
  if (chosen === null) {
    if (fileExists) throw fileReadError ?? UNREADABLE;
    return { contents: null, generation: highest };
  }
  if (chosen.commit !== null) {
    try {
      chosen.commit.moveSync(file, { overwrite: true });
    } catch {
      // The commit stays the newest candidate; the next load or write promotes it again.
    }
  }
  removeCommitsBelow(siblings(file, FileConstructor), chosen.generation);
  return { contents: chosen.contents, generation: highest };
}

/** Writes `contents`, which must record `generation`, beside `file` without changing what readers see. */
export async function stageGeneration(
  file: File,
  generation: number,
  contents: string,
): Promise<StagedGeneration> {
  const { File: FileConstructor } = await import("expo-file-system");
  const random = Math.random().toString(36).slice(2, 10);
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
        deleteQuietly(staged);
        throw error;
      }
      try {
        committed.moveSync(file, { overwrite: true });
      } catch {
        // Durable already: the commit outranks `file` until a later write or load replaces it.
        return;
      }
      try {
        removeCommitsBelow(siblings(file, FileConstructor), generation);
      } catch {}
    },
    discard: () => deleteQuietly(staged),
  };
}
