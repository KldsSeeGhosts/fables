import type { File } from "expo-file-system";

let tempFileSequence = 0;
// Staging names carry this process's start so recovery can tell a dead process's files from live ones.
const processStartedAt = Date.now();

export interface StagedFile {
  /** Replaces the destination with the staged contents. Throws, and discards the staged file, on failure. */
  readonly install: () => void;
  readonly discard: () => void;
}

function discardQuietly(temp: File): void {
  try {
    if (temp.exists) temp.delete();
  } catch {}
}

/**
 * Writes contents beside `file` without touching it, so a caller can check that what it wrote is
 * still wanted before installing it. Uses distinct staging files for concurrent writes.
 */
export async function stageFileAtomically(file: File, contents: string): Promise<StagedFile> {
  const { File: FileConstructor } = await import("expo-file-system");
  tempFileSequence += 1;
  const temp = new FileConstructor(
    file.parentDirectory,
    `${file.name}.${processStartedAt}.${tempFileSequence}.tmp`,
  );
  try {
    temp.create({ intermediates: true, overwrite: true });
    await temp.write(contents);
  } catch (error) {
    discardQuietly(temp);
    throw error;
  }
  return {
    install: () => {
      try {
        temp.moveSync(file, { overwrite: true });
      } catch (error) {
        discardQuietly(temp);
        throw error;
      }
    },
    discard: () => discardQuietly(temp),
  };
}

export async function writeFileAtomically(file: File, contents: string): Promise<void> {
  (await stageFileAtomically(file, contents)).install();
}

function stagedFileOrder(file: File, name: string): readonly [number, number] | null {
  const match = new RegExp(`^${escapeRegExp(file.name)}\\.(\\d+)\\.(\\d+)\\.tmp$`).exec(name);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Overwriting moves remove the destination before renaming the staged file over it, so a process
 * killed between the two leaves only the staged file. When `file` is missing, installs the newest
 * staged file an earlier process left that `isValid` accepts. Staged files of earlier processes
 * are removed either way; this process's own are left to their writers.
 */
export async function recoverInterruptedFileReplacement(
  file: File,
  isValid: (contents: string) => boolean,
): Promise<void> {
  const { File: FileConstructor } = await import("expo-file-system");
  const staged = file.parentDirectory
    .list()
    .flatMap((entry) => {
      if (!(entry instanceof FileConstructor)) return [];
      const order = stagedFileOrder(file, entry.name);
      return order && order[0] < processStartedAt ? [{ entry, order }] : [];
    })
    .sort((a, b) => b.order[0] - a.order[0] || b.order[1] - a.order[1]);
  let recovered = file.exists;
  for (const { entry } of staged) {
    if (!recovered) {
      try {
        if (isValid(await entry.text())) {
          entry.moveSync(file, { overwrite: false });
          recovered = true;
          continue;
        }
      } catch {}
    }
    discardQuietly(entry);
  }
}
