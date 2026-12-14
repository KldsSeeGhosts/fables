// oxlint-disable effecttsgo/node-builtin-import -- the launcher must survive unloadable server versions, so it uses Node built-ins without Effect
// oxlint-disable effecttsgo/global-timers -- the launcher has no Effect runtime; its kill grace, lock retries and polls are plain timers
// The launcher must survive unloadable server versions; use Node built-ins without Effect.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { acquireServiceSelectionLock } from "./cloud/serviceSelectionLock.ts";
import { RESTORE_OOMD_WATCH_SCRIPT } from "./cloud/userManagerOom.ts";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import { isNoCopyOnWrite, markNoCopyOnWrite, setNoCopyOnWrite } from "./noCopyOnWrite.ts";

import type {
  PendingServiceUpdate,
  ServiceLauncherChildMessage,
  ServiceLauncherContext,
  ServiceLauncherParentMessage,
  ServiceState,
  ServiceUpdateRecord,
} from "./cloud/serviceProtocol.ts";
import {
  compareExactServiceVersions,
  decodeServiceLauncherChildMessage,
  isExactServiceVersion,
  parseLegacyServiceState,
  decodeServiceUnit,
  disabledServiceTask,
  encodeServiceTask,
  parseServiceState,
  serviceTaskIsDisabled,
  serviceUnitBaseDirOf,
  serviceUnitLogPathOf,
  SERVICE_ENV_FILE,
  SERVICE_LAUNCHER_LOCK_FILE,
  SERVICE_SERVING_LOCK_FILE,
  SERVICE_LAUNCHER_CONTEXT_ENV,
  SERVICE_LAUNCHER_PROTOCOL,
  SERVICE_STATE_FILE,
  SERVICE_RESTART_PENDING_FILE,
  SERVICE_STOP_MARKER_FILE,
  SERVICE_UNIT_ENV,
  systemdUnitDirectoryOf,
} from "./cloud/serviceProtocol.ts";
import {
  legacyOwnerStartedBeforeRecord,
  legacyOwnerStartTimeCommand,
} from "./legacyServerOwner.ts";

const HANDOFF_DELAY_MS = 2_000;
/**
 * Migrations count toward it and can scale with the database: tens of GB on a cold page cache
 * take minutes. A missed window rolls back the database, so the next attempt pays the same cost.
 */
const PREPARED_TIMEOUT_MS = 30 * 60_000;
const TERMINATE_GRACE_MS = 5_000;
// Keep SQLite startup and journaling from turning a full filesystem into a restart loop.
const MIN_SERVICE_START_FREE_BYTES = 64 * 1024 ** 2;
const DISK_SPACE_RETRY_MS = 30_000;
// A replacement started by a handoff waits up to two minutes for the stopping launcher.
const LOCK_RETRY_MS = 500;
const LOCK_ATTEMPTS = 240;
// Match contracts' SERVER_EXIT_CODE_STATE_DIR_OWNED without depending on Effect.
const STATE_DIR_OWNED_EXIT_CODE = 78;
const STATE_DIR_OWNER_POLL_MS = 30_000;

type TerminalStatus = "committed" | "rolled-back" | "failed";
type ChildRole = "active" | "trial";

interface ManagedChild {
  readonly version: string;
  role: ChildRole;
  readonly process: NodeChildProcess.ChildProcess;
}

const runtimePaths = (baseDir: string, version: string) => {
  const versionDir = NodePath.join(baseDir, "runtime", "versions", version);
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  const executableName = process.platform === "win32" ? "t3.exe" : "t3";
  return {
    versionDir,
    entryPath: NodePath.join(versionDir, executableName),
    sentinelPath: NodePath.join(versionDir, ".install-complete"),
  };
};

const runtimeSpawnArguments = (paths: ReturnType<typeof runtimePaths>) => ({
  command: paths.entryPath,
  args: ["serve"],
});

function isRegularFile(fd: number): boolean {
  try {
    return NodeFS.fstatSync(fd).isFile();
  } catch {
    return false;
  }
}

const MAX_PENDING_OUTPUT_BYTES = 8 * 1024 * 1024;

/**
 * Node writes to a regular file synchronously, so a server whose output is the log file freezes
 * while the filesystem stalls one append. It gets a pipe instead, drained here without backpressure;
 * output beyond the cap is dropped while a write is stuck.
 */
function appendOutput(source: NodeJS.ReadableStream, fd: number): void {
  let pending: Array<Buffer> = [];
  let pendingBytes = 0;
  let writing = false;
  const flush = (): void => {
    writing = pending.length > 0;
    if (!writing) return;
    const chunk = Buffer.concat(pending, pendingBytes);
    pending = [];
    pendingBytes = 0;
    // Best effort, like the launcher's own diagnostics: a failed append drops that output.
    NodeFS.write(fd, chunk, flush);
  };
  source.on("data", (chunk: Buffer) => {
    if (pendingBytes + chunk.length > MAX_PENDING_OUTPUT_BYTES) return;
    pending.push(chunk);
    pendingBytes += chunk.length;
    if (!writing) flush();
  });
}

/**
 * The unit or launch agent that `t3 service install` wrote. Its program names
 * the runtime that ran the install, and a remote update never replaces it, so
 * after a commit the launcher points it at the committed runtime. Otherwise the
 * next start lands on a runtime that nothing in the service state records.
 */
export interface ServiceUnit {
  readonly path: string;
  /** systemd and Task Scheduler keep a loaded copy; launchd re-reads the plist at bootstrap. */
  readonly reload: () => Promise<void>;
}

const SCHTASKS = () => windowsSystem32Path(process.env, "schtasks.exe");

const runSchtasks = (...args: ReadonlyArray<string>) =>
  NodeUtil.promisify(NodeChildProcess.execFile)(SCHTASKS(), args, {
    windowsHide: true,
    timeout: 30_000,
  });

/**
 * Registering replaces the task, so one the CLI disabled to keep the service stopped is
 * registered disabled. The caller holds the unit lease, as the CLI does to disable it.
 */
export async function registerServiceTask(
  unitPath: string,
  taskName: string,
  schtasks: (...args: ReadonlyArray<string>) => Promise<{ readonly stdout: string }> = runSchtasks,
): Promise<void> {
  const register = (xmlPath: string) => schtasks("/Create", "/XML", xmlPath, "/TN", taskName, "/F");
  const registered = await schtasks("/Query", "/TN", taskName, "/XML");
  if (!serviceTaskIsDisabled(registered.stdout)) {
    await register(unitPath);
    return;
  }
  const disabledPath = `${unitPath}.${process.pid}.disabled`;
  try {
    const unit = decodeServiceUnit(await NodeFSP.readFile(unitPath));
    await NodeFSP.writeFile(disabledPath, encodeServiceTask(disabledServiceTask(unit)));
    await register(disabledPath);
  } finally {
    await NodeFSP.rm(disabledPath, { force: true });
  }
}

// The manager's environment can differ from the one it gives services (environment.d).
async function readSystemdUnitDirectory(): Promise<string | undefined> {
  try {
    const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)(
      "busctl",
      [
        "--user",
        "--json=short",
        "get-property",
        "org.freedesktop.systemd1",
        "/org/freedesktop/systemd1",
        "org.freedesktop.systemd1.Manager",
        "UnitPath",
      ],
      { timeout: 5_000 },
    );
    const { data } = JSON.parse(stdout) as { readonly data?: unknown };
    return Array.isArray(data) && data.every((entry) => typeof entry === "string")
      ? systemdUnitDirectoryOf(data)
      : undefined;
  } catch {
    return undefined;
  }
}

async function serviceUnitFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): Promise<ServiceUnit | undefined> {
  const unitName = env[SERVICE_UNIT_ENV]?.trim();
  if (!unitName) return undefined;
  if (unitName.endsWith(".xml")) {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (!localAppData) return undefined;
    const path = NodePath.win32.join(localAppData, "t3code", unitName);
    const taskName = serviceTaskName(env.USERDOMAIN ?? "", env.USERNAME ?? "");
    return { path, reload: () => registerServiceTask(path, taskName) };
  }
  const home = env.HOME?.trim();
  if (!home) return undefined;
  if (unitName.endsWith(".plist")) {
    return {
      path: NodePath.join(home, "Library", "LaunchAgents", unitName),
      reload: () => Promise.resolve(),
    };
  }
  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  const unitDir =
    (await readSystemdUnitDirectory()) ??
    NodePath.join(
      xdgConfigHome && NodePath.isAbsolute(xdgConfigHome)
        ? xdgConfigHome
        : NodePath.join(home, ".config"),
      "systemd",
      "user",
    );
  return {
    path: NodePath.join(unitDir, unitName),
    reload: async () => {
      await new Promise<void>((resolve, reject) => {
        NodeChildProcess.spawn("systemctl", ["--user", "daemon-reload"], {
          stdio: "ignore",
          timeout: 30_000,
        })
          .once("error", reject)
          .once("exit", (code, signal) =>
            code === 0
              ? resolve()
              : reject(new Error(`systemctl --user daemon-reload exited with ${code ?? signal}`)),
          );
      });
      await new Promise<void>((resolve) => {
        NodeChildProcess.spawn("/bin/sh", ["-c", RESTORE_OOMD_WATCH_SCRIPT], {
          stdio: "ignore",
          timeout: 30_000,
        })
          .once("error", () => resolve())
          .once("exit", () => resolve());
      });
    },
  };
}

// systemd's ExecStart value, or the plist string or task argument before __service-launcher.
// Only the version segment changes, so quoted or escaped paths stay as rendered.
// The launch agent's PATH names a versions directory without the executable; leave it.
const SERVICE_UNIT_PROGRAMS = [
  /^(ExecStart=.*?[\\/]runtime[\\/]versions[\\/])([^\\/\s"]+)([\\/]t3)(?=["\s])/m,
  /(<string>[^<]*?[\\/]runtime[\\/]versions[\\/])([^\\/<]+)([\\/]t3<\/string>\s*<string>__service-launcher<\/string>)/,
  /(<Arguments>--headless "[^"<]*?[\\/]runtime[\\/]versions[\\/])([^\\/"<]+)([\\/]t3\.exe" "__service-launcher")/,
] as const;

/**
 * The unit contents with their program pointed at `version`'s runtime. A unit
 * already at that version or a newer one is returned unchanged: `t3 update`
 * may have repointed it to a later version while this commit was in flight.
 */
function repointServiceUnit(contents: string, version: string): string {
  for (const program of SERVICE_UNIT_PROGRAMS) {
    const match = program.exec(contents);
    if (match === null) continue;
    const [, prefix = "", current = "", suffix = ""] = match;
    if (isExactServiceVersion(current) && compareExactServiceVersions(current, version) >= 0) {
      return contents;
    }
    return contents.replace(program, () => `${prefix}${version}${suffix}`);
  }
  return contents;
}

export const SERVICE_LOG_MAX_BYTES = 10 * 1024 * 1024;
export const SERVICE_LOG_CHECK_INTERVAL_MS = 10 * 60_000;

/**
 * The service manager holds the log open for appending, so it is copied aside and emptied in
 * place rather than renamed. The copy is best effort: on a full disk the truncate frees space.
 */
export async function boundServiceLog(logPath: string): Promise<void> {
  const size = await NodeFSP.stat(logPath).then(
    (stats) => stats.size,
    () => 0,
  );
  if (size <= SERVICE_LOG_MAX_BYTES) return;
  const archivePath = `${logPath}.1`;
  const pendingArchivePath = `${archivePath}.tmp`;
  await NodeFSP.copyFile(logPath, pendingArchivePath)
    .then(() => NodeFSP.rename(pendingArchivePath, archivePath))
    .catch(() => NodeFSP.rm(pendingArchivePath, { force: true }).catch(() => undefined));
  await NodeFSP.truncate(logPath, 0).catch(() => undefined);
}

async function serviceLogPath(
  options: LauncherOptions,
  serviceUnit: ServiceUnit | undefined,
): Promise<string | undefined> {
  if (options.logFile !== undefined) return options.logFile;
  if (serviceUnit === undefined) return undefined;
  const contents = await NodeFSP.readFile(serviceUnit.path)
    .then(decodeServiceUnit)
    .catch(() => undefined);
  return contents === undefined ? undefined : serviceUnitLogPathOf(contents);
}

const DB_FILE_SUFFIXES = ["", "-wal", "-shm"] as const;
const RESTORE_MARKER = ".restore-pending";

const databaseBackupDir = (baseDir: string, updateId: string) =>
  NodePath.join(baseDir, "runtime", "db-backup", updateId);

const databaseBackupFile = (backupDir: string, suffix: (typeof DB_FILE_SUFFIXES)[number]) =>
  NodePath.join(backupDir, suffix === "" ? "database" : `database${suffix}`);

async function pathExists(target: string): Promise<boolean> {
  try {
    await NodeFSP.access(target);
    return true;
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return false;
    throw cause;
  }
}

const MANAGED_SERVICE_ENV_NAMES = new Set([
  "PATH",
  "T3CODE_HOME",
  "T3_BOOT_SERVICE_UNIT",
  SERVICE_LAUNCHER_CONTEXT_ENV,
]);

export async function readServiceEnvironment(
  baseDir: string,
  inherited: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  const environment = { ...inherited };
  let contents: string;
  try {
    contents = await NodeFSP.readFile(NodePath.join(baseDir, SERVICE_ENV_FILE), "utf8");
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return environment;
    throw cause;
  }
  for (const [name, value] of Object.entries(NodeUtil.parseEnv(contents))) {
    if (
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) &&
      !MANAGED_SERVICE_ENV_NAMES.has(name.toUpperCase())
    ) {
      environment[name] = value;
    }
  }
  return environment;
}

// Opened read-write: Windows refuses to flush a handle without write access.
async function syncFile(filePath: string): Promise<void> {
  const handle = await NodeFSP.open(filePath, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// Fsync makes renames durable; Windows returns EPERM and NTFS journals them itself.
async function syncDirectory(directory: string): Promise<void> {
  const handle = await NodeFSP.open(directory, "r");
  try {
    await handle.sync();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
  } finally {
    await handle.close();
  }
}

function runCp(args: ReadonlyArray<string>, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile("cp", args, { signal }, (error) => resolve(error === null));
  });
}

// macOS fs.copyFile clone flags fall back to full copies.
async function copyDatabaseFile(
  source: string,
  destination: string,
  signal?: AbortSignal,
): Promise<void> {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  const platform = process.platform;
  // cp -c replaces files and breaks hard links; copy into hard-linked destinations instead.
  const hardLinked =
    platform === "darwin" &&
    ((await NodeFSP.stat(destination).catch(() => undefined))?.nlink ?? 1) > 1;
  const args =
    platform === "darwin" && !hardLinked
      ? ["-c", source, destination]
      : platform === "linux"
        ? ["--reflink=auto", source, destination]
        : undefined;
  if (args !== undefined && (await runCp(args, signal))) return;
  signal?.throwIfAborted();
  await NodeFSP.copyFile(source, destination);
}

const GIB = 1024 ** 3;
// Cloned backups still need headroom for trial writes and migrations to diverge.
const CLONED_BACKUP_MIN_HEADROOM_BYTES = GIB;
const CLONED_BACKUP_HEADROOM_FRACTION = 0.1;
// While the online backup holds its snapshot, the live WAL and its copy can each reach the server's 128 MiB gate.
const ONLINE_BACKUP_WAL_HEADROOM_BYTES = 2 * 128 * 1024 ** 2;

const DB_ROLLBACK_JOURNAL_SUFFIX = "-journal";
const DB_BACKUP_SNAPSHOT_FILE = "snapshot.json";
const DB_BACKUP_AMBIGUOUS_REASON = "db-backup-ambiguous";
const DB_BACKUP_CONFLICT_REASON = "db-backup-conflict";
const WINDOWS_TARGET_CONFLICT_SUFFIXES = ["-wal", DB_ROLLBACK_JOURNAL_SUFFIX] as const;

// oxlint-disable-next-line effecttsgo/extends-native-error -- the standalone launcher loads no Effect runtime; this is a local control-flow type.
class DatabaseLayoutConflictError extends Error {}

// oxlint-disable-next-line effecttsgo/extends-native-error -- the standalone launcher loads no Effect runtime; this is a local control-flow type.
class DatabaseBackupProvenanceError extends Error {}

const isBackupRefusal = (cause: unknown) =>
  cause instanceof DatabaseLayoutConflictError || cause instanceof DatabaseBackupProvenanceError;

const backupFailureReason = (cause: unknown) =>
  cause instanceof DatabaseLayoutConflictError
    ? DB_BACKUP_CONFLICT_REASON
    : cause instanceof DatabaseBackupProvenanceError
      ? DB_BACKUP_AMBIGUOUS_REASON
      : "db-backup-failed";

export function requiresManualDatabaseRecovery(update: ServiceUpdateRecord): boolean {
  return (
    update.status === "failed" &&
    update.cancelledDbPath === undefined &&
    (update.reason === DB_BACKUP_AMBIGUOUS_REASON || update.reason === DB_BACKUP_CONFLICT_REASON)
  );
}

type DatabaseSuffix = (typeof DB_FILE_SUFFIXES)[number];

interface DatabasePath {
  readonly path: string;
  readonly target: string;
  readonly entry: string;
  readonly stat: NodeFS.BigIntStats | undefined;
}

interface DatabaseFilePlan {
  readonly sqlitePath: string;
  readonly mainTargetPath: string;
  readonly mainTargetLinkCount: bigint;
  readonly conflictingTargetPaths: ReadonlyArray<string>;
  readonly journal: DatabasePath;
  readonly files: ReadonlyArray<DatabasePath & { readonly suffix: DatabaseSuffix }>;
}

function optionalEntry<T>(cause: unknown): T | undefined {
  if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
  throw cause;
}

async function databasePath(path: string, target: string): Promise<DatabasePath> {
  const stat = await NodeFSP.lstat(target, { bigint: true }).catch(
    optionalEntry<NodeFS.BigIntStats>,
  );
  if (stat !== undefined && !stat.isFile()) {
    throw new DatabaseLayoutConflictError(`Expected a regular SQLite file at ${target}.`);
  }
  return { path, target, entry: await canonicalEntryPath(path), stat };
}

function pathKey(path: string): string {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  return process.platform === "win32" ? NodePath.normalize(path).toLowerCase() : path;
}

function assertDistinctDatabaseFiles(files: ReadonlyArray<DatabasePath>): void {
  const targets = new Set<string>();
  const identities = new Set<string>();
  for (const file of files) {
    const target = pathKey(file.target);
    const identity = file.stat === undefined ? undefined : `${file.stat.dev}:${file.stat.ino}`;
    if (targets.has(target) || (identity !== undefined && identities.has(identity))) {
      throw new DatabaseLayoutConflictError(
        `SQLite database or backup files alias each other at ${file.path}.`,
      );
    }
    targets.add(target);
    if (identity !== undefined) identities.add(identity);
  }
}

// SQLite derives sidecar names from xFullPathname: Unix resolves symlinks there,
// while Windows GetFullPathNameW only makes the supplied name absolute.
async function databaseFilePlan(dbPath: string): Promise<DatabaseFilePlan> {
  const resolution = await resolveRestoreTarget(dbPath);
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  const windows = process.platform === "win32";
  const sqlitePath = windows ? NodePath.resolve(dbPath) : resolution.target;
  const conflictingTargetPaths: Array<string> = [];
  if (windows && resolution.linkPaths.length > 0) {
    const alternateBases = new Set([...resolution.linkPaths.slice(1), resolution.target]);
    for (const base of alternateBases) {
      for (const suffix of WINDOWS_TARGET_CONFLICT_SUFFIXES) {
        const targetSidecar = `${base}${suffix}`;
        if (await NodeFSP.lstat(targetSidecar).catch(optionalEntry))
          conflictingTargetPaths.push(targetSidecar);
      }
    }
  }
  const main = await databasePath(resolution.target, resolution.target);
  const files = await Promise.all(
    DB_FILE_SUFFIXES.map(async (suffix) => {
      if (suffix === "") return { ...main, suffix };
      const path = `${sqlitePath}${suffix}`;
      return { ...(await databasePath(path, await restoreTarget(path))), suffix };
    }),
  );
  const journalPath = `${sqlitePath}${DB_ROLLBACK_JOURNAL_SUFFIX}`;
  const journal = await databasePath(journalPath, await restoreTarget(journalPath));
  assertDistinctDatabaseFiles([...files, journal]);
  return {
    sqlitePath,
    mainTargetPath: resolution.target,
    mainTargetLinkCount: main.stat?.nlink ?? 1n,
    conflictingTargetPaths,
    files,
    journal,
  };
}

function unsafeDatabaseLayoutReason(dbPath: string, plan: DatabaseFilePlan): string | undefined {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  if (process.platform === "win32" && plan.mainTargetLinkCount > 1n) {
    return `SQLite on Windows derives rollback sidecar names from the exact database path, and ${plan.mainTargetPath} has multiple hard-link names. The launcher cannot enumerate those names, so backing up ${dbPath} could miss committed sidecar state. Remove the additional links or back up and reconcile every name, then retry the update.`;
  }
  if (plan.conflictingTargetPaths.length === 0) return undefined;
  return `SQLite on Windows uses sidecars beside the database name (${plan.sqlitePath}-wal and ${plan.sqlitePath}${DB_ROLLBACK_JOURNAL_SUFFIX}), but target-side rollback state exists at ${plan.conflictingTargetPaths.join(", ")}. Opening ${dbPath} does not use that state, so backing up this layout could lose committed data. Back up both locations, close every program using either path, reconcile or remove the target-side state, then retry the update.`;
}

function assertDatabaseLayoutSafe(dbPath: string, plan: DatabaseFilePlan): void {
  const reason = unsafeDatabaseLayoutReason(dbPath, plan);
  if (reason !== undefined) throw new DatabaseLayoutConflictError(reason);
}

function statDatabaseFiles(files: DatabaseFilePlan["files"]): ReadonlyArray<NodeFS.BigIntStats> {
  const [main] = files;
  if (main?.stat === undefined) throw new Error("The live SQLite database is missing.");
  return files.flatMap(({ stat }) => (stat === undefined ? [] : [stat]));
}

async function assertDatabaseOutsideBackupRoot(
  plan: DatabaseFilePlan,
  backupRoot: string,
): Promise<void> {
  const root = pathKey(
    (await NodeFSP.realpath(backupRoot).catch(optionalEntry<string>)) ??
      (await canonicalEntryPath(backupRoot)),
  );
  for (const { path, target } of [...plan.files, plan.journal]) {
    const key = pathKey(target);
    if (key === root || key.startsWith(root + NodePath.sep)) {
      throw new DatabaseLayoutConflictError(
        `SQLite file ${path} points into the backup directory at ${target}.`,
      );
    }
  }
}

interface DatabaseBackupSnapshot {
  readonly format: 1 | 2;
  readonly platform: string;
  readonly dbPath: string;
  readonly sqlitePath: string;
  readonly mainTargetPath: string;
  readonly journalFree: true;
  readonly files: ReadonlyArray<{
    readonly suffix: (typeof DB_FILE_SUFFIXES)[number];
    readonly sourcePath: string;
    readonly targetPath?: string;
    readonly size?: string;
    readonly present: boolean;
  }>;
}

type DatabaseBackupPresence = Record<(typeof DB_FILE_SUFFIXES)[number], boolean>;

interface ValidatedDatabaseBackup {
  readonly present: DatabaseBackupPresence;
}

const emptyBackupPresence = (): DatabaseBackupPresence => ({
  "": false,
  "-wal": false,
  "-shm": false,
});

async function writeDatabaseBackupSnapshot(
  stagingDir: string,
  pending: PendingServiceUpdate,
  plan: DatabaseFilePlan,
  present: DatabaseBackupPresence,
): Promise<void> {
  const snapshot: DatabaseBackupSnapshot = {
    format: 2,
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
    platform: process.platform,
    dbPath: pending.dbPath,
    sqlitePath: plan.sqlitePath,
    mainTargetPath: plan.mainTargetPath,
    journalFree: true,
    files: await Promise.all(
      plan.files.map(async (file) => ({
        suffix: file.suffix,
        sourcePath: file.path,
        targetPath: file.target,
        present: present[file.suffix],
        ...(present[file.suffix]
          ? {
              size: String(
                (await NodeFSP.stat(databaseBackupFile(stagingDir, file.suffix), { bigint: true }))
                  .size,
              ),
            }
          : {}),
      })),
    ),
  };
  await replaceFileDurably(
    NodePath.join(stagingDir, DB_BACKUP_SNAPSHOT_FILE),
    `${JSON.stringify(snapshot, null, 2)}\n`,
  );
}

function backupProvenanceError(backupDir: string, reason: string): DatabaseBackupProvenanceError {
  return new DatabaseBackupProvenanceError(
    `The SQLite rollback backup at ${backupDir} is not safe to use: ${reason}. Keep the backup and live database files for manual recovery.`,
  );
}

function parseDatabaseBackupSnapshot(value: unknown): DatabaseBackupSnapshot | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const snapshot = value as Partial<DatabaseBackupSnapshot>;
  if (
    (snapshot.format !== 1 && snapshot.format !== 2) ||
    typeof snapshot.platform !== "string" ||
    typeof snapshot.dbPath !== "string" ||
    typeof snapshot.sqlitePath !== "string" ||
    typeof snapshot.mainTargetPath !== "string" ||
    snapshot.journalFree !== true ||
    !Array.isArray(snapshot.files)
  ) {
    return undefined;
  }
  const files = snapshot.files.map(
    (file) => file as Partial<DatabaseBackupSnapshot["files"][number]>,
  );
  if (
    files.length !== DB_FILE_SUFFIXES.length ||
    files.some(
      (file) =>
        typeof file !== "object" ||
        file === null ||
        typeof file.suffix !== "string" ||
        !DB_FILE_SUFFIXES.includes(file.suffix as (typeof DB_FILE_SUFFIXES)[number]) ||
        typeof file.sourcePath !== "string" ||
        (snapshot.format === 2 &&
          (typeof file.targetPath !== "string" ||
            (file.present === true &&
              (typeof file.size !== "string" || !/^\d+$/.test(file.size))))) ||
        typeof file.present !== "boolean",
    )
  ) {
    return undefined;
  }
  return snapshot as DatabaseBackupSnapshot;
}

async function validateDatabaseBackup(
  baseDir: string,
  pending: PendingServiceUpdate,
  plan: DatabaseFilePlan,
): Promise<ValidatedDatabaseBackup | "legacy" | undefined> {
  const backupDir = databaseBackupDir(baseDir, pending.id);
  if (
    !(await pathExists(backupDir).catch((cause: unknown) => {
      if ((cause as NodeJS.ErrnoException).code === "ELOOP") {
        throw backupProvenanceError(backupDir, "its directory contains a symbolic link loop");
      }
      throw cause;
    }))
  ) {
    if (await NodeFSP.lstat(backupDir).catch(optionalEntry)) {
      throw backupProvenanceError(backupDir, "its directory is a dangling link");
    }
    return undefined;
  }
  if (!(await NodeFSP.lstat(backupDir)).isDirectory()) {
    throw backupProvenanceError(backupDir, "its directory is not a regular directory");
  }
  const realBackupDir = await NodeFSP.realpath(backupDir);
  await assertDatabaseOutsideBackupRoot(plan, NodePath.dirname(backupDir));

  const present = emptyBackupPresence();
  const members: Array<DatabasePath> = [];
  for (const name of [
    "database",
    "database-wal",
    "database-shm",
    DB_BACKUP_SNAPSHOT_FILE,
    RESTORE_MARKER,
  ]) {
    const memberPath = NodePath.join(realBackupDir, name);
    const member = await databasePath(memberPath, memberPath);
    if (member.stat === undefined) continue;
    if (member.stat.nlink !== 1n) {
      throw backupProvenanceError(backupDir, `backup member ${name} has multiple hard links`);
    }
    members.push(member);
  }
  assertDistinctDatabaseFiles([...plan.files, plan.journal, ...members]);
  for (const suffix of DB_FILE_SUFFIXES) {
    present[suffix] = members.some(
      (member) => member.path === databaseBackupFile(realBackupDir, suffix),
    );
  }
  if (!present[""]) throw backupProvenanceError(backupDir, "its main database file is missing");

  const snapshotPath = NodePath.join(realBackupDir, DB_BACKUP_SNAPSHOT_FILE);
  if (!members.some((member) => member.path === snapshotPath)) return "legacy";
  const snapshotText = await NodeFSP.readFile(snapshotPath, "utf8");

  let parsed: unknown;
  try {
    parsed = JSON.parse(snapshotText);
  } catch {
    throw backupProvenanceError(backupDir, `${DB_BACKUP_SNAPSHOT_FILE} is not valid JSON`);
  }
  const snapshot = parseDatabaseBackupSnapshot(parsed);
  if (snapshot === undefined) {
    throw backupProvenanceError(backupDir, `${DB_BACKUP_SNAPSHOT_FILE} has an unsupported format`);
  }
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  const platform = process.platform;
  if (
    snapshot.platform !== platform ||
    snapshot.dbPath !== pending.dbPath ||
    snapshot.sqlitePath !== plan.sqlitePath ||
    snapshot.mainTargetPath !== plan.mainTargetPath
  ) {
    throw backupProvenanceError(
      backupDir,
      "its recorded database paths do not match the live layout",
    );
  }
  const recorded = new Map(snapshot.files.map((file) => [file.suffix, file]));
  for (const file of plan.files) {
    const entry = recorded.get(file.suffix);
    if (entry === undefined || entry.sourcePath !== file.path) {
      throw backupProvenanceError(
        backupDir,
        `its provenance for ${file.path} is missing or different`,
      );
    }
    const expectedTarget = snapshot.format === 1 ? file.entry : entry.targetPath;
    if (expectedTarget !== file.target) {
      throw backupProvenanceError(
        backupDir,
        `the target of ${file.path} changed or was not recorded`,
      );
    }
    const member = members.find(
      (member) => member.path === databaseBackupFile(realBackupDir, file.suffix),
    );
    if (
      entry.present !== present[file.suffix] ||
      (snapshot.format === 2 && entry.present && entry.size !== String(member?.stat?.size))
    ) {
      throw backupProvenanceError(
        backupDir,
        `backup member database${file.suffix} does not match its recorded provenance`,
      );
    }
  }
  if (snapshot.files.some((file) => file.suffix === "" && !file.present)) {
    throw backupProvenanceError(backupDir, "its main database file was not captured");
  }
  return { present };
}

// cp -c silently copies across volumes; require one device matching the APFS system volume's filesystem type.
async function backupCanClone(dbPath: string, backupRoot: string): Promise<boolean> {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  const platform = process.platform;
  if (platform !== "darwin" && platform !== "linux") return false;
  const plan = await databaseFilePlan(dbPath);
  assertDatabaseLayoutSafe(dbPath, plan);
  if (platform === "darwin") {
    const [backupDirectory, backupFs, systemFs] = await Promise.all([
      NodeFSP.stat(backupRoot, { bigint: true }),
      NodeFSP.statfs(backupRoot),
      NodeFSP.statfs("/"),
    ]);
    if (backupFs.type !== systemFs.type) return false;
    return statDatabaseFiles(plan.files).every(
      (source) => source.dev === backupDirectory.dev && source.nlink === 1n,
    );
  }
  // Reflinking the database itself takes as long as the backup on fragmented files, so reflink
  // small files from its directory instead; btrfs refuses reflinks across differing No_COW flags.
  const resolved = await NodeFSP.realpath(dbPath);
  const noCopyOnWrite = new Set<boolean>();
  for (const suffix of DB_FILE_SUFFIXES) {
    const source = `${resolved}${suffix}`;
    if (suffix !== "" && !(await pathExists(source))) continue;
    noCopyOnWrite.add(await isNoCopyOnWrite(source));
  }
  const probeName = `.clone-probe-${NodeCrypto.randomUUID()}`;
  const probes: Array<string> = [];
  try {
    for (const enabled of noCopyOnWrite) {
      const source = NodePath.join(NodePath.dirname(resolved), `${probeName}-${enabled}`);
      const destination = NodePath.join(backupRoot, `${probeName}-${enabled}`);
      probes.push(source, destination);
      await NodeFSP.writeFile(source, "", { flag: "wx", mode: 0o600 });
      await setNoCopyOnWrite(source, enabled);
      // Larger than a block, so btrfs cannot store it inline.
      await NodeFSP.writeFile(source, NodeCrypto.randomBytes(64 * 1024));
      if (!(await runCp(["--reflink=always", source, destination]))) return false;
    }
    return true;
  } finally {
    for (const probe of probes) await NodeFSP.rm(probe, { force: true }).catch(() => undefined);
  }
}

export interface BackupSpaceProbe {
  readonly readFreeBytes: (directory: string) => Promise<number>;
  readonly canClone: (dbPath: string, backupRoot: string) => Promise<boolean>;
}

const filesystemBackupSpaceProbe: BackupSpaceProbe = {
  readFreeBytes: async (directory) => {
    const stats = await NodeFSP.statfs(directory);
    return stats.bavail * stats.bsize;
  },
  canClone: backupCanClone,
};

// A killed launcher skips the backup's cleanup, and retries only clear their own update's copy.
// Update requests are refused while one is pending, so no staging directory is still in use here.
async function removeAbandonedBackupCopies(backupRoot: string): Promise<void> {
  for (const entry of await NodeFSP.readdir(backupRoot)) {
    if (!entry.endsWith(".staging")) continue;
    await NodeFSP.rm(NodePath.join(backupRoot, entry), { recursive: true, force: true }).catch(
      () => undefined,
    );
  }
}

/** Check before stopping the server so full disks refuse updates without an outage. */
export async function databaseBackupBlocker(
  baseDir: string,
  dbPath: string,
  probe: Partial<BackupSpaceProbe> = {},
): Promise<string | undefined> {
  const { readFreeBytes, canClone } = { ...filesystemBackupSpaceProbe, ...probe };
  const backupRoot = NodePath.join(baseDir, "runtime", "db-backup");
  await NodeFSP.mkdir(backupRoot, { recursive: true, mode: 0o700 });
  if (await isNoCopyOnWrite(dbPath)) await markNoCopyOnWrite(backupRoot);
  const plan = await databaseFilePlan(dbPath);
  await assertDatabaseOutsideBackupRoot(plan, backupRoot);
  await removeAbandonedBackupCopies(backupRoot);
  const unsafeLayout = unsafeDatabaseLayoutReason(dbPath, plan);
  if (unsafeLayout !== undefined) return `${unsafeLayout} The server was not stopped.`;
  const files = statDatabaseFiles(plan.files);
  const free = await readFreeBytes(backupRoot);
  const size = files.reduce((total, file) => total + Number(file.size), 0);
  const fullCopyBytes = size * 1.05 + ONLINE_BACKUP_WAL_HEADROOM_BYTES;
  if (free >= fullCopyBytes) return undefined;
  const clonedBytes = Math.max(
    CLONED_BACKUP_MIN_HEADROOM_BYTES,
    size * CLONED_BACKUP_HEADROOM_FRACTION,
  );
  const needed = (await canClone(dbPath, backupRoot)) ? clonedBytes : fullCopyBytes;
  if (free >= needed) return undefined;
  const gb = (bytes: number) => (bytes / GIB).toFixed(1);
  return `Not enough free disk space to back up the database before updating: ${gb(needed)} GB needed, ${gb(free)} GB free. Free up disk space and try again. The server was not stopped.`;
}

// A child-process copy: closing any descriptor this process opens on the database drops the snapshot's POSIX locks.
async function copyWithoutOpening(source: string, destination: string): Promise<void> {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  if (process.platform === "win32") return NodeFSP.copyFile(source, destination);
  if (!(await runCp([source, destination]))) throw new Error(`cp ${source} failed.`);
}

// Copies the main file while the server runs; an open read transaction stops SQLite resetting the WAL,
// which `finish` copies after the stop and which overrides any page the copy caught mid-checkpoint.
// `-shm` is left out: its backfill count would make SQLite trust those pages. Past the WAL size gate,
// a write-heavy server's new writes wait, uncommitted, until the server stops.
async function startOnlineDatabaseBackup(
  baseDir: string,
  pending: PendingServiceUpdate,
  probe: Partial<BackupSpaceProbe> = {},
): Promise<((discard?: boolean) => Promise<boolean>) | undefined> {
  const backupDir = databaseBackupDir(baseDir, pending.id);
  const { canClone } = { ...filesystemBackupSpaceProbe, ...probe };

  const stagingDir = `${backupDir}.staging`;
  let stagingStarted = false;
  const discardStaging = async () => {
    if (stagingStarted)
      await NodeFSP.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  };
  const fallBack = async (cause: unknown) => {
    await discardStaging();
    if (isBackupRefusal(cause)) throw cause;
    process.stderr.write(
      `[service-launcher] Copying the database while the server runs failed; backing it up offline: ${cause instanceof Error ? cause.message : String(cause)}\n`,
    );
    return undefined;
  };
  let snapshot: import("node:sqlite").DatabaseSync | undefined;
  let backupPlan: DatabaseFilePlan | undefined;

  const release = () => {
    try {
      snapshot?.close();
    } catch {}
    snapshot = undefined;
  };
  try {
    if (await pathExists(backupDir)) return undefined;
    if (await canClone(pending.dbPath, NodePath.dirname(backupDir))) return undefined;
    const NodeSqlite = await import("node:sqlite").catch(() => undefined);
    if (NodeSqlite === undefined) return undefined;
    backupPlan = await databaseFilePlan(pending.dbPath);
    assertDatabaseLayoutSafe(pending.dbPath, backupPlan);
    await assertDatabaseOutsideBackupRoot(backupPlan, NodePath.dirname(backupDir));
    stagingStarted = true;
    await discardStaging();
    await NodeFSP.mkdir(stagingDir, { recursive: true, mode: 0o700 });
    snapshot = new NodeSqlite.DatabaseSync(backupPlan.sqlitePath, { readOnly: true });
    const mode = String(snapshot.prepare("PRAGMA journal_mode").get()?.journal_mode);
    if (mode.toLowerCase() !== "wal") throw new Error(`journal_mode is ${mode}, not wal.`);
    snapshot.exec("BEGIN");
    snapshot.prepare("SELECT count(*) FROM sqlite_schema").get();
    const mainCopy = databaseBackupFile(stagingDir, "");
    await copyWithoutOpening(backupPlan.mainTargetPath, mainCopy);
    await syncFile(mainCopy);
  } catch (cause) {
    release();
    return fallBack(cause);
  }
  return async (discard) => {
    if (discard) {
      release();
      await discardStaging();
      return false;
    }
    try {
      if (backupPlan === undefined) throw new Error("The online snapshot lost its database plan.");
      const wal = backupPlan.files.find((file) => file.suffix === "-wal")!;
      if (!(await pathExists(wal.target)))
        throw new Error("the WAL disappeared while the snapshot was open.");
      const walCopy = databaseBackupFile(stagingDir, "-wal");
      await copyWithoutOpening(wal.target, walCopy);
      await syncFile(walCopy);
      release();
      const present = emptyBackupPresence();
      present[""] = true;
      present["-wal"] = true;
      await writeDatabaseBackupSnapshot(stagingDir, pending, backupPlan, present);
      await NodeFSP.rename(stagingDir, backupDir);
      await syncDirectory(NodePath.dirname(backupDir));
      return true;
    } catch (cause) {
      release();
      await fallBack(cause);
      return false;
    }
  };
}

// Preserve completed backups; restarted trials may already have changed the live database.
async function backupDatabaseOnce(
  baseDir: string,
  pending: PendingServiceUpdate,
  signal: AbortSignal,
  reuseOnlineBackup: boolean,
): Promise<void> {
  const backupDir = databaseBackupDir(baseDir, pending.id);
  const plan = await databaseFilePlan(pending.dbPath);
  assertDatabaseLayoutSafe(pending.dbPath, plan);
  await assertDatabaseOutsideBackupRoot(plan, NodePath.dirname(backupDir));
  const backup = await validateDatabaseBackup(baseDir, pending, plan);
  if (backup !== undefined && backup !== "legacy" && reuseOnlineBackup) return;
  if (backup !== undefined) {
    // A pre-trial snapshot may have been left by a child that lost the ownership race.
    await NodeFSP.rename(backupDir, `${backupDir}.previous-${NodeCrypto.randomUUID()}`);
    await syncDirectory(NodePath.dirname(backupDir));
  }

  const stagingDir = `${backupDir}.staging`;
  await NodeFSP.rm(stagingDir, { recursive: true, force: true });
  await NodeFSP.mkdir(stagingDir, { recursive: true, mode: 0o700 });
  try {
    const rollbackJournal = plan.journal.path;
    if ((plan.journal.stat?.size ?? 0n) > 0n) {
      throw new Error(
        `Cannot safely back up the SQLite database at ${pending.dbPath}: rollback journal ${rollbackJournal} exists. Copying the main database without that journal can expose interrupted, uncommitted changes as committed. The trial was not started; let the previous server finish SQLite recovery, then retry the update.`,
      );
    }
    const present = emptyBackupPresence();
    for (const file of plan.files) {
      signal.throwIfAborted();
      if (file.suffix !== "" && file.stat === undefined) continue;
      const destination = databaseBackupFile(stagingDir, file.suffix);
      await copyDatabaseFile(file.target, destination, signal);
      await syncFile(destination);
      present[file.suffix] = true;
    }
    await writeDatabaseBackupSnapshot(stagingDir, pending, plan, present);
    await NodeFSP.rename(stagingDir, backupDir);
    await syncDirectory(NodePath.dirname(backupDir));
    const livePlan = await databaseFilePlan(pending.dbPath);
    assertDatabaseLayoutSafe(pending.dbPath, livePlan);
    const completed = await validateDatabaseBackup(baseDir, pending, livePlan);
    if (completed === undefined || completed === "legacy") {
      throw backupProvenanceError(backupDir, "the newly written snapshot is missing");
    }
  } catch (cause) {
    await NodeFSP.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    throw cause;
  }
}

const restoreMarkerPath = (baseDir: string, updateId: string) =>
  NodePath.join(databaseBackupDir(baseDir, updateId), RESTORE_MARKER);

const databaseRestorePending = async (baseDir: string, updateId: string) =>
  (await NodeFSP.lstat(restoreMarkerPath(baseDir, updateId)).catch(optionalEntry)) !== undefined;

// Mark before live writes so recovery cannot boot a partial restore.
async function markDatabaseRestorePending(backupDir: string): Promise<void> {
  const markerPath = NodePath.join(backupDir, RESTORE_MARKER);
  if (!(await pathExists(markerPath))) {
    const handle = await NodeFSP.open(markerPath, "wx", 0o600);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    await syncDirectory(backupDir);
  }
}

interface RestoreTargetResolution {
  readonly target: string;
  readonly linkPaths: ReadonlyArray<string>;
}

// Resolve symlink targets even if a crashed cp -c left the final target missing.
async function resolveRestoreTarget(path: string): Promise<RestoreTargetResolution> {
  let current = path;
  const linkPaths: Array<string> = [];
  for (let hops = 0; hops < 40; hops++) {
    const link = await NodeFSP.readlink(current).catch((cause: unknown) => {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "EINVAL") return undefined;
      if (code === "ELOOP")
        throw new DatabaseLayoutConflictError(`Symbolic link loop resolving ${path}.`);
      throw cause;
    });
    if (link === undefined) {
      try {
        return { target: await NodeFSP.realpath(current), linkPaths };
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ELOOP") {
          throw new DatabaseLayoutConflictError(`Symbolic link loop resolving ${path}.`);
        }
        if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
        return { target: await canonicalEntryPath(current), linkPaths };
      }
    }
    linkPaths.push(current);
    // Do not normalize .. before following directory symlinks; match filesystem resolution.
    current = NodePath.isAbsolute(link)
      ? link
      : `${await NodeFSP.realpath(NodePath.dirname(current))}${NodePath.sep}${link}`;
  }
  throw new DatabaseLayoutConflictError(`Too many symbolic links resolving ${path}.`);
}

async function canonicalEntryPath(path: string): Promise<string> {
  const directory = NodePath.dirname(path);
  const parent = await NodeFSP.realpath(directory).catch(optionalEntry<string>);
  return parent === undefined
    ? NodePath.resolve(path)
    : NodePath.join(parent, NodePath.basename(path));
}

async function restoreTarget(path: string): Promise<string> {
  return (await resolveRestoreTarget(path)).target;
}

async function restoreDatabaseBackup(
  baseDir: string,
  pending: PendingServiceUpdate,
): Promise<void> {
  const backupDir = databaseBackupDir(baseDir, pending.id);
  const plan = await databaseFilePlan(pending.dbPath);
  assertDatabaseLayoutSafe(pending.dbPath, plan);
  const validated = await validateDatabaseBackup(baseDir, pending, plan);
  if (validated === undefined || validated === "legacy") {
    throw backupProvenanceError(
      backupDir,
      validated === undefined ? "the snapshot is missing" : "the snapshot has no provenance",
    );
  }
  const reservation = await readServiceUpdateReservation(NodePath.join(baseDir, "userdata"));
  const statePath = await NodeFSP.realpath(NodePath.join(baseDir, "runtime", SERVICE_STATE_FILE));
  if (
    reservation?.statePath !== statePath ||
    reservation.update.phase !== "trial" ||
    reservation.update.id !== pending.id ||
    reservation.update.dbPath !== pending.dbPath
  ) {
    throw new Error(
      "the trial has no matching ownership reservation; preserve the database and snapshot for manual recovery",
    );
  }

  const verifyRestorePlan = async () => {
    const live = await databaseFilePlan(pending.dbPath);
    assertDatabaseLayoutSafe(pending.dbPath, live);
    const backup = await validateDatabaseBackup(baseDir, pending, live);
    if (
      backup === undefined ||
      backup === "legacy" ||
      live.journal.entry !== plan.journal.entry ||
      live.files.some(
        (file, index) =>
          file.target !== plan.files[index]?.target ||
          backup.present[file.suffix] !== validated.present[file.suffix],
      )
    ) {
      throw backupProvenanceError(backupDir, "the live layout or snapshot changed during restore");
    }
    return live;
  };

  // The marker and pending state remain until every live file and directory is durable.
  await markDatabaseRestorePending(backupDir);
  const journalEntry = plan.journal.entry;
  const directories = new Set([NodePath.dirname(journalEntry)]);
  const optionalDirectories = new Set<string>();
  await verifyRestorePlan();
  await NodeFSP.rm(journalEntry, { force: true });
  for (const file of plan.files) {
    await verifyRestorePlan();
    if (validated.present[file.suffix]) {
      await copyDatabaseFile(databaseBackupFile(backupDir, file.suffix), file.target);
      await syncFile(file.target);
      directories.add(NodePath.dirname(file.target));
    } else {
      await NodeFSP.rm(file.target, { force: true });
      optionalDirectories.add(NodePath.dirname(file.target));
    }
  }
  for (const directory of directories) await syncDirectory(directory);
  for (const directory of optionalDirectories) {
    if (!directories.has(directory)) await syncDirectory(directory).catch(optionalEntry);
  }
  const restored = await verifyRestorePlan();
  if (
    restored.journal.stat !== undefined ||
    restored.files.some((file) => (file.stat !== undefined) !== validated.present[file.suffix])
  ) {
    throw backupProvenanceError(
      backupDir,
      "the live database does not match the restored snapshot",
    );
  }
}

async function discardDatabaseBackup(baseDir: string, updateId: string): Promise<void> {
  const backupDir = databaseBackupDir(baseDir, updateId);
  const stagingDir = `${backupDir}.staging`;
  // Recovery trusts the published directory as a complete snapshot while the update is pending.
  if (await pathExists(backupDir)) {
    await NodeFSP.rename(backupDir, stagingDir);
    await syncDirectory(NodePath.dirname(backupDir));
  }
  await NodeFSP.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
}

export async function assertCancelledUpdateLayoutSafe(
  baseDir: string,
  dbPath: string,
): Promise<void> {
  try {
    const plan = await databaseFilePlan(dbPath);
    assertDatabaseLayoutSafe(dbPath, plan);
    statDatabaseFiles(plan.files);
    await assertDatabaseOutsideBackupRoot(plan, NodePath.join(baseDir, "runtime", "db-backup"));
  } catch (cause) {
    throw new Error(
      `SQLite layout must be checked before restarting the previous server: ${String(cause)}`,
      { cause },
    );
  }
}

export async function readServiceState(filePath: string): Promise<ServiceState> {
  const contents = await NodeFSP.readFile(filePath, "utf8");
  const state = parseServiceState(contents) ?? adoptLegacyServiceState(contents);
  if (state === undefined) throw new Error("Service state is invalid or unsupported.");
  return state;
}

// An older coordinator can write protocol 2 beside a newer runtime. Adopt
// only its install record, in memory: rewriting it outside the selection lock
// could replace state a concurrent install wrote after this read.
function adoptLegacyServiceState(contents: string): ServiceState | undefined {
  const legacy = parseLegacyServiceState(contents);
  return legacy && { protocol: SERVICE_LAUNCHER_PROTOCOL, activeVersion: legacy.activeVersion };
}

export async function writeServiceState(filePath: string, state: ServiceState): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true, mode: 0o700 });
  await replaceFileDurably(filePath, `${JSON.stringify(state, null, 2)}\n`);
}

const updateReservationPath = (stateDir: string) =>
  NodePath.join(stateDir, "service-update-owner.json");

// Only a server owner may retire the marker. CLI readers hold the CLI database lock instead,
// which stops a launcher from publishing a new reservation while they open the database.
export async function readServiceUpdateReservation(
  stateDir: string,
  { retire = true }: { readonly retire?: boolean } = {},
) {
  const file = updateReservationPath(stateDir);
  const contents = await NodeFSP.readFile(file, "utf8").catch(optionalEntry<string>);
  if (contents === undefined) return undefined;
  const record: unknown = JSON.parse(contents);
  if (
    typeof record !== "object" ||
    record === null ||
    !("updateId" in record) ||
    typeof record.updateId !== "string" ||
    !("selection" in record) ||
    typeof record.selection !== "string"
  ) {
    throw new Error(`Invalid service update ownership reservation at ${file}`);
  }
  const statePath = NodePath.resolve(await NodeFSP.realpath(stateDir), record.selection);
  const { update } = await readServiceState(statePath);
  if (update?.status === "pending" && update.id === record.updateId) return { statePath, update };
  // The terminal selection must survive a restart before the reservation can be retired.
  await syncDirectory(NodePath.dirname(statePath));
  if (retire) await NodeFSP.rm(file, { force: true });
  return undefined;
}

async function reserveServiceUpdateOwnership(
  stateDir: string,
  statePath: string,
  updateId: string,
) {
  const selection = await NodeFSP.realpath(statePath);
  const existing = await readServiceUpdateReservation(stateDir);
  if (existing !== undefined) {
    if (existing.statePath !== selection || existing.update.id !== updateId) {
      throw new Error(`This T3 home is reserved for service update ${existing.update.id}`);
    }
    return;
  }
  await replaceFileDurably(
    updateReservationPath(stateDir),
    JSON.stringify({
      updateId,
      selection: NodePath.relative(await NodeFSP.realpath(stateDir), selection),
    }),
  );
}

async function replaceFileDurably(filePath: string, contents: string | Uint8Array): Promise<void> {
  const directory = NodePath.dirname(filePath);
  const tempPath = NodePath.join(
    directory,
    `.${NodePath.basename(filePath)}.${process.pid}.${NodeCrypto.randomUUID()}`,
  );
  let handle: NodeFSP.FileHandle | undefined;
  try {
    handle = await NodeFSP.open(tempPath, "wx", 0o600);
    await handle.writeFile(contents);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await NodeFSP.rename(tempPath, filePath);
    await syncDirectory(directory);
  } finally {
    await handle?.close().catch(() => undefined);
    await NodeFSP.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

async function readStateContents(statePath: string): Promise<string | undefined> {
  return NodeFSP.readFile(statePath, "utf8").catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return undefined;
    throw cause;
  });
}

/** The runtime the service unit starts, else the newest complete one. */
async function installedRuntimeVersion(
  baseDir: string,
  serviceUnit: ServiceUnit | undefined,
): Promise<string | undefined> {
  const unit =
    serviceUnit &&
    (await NodeFSP.readFile(serviceUnit.path)
      .then(decodeServiceUnit)
      .catch(() => undefined));
  const unitVersion =
    unit === undefined
      ? undefined
      : SERVICE_UNIT_PROGRAMS.map((program) => program.exec(unit)?.[2]).find(
          (version) => version !== undefined,
        );
  if (
    unitVersion !== undefined &&
    isExactServiceVersion(unitVersion) &&
    (await runtimeExists(baseDir, unitVersion))
  ) {
    return unitVersion;
  }
  const entries = await NodeFSP.readdir(NodePath.join(baseDir, "runtime", "versions")).catch(
    () => [],
  );
  let newest: string | undefined;
  for (const version of entries) {
    if (
      isExactServiceVersion(version) &&
      (newest === undefined || compareExactServiceVersions(version, newest) > 0) &&
      (await runtimeExists(baseDir, version))
    ) {
      newest = version;
    }
  }
  return newest;
}

// Without the state file every start would fail; select the installed runtime again.
async function recoverServiceState(
  baseDir: string,
  statePath: string,
  serviceUnit: ServiceUnit | undefined,
): Promise<string> {
  const release = await acquireServiceSelectionLock(statePath);
  try {
    const written = await readStateContents(statePath);
    if (written !== undefined) return written;
    const activeVersion = await installedRuntimeVersion(baseDir, serviceUnit);
    if (activeVersion === undefined) {
      throw new Error("Service state is missing and no installed runtime was found.");
    }
    await writeServiceState(statePath, { protocol: SERVICE_LAUNCHER_PROTOCOL, activeVersion });
    return NodeFSP.readFile(statePath, "utf8");
  } finally {
    release();
  }
}

async function runtimeExists(baseDir: string, version: string): Promise<boolean> {
  const paths = runtimePaths(baseDir, version);
  try {
    const [entry, sentinel] = await Promise.all([
      NodeFSP.stat(paths.entryPath),
      NodeFSP.readFile(paths.sentinelPath, "utf8"),
    ]);
    return entry.isFile() && sentinel.trim() === version;
  } catch {
    return false;
  }
}

function terminalUpdate<S extends TerminalStatus>(input: {
  readonly pending: PendingServiceUpdate;
  readonly status: S;
  readonly reason?: string;
}): Exclude<ServiceUpdateRecord, PendingServiceUpdate> & { readonly status: S } {
  return {
    id: input.pending.id,
    fromVersion: input.pending.fromVersion,
    targetVersion: input.pending.targetVersion,
    status: input.status,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  };
}

function sendMessage(
  child: NodeChildProcess.ChildProcess,
  message: ServiceLauncherParentMessage,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!child.connected || child.send === undefined) {
      reject(new Error("service child IPC is disconnected."));
      return;
    }
    child.send(message, (error) => (error === null ? resolve() : reject(error)));
  });
}

function waitForExit(child: NodeChildProcess.ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once("exit", () => resolve()));
}

async function terminateChild(
  child: NodeChildProcess.ChildProcess,
  signal: NodeJS.Signals,
  overIpc: boolean,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (overIpc) {
    await sendMessage(child, { type: "stop" }).catch(() => child.kill(signal));
  } else {
    child.kill(signal);
  }
  const force = setTimeout(() => child.kill("SIGKILL"), TERMINATE_GRACE_MS);
  try {
    await waitForExit(child);
  } finally {
    clearTimeout(force);
  }
}

/** Task Scheduler names are machine-wide, so each Windows account runs its own task. */
export const serviceTaskName = (domain: string, userName: string) => `t3code-${domain}-${userName}`;

export const serviceLauncherLockPath = (baseDir: string) =>
  NodePath.join(baseDir, "runtime", SERVICE_LAUNCHER_LOCK_FILE);

// SQLite transactions are OS-backed locks; a process exit releases them.
async function tryAcquireSqliteLock(
  lockPath: string,
  busyTimeoutMs = 0,
  mode: "shared" | "exclusive" = "exclusive",
): Promise<{ readonly close: () => void } | undefined> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(lockPath);
  try {
    // BEGIN alone is deferred; reading the schema takes the shared lock until close.
    const transaction =
      mode === "shared" ? "BEGIN; SELECT count(*) FROM sqlite_schema;" : "BEGIN EXCLUSIVE;";
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}; ${transaction}`);
    return db;
  } catch (cause) {
    db.close();
    if (cause instanceof Error && "errcode" in cause && cause.errcode === 5) return undefined;
    throw cause;
  }
}

export const tryAcquireCliDatabaseLock = (stateDir: string, mode: "shared" | "exclusive") =>
  tryAcquireSqliteLock(NodePath.join(stateDir, "cli-database.sqlite"), 0, mode);

export async function serviceLauncherIsRunning(lockPath: string): Promise<boolean> {
  if (!NodeFS.existsSync(lockPath)) return false;
  const lock = await tryAcquireSqliteLock(lockPath);
  lock?.close();
  return lock === undefined;
}

const servingLockPath = (baseDir: string) =>
  NodePath.join(baseDir, "runtime", SERVICE_SERVING_LOCK_FILE);

/** Whether a launcher has, or is about to start, a server for this home. An idle one does not. */
export const serviceLauncherIsServing = (baseDir: string): Promise<boolean> =>
  serviceLauncherIsRunning(servingLockPath(baseDir)).catch(() => false);

/** Resolves once no launcher holds the lock; the caller bounds the wait through `signal`. */
export async function waitForServiceLauncherExit(
  lockPath: string,
  signal: AbortSignal,
): Promise<void> {
  while (await serviceLauncherIsRunning(lockPath)) {
    signal.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// Mirror acquireServerOwnership: the lock, then a live pre-lock server-runtime.json owner;
// leave other failures for server startup to report.
export async function stateDirOwned(baseDir: string): Promise<boolean> {
  const stateDir = NodePath.join(baseDir, "userdata");
  const lock = await tryAcquireSqliteLock(NodePath.join(stateDir, "server-owner.sqlite")).catch(
    () => null,
  );
  if (lock === null) return false;
  if (lock === undefined) return true;
  lock.close();
  return legacyStateDirOwned(stateDir);
}

async function tryAcquireStateDirOwnership(stateDir: string) {
  await NodeFSP.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const lock = await tryAcquireSqliteLock(NodePath.join(stateDir, "server-owner.sqlite"));
  if (lock === undefined) return undefined;
  try {
    if (!(await legacyStateDirOwned(stateDir))) return lock;
  } catch (cause) {
    lock.close();
    throw cause;
  }
  lock.close();
  return undefined;
}

async function legacyStateDirOwned(stateDir: string): Promise<boolean> {
  let record: unknown;
  try {
    record = JSON.parse(
      await NodeFSP.readFile(NodePath.join(stateDir, "server-runtime.json"), "utf8"),
    );
  } catch {
    return false;
  }
  if (typeof record !== "object" || record === null || "ownerId" in record) return false;
  const pid = "pid" in record ? record.pid : undefined;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EPERM")) return false;
  }
  const recordedAt = Date.parse(
    "startedAt" in record && typeof record.startedAt === "string" ? record.startedAt : "",
  );
  if (!Number.isFinite(recordedAt)) return true;
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  const platform = process.platform;
  const { command, args, env } = legacyOwnerStartTimeCommand(pid, platform, process.env);
  const output = await new Promise<string | undefined>((resolve) =>
    NodeChildProcess.execFile(
      command,
      args,
      { env: { ...process.env, ...env }, timeout: 2_000, maxBuffer: 16_384 },
      (error, stdout) => resolve(error === null ? stdout : undefined),
    ),
  );
  return legacyOwnerStartedBeforeRecord(output, recordedAt, platform);
}

const stopMarkerPath = (baseDir: string) =>
  NodePath.join(baseDir, "runtime", SERVICE_STOP_MARKER_FILE);
const restartPendingPath = (baseDir: string) =>
  NodePath.join(baseDir, "runtime", SERVICE_RESTART_PENDING_FILE);

export class Launcher {
  readonly #baseDir: string;
  readonly #statePath: string;
  #state: ServiceState;
  #child: ManagedChild | null = null;
  #timer: NodeJS.Timeout | undefined;
  #transitions: Promise<void> = Promise.resolve();
  #stopRequested = false;
  readonly #stopSignal = new AbortController();
  #stopping = false;
  #done = false;
  readonly #completion = Promise.withResolvers<void>();
  readonly #backupSpaceProbe: Partial<BackupSpaceProbe> | undefined;
  readonly #serviceUnit: ServiceUnit | undefined;
  readonly #environment: Readonly<NodeJS.ProcessEnv>;
  readonly #stateDirOwnerPollMs: number;
  #stateDirFreeProbes = 0;
  readonly #output: number | undefined;
  readonly #lockPath: string | undefined;
  #servingLock: { readonly close: () => void } | undefined;
  readonly #stopChildOverIpc: boolean;

  constructor(
    baseDir: string,
    state: ServiceState,
    options: {
      readonly backupSpaceProbe?: Partial<BackupSpaceProbe>;
      readonly serviceUnit?: ServiceUnit;
      readonly environment?: Readonly<NodeJS.ProcessEnv>;
      readonly stateDirOwnerPollMs?: number;
      /** Launcher and server output, for managers that cannot redirect it. */
      readonly output?: number;
      /** Makes this the only launcher for its home; a replacement waits for the one stopping. */
      readonly lockPath?: string;
      /** Windows `kill()` is TerminateProcess, which skips the server's shutdown finalizers. */
      readonly stopChildOverIpc?: boolean;
    } = {},
  ) {
    this.#baseDir = baseDir;
    this.#stateDirOwnerPollMs = options.stateDirOwnerPollMs ?? STATE_DIR_OWNER_POLL_MS;
    this.#backupSpaceProbe = options.backupSpaceProbe;
    this.#serviceUnit = options.serviceUnit;
    this.#environment = { ...(options.environment ?? process.env) };
    this.#output = options.output;
    this.#lockPath = options.lockPath;
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
    this.#stopChildOverIpc = options.stopChildOverIpc ?? process.platform === "win32";
    this.#statePath = NodePath.join(baseDir, "runtime", SERVICE_STATE_FILE);
    this.#state = state;
  }

  async run(): Promise<void> {
    const onSigterm = () => void this.stop("SIGTERM");
    const onSigint = () => void this.stop("SIGINT");
    process.once("SIGTERM", onSigterm);
    process.once("SIGINT", onSigint);
    try {
      const lock =
        this.#lockPath === undefined ? undefined : await this.#acquireLock(this.#lockPath);
      try {
        // The launcher that held the lock may have moved the state since main read it.
        if (lock !== undefined) this.#state = await readServiceState(this.#statePath);
        // A stop that arrived before this point leaves nothing to start or recover.
        if (!this.#stopRequested) this.#enqueue(() => this.#recover());
        await this.#completion.promise;
      } finally {
        if (lock !== undefined) {
          // Releasing the lock says this launcher is done with the home.
          await this.#transitions.catch(() => undefined);
          lock.close();
        }
      }
    } finally {
      this.#releaseServing();
      process.off("SIGTERM", onSigterm);
      process.off("SIGINT", onSigint);
    }
  }

  async #acquireLock(lockPath: string): Promise<{ readonly close: () => void } | undefined> {
    for (let attempt = 1; !this.#stopRequested; attempt++) {
      const lock = await tryAcquireSqliteLock(lockPath);
      if (lock !== undefined) return lock;
      if (attempt >= LOCK_ATTEMPTS) {
        throw new Error("Another T3 Code service launcher still runs for this T3 home.");
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
    return undefined;
  }

  // Advisory: without it an SSH launch may start its own server, as it does beside no service.
  async #claimServing(): Promise<void> {
    // An SSH launch probes this lock for a moment; wait out that probe.
    this.#servingLock ??= await tryAcquireSqliteLock(servingLockPath(this.#baseDir), 250).catch(
      () => undefined,
    );
  }

  #releaseServing(): void {
    this.#servingLock?.close();
    this.#servingLock = undefined;
  }

  #terminate(child: NodeChildProcess.ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
    return terminateChild(child, signal, this.#stopChildOverIpc);
  }

  // Diagnostics are best-effort: a full log filesystem must not stop the launcher waiting for space.
  #log(line: string): void {
    try {
      if (this.#output === undefined) process.stderr.write(line);
      else NodeFS.writeSync(this.#output, line);
    } catch {}
  }

  #enqueue(transition: () => Promise<void>): void {
    this.#transitions = this.#transitions
      .then(transition, transition)
      .catch((cause: unknown) =>
        this.#fatal(cause instanceof Error ? cause : new Error(String(cause))),
      );
  }

  async #fatal(error: Error): Promise<void> {
    if (this.#done) return;
    this.#done = true;
    this.#stopping = true;
    this.#clearTimer();
    const child = this.#child?.process;
    this.#child = null;
    if (child !== undefined) await this.#terminate(child);
    this.#completion.reject(error);
  }

  async stop(signal: NodeJS.Signals): Promise<void> {
    // Write synchronously on signal receipt; a terminating child needs the marker in its finalizer.
    try {
      NodeFS.writeFileSync(stopMarkerPath(this.#baseDir), "", { mode: 0o600 });
    } catch {}
    if (this.#stopRequested || this.#stopping) {
      await this.#completion.promise.catch(() => undefined);
      return;
    }
    this.#stopRequested = true;
    this.#stopSignal.abort();
    this.#clearTimer();
    this.#enqueue(async () => {
      // Let in-progress updates start replacements first; replacements observe the marker and own pre-activation tunnel cleanup.
      this.#stopping = true;
      // An exit-78 transition queued before this one may have started the owner poll.
      this.#clearTimer();
      const child = this.#child?.process;
      this.#child = null;
      if (child !== undefined) await this.#terminate(child, signal);
      this.#done = true;
      this.#completion.resolve();
    });
    await this.#completion.promise.catch(() => undefined);
  }

  #clearTimer(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  async #serviceStartDiskSpaceBlocker(): Promise<string | undefined> {
    const databasePath =
      this.#state.update?.status === "pending"
        ? this.#state.update.dbPath
        : NodePath.join(this.#baseDir, "userdata", "statev2.sqlite");
    const resolvedDatabasePath = await restoreTarget(databasePath).catch(() => databasePath);
    const freeBytes = async (directory: string): Promise<number> => {
      try {
        return await filesystemBackupSpaceProbe.readFreeBytes(directory);
      } catch (cause) {
        const parent = NodePath.dirname(directory);
        if ((cause as NodeJS.ErrnoException).code === "ENOENT" && parent !== directory) {
          return freeBytes(parent);
        }
        return Number.POSITIVE_INFINITY;
      }
    };
    const available = await Promise.all([
      freeBytes(this.#baseDir),
      freeBytes(NodePath.dirname(resolvedDatabasePath)),
    ]);
    const free = Math.min(...available);
    return free < MIN_SERVICE_START_FREE_BYTES
      ? `T3 Code needs at least ${MIN_SERVICE_START_FREE_BYTES} bytes free before starting the server; ${free} bytes available.`
      : undefined;
  }

  async #deferForDiskSpace(retry: () => Promise<void>): Promise<boolean> {
    const reason = await this.#serviceStartDiskSpaceBlocker();
    if (reason === undefined) return false;
    // A stop during the probe must not arm a retry that outlives it.
    if (this.#stopRequested) return true;
    this.#clearTimer();
    this.#releaseServing();
    this.#log(`[service-launcher] ${reason} Waiting for free space before retrying.\n`);
    this.#timer = setInterval(
      () =>
        this.#enqueue(async () => {
          if (this.#child !== null || this.#stopping) return;
          if ((await this.#serviceStartDiskSpaceBlocker()) !== undefined) return;
          this.#clearTimer();
          await this.#claimServing();
          await retry();
        }),
      DISK_SPACE_RETRY_MS,
    );
    return true;
  }

  async #selectState(next: ServiceState): Promise<void> {
    const release = await acquireServiceSelectionLock(this.#statePath);
    try {
      const selected = await readServiceState(this.#statePath);
      // Local installs replace the selection and clear its update record. An old
      // launcher must not restore its own selection when asked to update again.
      if (
        selected.activeVersion !== this.#state.activeVersion ||
        selected.update?.id !== this.#state.update?.id ||
        selected.update?.status !== this.#state.update?.status ||
        (selected.update?.status === "pending" &&
          this.#state.update?.status === "pending" &&
          selected.update.phase !== this.#state.update.phase)
      ) {
        throw new Error("Service selection changed. Restart the service before updating.");
      }
      await writeServiceState(this.#statePath, next);
      this.#state = next;
    } finally {
      release();
    }
  }

  async #recover(): Promise<void> {
    await this.#claimServing();
    // Clear old stop markers to preserve future tunnels; clear restart-pending only for the awaited version to avoid CLI races.
    await NodeFSP.rm(stopMarkerPath(this.#baseDir), { force: true }).catch(() => undefined);
    const restartPending = restartPendingPath(this.#baseDir);
    try {
      const release = await acquireServiceSelectionLock(this.#statePath);
      try {
        const selected = await readServiceState(this.#statePath);
        const awaitedVersion = await NodeFSP.readFile(restartPending, "utf8").catch(
          () => undefined,
        );
        const awaited = awaitedVersion?.trim();
        if (
          selected.activeVersion === this.#state.activeVersion &&
          selected.update?.id === this.#state.update?.id &&
          selected.update?.status === this.#state.update?.status &&
          awaited !== undefined &&
          isExactServiceVersion(awaited) &&
          compareExactServiceVersions(awaited, this.#state.activeVersion) <= 0
        ) {
          await NodeFSP.rm(restartPending, { force: true });
        }
      } finally {
        release();
      }
    } catch (error) {
      process.stderr.write(
        `[service-launcher] Could not clear ${restartPending}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
    const update = this.#state.update;
    if (update?.status !== "pending") {
      if (update !== undefined && requiresManualDatabaseRecovery(update)) {
        throw new Error(
          `SQLite rollback recovery required for legacy update ${update.id}; its terminal record does not prove the previous database is safe.`,
        );
      }
      if (update !== undefined && update.cancelledDbPath === undefined) {
        await discardDatabaseBackup(this.#baseDir, update.id).catch(() => undefined);
      }
      try {
        await this.#startChild(this.#state.activeVersion, "active", update);
      } finally {
        if (update !== undefined && update.cancelledDbPath === undefined) {
          await this.#repointServiceUnit(this.#state.activeVersion);
        }
      }
      return;
    }
    if (update.phase !== "backup" || (await databaseRestorePending(this.#baseDir, update.id))) {
      await this.#returnToPrevious(update, "rolled-back", "rollback-interrupted");
      return;
    }
    if (!(await runtimeExists(this.#baseDir, update.targetVersion))) {
      await this.#failWithoutRestore(update, "target-runtime-missing");
      return;
    }
    await this.#startTrial(update);
  }

  async #startTrial(
    pending: PendingServiceUpdate,
    finishOnlineBackup?: (discard?: boolean) => Promise<boolean>,
  ): Promise<void> {
    if (pending.phase !== "backup" || (await databaseRestorePending(this.#baseDir, pending.id))) {
      await this.#returnToPrevious(pending, "rolled-back", "rollback-interrupted");
      return;
    }
    if (await this.#deferForDiskSpace(() => this.#startTrial(pending))) return;
    const stateDir = NodePath.join(this.#baseDir, "userdata");
    const ownership = await tryAcquireStateDirOwnership(stateDir);
    if (ownership === undefined) {
      await this.#idleWhileStateDirOwned();
      return;
    }
    const trial = { ...pending, phase: "trial" } as const;
    let backupFailure: { cause: unknown } | undefined;
    let cliInUse = false;
    try {
      const cliLock = await tryAcquireCliDatabaseLock(stateDir, "exclusive");
      cliInUse = cliLock === undefined;
      if (cliLock !== undefined) {
        try {
          await reserveServiceUpdateOwnership(stateDir, this.#statePath, pending.id);
        } finally {
          cliLock.close();
        }
        try {
          const publishedOnlineBackup = await finishOnlineBackup?.();
          await backupDatabaseOnce(
            this.#baseDir,
            pending,
            this.#stopSignal.signal,
            publishedOnlineBackup === true,
          );
        } catch (cause) {
          backupFailure = { cause };
        }
        // A stop aborts the copy and leaves the update pending for the next start.
        if (this.#stopRequested) return;
        if (backupFailure === undefined) await this.#selectState({ ...this.#state, update: trial });
      }
    } finally {
      ownership.close();
    }
    if (cliInUse) {
      await finishOnlineBackup?.(true);
      this.#log(
        "[service-launcher] A CLI command has the database open. Finish it and retry the update.\n",
      );
      await this.#failWithoutRestore(pending, "database-cli-in-use");
      return;
    }
    if (backupFailure !== undefined) {
      const { cause } = backupFailure;
      this.#log(
        `[service-launcher] Database backup failed: ${cause instanceof Error ? cause.message : String(cause)}\n`,
      );
      await this.#failWithoutRestore(pending, backupFailureReason(cause));
      return;
    }
    await this.#spawnTrial(trial);
  }

  async #spawnTrial(trial: PendingServiceUpdate): Promise<void> {
    try {
      await this.#startChild(trial.targetVersion, "trial", trial);
    } catch {
      await this.#returnToPrevious(trial, "failed", "candidate-start-failed");
    }
  }

  async #startChild(version: string, role: ChildRole, update?: ServiceUpdateRecord): Promise<void> {
    if (this.#stopping) return;
    if (
      await this.#deferForDiskSpace(() =>
        role === "trial" && update?.status === "pending"
          ? this.#spawnTrial(update)
          : this.#startChild(version, role, update),
      )
    )
      return;
    if (!(await runtimeExists(this.#baseDir, version))) {
      throw new Error(`Selected t3@${version} runtime is missing or incomplete.`);
    }
    if (this.#stopping) return;
    if (role === "active" && update?.status === "failed" && update.cancelledDbPath !== undefined) {
      await assertCancelledUpdateLayoutSafe(this.#baseDir, update.cancelledDbPath);
    }
    const paths = runtimePaths(this.#baseDir, version);
    const context: ServiceLauncherContext = {
      protocol: SERVICE_LAUNCHER_PROTOCOL,
      childVersion: version,
      ...(update === undefined
        ? {}
        : {
            update:
              update.status === "pending"
                ? update
                : {
                    id: update.id,
                    fromVersion: update.fromVersion,
                    targetVersion: update.targetVersion,
                    status: update.status,
                    ...(update.reason === undefined ? {} : { reason: update.reason }),
                  },
          }),
    };
    const spawnArguments = runtimeSpawnArguments(paths);
    const appendStdout = this.#output === undefined && isRegularFile(1);
    const appendStderr = this.#output === undefined && isRegularFile(2);
    const child = NodeChildProcess.spawn(spawnArguments.command, spawnArguments.args, {
      env: { ...this.#environment, [SERVICE_LAUNCHER_CONTEXT_ENV]: JSON.stringify(context) },
      stdio:
        this.#output === undefined
          ? ["inherit", appendStdout ? "pipe" : "inherit", appendStderr ? "pipe" : "inherit", "ipc"]
          : ["ignore", this.#output, this.#output, "ipc"],
    });
    if (child.stdout !== null) appendOutput(child.stdout, 1);
    if (child.stderr !== null) appendOutput(child.stderr, 2);
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      child.once("error", onError);
      child.once("spawn", () => {
        child.removeListener("error", onError);
        child.on("error", (error) => this.#enqueue(() => Promise.reject(error)));
        resolve();
      });
    });
    if (this.#stopping) {
      await this.#terminate(child);
      return;
    }

    const managed: ManagedChild = {
      version,
      role,
      process: child,
    };
    this.#child = managed;
    child.on("message", (value) => {
      const message = decodeServiceLauncherChildMessage(value);
      if (message !== undefined) this.#enqueue(() => this.#handleMessage(managed, message));
    });
    child.once("exit", (code, signal) =>
      this.#enqueue(() => this.#handleExit(managed, code, signal)),
    );

    if (role === "trial") {
      this.#timer = setTimeout(
        () => this.#enqueue(() => this.#handlePreparedTimeout(managed)),
        PREPARED_TIMEOUT_MS,
      );
    }
  }

  async #handleMessage(child: ManagedChild, message: ServiceLauncherChildMessage): Promise<void> {
    if (this.#child !== child || this.#stopping) return;
    if (message.type === "request-update") {
      await this.#handleUpdateRequest(child, message);
      return;
    }
    await this.#handlePrepared(child, message.updateId);
  }

  async #handleUpdateRequest(
    child: ManagedChild,
    message: Extract<ServiceLauncherChildMessage, { readonly type: "request-update" }>,
  ): Promise<void> {
    const reject = (reason: string) =>
      sendMessage(child.process, { type: "update-rejected", reason });
    if (child.role !== "active") {
      await reject("Only the active server can request an update.");
      return;
    }
    if (child.version !== this.#state.activeVersion) {
      await reject("The requesting server is not the selected active version.");
      return;
    }
    if (this.#state.update?.status === "pending") {
      await reject("Another server update is already pending.");
      return;
    }
    if (!isExactServiceVersion(message.targetVersion)) {
      await reject("The requested target is not an exact version.");
      return;
    }
    if (compareExactServiceVersions(message.targetVersion, child.version) <= 0) {
      await reject("Remote updates must select a newer server version.");
      return;
    }
    if (!NodePath.isAbsolute(message.dbPath)) {
      await reject("The requested database path is not absolute.");
      return;
    }
    if (!(await runtimeExists(this.#baseDir, message.targetVersion))) {
      await reject("The requested target runtime is missing or incomplete.");
      return;
    }
    // Failed checks must refuse updates rather than stop the server with unknown backup capacity.
    const backupBlocker = await databaseBackupBlocker(
      this.#baseDir,
      message.dbPath,
      this.#backupSpaceProbe,
    ).catch(
      (error: unknown) =>
        `Could not check that the database backup fits before updating: ${error instanceof Error ? error.message : String(error)}. The server was not stopped.`,
    );
    if (!child.process.connected) return;
    if (backupBlocker !== undefined) {
      await reject(backupBlocker);
      return;
    }
    // Advisory: #startTrial repeats this check under the ownership lock. Refusing here keeps
    // the server running and shows the reason instead of cancelling after a restart.
    const cliLock = await tryAcquireCliDatabaseLock(
      NodePath.join(this.#baseDir, "userdata"),
      "exclusive",
    ).catch(() => null);
    if (cliLock === undefined) {
      await reject(
        "A t3 CLI command has the database open. Wait for it to finish, then retry the update. The server was not stopped.",
      );
      return;
    }
    cliLock?.close();

    const pending: PendingServiceUpdate = {
      id: NodeCrypto.randomUUID(),
      fromVersion: child.version,
      targetVersion: message.targetVersion,
      dbPath: message.dbPath,
      status: "pending",
      phase: "backup",
    };
    const next: ServiceState = { ...this.#state, update: pending };
    try {
      await this.#selectState(next);
    } catch (error) {
      await reject(error instanceof Error ? error.message : String(error));
      return;
    }
    await sendMessage(child.process, { type: "update-accepted", updateId: pending.id });
    this.#timer = setTimeout(() => this.#enqueue(() => this.#beginTrial(child)), HANDOFF_DELAY_MS);
  }

  async #beginTrial(child: ManagedChild): Promise<void> {
    const pending = this.#state.update;
    if (this.#child !== child || child.role !== "active" || pending?.status !== "pending") {
      return;
    }
    this.#timer = undefined;
    const checkBackup = async () => {
      try {
        const plan = await databaseFilePlan(pending.dbPath);
        assertDatabaseLayoutSafe(pending.dbPath, plan);
        await assertDatabaseOutsideBackupRoot(
          plan,
          NodePath.join(this.#baseDir, "runtime", "db-backup"),
        );
        await validateDatabaseBackup(this.#baseDir, pending, plan);
        return plan;
      } catch (cause) {
        if (isBackupRefusal(cause)) throw cause;
        // The offline path retries ordinary I/O failures after stopping the child.
      }
    };
    let finishOnlineBackup: ((discard?: boolean) => Promise<boolean>) | undefined;
    try {
      const before = await checkBackup();
      finishOnlineBackup = await startOnlineDatabaseBackup(
        this.#baseDir,
        pending,
        this.#backupSpaceProbe,
      );
      const after = await checkBackup();
      if (
        before !== undefined &&
        after !== undefined &&
        before.files.some((file, index) => file.target !== after.files[index]?.target)
      ) {
        throw new DatabaseLayoutConflictError(
          "The SQLite database paths changed during update preparation.",
        );
      }
    } catch (cause) {
      await finishOnlineBackup?.(true);
      this.#log(`[service-launcher] Database backup refused: ${String(cause)}\n`);
      const outcome = await this.#cancelPendingUpdate(pending, backupFailureReason(cause));
      await sendMessage(child.process, { type: "update-cancelled", outcome }).catch(
        () => undefined,
      );
      return;
    }
    if (this.#stopRequested) {
      await finishOnlineBackup?.(true);
      return;
    }
    try {
      this.#child = null;
      await this.#terminate(child.process);
      await this.#startTrial(pending, finishOnlineBackup);
    } finally {
      await finishOnlineBackup?.(true);
    }
  }

  async #handlePrepared(child: ManagedChild, updateId: string): Promise<void> {
    const pending = this.#state.update;
    if (
      child.role !== "trial" ||
      pending?.status !== "pending" ||
      pending.id !== updateId ||
      pending.targetVersion !== child.version
    ) {
      if (child.role === "trial" && pending?.status === "pending") {
        await this.#returnToPrevious(pending, "rolled-back", "invalid-prepared", child);
        return;
      }
      throw new Error("Trial child reported prepared for an unexpected update.");
    }
    this.#clearTimer();
    const committed = terminalUpdate({ pending, status: "committed" });
    const next: ServiceState = {
      ...this.#state,
      activeVersion: pending.targetVersion,
      update: committed,
    };
    await this.#selectState(next);
    child.role = "active";
    // The commit is already durable, so answer before the cleanup: the trial waits only
    // 30 seconds for this reply, and dropping the backup can take longer than that.
    try {
      await sendMessage(child.process, { type: "committed", updateId: committed.id });
    } finally {
      await discardDatabaseBackup(this.#baseDir, committed.id).catch(() => undefined);
      await this.#repointServiceUnit(committed.targetVersion);
    }
  }

  // Selection is durable before this best-effort unit reconciliation.
  async #repointServiceUnit(version: string): Promise<void> {
    const unit = this.#serviceUnit;
    if (unit === undefined) return;
    try {
      const release = await acquireServiceSelectionLock(unit.path);
      try {
        // The installer writes state before the unit under this lease. Do not
        // acquire its state lease here: the installer takes that lease first.
        const selected = await readServiceState(this.#statePath);
        if (
          selected.activeVersion !== this.#state.activeVersion ||
          selected.update?.id !== this.#state.update?.id ||
          selected.update?.status !== this.#state.update?.status
        ) {
          return;
        }
        const contents = decodeServiceUnit(await NodeFSP.readFile(unit.path));
        const installedBaseDir = serviceUnitBaseDirOf(contents);
        const real = (dir: string) => NodeFSP.realpath(dir).catch(() => NodePath.resolve(dir));
        if (
          installedBaseDir === undefined ||
          (await real(installedBaseDir)) !== (await real(this.#baseDir))
        ) {
          return;
        }
        const repointed = repointServiceUnit(contents, version);
        if (repointed !== contents) {
          await replaceFileDurably(
            unit.path,
            unit.path.endsWith(".xml") ? encodeServiceTask(repointed) : repointed,
          );
        }
        // A previous rename may have succeeded before reload failed.
        await unit.reload();
      } finally {
        release();
      }
    } catch (error) {
      process.stderr.write(
        `[service-launcher] Could not point ${unit.path} at t3@${version}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }

  async #handlePreparedTimeout(child: ManagedChild): Promise<void> {
    const pending = this.#state.update;
    if (this.#child !== child || child.role !== "trial" || pending?.status !== "pending") {
      return;
    }
    this.#timer = undefined;
    await this.#returnToPrevious(pending, "rolled-back", "prepared-timeout", child);
  }

  async #handleExit(
    child: ManagedChild,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): Promise<void> {
    if (this.#child !== child || this.#stopping) return;
    this.#child = null;
    if (code === STATE_DIR_OWNED_EXIT_CODE) {
      await this.#idleWhileStateDirOwned();
      return;
    }
    if (child.role === "trial") {
      this.#clearTimer();
      const pending = this.#state.update;
      if (pending?.status !== "pending") {
        throw new Error("Trial child exited without matching pending state.");
      }
      await this.#returnToPrevious(
        pending,
        "rolled-back",
        `candidate-exited:${String(code ?? signal ?? "unknown")}`,
      );
      return;
    }

    this.#clearTimer();
    const pending = this.#state.update;
    if (pending?.status === "pending") {
      await this.#startTrial(pending);
      return;
    }
    if (
      await this.#deferForDiskSpace(() =>
        this.#startChild(child.version, "active", this.#state.update),
      )
    )
      return;
    throw new Error(`Active child exited unexpectedly (${String(code ?? signal ?? "unknown")}).`);
  }

  // Stay idle until the lock frees to avoid supervisor restart loops. A pending update resumes its
  // trial, since the other owner may have migrated the database past fromVersion. Exit 78 comes
  // before the child opens the database. Reset to the backup phase before dropping the snapshot,
  // since the other owner may write while this launcher waits.
  async #idleWhileStateDirOwned(): Promise<void> {
    this.#clearTimer();
    const pending = this.#state.update;
    if (pending?.status === "pending") {
      await this.#selectState({ ...this.#state, update: { ...pending, phase: "backup" } });
      const discarded = await discardDatabaseBackup(this.#baseDir, pending.id).then(
        () => true,
        () => false,
      );
      if (!discarded) {
        await this.#cancelPendingUpdate(pending, "state-dir-owned");
      }
    }
    this.#releaseServing();
    this.#log(
      "[service-launcher] Another T3 Code server owns this T3 home. This service starts again once it stops.\n",
    );
    this.#stateDirFreeProbes = 0;
    // The interval also keeps Node alive: signal listeners alone do not.
    this.#timer = setInterval(
      () => this.#enqueue(() => this.#reclaimStateDir()),
      this.#stateDirOwnerPollMs,
    );
  }

  async #reclaimStateDir(): Promise<void> {
    if (this.#stopRequested) {
      this.#clearTimer();
      return;
    }
    if (this.#timer === undefined || this.#child !== null) return;
    const owned = await stateDirOwned(this.#baseDir);
    // A stop during the probe clears the timer.
    if (this.#timer === undefined) return;
    // A relaunching desktop app frees the home for a few seconds; leave it that gap.
    this.#stateDirFreeProbes = owned ? 0 : this.#stateDirFreeProbes + 1;
    if (this.#stateDirFreeProbes < 2) return;
    this.#clearTimer();
    await this.#claimServing();
    this.#log("[service-launcher] The T3 home is free again. Starting the server.\n");
    const update = this.#state.update;
    if (update?.status === "pending") await this.#startTrial(update);
    else await this.#startChild(this.#state.activeVersion, "active", update);
  }

  async #cancelPendingUpdate(pending: PendingServiceUpdate, reason: string) {
    const outcome = terminalUpdate({ pending, status: "failed", reason });
    await this.#selectState({
      ...this.#state,
      activeVersion: pending.fromVersion,
      update: { ...outcome, cancelledDbPath: pending.dbPath },
    });
    return outcome;
  }

  async #failWithoutRestore(pending: PendingServiceUpdate, reason: string): Promise<void> {
    await this.#cancelPendingUpdate(pending, reason);
    await this.#startChild(pending.fromVersion, "active", this.#state.update);
  }

  async #returnToPrevious(
    pending: PendingServiceUpdate,
    status: "rolled-back" | "failed",
    reason: string,
    child?: ManagedChild,
  ): Promise<void> {
    if (child !== undefined) {
      this.#child = null;
      await this.#terminate(child.process);
    }
    if (await this.#deferForDiskSpace(() => this.#returnToPrevious(pending, status, reason)))
      return;
    const outcome = terminalUpdate({ pending, status, reason });
    const next: ServiceState = {
      ...this.#state,
      activeVersion: pending.fromVersion,
      update: outcome,
    };
    try {
      const stateDir = NodePath.join(this.#baseDir, "userdata");
      const ownership = await tryAcquireStateDirOwnership(stateDir);
      if (ownership === undefined) throw new Error("another server owns this T3 home");
      try {
        await restoreDatabaseBackup(this.#baseDir, pending);
        await this.#selectState(next);
      } finally {
        ownership.close();
      }
    } catch (cause) {
      throw new Error(
        `SQLite rollback recovery required for update ${pending.id}: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }
    await discardDatabaseBackup(this.#baseDir, pending.id).catch(() => undefined);
    try {
      await this.#startChild(next.activeVersion, "active", outcome);
    } finally {
      await this.#repointServiceUnit(next.activeVersion);
    }
  }
}

/** Task Scheduler cannot set variables or redirect output, so a Windows task passes them as flags. */
export interface LauncherOptions {
  readonly baseDir?: string | undefined;
  readonly logFile?: string | undefined;
  readonly serviceUnit?: string | undefined;
}

export async function main(options: LauncherOptions = {}): Promise<void> {
  const baseDir = options.baseDir ?? process.env.T3CODE_HOME;
  if (baseDir === undefined || baseDir.trim() === "") {
    throw new Error("T3CODE_HOME is required by the T3 Code service launcher.");
  }
  const output =
    options.logFile === undefined ? undefined : NodeFS.openSync(options.logFile, "a", 0o600);
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  const windows = process.platform === "win32";
  let logTimer: NodeJS.Timeout | undefined;
  // A failed stderr write (ENOSPC on a redirected log) is emitted asynchronously; without a listener it is fatal.
  process.stderr.on("error", () => undefined);
  try {
    // What the service manager started the launcher with. It locates the unit; service.env
    // changes only what the server gets.
    const managerEnvironment = {
      ...process.env,
      T3CODE_HOME: baseDir,
      ...(options.serviceUnit === undefined ? {} : { [SERVICE_UNIT_ENV]: options.serviceUnit }),
    };
    const environment = await readServiceEnvironment(baseDir, managerEnvironment);
    const statePath = NodePath.join(baseDir, "runtime", SERVICE_STATE_FILE);
    const serviceUnit = await serviceUnitFromEnvironment(managerEnvironment);
    const contents =
      (await readStateContents(statePath)) ??
      (await recoverServiceState(baseDir, statePath, serviceUnit));
    let state = parseServiceState(contents);
    if (state === undefined) {
      state = adoptLegacyServiceState(contents);
      if (state === undefined) throw new Error("Service state is invalid or unsupported.");
      if (!(await runtimeExists(baseDir, state.activeVersion))) {
        throw new Error(`Selected t3@${state.activeVersion} runtime is missing or incomplete.`);
      }
    }
    const logPath = await serviceLogPath(options, serviceUnit);
    if (logPath !== undefined) {
      await boundServiceLog(logPath);
      logTimer = setInterval(
        () => void boundServiceLog(logPath),
        SERVICE_LOG_CHECK_INTERVAL_MS,
      ).unref();
    }
    const launcher = new Launcher(baseDir, state, {
      environment,
      ...(serviceUnit === undefined ? {} : { serviceUnit }),
      ...(output === undefined ? {} : { output }),
      ...(windows ? { lockPath: serviceLauncherLockPath(baseDir) } : {}),
    });
    // Ending a scheduled task kills its console host without a signal; the console read fails instead.
    const watchConsole = windows && process.stdin.isTTY === true;
    const onConsoleLost = () => void launcher.stop("SIGTERM");
    if (watchConsole) {
      process.stdin.on("error", () => undefined);
      process.stdin.once("close", onConsoleLost);
      process.stdin.resume();
    }
    try {
      await launcher.run();
    } finally {
      if (watchConsole) {
        process.stdin.off("close", onConsoleLost);
        process.stdin.destroy();
      }
    }
  } catch (cause) {
    if (output !== undefined) {
      NodeFS.writeSync(
        output,
        `[service-launcher] ${cause instanceof Error ? cause.message : String(cause)}\n`,
      );
    }
    // Agents the server left behind keep the console host, and so the task, running; ending it
    // lets the next repeating trigger start the service again.
    if (windows && options.serviceUnit !== undefined) {
      const taskName = serviceTaskName(process.env.USERDOMAIN ?? "", process.env.USERNAME ?? "");
      NodeChildProcess.spawnSync(SCHTASKS(), ["/End", "/TN", taskName], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
    throw cause;
  } finally {
    clearInterval(logTimer);
    if (output !== undefined) NodeFS.closeSync(output);
  }
}
