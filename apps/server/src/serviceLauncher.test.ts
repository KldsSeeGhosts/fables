// @effect-diagnostics-next-line nodeBuiltinImport:off - observes the children the launcher spawns with Node built-ins.
import type * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off - the free-space probe is a plain Promise callback.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off - models the service manager reading disk through the launcher's Promise callback.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off - locates files inside the native Windows launcher fixture.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { SERVER_EXIT_CODE_STATE_DIR_OWNED } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { afterAll, beforeAll, vi } from "vite-plus/test";

import {
  renderBootServicePlist,
  renderBootServiceTask,
  renderBootServiceUnit,
} from "./cloud/bootService.ts";
import { ServiceLauncherHostProcess } from "./cloud/serviceLauncherClient.ts";
import * as ServerConfig from "./config.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as ServerOwnership from "./serverOwnership.ts";
import {
  databaseBackupBlocker,
  Launcher,
  main,
  readServiceEnvironment,
  type BackupSpaceProbe,
  readServiceState,
  registerServiceTask,
  serviceLauncherIsRunning,
  serviceLauncherIsServing,
  serviceLauncherLockPath,
  stateDirOwned,
  tryAcquireCliDatabaseLock,
  writeServiceState,
} from "./serviceLauncher.ts";
import {
  compareExactServiceVersions,
  decodeServiceState,
  isExactServiceVersion,
  decodeServiceUnit,
  disabledServiceTask,
  SERVICE_ENV_FILE,
  SERVICE_LAUNCHER_CONTEXT_ENV,
  SERVICE_LAUNCHER_PROTOCOL,
  SERVICE_RESTART_PENDING_FILE,
  SERVICE_STOP_MARKER_FILE,
} from "./cloud/serviceProtocol.ts";

const spawnedChildren = vi.hoisted((): Array<NodeChildProcess.ChildProcess> => []);
const spawnHook = vi.hoisted(() => ({
  current: undefined as ((child: NodeChildProcess.ChildProcess) => void) | undefined,
}));

const failRm = vi.hoisted(() => ({ path: undefined as string | undefined }));
const interruptAfterRm = vi.hoisted(() => ({ path: undefined as string | undefined }));
const failAccess = vi.hoisted(() => ({ run: undefined as ((path: string) => void) | undefined }));
const failDirectorySync = vi.hoisted(() => ({ path: undefined as string | undefined }));

const slowRm = vi.hoisted(() => ({
  path: undefined as string | undefined,
  started: undefined as (() => void) | undefined,
  wait: undefined as Promise<void> | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFSP>();
  const rm: typeof actual.rm = async (path, options) => {
    if (path === slowRm.path) {
      slowRm.started?.();
      await slowRm.wait;
    }
    if (path === failRm.path) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    await actual.rm(path, options);
    if (path === interruptAfterRm.path) throw new Error("launcher interrupted");
  };
  const access: typeof actual.access = async (path, mode) => {
    failAccess.run?.(String(path));
    await actual.access(path, mode);
  };
  const open: typeof actual.open = async (...args) => {
    const handle = await actual.open(...args);
    if (args[0] === failDirectorySync.path) {
      handle.sync = async () => {
        throw Object.assign(new Error("Directory sync failed."), { code: "EIO" });
      };
    }
    return handle;
  };
  return { ...actual, access, open, rm };
});

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeChildProcess>();
  const spawn = (...args: Parameters<typeof actual.spawn>) => {
    const child = actual.spawn(...args);
    spawnedChildren.push(child);
    spawnHook.current?.(child);
    return child;
  };
  return { ...actual, spawn: spawn as typeof actual.spawn };
});

// oxlint-disable-next-line t3code/no-global-process-runtime -- Records the host before tests simulate another platform.
const HOST_PLATFORM = process.platform;

let windowsRuntimeFixture: { readonly directory: string; readonly executable: string } | undefined;
let canCreateFileSymlinks = true;
const FILE_SYMLINK_SKIP = "This Windows account cannot create file symlinks (EPERM).";

beforeAll(async () => {
  if (HOST_PLATFORM !== "win32") return;
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-launcher-sea-"));
  const loaderPath = NodePath.join(directory, "loader.cjs");
  const executable = NodePath.join(directory, "t3-fixture.exe");
  const configPath = NodePath.join(directory, "sea.json");
  await NodeFSP.writeFile(
    loaderPath,
    `const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
try {
  const entry = path.join(path.dirname(process.execPath), "runtime-entry.cjs");
  const child = new Module(entry, module);
  child.filename = entry;
  child.paths = Module._nodeModulePaths(path.dirname(entry));
  child._compile(fs.readFileSync(entry, "utf8"), entry);
} catch (error) {
  console.error(error);
  process.exit(2);
}
`,
  );
  await NodeFSP.writeFile(
    configPath,
    JSON.stringify({
      main: loaderPath,
      output: executable,
      disableExperimentalSEAWarning: true,
      useCodeCache: false,
    }),
  );
  const probeLink = NodePath.join(directory, "symlink-probe");
  try {
    await NodeFSP.symlink(configPath, probeLink, "file");
    await NodeFSP.unlink(probeLink);
  } catch (cause) {
    if (!(cause instanceof Error && "code" in cause && cause.code === "EPERM")) throw cause;
    canCreateFileSymlinks = false;
  }
  const childProcess = await import("node:child_process");
  await new Promise<void>((resolve, reject) => {
    childProcess.execFile(process.execPath, ["--build-sea", configPath], (error, _stdout, stderr) =>
      error === null ? resolve() : reject(new Error(`Could not build the test SEA: ${stderr}`)),
    );
  });
  windowsRuntimeFixture = { directory, executable };
});

afterAll(async () => {
  if (windowsRuntimeFixture !== undefined) {
    await NodeFSP.rm(windowsRuntimeFixture.directory, { recursive: true, force: true });
  }
});

const writeSparseFile = (filePath: string, size: number) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFileString(filePath, "");
    yield* fileSystem.truncate(filePath, size);
  });

const backupSnapshotMetadata = (input: {
  readonly dbPath: string;
  readonly sqlitePath: string;
  readonly mainTargetPath: string;
  readonly wal?: boolean;
  readonly shm?: boolean;
}) =>
  `${JSON.stringify(
    {
      format: 1,
      platform: HOST_PLATFORM,
      dbPath: input.dbPath,
      sqlitePath: input.sqlitePath,
      mainTargetPath: input.mainTargetPath,
      journalFree: true,
      files: [
        { suffix: "", sourcePath: input.mainTargetPath, present: true },
        { suffix: "-wal", sourcePath: `${input.sqlitePath}-wal`, present: input.wal === true },
        { suffix: "-shm", sourcePath: `${input.sqlitePath}-shm`, present: input.shm === true },
      ],
    },
    null,
    2,
  )}\n`;

const stubProcessPlatform = (platform: NodeJS.Platform) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
      if (descriptor === undefined) throw new Error("process.platform cannot be redefined.");
      Object.defineProperty(process, "platform", { ...descriptor, value: platform });
      return descriptor;
    }),
    (descriptor) =>
      Effect.sync(() => {
        Object.defineProperty(process, "platform", descriptor);
      }),
  );

it("accepts only exact semantic versions", () => {
  for (const version of ["0.0.0", "1.2.3", "1.2.3-alpha.1", "1.2.3-0", "1.2.3+001"]) {
    assert.isTrue(isExactServiceVersion(version), version);
  }
  for (const version of ["latest", "01.2.3", "1.2.3-01", "1.2.3-alpha..1", "1.2.3+."]) {
    assert.isFalse(isExactServiceVersion(version), version);
  }
});

it("orders exact semantic versions without treating build metadata as precedence", () => {
  assert.equal(compareExactServiceVersions("1.2.3", "1.2.3"), 0);
  assert.equal(compareExactServiceVersions("1.2.4", "1.2.3"), 1);
  assert.equal(compareExactServiceVersions("2.0.0-alpha.1", "2.0.0-alpha.2"), -1);
  assert.equal(compareExactServiceVersions("2.0.0-alpha.2", "2.0.0-alpha.beta"), -1);
  assert.equal(compareExactServiceVersions("2.0.0-alpha-beta", "2.0.0-alpha-alpha"), 1);
  assert.equal(compareExactServiceVersions("2.0.0", "2.0.0-rc.1"), 1);
  assert.equal(compareExactServiceVersions("2.0.0+one", "2.0.0+two"), 0);
});

it("rejects contradictory service state", () => {
  assert.isUndefined(
    decodeServiceState({
      protocol: SERVICE_LAUNCHER_PROTOCOL,
      activeVersion: "0.0.31",
      update: {
        id: "update-1",
        fromVersion: "0.0.30",
        targetVersion: "0.0.32",
        dbPath: "/tmp/state.sqlite",
        status: "pending",
      },
    }),
  );

  assert.isUndefined(
    decodeServiceState({
      protocol: SERVICE_LAUNCHER_PROTOCOL,
      activeVersion: "1.0.0",
      update: {
        id: "update-3",
        fromVersion: "1.0.0",
        targetVersion: "1.1.0",
        status: "pending",
      },
    }),
  );

  assert.isUndefined(
    decodeServiceState({
      protocol: SERVICE_LAUNCHER_PROTOCOL,
      activeVersion: "1.0.0",
      update: {
        id: "update-2",
        fromVersion: "1.0.0",
        targetVersion: "0.9.0",
        dbPath: "/tmp/state.sqlite",
        status: "pending",
      },
    }),
  );
});

const unitPlan = (root: string, version: string) => ({
  program: [`${root.replaceAll("\\", "/")}/runtime/versions/${version}/t3`, "__service-launcher"],
  baseDir: root,
  logPath: `${root}/logs/boot-service.log`,
  unitPath: `${root}/unit/t3code.service`,
});

const linkDirectory = (fs: FileSystem.FileSystem, target: string, link: string) =>
  HOST_PLATFORM === "win32"
    ? Effect.promise(() => NodeFSP.symlink(target, link, "junction"))
    : fs.symlink(target, link);

const writeFakeRuntime = (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  versionDir: string,
  childSource: string,
) =>
  Effect.gen(function* () {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Simulated Windows needs the launcher's effective platform.
    const executableName = process.platform === "win32" ? "t3.exe" : "t3";
    const entryPath = path.join(versionDir, executableName);
    yield* fs.makeDirectory(versionDir, { recursive: true });
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Native and simulated Windows need different executable shapes.
    if (process.platform === "win32" && HOST_PLATFORM === "win32") {
      const fixture = windowsRuntimeFixture;
      if (fixture === undefined) {
        throw new Error("The native Windows launcher executable fixture was not built.");
      }
      yield* Effect.promise(async () => {
        await NodeFSP.link(fixture.executable, entryPath).catch(() =>
          NodeFSP.copyFile(fixture.executable, entryPath),
        );
      });
      const commonJsSource = childSource.replace(
        /^import\s+(.+?)\s+from\s+(["'][^"']+["']);$/gm,
        (_match, names: string, specifier: string) => `const ${names} = require(${specifier});`,
      );
      yield* fs.writeFileString(path.join(versionDir, "runtime-entry.cjs"), commonJsSource);
      // oxlint-disable-next-line t3code/no-global-process-runtime -- Simulated Windows still runs the host shell.
    } else if (process.platform === "win32") {
      yield* fs.writeFileString(path.join(versionDir, "runtime-entry"), childSource);
      yield* fs.writeFileString(
        entryPath,
        `#!/bin/sh\nexec '${process.execPath}' "$(dirname "$0")/runtime-entry" "$@"\n`,
      );
    } else {
      yield* fs.writeFileString(entryPath, `#!${process.execPath}\n${childSource}`);
    }
    yield* fs.chmod(entryPath, 0o755);
    yield* fs.writeFileString(
      path.join(versionDir, ".install-complete"),
      `${path.basename(versionDir)}\n`,
    );
    return entryPath;
  });

const runLauncher = async (root: string) => {
  vi.stubEnv("T3CODE_HOME", root);
  try {
    await main();
  } finally {
    vi.unstubAllEnvs();
  }
};

const fakeServiceUnit = (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
  version: string,
  render = renderBootServiceUnit,
) =>
  Effect.gen(function* () {
    const plan = unitPlan(root, version);
    yield* fs.makeDirectory(path.dirname(plan.unitPath), { recursive: true });
    const contents = render(plan);
    yield* fs.writeFileString(plan.unitPath, contents);
    const unit = {
      path: plan.unitPath,
      reloads: 0,
      loadedContents: contents,
      failReload: false,
      reload: async () => {
        unit.reloads += 1;
        if (unit.failReload) throw new Error("daemon-reload failed");
        unit.loadedContents = await NodeFSP.readFile(unit.path, "utf8");
      },
    };
    return unit;
  });

it.layer(NodeServices.layer)("service state persistence", (it) => {
  it.effect.each([
    "startup",
    "log write fails",
    "home probe error",
    "database probe error",
    "pending update",
    "update handoff",
    "trial exit",
    "failed trial start",
    "stop",
  ] as const)("waits for disk recovery during %s without losing the update lifecycle", (scenario) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-disk-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "statev2.sqlite");
      let backupPath = path.join(root, "runtime", "db-backup", "disk-update");
      const pending = {
        id: "disk-update",
        fromVersion: "1.0.0",
        targetVersion: "1.1.0",
        dbPath: databasePath,
        status: "pending" as const,
        phase: "backup" as const,
      };
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      yield* fs.writeFileString(databasePath, "before trial");
      const childSource = `
const fs = require("node:fs");
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
process.on("message", (message) => { if (message.type === "stop") process.exit(0); });
if (context.update?.status === "pending") {
  if (context.childVersion !== context.update.targetVersion) throw new Error("wrong trial version");
  if (fs.readFileSync(${JSON.stringify(path.dirname(backupPath))} + "/" + context.update.id + "/database", "utf8") !== "before trial") {
    throw new Error("missing original backup");
  }
  if (${JSON.stringify(scenario)} === "trial exit") {
    fs.writeFileSync(context.update.dbPath, "migrated");
    process.on("message", () => process.exit(1));
    process.send("migrated");
  } else {
    process.send({ type: "prepared", updateId: context.update.id });
    process.on("message", (message) => {
      if (message.type === "committed") process.send("ready");
    });
  }
} else if (${JSON.stringify(scenario)} === "update handoff" && context.update === undefined) {
  process.on("message", (message) => {
    if (message.type === "update-accepted") process.send("exiting");
    if (message === "exit") process.exit(0);
  });
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: ${JSON.stringify(databasePath)} });
} else {
  process.send("ready");
}
setInterval(() => {}, 1_000);
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
          ...([
            "startup",
            "log write fails",
            "home probe error",
            "database probe error",
            "update handoff",
            "stop",
          ].includes(scenario)
            ? {}
            : { update: pending }),
        }),
      );
      let low = [
        "startup",
        "log write fails",
        "home probe error",
        "database probe error",
        "pending update",
        "stop",
      ].includes(scenario);
      let recovered = false;
      const blocked = Promise.withResolvers<void>();
      const ready = Promise.withResolvers<void>();
      const probing = Promise.withResolvers<void>();
      const capacityResult = Promise.withResolvers<void>();
      const actualStatfs = NodeFSP.statfs;
      const stats = yield* Effect.promise(() => actualStatfs(root));
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          vi.useFakeTimers({
            toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"],
          });
          const capacity = vi.spyOn(NodeFSP, "statfs").mockImplementation(async (directory) => {
            if (scenario === "stop" && directory === root) {
              probing.resolve();
              await capacityResult.promise;
            }
            if (
              (scenario === "home probe error" && directory === root) ||
              (scenario === "database probe error" && directory === path.dirname(databasePath))
            ) {
              throw new Error("statfs unavailable");
            }
            if (scenario === "failed trial start" && !recovered && NodeFS.existsSync(backupPath))
              low = true;
            return { ...stats, bavail: low ? 0 : 1024 ** 4, bsize: 1 };
          });
          const log = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
            if (String(chunk).includes("Waiting for free space")) {
              blocked.resolve();
              if (scenario === "log write fails") {
                throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
              }
            }
            return true;
          });
          spawnHook.current = (child) =>
            child.on("message", (message) => {
              if (message === "ready") ready.resolve();
              if (message === "migrated" || message === "exiting") {
                low = true;
                child.send("exit");
              }
            });
          return { capacity, log };
        }),
        ({ capacity, log }) =>
          Effect.sync(() => {
            capacity.mockRestore();
            log.mockRestore();
            spawnHook.current = undefined;
            vi.useRealTimers();
          }),
      );
      const beforeSpawns = spawnedChildren.length;
      const launcher = new Launcher(root, yield* Effect.promise(() => readServiceState(statePath)));
      const running = launcher.run();
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          await launcher.stop("SIGTERM");
          await running;
        }),
      );
      if (scenario === "stop") {
        yield* Effect.promise(() => probing.promise);
        const stopping = launcher.stop("SIGTERM");
        capacityResult.resolve();
        yield* Effect.promise(() => stopping);
        yield* Effect.promise(() => running);
        assert.equal(spawnedChildren.length, beforeSpawns);
        assert.equal(vi.getTimerCount(), 0);
        return;
      }
      yield* Effect.promise(() => Promise.race([blocked.promise, ready.promise, running]));
      assert.equal(
        spawnedChildren.length - beforeSpawns,
        ["trial exit", "update handoff"].includes(scenario) ? 1 : 0,
      );
      if (scenario === "update handoff") {
        const state = yield* Effect.promise(() => readServiceState(statePath));
        backupPath = path.join(root, "runtime", "db-backup", state.update!.id);
      }
      assert.equal(
        yield* fs.exists(backupPath),
        scenario === "trial exit" || scenario === "failed trial start",
      );
      if (scenario === "trial exit")
        assert.equal(yield* fs.readFileString(databasePath), "migrated");
      if (scenario === "failed trial start") {
        yield* fs.remove(path.join(root, "runtime", "versions", "1.1.0"), { recursive: true });
      }
      low = false;
      recovered = true;
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(30_000));
      yield* Effect.promise(() => Promise.race([ready.promise, running]));
      // Stopping drains the queue, including the backup drop that follows the "committed" reply.
      yield* Effect.promise(() => launcher.stop("SIGTERM"));
      const state = yield* Effect.promise(() => readServiceState(statePath));
      assert.equal(
        state.activeVersion,
        ["pending update", "update handoff"].includes(scenario) ? "1.1.0" : "1.0.0",
      );
      assert.equal(
        state.update?.status,
        {
          startup: undefined,
          "log write fails": undefined,
          "home probe error": undefined,
          "database probe error": undefined,
          "pending update": "committed",
          "update handoff": "committed",
          "trial exit": "rolled-back",
          "failed trial start": "failed",
        }[scenario],
      );
      assert.equal(yield* fs.readFileString(databasePath), "before trial");
      assert.isFalse(yield* fs.exists(backupPath));
    }),
  );

  it.effect(
    "loads optional service.env literally without changing inherited or managed variables",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-env-" });
        const inherited = Object.freeze({
          PATH: "inherited-path",
          T3CODE_HOME: root,
          T3_BOOT_SERVICE_UNIT: "managed-unit",
          T3_SERVICE_LAUNCHER_CONTEXT: "managed-context",
          T3CODE_PORT: "ambient",
        });
        assert.deepEqual(
          yield* Effect.promise(() => readServiceEnvironment(root, inherited)),
          inherited,
        );
        yield* fs.writeFileString(
          path.join(root, SERVICE_ENV_FILE),
          [
            "# service configuration",
            "export T3CODE_PORT=1234 # inline comment",
            'T3CODE_TOKEN="literal $HOME ${USER} $(whoami) # token"',
            'MULTILINE="first\nsecond"',
            "EMPTY=",
            "PATH=/bad",
            "Path=/bad",
            "T3CODE_HOME=/bad",
            "t3code_home=/bad",
            "T3_BOOT_SERVICE_UNIT=bad",
            "t3_boot_service_unit=bad",
            "T3_SERVICE_LAUNCHER_CONTEXT=bad",
            "t3_service_launcher_context=bad",
          ].join("\n"),
        );
        assert.deepEqual(yield* Effect.promise(() => readServiceEnvironment(root, inherited)), {
          ...inherited,
          T3CODE_PORT: "1234",
          T3CODE_TOKEN: "literal $HOME ${USER} $(whoami) # token",
          MULTILINE: "first\nsecond",
          EMPTY: "",
        });
      }),
  );

  it.effect("registers its task again without enabling one the CLI disabled", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-task-" });
      const unitPath = path.join(root, "t3code-task.xml");
      const unit = renderBootServiceTask(unitPlan(root, "1.1.0"), {
        userId: "PC\\theo",
        homeDir: "C:\\Users\\theo",
        conhostPath: "conhost.exe",
      });
      yield* fs.writeFileString(unitPath, unit);
      // Task Scheduler's copy: `t3 doctor` disabled it to keep the service stopped.
      let task = disabledServiceTask(unit.replace("1.1.0", "1.0.0"));
      const schtasks = async (...args: ReadonlyArray<string>) => {
        if (args[0] === "/Create") task = decodeServiceUnit(await NodeFSP.readFile(args[2] ?? ""));
        return { stdout: task };
      };

      yield* Effect.promise(() => registerServiceTask(unitPath, "t3code-PC-theo", schtasks));
      assert.equal(task, disabledServiceTask(unit));
      assert.deepEqual(yield* fs.readDirectory(root), ["t3code-task.xml"]);

      task = unit.replace("1.1.0", "1.0.0");
      yield* Effect.promise(() => registerServiceTask(unitPath, "t3code-PC-theo", schtasks));
      assert.equal(task, unit);
    }),
  );

  it.effect("finds its unit through the manager's environment, not service.env", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-unit-" });
      const home = path.join(root, "home");
      const unitPath = path.join(home, "Library", "LaunchAgents", "t3code.plist");
      const render = (version: string) =>
        renderBootServicePlist(unitPlan(root, version), { homeDir: home, environmentPath: "" });
      yield* fs.makeDirectory(path.dirname(unitPath), { recursive: true });
      yield* fs.writeFileString(unitPath, render("1.0.0"));
      // The server may run with another HOME; the launch agent still lives in the manager's.
      yield* fs.writeFileString(path.join(root, SERVICE_ENV_FILE), "HOME=/elsewhere\n");
      yield* writeFakeRuntime(
        fs,
        path,
        path.join(root, "runtime", "versions", "1.1.0"),
        "process.exit(0);\n",
      );
      yield* Effect.promise(() =>
        writeServiceState(path.join(root, "runtime", "service-state.json"), {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.1.0",
          update: {
            id: "update-1",
            fromVersion: "1.0.0",
            targetVersion: "1.1.0",
            status: "committed",
          },
        }),
      );
      vi.stubEnv("HOME", home);
      vi.stubEnv("T3_BOOT_SERVICE_UNIT", "t3code.plist");

      yield* Effect.promise(() =>
        expect(runLauncher(root)).rejects.toThrow("Active child exited unexpectedly (0)."),
      );

      assert.equal(yield* fs.readFileString(unitPath), render("1.1.0"));
    }),
  );

  it.effect.skipIf(HOST_PLATFORM !== "linux")(
    "repoints the systemd unit the manager loads when environment.d moves XDG_CONFIG_HOME",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-xdg-" });
        const home = path.join(root, "home");
        const managerUnitDir = path.join(home, ".config", "systemd", "user");
        const unitPath = path.join(managerUnitDir, "t3code.service");
        const render = (version: string) =>
          renderBootServiceUnit({ ...unitPlan(root, version), unitPath });
        yield* fs.makeDirectory(managerUnitDir, { recursive: true });
        yield* fs.writeFileString(unitPath, render("1.0.0"));
        // Fake manager: busctl reports the unit search path, systemctl reloads.
        const bin = path.join(root, "bin");
        yield* fs.makeDirectory(bin, { recursive: true });
        const unitPathJson = JSON.stringify({
          type: "as",
          data: [`${managerUnitDir}.control`, managerUnitDir, "/usr/lib/systemd/user"],
        });
        yield* fs.writeFileString(
          path.join(bin, "busctl"),
          `#!/bin/sh\nprintf '%s\\n' '${unitPathJson}'\n`,
        );
        yield* fs.writeFileString(
          path.join(bin, "systemctl"),
          `#!/bin/sh\n[ "$*" = "--user daemon-reload" ] && echo reload >> '${path.join(root, "reloads")}'\n`,
        );
        yield* fs.chmod(path.join(bin, "busctl"), 0o755);
        yield* fs.chmod(path.join(bin, "systemctl"), 0o755);
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", "1.1.0"),
          "process.exit(0);\n",
        );
        yield* Effect.promise(() =>
          writeServiceState(path.join(root, "runtime", "service-state.json"), {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.1.0",
            update: {
              id: "update-1",
              fromVersion: "1.0.0",
              targetVersion: "1.1.0",
              status: "committed",
            },
          }),
        );
        vi.stubEnv("PATH", bin);
        vi.stubEnv("HOME", home);
        // environment.d changes what services inherit, not where the manager reads units.
        vi.stubEnv("XDG_CONFIG_HOME", path.join(home, "service-config"));
        vi.stubEnv("T3_BOOT_SERVICE_UNIT", "t3code.service");

        yield* Effect.promise(() =>
          expect(runLauncher(root)).rejects.toThrow("Active child exited unexpectedly (0)."),
        );

        assert.equal(yield* fs.readFileString(unitPath), render("1.1.0"));
        assert.equal(yield* fs.readFileString(path.join(root, "reloads")), "reload\n");
      }),
  );

  it.effect("keeps the service manager's append log bounded when it starts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-log-" });
      const home = path.join(root, "home");
      const unitPath = path.join(home, "Library", "LaunchAgents", "t3code.plist");
      const plan = unitPlan(root, "1.0.0");
      yield* fs.makeDirectory(path.dirname(unitPath), { recursive: true });
      yield* fs.writeFileString(
        unitPath,
        renderBootServicePlist(plan, { homeDir: home, environmentPath: "" }),
      );
      const oversized = 64 * 1024 * 1024;
      yield* fs.makeDirectory(path.dirname(plan.logPath), { recursive: true });
      yield* fs.writeFileString(plan.logPath, "");
      yield* fs.truncate(plan.logPath, oversized);
      yield* writeFakeRuntime(
        fs,
        path,
        path.join(root, "runtime", "versions", "1.0.0"),
        "process.exit(0);\n",
      );
      yield* Effect.promise(() =>
        writeServiceState(path.join(root, "runtime", "service-state.json"), {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
        }),
      );
      vi.stubEnv("HOME", home);
      vi.stubEnv("T3_BOOT_SERVICE_UNIT", "t3code.plist");

      yield* Effect.promise(() =>
        expect(runLauncher(root)).rejects.toThrow("Active child exited unexpectedly (0)."),
      );

      const { size } = yield* fs.stat(plan.logPath);
      expect(Number(size)).toBeLessThan(oversized);
    }),
  );

  it.effect("adopts a legacy install record without rewriting it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-migrate-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const activeVersion = "0.0.43-nightly.20260919.1962+build.1";
      const versionDir = path.join(root, "runtime", "versions", activeVersion);
      yield* writeFakeRuntime(
        fs,
        path,
        versionDir,
        `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(path.join(versionDir, "started"))}, "");
process.exit(0);
`,
      );
      const legacyContents = `{ "protocol": 2, "activeVersion": "${activeVersion}" }`;
      yield* fs.writeFileString(statePath, legacyContents);
      const restartPending = path.join(root, "runtime", ".restart-pending");
      yield* fs.writeFileString(restartPending, `${activeVersion}\n`);

      yield* Effect.promise(() =>
        expect(runLauncher(root)).rejects.toThrow("Active child exited unexpectedly (0)."),
      );

      assert.isTrue(yield* fs.exists(path.join(versionDir, "started")));
      assert.isFalse(yield* fs.exists(restartPending));
      assert.equal(yield* fs.readFileString(statePath), legacyContents);
    }),
  );

  it.effect("starts the runtime in a T3 home whose name ends in a space", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-space-" });
      const root = path.join(parent, "T3 data ");
      const versionDir = path.join(root, "runtime", "versions", "1.0.0");
      yield* writeFakeRuntime(
        fs,
        path,
        versionDir,
        `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(path.join(versionDir, "started"))}, "");
process.exit(0);
`,
      );
      yield* fs.writeFileString(
        path.join(root, "runtime", "service-state.json"),
        JSON.stringify({ protocol: 4, activeVersion: "1.0.0" }),
      );

      yield* Effect.promise(() =>
        expect(runLauncher(root)).rejects.toThrow("Active child exited unexpectedly (0)."),
      );

      assert.isTrue(yield* fs.exists(path.join(versionDir, "started")));
    }),
  );

  it.effect("starts the installed runtime when the service state file is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-no-state-" });
      const versionDir = path.join(root, "runtime", "versions", "1.0.0");
      yield* writeFakeRuntime(
        fs,
        path,
        versionDir,
        `
import { writeFileSync } from "node:fs";
writeFileSync(new URL("./started", import.meta.url), "");
process.exit(0);
`,
      );

      yield* Effect.promise(() =>
        expect(runLauncher(root)).rejects.toThrow("Active child exited unexpectedly (0)."),
      );

      assert.isTrue(yield* fs.exists(path.join(versionDir, "started")));
    }),
  );

  it.effect("refuses non-install legacy documents without rewriting or spawning", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-reject-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      yield* writeFakeRuntime(
        fs,
        path,
        path.join(root, "runtime", "versions", "1.0.0"),
        "process.exit(0);\n",
      );
      const legacy = { protocol: 2, activeVersion: "1.0.0" };
      const childCount = spawnedChildren.length;
      for (const contents of [
        JSON.stringify({
          ...legacy,
          update: {
            id: "u",
            fromVersion: "1.0.0",
            targetVersion: "1.1.0",
            dbPath: "/tmp/state.sqlite",
            status: "pending",
          },
        }),
        JSON.stringify({ ...legacy, update: null }),
        JSON.stringify({ ...legacy, extra: true }),
        JSON.stringify({ ...legacy, protocol: 1 }),
        JSON.stringify({ ...legacy, protocol: 5 }),
        JSON.stringify({ ...legacy, activeVersion: "latest" }),
        "{ invalid JSON",
      ]) {
        yield* fs.writeFileString(statePath, contents);
        yield* Effect.promise(() =>
          expect(runLauncher(root)).rejects.toThrow("Service state is invalid or unsupported."),
        );
        assert.equal(yield* fs.readFileString(statePath), contents);
        assert.equal(spawnedChildren.length, childCount);
      }
    }),
  );

  it.effect("refuses a legacy state whose runtime is missing without rewriting or spawning", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-layout-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const contents = '{ "protocol": 2, "activeVersion": "1.0.0" }';
      yield* fs.makeDirectory(path.dirname(statePath), { recursive: true });
      yield* fs.writeFileString(statePath, contents);
      const childCount = spawnedChildren.length;

      yield* Effect.promise(() =>
        expect(runLauncher(root)).rejects.toThrow(
          "Selected t3@1.0.0 runtime is missing or incomplete.",
        ),
      );
      assert.equal(yield* fs.readFileString(statePath), contents);
      assert.equal(spawnedChildren.length, childCount);
    }),
  );

  it.effect("a fresh launcher clears a restart deferred by t3 update", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-restart-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const restartPending = path.join(root, "runtime", SERVICE_RESTART_PENDING_FILE);
      yield* writeFakeRuntime(
        fs,
        path,
        path.join(root, "runtime", "versions", "1.0.0"),
        "setInterval(() => {}, 1_000);\n",
      );
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
        }),
      );
      const run = () =>
        Effect.gen(function* () {
          const launcher = new Launcher(
            root,
            yield* Effect.promise(() => readServiceState(statePath)),
          );
          const running = launcher.run();
          yield* Effect.promise(() => launcher.stop("SIGTERM"));
          yield* Effect.promise(() => running);
        });

      yield* fs.writeFileString(restartPending, "1.0.1\n");
      yield* run();
      assert.isTrue(yield* fs.exists(restartPending));

      yield* fs.writeFileString(restartPending, "1.0.0\n");
      yield* run();
      assert.isFalse(yield* fs.exists(restartPending));
    }),
  );

  it.effect.each([
    { unitVersion: "1.0.0", replacement: "an intentional downgrade" },
    { unitVersion: "1.2.0", replacement: "another T3 home" },
  ])(
    "recovers a rolled-back update with unit $unitVersion and preserves $replacement",
    ({ unitVersion, replacement }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-repoint-" });
        const statePath = path.join(root, "runtime", "service-state.json");
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", "1.1.0"),
          "setInterval(() => {}, 1_000);\n",
        );
        yield* Effect.promise(() =>
          writeServiceState(statePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.1.0",
            update: {
              id: "update-1",
              fromVersion: "1.1.0",
              targetVersion: "1.2.0",
              status: "rolled-back",
            },
          }),
        );
        const unit = yield* fakeServiceUnit(fs, path, root, unitVersion);
        const expected = renderBootServiceUnit(
          unitPlan(root, unitVersion === "1.0.0" ? "1.1.0" : unitVersion),
        );
        const createLauncher = Effect.gen(function* () {
          return new Launcher(root, yield* Effect.promise(() => readServiceState(statePath)), {
            serviceUnit: unit,
          });
        });
        const run = (launcher: Launcher) =>
          Effect.gen(function* () {
            const running = launcher.run();
            yield* Effect.promise(() => launcher.stop("SIGTERM"));
            yield* Effect.promise(() => running);
          });

        yield* run(yield* createLauncher);
        assert.equal(yield* fs.readFileString(unit.path), expected);
        assert.equal(unit.loadedContents, expected);

        yield* run(yield* createLauncher);
        assert.equal(yield* fs.readFileString(unit.path), expected);
        assert.equal(unit.loadedContents, expected);

        yield* Effect.promise(() =>
          writeServiceState(statePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.1.0",
            update: {
              id: "update-2",
              fromVersion: "1.0.0",
              targetVersion: "1.1.0",
              status: "committed",
            },
          }),
        );
        const staleLauncher = yield* createLauncher;
        // A local install can replace the selection or service owner without stopping this launcher.
        const selectedRoot =
          replacement === "another T3 home" ? path.join(root, "other-home") : root;
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(selectedRoot, "runtime", "versions", "1.0.0"),
          "setInterval(() => {}, 1_000);\n",
        );
        const selectedStatePath = path.join(selectedRoot, "runtime", "service-state.json");
        yield* Effect.promise(() =>
          writeServiceState(selectedStatePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.0.0",
          }),
        );
        const selectedUnit = renderBootServiceUnit({
          ...unitPlan(selectedRoot, "1.0.0"),
          unitPath: unit.path,
        });
        yield* fs.writeFileString(unit.path, selectedUnit);
        yield* Effect.promise(() => unit.reload());
        const oldHomeState = yield* fs.readFileString(statePath);
        const selectedState = yield* fs.readFileString(selectedStatePath);

        yield* run(staleLauncher);
        assert.equal(yield* fs.readFileString(statePath), oldHomeState);
        assert.equal(yield* fs.readFileString(selectedStatePath), selectedState);
        assert.equal(yield* fs.readFileString(unit.path), selectedUnit, replacement);
        assert.equal(unit.loadedContents, selectedUnit, replacement);
      }),
  );

  it.effect("repoints a unit that names this T3 home through a symlink", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-alias-" });
      const alias = path.join(root, "alias");
      yield* linkDirectory(fs, root, alias);
      const statePath = path.join(root, "runtime", "service-state.json");
      yield* writeFakeRuntime(
        fs,
        path,
        path.join(root, "runtime", "versions", "1.1.0"),
        "setInterval(() => {}, 1_000);\n",
      );
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.1.0",
          update: {
            id: "update-1",
            fromVersion: "1.0.0",
            targetVersion: "1.1.0",
            status: "committed",
          },
        }),
      );
      const unit = yield* fakeServiceUnit(fs, path, alias, "1.0.0");
      const launcher = new Launcher(
        root,
        yield* Effect.promise(() => readServiceState(statePath)),
        {
          serviceUnit: unit,
        },
      );
      const running = launcher.run();
      yield* Effect.promise(() => launcher.stop("SIGTERM"));
      yield* Effect.promise(() => running);

      assert.equal(
        yield* fs.readFileString(unit.path),
        renderBootServiceUnit(unitPlan(alias, "1.1.0")),
      );
    }),
  );

  it.effect("waits without exiting and restarts once the other owner releases the T3 home", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-reclaim-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const ownerPath = path.join(root, "userdata", "server-owner.sqlite");
      yield* fs.makeDirectory(path.dirname(ownerPath), { recursive: true });
      yield* writeFakeRuntime(
        fs,
        path,
        path.join(root, "runtime", "versions", "1.0.0"),
        [
          `const db = new (require("node:sqlite").DatabaseSync)(${JSON.stringify(ownerPath)});`,
          `try { db.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;"); }`,
          `catch { process.exit(${SERVER_EXIT_CODE_STATE_DIR_OWNED}); }`,
          'process.send("owner");',
          "setInterval(() => {}, 1_000);",
        ].join("\n"),
      );
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
        }),
      );
      using otherOwner = new NodeSqlite.DatabaseSync(ownerPath);
      otherOwner.exec("BEGIN EXCLUSIVE;");
      const refused = Promise.withResolvers<void>();
      const owned = Promise.withResolvers<void>();
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
            if (String(chunk).includes("owns this T3 home")) refused.resolve();
            return true;
          }),
        ),
        (spy) => Effect.sync(() => spy.mockRestore()),
      );
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          spawnHook.current = (child) => child.once("message", () => owned.resolve());
        }),
        () =>
          Effect.sync(() => {
            spawnHook.current = undefined;
          }),
      );
      const spawnsBefore = spawnedChildren.length;
      const launcher = new Launcher(
        root,
        yield* Effect.promise(() => readServiceState(statePath)),
        { stateDirOwnerPollMs: 10 },
      );
      let completed = false;
      const running = launcher.run().finally(() => {
        completed = true;
      });
      yield* Effect.promise(() => refused.promise);
      assert.isFalse(completed);
      // An idle launcher must not make an SSH launch wait for a server it is not starting.
      assert.isFalse(yield* Effect.promise(() => serviceLauncherIsServing(root)));
      otherOwner.close();
      yield* Effect.promise(() => owned.promise);
      assert.isTrue(yield* Effect.promise(() => serviceLauncherIsServing(root)));
      yield* Effect.promise(() => launcher.stop("SIGTERM"));
      yield* Effect.promise(() => running);
      assert.strictEqual(spawnedChildren.length - spawnsBefore, 2);
    }),
  );

  it.effect(
    "keeps a pending update while owned and rolls a failed resumed trial back to the other owner's writes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-reclaim-update-" });
        const statePath = path.join(root, "runtime", "service-state.json");
        const ownerPath = path.join(root, "userdata", "server-owner.sqlite");
        const databasePath = path.join(root, "userdata", "state.sqlite");
        const startsPath = path.join(root, "starts.log");
        yield* fs.makeDirectory(path.dirname(ownerPath), { recursive: true });
        yield* fs.writeFileString(databasePath, "before update");
        for (const version of ["1.0.0", "1.1.0"]) {
          yield* writeFakeRuntime(
            fs,
            path,
            path.join(root, "runtime", "versions", version),
            [
              `const db = new (require("node:sqlite").DatabaseSync)(${JSON.stringify(ownerPath)});`,
              `try { db.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;"); }`,
              `catch { process.exit(${SERVER_EXIT_CODE_STATE_DIR_OWNED}); }`,
              "const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);",
              `require("node:fs").appendFileSync(${JSON.stringify(startsPath)}, context.childVersion + "\\n");`,
              'if (context.update?.status === "pending") {',
              `  require("node:fs").writeFileSync(${JSON.stringify(databasePath)}, "migrated by failed trial");`,
              "  process.exit(1);",
              "}",
              'process.send("active");',
              "setInterval(() => {}, 1_000);",
            ].join("\n"),
          );
        }
        yield* Effect.promise(() =>
          writeServiceState(statePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.0.0",
            update: {
              id: "update-1",
              fromVersion: "1.0.0",
              targetVersion: "1.1.0",
              dbPath: databasePath,
              status: "pending",
              phase: "backup",
            },
          }),
        );
        using otherOwner = new NodeSqlite.DatabaseSync(ownerPath);
        otherOwner.exec("BEGIN EXCLUSIVE;");
        const refused = Promise.withResolvers<void>();
        const active = Promise.withResolvers<void>();
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
              if (String(chunk).includes("owns this T3 home")) refused.resolve();
              return true;
            }),
          ),
          (spy) => Effect.sync(() => spy.mockRestore()),
        );
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            spawnHook.current = (child) =>
              child.on("message", (message) => message === "active" && active.resolve());
          }),
          () =>
            Effect.sync(() => {
              spawnHook.current = undefined;
            }),
        );
        const launcher = new Launcher(
          root,
          yield* Effect.promise(() => readServiceState(statePath)),
          { stateDirOwnerPollMs: 10 },
        );
        const spawnCount = spawnedChildren.length;
        const running = launcher.run();
        yield* Effect.promise(() => refused.promise);
        const idle = yield* Effect.promise(() => readServiceState(statePath));
        assert.strictEqual(idle.activeVersion, "1.0.0");
        assert.strictEqual(idle.update?.status, "pending");
        assert.equal(spawnedChildren.length, spawnCount);
        assert.isFalse(yield* fs.exists(path.join(root, "runtime", "db-backup", "update-1")));

        yield* fs.writeFileString(databasePath, "written by the other owner");
        otherOwner.close();
        yield* Effect.promise(() => active.promise);
        yield* Effect.promise(() => launcher.stop("SIGTERM"));
        yield* Effect.promise(() => running);

        const state = yield* Effect.promise(() => readServiceState(statePath));
        assert.strictEqual(state.activeVersion, "1.0.0");
        assert.strictEqual(state.update?.status, "rolled-back");
        assert.strictEqual(yield* fs.readFileString(startsPath), "1.1.0\n1.0.0\n");
        assert.strictEqual(yield* fs.readFileString(databasePath), "written by the other owner");
      }),
  );

  it.effect("confirms a committed update before dropping its backup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-slow-discard-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const backupPath = path.join(root, "runtime", "db-backup", "update-1");
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      yield* fs.writeFileString(databasePath, "before trial");
      // The trial gives the launcher 30 seconds to answer "prepared". A backup drop that
      // takes longer used to sit in front of that reply, so the trial exited and the
      // launcher started the new version a second time.
      const childSource = `
import { existsSync } from "node:fs";
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
let answered = false;
process.on("message", (message) => {
  if (message.type !== "committed" || answered) return;
  answered = true;
  process.send({ type: "confirms", backupPresent: existsSync(${JSON.stringify(backupPath)}) });
});
setTimeout(() => {
  if (!answered) process.send({ type: "confirms", backupPresent: null });
}, 5_000);
process.send({ type: "prepared", updateId: context.update.id });
setInterval(() => {}, 1_000);
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }

      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
          update: {
            id: "update-1",
            fromVersion: "1.0.0",
            targetVersion: "1.1.0",
            dbPath: databasePath,
            status: "pending",
            phase: "backup",
          },
        }),
      );
      const discardStarted = Promise.withResolvers<void>();
      const releaseDiscard = Promise.withResolvers<void>();
      const confirmed = Promise.withResolvers<boolean | null>();
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          slowRm.path = backupPath;
          slowRm.started = () => discardStarted.resolve();
          slowRm.wait = releaseDiscard.promise;
          spawnHook.current = (child) =>
            child.on("message", (message) => {
              const confirms = message as { type?: unknown; backupPresent?: boolean | null };
              if (confirms.type === "confirms") confirmed.resolve(confirms.backupPresent ?? null);
            });
        }),
        () =>
          Effect.sync(() => {
            releaseDiscard.resolve();
            slowRm.path = undefined;
            slowRm.started = undefined;
            slowRm.wait = undefined;
            spawnHook.current = undefined;
          }),
      );
      const launcher = new Launcher(root, yield* Effect.promise(() => readServiceState(statePath)));
      const running = launcher.run();
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          releaseDiscard.resolve();
          await launcher.stop("SIGTERM");
          await running;
        }),
      );
      yield* Effect.promise(() => discardStarted.promise);
      assert.isTrue(yield* Effect.promise(() => confirmed.promise));
      releaseDiscard.resolve();
      yield* Effect.promise(() => launcher.stop("SIGTERM"));
      yield* Effect.promise(() => running);
      assert.isFalse(yield* fs.exists(backupPath));
    }),
  );

  it.effect("fails a pending update when its backup cannot be dropped while owned", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-stale-backup-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const ownerPath = path.join(root, "userdata", "server-owner.sqlite");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      yield* fs.makeDirectory(path.dirname(ownerPath), { recursive: true });
      yield* fs.writeFileString(databasePath, "before update");
      yield* writeFakeRuntime(
        fs,
        path,
        path.join(root, "runtime", "versions", "1.1.0"),
        `process.exit(${SERVER_EXIT_CODE_STATE_DIR_OWNED});\n`,
      );
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
          update: {
            id: "update-1",
            fromVersion: "1.0.0",
            targetVersion: "1.1.0",
            dbPath: databasePath,
            status: "pending",
            phase: "backup",
          },
        }),
      );
      const refused = Promise.withResolvers<void>();
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
            if (String(chunk).includes("owns this T3 home")) refused.resolve();
            return true;
          }),
        ),
        (spy) => Effect.sync(() => spy.mockRestore()),
      );
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          failRm.path = path.join(root, "runtime", "db-backup", "update-1");
        }),
        () =>
          Effect.sync(() => {
            failRm.path = undefined;
          }),
      );
      const launcher = new Launcher(root, yield* Effect.promise(() => readServiceState(statePath)));
      const running = launcher.run();
      yield* Effect.promise(() => refused.promise);
      yield* Effect.promise(() => launcher.stop("SIGTERM"));
      yield* Effect.promise(() => running);

      const state = yield* Effect.promise(() => readServiceState(statePath));
      assert.strictEqual(state.activeVersion, "1.0.0");
      assert.strictEqual(state.update?.status, "failed");
    }),
  );

  it.effect("treats the T3 home as owned while the lock or a pre-lock server holds it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-owned-" });
      const stateDir = path.join(root, "userdata");
      const recordPath = path.join(stateDir, "server-runtime.json");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      assert.isFalse(yield* Effect.promise(() => stateDirOwned(root)));

      using owner = new NodeSqlite.DatabaseSync(path.join(stateDir, "server-owner.sqlite"));
      owner.exec("BEGIN EXCLUSIVE;");
      assert.isTrue(yield* Effect.promise(() => stateDirOwned(root)));
      owner.close();

      const record = { version: 1, pid: process.pid, port: 1, origin: "", startedAt: "" };
      yield* fs.writeFileString(recordPath, JSON.stringify(record));
      assert.isTrue(yield* Effect.promise(() => stateDirOwned(root)));
      yield* fs.writeFileString(recordPath, JSON.stringify({ ...record, ownerId: "lock-aware" }));
      assert.isFalse(yield* Effect.promise(() => stateDirOwned(root)));
      // This process started after 1970, so its PID was reused since that record.
      yield* fs.writeFileString(
        recordPath,
        JSON.stringify({ ...record, startedAt: "1970-01-01T00:00:00Z" }),
      );
      assert.isFalse(yield* Effect.promise(() => stateDirOwned(root)));
      yield* fs.writeFileString(recordPath, JSON.stringify({ ...record, pid: 2 ** 22 + 1 }));
      assert.isFalse(yield* Effect.promise(() => stateDirOwned(root)));
    }),
  );

  const commitUpdate = (
    render = renderBootServiceUnit,
    missingUnit = false,
    legacyInstall = false,
  ) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: HOST_PLATFORM === "win32" ? "t3-service 100% & test-" : "t3-service 100% & <test>-",
      });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const activatedPath = path.join(root, "activated");
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      yield* fs.writeFileString(databasePath, "before trial");
      const unit = yield* fakeServiceUnit(fs, path, root, "1.0.0", render);
      if (missingUnit) yield* fs.remove(unit.path);
      const childSource = `
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
assert.equal(context.protocol, ${SERVICE_LAUNCHER_PROTOCOL});
if (context.update?.status === "pending") {
  const state = JSON.parse(readFileSync(${JSON.stringify(statePath)}, "utf8"));
  assert.equal(state.activeVersion, "1.0.0");
  assert.equal(state.update.status, "pending");
  ${
    missingUnit
      ? `assert.equal(existsSync(${JSON.stringify(unit.path)}), false);`
      : `assert.equal(readFileSync(${JSON.stringify(unit.path)}, "utf8"), ${JSON.stringify(unit.loadedContents)});`
  }
  process.on("message", (message) => {
    if (message.type === "committed") {
      const state = JSON.parse(readFileSync(${JSON.stringify(statePath)}, "utf8"));
      assert.equal(state.protocol, ${SERVICE_LAUNCHER_PROTOCOL});
      assert.equal(state.activeVersion, "1.1.0");
      assert.equal(state.update.status, "committed");
      writeFileSync(${JSON.stringify(activatedPath)}, message.updateId);
      process.exit(0);
    }
  });
  process.send({ type: "prepared", updateId: context.update.id });
} else if (context.update === undefined) {
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: ${JSON.stringify(databasePath)} });
  setInterval(() => {}, 1_000);
} else {
  process.exit(0);
}
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      // The old CLI installs the new runtime but writes state with its own protocol.
      yield* fs.writeFileString(
        statePath,
        `${JSON.stringify(
          {
            protocol: legacyInstall ? 3 : SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.0.0",
          },
          null,
          2,
        )}\n`,
      );
      const launcher = new Launcher(
        root,
        yield* Effect.promise(() => readServiceState(statePath)),
        { serviceUnit: unit },
      );
      const failure = yield* Effect.promise(() =>
        launcher.run().then(
          () => "launcher unexpectedly completed",
          (cause: unknown) => String(cause),
        ),
      );
      assert.include(failure, "Active child exited unexpectedly (0)");
      const state = yield* Effect.promise(() => readServiceState(statePath));
      assert.equal(state.activeVersion, "1.1.0");
      assert.equal(state.update?.status, "committed");
      assert.equal(yield* fs.readFileString(activatedPath), state.update?.id);
      const recover = () =>
        Effect.gen(function* () {
          const fresh = new Launcher(
            root,
            yield* Effect.promise(() => readServiceState(statePath)),
            { serviceUnit: unit },
          );
          const running = fresh.run();
          yield* Effect.promise(() => fresh.stop("SIGTERM"));
          yield* Effect.promise(() => running);
        });
      return { fs, root, unit, recover };
    });

  it.effect.each([
    {
      name: "systemd after a protocol-3 local upgrade",
      render: renderBootServiceUnit,
      legacyInstall: true,
    },
    {
      name: "launchd",
      legacyInstall: false,
      render: (plan: Parameters<typeof renderBootServicePlist>[0]) =>
        renderBootServicePlist(plan, {
          homeDir: "/Users/test & <user>",
          environmentPath: "/usr/bin:/custom/runtime/versions/1.0.0",
        }),
    },
    {
      name: "Task Scheduler",
      legacyInstall: false,
      render: (plan: Parameters<typeof renderBootServiceTask>[0]) =>
        renderBootServiceTask(
          { ...plan, program: [`${plan.program[0]}.exe`, "__service-launcher"] },
          { userId: "PC\\theo", homeDir: "C:\\Users\\theo", conhostPath: "conhost.exe" },
        ),
    },
  ])(
    "commits and repoints $name only after the trial reports prepared",
    ({ render, legacyInstall }) =>
      Effect.gen(function* () {
        const { fs, root, unit } = yield* commitUpdate(render, false, legacyInstall);
        const expected = render(unitPlan(root, "1.1.0"));
        assert.equal(yield* fs.readFileString(unit.path), expected);
        assert.equal(unit.loadedContents, expected);
        assert.equal(unit.reloads, 1);
      }),
  );

  it.effect(
    "keeps a durable commit through unit failure and retries a failed reload on restart",
    () =>
      Effect.gen(function* () {
        const { fs, root, unit, recover } = yield* commitUpdate(renderBootServiceUnit, true);
        assert.equal(unit.reloads, 0);
        const original = renderBootServiceUnit(unitPlan(root, "1.0.0"));
        const expected = renderBootServiceUnit(unitPlan(root, "1.1.0"));
        assert.equal(unit.loadedContents, original);
        yield* fs.writeFileString(unit.path, original);
        unit.failReload = true;
        yield* recover();
        assert.equal(yield* fs.readFileString(unit.path), expected);
        assert.equal(unit.reloads, 1);
        assert.equal(unit.loadedContents, original);

        unit.failReload = false;
        yield* recover();
        assert.equal(yield* fs.readFileString(unit.path), expected);
        assert.equal(unit.loadedContents, expected);
        assert.equal(unit.reloads, 2);
      }),
  );

  it.effect("rolls back invalid trials with the startup environment", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-rollback-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const observationsPath = path.join(root, "environment-observations.jsonl");
      const envPath = path.join(root, SERVICE_ENV_FILE);
      yield* fs.writeFileString(envPath, "T3CODE_TEST_SERVICE_TOKEN=initial\n");
      vi.stubEnv("T3CODE_HOME", root);
      vi.stubEnv("T3CODE_TEST_SERVICE_TOKEN", "inherited");
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()));
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      yield* fs.writeFileString(databasePath, "before trial");
      const encodedDatabasePath = JSON.stringify(databasePath);
      const childSource = `
import { appendFileSync, writeFileSync } from "node:fs";
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
appendFileSync(${JSON.stringify(observationsPath)}, JSON.stringify({
  token: process.env.T3CODE_TEST_SERVICE_TOKEN,
  update: context.update?.status ?? "active",
}) + "\\n");
if (context.update?.status === "pending") {
  process.send({ type: "prepared", updateId: "wrong-update" });
} else if (context.update === undefined) {
  writeFileSync(${JSON.stringify(envPath)}, "T3CODE_TEST_SERVICE_TOKEN=changed\\n");
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: ${encodedDatabasePath} });
  setInterval(() => {}, 1_000);
} else {
  process.exit(0);
}
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
        }),
      );
      const unit = yield* fakeServiceUnit(fs, path, root, "0.9.0");

      const launcher = new Launcher(
        root,
        yield* Effect.promise(() => readServiceState(statePath)),
        {
          serviceUnit: unit,
          environment: yield* Effect.promise(() => readServiceEnvironment(root)),
        },
      );
      yield* Effect.promise(() =>
        launcher.run().then(
          () => Promise.reject(new Error("launcher unexpectedly completed")),
          () => Promise.resolve(),
        ),
      );

      const state = yield* Effect.promise(() => readServiceState(statePath));
      assert.equal(state.activeVersion, "1.0.0");
      assert.equal(state.update?.status, "rolled-back");
      assert.equal(
        yield* fs.readFileString(unit.path),
        renderBootServiceUnit(unitPlan(root, "1.0.0")),
      );
      assert.equal(unit.reloads, 1);
      assert.equal(
        state.update?.status === "rolled-back" ? state.update.reason : undefined,
        "invalid-prepared",
      );
      const observations = (yield* fs.readFileString(observationsPath))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(observations, [
        { token: "initial", update: "active" },
        { token: "initial", update: "pending" },
        { token: "initial", update: "rolled-back" },
      ]);
      assert.equal((yield* HostProcess.Environment).T3CODE_TEST_SERVICE_TOKEN, "inherited");
      assert.equal(yield* fs.readFileString(envPath), "T3CODE_TEST_SERVICE_TOKEN=changed\n");
    }),
  );

  it.effect.each(["new CLI connection", "already-open CLI connection"] as const)(
    "protects acknowledged writes at the update boundary with a %s",
    (scenario) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { baseDir, dbPath, stateDir } = yield* ServerConfig.ServerConfig;
        const statePath = path.join(baseDir, "runtime", "service-state.json");
        const cliWrite = (marker: string) =>
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`CREATE TABLE IF NOT EXISTS rollback_probe (marker TEXT NOT NULL)`;
            yield* sql`INSERT INTO rollback_probe VALUES (${marker})`;
          }).pipe(Effect.provide(SqlitePersistence.layerCliConfig));
        yield* cliWrite("before trial");

        yield* writeFakeRuntime(
          fs,
          path,
          path.join(baseDir, "runtime", "versions", "1.1.0"),
          `
const { DatabaseSync } = require("node:sqlite");
const owner = new DatabaseSync(${JSON.stringify(path.join(stateDir, "server-owner.sqlite"))});
owner.exec("BEGIN EXCLUSIVE");
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
const db = new DatabaseSync(context.update.dbPath);
db.exec("INSERT INTO rollback_probe VALUES ('trial')");
process.once("message", () => {
  db.close();
  owner.close();
  process.exit(1);
});
process.send("trial");
`,
        );
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(baseDir, "runtime", "versions", "1.0.0"),
          `
process.send("restored");
process.on("message", () => process.exit(0));
`,
        );
        yield* Effect.promise(() =>
          writeServiceState(statePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.0.0",
            update: {
              id: "cli-write",
              fromVersion: "1.0.0",
              targetVersion: "1.1.0",
              dbPath,
              status: "pending",
              phase: "backup",
            },
          }),
        );
        const firstChild = Promise.withResolvers<NodeChildProcess.ChildProcess | undefined>();
        const restored = Promise.withResolvers<void>();
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            spawnHook.current = (child) =>
              child.on("message", (message) => {
                if (message === "trial") firstChild.resolve(child);
                if (message === "restored") {
                  firstChild.resolve(undefined);
                  restored.resolve();
                }
              });
          }),
          () =>
            Effect.sync(() => {
              spawnHook.current = undefined;
            }),
        );
        const runUpdate = Effect.fnUntraced(function* (openCli: SqlClient.SqlClient | undefined) {
          const launcher = new Launcher(
            baseDir,
            yield* Effect.promise(() => readServiceState(statePath)),
          );
          const running = launcher.run();
          yield* Effect.addFinalizer(() =>
            Effect.promise(async () => {
              await launcher.stop("SIGTERM");
              await running;
            }),
          );
          const child = yield* Effect.promise(() => firstChild.promise);
          if (child === undefined) {
            if (openCli === undefined) throw new Error("The launcher did not start a trial");
            const { update } = yield* Effect.promise(() => readServiceState(statePath));
            assert.equal(update?.status, "failed");
            assert.equal(update?.status === "failed" && update.reason, "database-cli-in-use");
            assert.isFalse(yield* fs.exists(path.join(stateDir, "service-update-owner.json")));
            yield* openCli`INSERT INTO rollback_probe VALUES ('already-open CLI')`;
            return;
          }

          assert.isTrue(yield* fs.exists(path.join(stateDir, "service-update-owner.json")));
          const duringTrial = yield* cliWrite("acknowledged by CLI").pipe(Effect.result);
          child.send("fail");
          yield* Effect.promise(() => restored.promise);
          const state = yield* Effect.promise(() => readServiceState(statePath));
          assert.equal(state.update?.status, "rolled-back");
          assert.isUndefined(
            openCli,
            "The launcher started a trial with a CLI connection still open",
          );
          assert.equal(
            duringTrial._tag,
            "Failure",
            "The CLI acknowledged a write that rollback erased",
          );
          if (duringTrial._tag === "Failure") {
            assert.match(duringTrial.failure.message, /wait .* (?:update|launcher)/i);
          }
        }, Effect.scoped);

        if (scenario === "already-open CLI connection") {
          yield* SqlClient.SqlClient.pipe(
            Effect.flatMap((sql) => runUpdate(sql)),
            Effect.provide(SqlitePersistence.layerCliConfig),
          );
        } else {
          yield* runUpdate(undefined);
        }
        {
          using db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
          assert.deepEqual(
            db
              .prepare("SELECT marker FROM rollback_probe ORDER BY rowid")
              .all()
              .map((row) => row.marker),
            scenario === "already-open CLI connection"
              ? ["before trial", "already-open CLI"]
              : ["before trial"],
          );
        }
        yield* cliWrite("after update");
      }).pipe(
        Effect.scoped,
        Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-cli-trial-" })),
      ),
  );

  it.effect.each(["file", "symlink", "dangling symlink"] as const)(
    "restores the database when a migrating trial exits, with the database a %s",
    (kind, ctx) =>
      Effect.gen(function* () {
        if (!canCreateFileSymlinks && kind !== "file") return ctx.skip(FILE_SYMLINK_SKIP);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-db-" });
        const statePath = path.join(root, "runtime", "service-state.json");
        const databasePath = path.join(root, "userdata", "state.sqlite");
        const databaseFile =
          kind === "file" ? databasePath : path.join(root, "data", "original.sqlite");
        const linkTarget = kind === "dangling symlink" ? "../original.sqlite" : databaseFile;
        const original = "database before migration";
        yield* fs.makeDirectory(path.dirname(databaseFile), { recursive: true });
        if (kind === "dangling symlink") {
          yield* fs.makeDirectory(path.join(root, "data", "sub"));
          yield* linkDirectory(fs, path.join(root, "data", "sub"), path.dirname(databasePath));
        } else {
          yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
        }
        yield* fs.writeFileString(databaseFile, original);
        if (kind !== "file") yield* fs.symlink(linkTarget, databasePath);
        const encodedDatabasePath = JSON.stringify(databasePath);
        const childSource = `
import { realpathSync, unlinkSync, writeFileSync } from "node:fs";
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  writeFileSync(context.update.dbPath, "database after migration");
  const sqlitePath = process.platform === "win32" ? context.update.dbPath : realpathSync(context.update.dbPath);
  writeFileSync(sqlitePath + "-wal", "trial wal");
  writeFileSync(sqlitePath + "-shm", "trial shm");
  ${kind === "dangling symlink" ? "unlinkSync(realpathSync(context.update.dbPath));" : ""}
  process.exit(1);
} else if (context.update === undefined) {
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: ${encodedDatabasePath} });
  setInterval(() => {}, 1_000);
} else {
  process.exit(0);
}
`;
        for (const version of ["1.0.0", "1.1.0"]) {
          yield* writeFakeRuntime(
            fs,
            path,
            path.join(root, "runtime", "versions", version),
            childSource,
          );
        }
        yield* Effect.promise(() =>
          writeServiceState(statePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.0.0",
          }),
        );

        const launcher = new Launcher(
          root,
          yield* Effect.promise(() => readServiceState(statePath)),
        );
        yield* Effect.promise(() =>
          launcher.run().then(
            () => Promise.reject(new Error("launcher unexpectedly completed")),
            () => Promise.resolve(),
          ),
        );

        const state = yield* Effect.promise(() => readServiceState(statePath));
        assert.equal(state.activeVersion, "1.0.0");
        assert.equal(state.update?.status, "rolled-back");
        assert.equal(yield* fs.readFileString(databaseFile), original);
        if (kind !== "file") assert.equal(yield* fs.readLink(databasePath), linkTarget);
        assert.isFalse(yield* fs.exists(path.join(root, "original.sqlite")));
        assert.isFalse(yield* fs.exists(`${databasePath}-wal`));
        assert.isFalse(yield* fs.exists(`${databasePath}-shm`));
        const updateId = state.update?.id;
        assert.isDefined(updateId);
        assert.isFalse(yield* fs.exists(path.join(root, "runtime", "db-backup", updateId)));
      }),
  );

  it.effect.each(["wal", "delete"] as const)(
    "protects a %s-mode snapshot until its authorized trial, then restores its final state",
    (journalMode) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-online-" });
        const statePath = path.join(root, "runtime", "service-state.json");
        const databasePath = path.join(root, "userdata", "state.sqlite");
        const ownerStatePath = path.join(path.dirname(databasePath), "server-runtime.json");
        const ownerPath = path.join(path.dirname(databasePath), "server-owner.sqlite");
        const observationsPath = path.join(root, "observations.json");
        yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
        if (HOST_PLATFORM !== "win32") yield* fs.symlink("actual.sqlite", databasePath);
        const seed = new NodeSqlite.DatabaseSync(databasePath);
        seed.exec(`
        PRAGMA journal_mode = ${journalMode};
        CREATE TABLE events (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
        INSERT INTO events (payload) SELECT 'before the update ' || i FROM n;
      `);
        seed.close();

        const encoded = JSON.stringify({
          root,
          databasePath,
          ownerPath,
          observationsPath,
          journalMode,
        });
        const childSource = `
import { readdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const paths = ${encoded};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  writeFileSync(paths.observationsPath + ".trial", JSON.stringify(
    readdirSync(paths.root + "/runtime/db-backup/" + context.update.id).sort(),
  ));
  process.once("message", () => {
    const owner = new DatabaseSync(paths.ownerPath);
    owner.exec("BEGIN EXCLUSIVE;");
    const trial = new DatabaseSync(context.update.dbPath);
    trial.exec("PRAGMA journal_mode = " + paths.journalMode + "; INSERT INTO events (payload) VALUES ('trial');");
    trial.close();
    owner.close();
    process.exit(1);
  });
  process.send({ type: "trial-fixture-ready", context });
} else if (context.update === undefined) {
  const owner = new DatabaseSync(paths.ownerPath);
  owner.exec("BEGIN EXCLUSIVE;");
  const db = new DatabaseSync(paths.databasePath);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = " + paths.journalMode + ";");
  const insert = db.prepare("INSERT INTO events (payload) VALUES (?)");
  const writer = setInterval(() => insert.run("written while serving"), 1);
  const stop = () => {
    clearInterval(writer);
    insert.run("last write before stopping");
    const backupRoot = paths.root + "/runtime/db-backup";
    writeFileSync(paths.observationsPath, JSON.stringify({
      backupsAtStop: readdirSync(backupRoot).map((entry) => readdirSync(backupRoot + "/" + entry)),
      rows: db.prepare("SELECT count(*) AS n FROM events").get().n,
    }));
    db.close();
    owner.close();
    process.exit(0);
  };
  process.once("SIGTERM", stop);
  process.on("message", (message) => { if (message.type === "stop") stop(); });
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: paths.databasePath });
} else {
  process.exit(0);
}
`;
        for (const version of ["1.0.0", "1.1.0"]) {
          yield* writeFakeRuntime(
            fs,
            path,
            path.join(root, "runtime", "versions", version),
            childSource,
          );
        }
        yield* Effect.promise(() =>
          writeServiceState(statePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.0.0",
          }),
        );

        const launcher = new Launcher(
          root,
          yield* Effect.promise(() => readServiceState(statePath)),
          {
            backupSpaceProbe: { canClone: async () => false },
          },
        );
        const trialReady = Promise.withResolvers<{
          child: NodeChildProcess.ChildProcess;
          context: string;
        }>();
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            spawnHook.current = (child) =>
              child.on("message", (message) => {
                const ready = message as { type?: unknown; context?: unknown };
                if (ready.type === "trial-fixture-ready") {
                  trialReady.resolve({ child, context: JSON.stringify(ready.context) });
                }
              });
          }),
          () =>
            Effect.sync(() => {
              spawnHook.current = undefined;
            }),
        );
        const running = launcher.run().then(
          () => new Error("launcher unexpectedly completed"),
          (cause: unknown) => cause,
        );
        yield* Effect.addFinalizer(() => Effect.promise(() => launcher.stop("SIGTERM")));
        const { child, context } = yield* Effect.promise(() => trialReady.promise);
        const own = (environment: NodeJS.ProcessEnv, connected: boolean) =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* ServerOwnership.acquireServerOwnership(ownerStatePath);
              assert.isTrue(ServerOwnership.isServerOwnershipHeld(ownerStatePath));
            }),
          ).pipe(
            Effect.provideService(HostProcess.HomeDirectory, root),
            Effect.provideService(HostProcess.Environment, environment),
            Effect.provideService(ServiceLauncherHostProcess, {
              connected,
              send: () => false,
              on: () => undefined,
              off: () => undefined,
            }),
            Effect.provide(Layer.mergeAll(NodeCrypto.layer, ProcessRunner.layer)),
          );
        const inheritedEnvironment = { [SERVICE_LAUNCHER_CONTEXT_ENV]: context };
        const wrongUpdate = JSON.parse(context);
        wrongUpdate.update.id = "different-update";
        for (const [environment, connected] of [
          [{}, false],
          [inheritedEnvironment, false],
          [{ [SERVICE_LAUNCHER_CONTEXT_ENV]: JSON.stringify(wrongUpdate) }, true],
        ] as const) {
          const refused = yield* own(environment, connected).pipe(Effect.result);
          assert.equal(refused._tag, "Failure");
          if (refused._tag === "Failure")
            assert.equal(refused.failure._tag, "ServerAlreadyRunningError");
        }
        yield* own(inheritedEnvironment, true);
        child.send("start trial writes");
        assert.match(
          String(yield* Effect.promise(() => running)),
          /Active child exited unexpectedly/,
        );
        yield* own({}, false);

        const state = yield* Effect.promise(() => readServiceState(statePath));
        assert.equal(state.update?.status, "rolled-back");
        const observed = JSON.parse(yield* fs.readFileString(observationsPath));
        // A WAL database's main file is copied before the server is asked to stop; others fall back offline.
        assert.deepEqual(observed.backupsAtStop, journalMode === "wal" ? [["database"]] : []);
        assert.isAbove(observed.rows, 501);
        // Only the online copy holds no -shm: the offline fallback copies the one the server left.
        assert.deepEqual(
          JSON.parse(yield* fs.readFileString(`${observationsPath}.trial`)),
          journalMode === "wal"
            ? ["database", "database-wal", "snapshot.json"]
            : ["database", "snapshot.json"],
        );
        const restored = new NodeSqlite.DatabaseSync(databasePath);
        try {
          assert.equal(restored.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
          assert.equal(
            restored.prepare("SELECT count(*) AS n FROM events").get()?.n,
            observed.rows,
          );
          assert.equal(
            restored
              .prepare(
                "SELECT count(*) AS n FROM events WHERE payload = 'last write before stopping'",
              )
              .get()?.n,
            1,
          );
        } finally {
          restored.close();
        }
      }),
  );

  it.effect("does not start a trial if publishing the online backup fails to sync", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-backup-sync-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const trialMarker = path.join(root, "trial-started");
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      const seed = new NodeSqlite.DatabaseSync(databasePath);
      seed.exec("PRAGMA journal_mode = wal; CREATE TABLE events (id INTEGER PRIMARY KEY);");
      seed.close();
      const childSource = `
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const { databasePath, trialMarker } = ${JSON.stringify({ databasePath, trialMarker })};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  writeFileSync(trialMarker, "started");
} else if (context.update === undefined) {
  const db = new DatabaseSync(databasePath);
  db.exec("INSERT INTO events VALUES (1);");
  const stop = () => process.kill(process.pid, "SIGKILL");
  process.once("SIGTERM", stop);
  process.on("message", (message) => { if (message.type === "stop") stop(); });
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: databasePath });
  setInterval(() => {}, 1_000);
} else {
  const db = new DatabaseSync(databasePath);
  db.close();
}
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      const state = { protocol: SERVICE_LAUNCHER_PROTOCOL, activeVersion: "1.0.0" } as const;
      yield* Effect.promise(() => writeServiceState(statePath, state));
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          failDirectorySync.path = path.join(root, "runtime", "db-backup");
        }),
        () =>
          Effect.sync(() => {
            failDirectorySync.path = undefined;
          }),
      );
      const launcher = new Launcher(root, state, {
        backupSpaceProbe: { canClone: async () => false },
      });
      yield* Effect.addFinalizer(() => Effect.promise(() => launcher.stop("SIGTERM")));
      yield* Effect.promise(() => expect(launcher.run()).rejects.toThrow("Active child exited"));
      assert.isFalse(yield* fs.exists(trialMarker));
      const { update } = yield* Effect.promise(() => readServiceState(statePath));
      assert.equal(update?.status, "failed");
    }),
  );

  it.effect("fails closed when an offline backup finds a rollback journal", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "t3-service-launcher-hot-journal-",
      });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const trialMarker = path.join(root, "trial-started");
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      const seed = new NodeSqlite.DatabaseSync(databasePath);
      seed.exec(`
        PRAGMA journal_mode = delete;
        CREATE TABLE events (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);
      `);
      seed.close();

      const writerSource = `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(${JSON.stringify(databasePath)});
db.exec("PRAGMA journal_mode = delete; PRAGMA cache_size = 1; BEGIN;");
const insert = db.prepare("INSERT INTO events (payload) VALUES ('uncommitted')");
for (let i = 0; i < 1000; i++) insert.run();
process.kill(process.pid, "SIGKILL");
`;
      const childProcess = yield* Effect.promise(() => import("node:child_process"));
      const writerExited = Promise.withResolvers<void>();
      const writer = childProcess.spawn(process.execPath, ["-e", writerSource], {
        stdio: "ignore",
      });
      writer.once("error", () => writerExited.resolve());
      writer.once("exit", () => writerExited.resolve());
      yield* Effect.promise(() => writerExited.promise);
      assert.isTrue(yield* fs.exists(`${databasePath}-journal`));

      const encoded = JSON.stringify({ databasePath, trialMarker });
      const childSource = `
import { writeFileSync } from "node:fs";
const paths = ${encoded};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  writeFileSync(paths.trialMarker, "started");
  process.exit(1);
} else if (context.update === undefined) {
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: paths.databasePath });
  setInterval(() => {}, 1_000);
} else {
  process.send("restarted");
  setInterval(() => {}, 1_000);
}
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
        }),
      );

      const restarted = Promise.withResolvers<void>();
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          spawnHook.current = (child) => {
            child.on("message", (message) => {
              if (message === "restarted") restarted.resolve();
            });
          };
        }),
        () =>
          Effect.sync(() => {
            spawnHook.current = undefined;
          }),
      );
      const launcher = new Launcher(
        root,
        yield* Effect.promise(() => readServiceState(statePath)),
        { backupSpaceProbe: { canClone: async () => true } },
      );
      const running = launcher.run();
      yield* Effect.promise(() => restarted.promise);
      yield* Effect.promise(() => launcher.stop("SIGTERM"));
      yield* Effect.promise(() => running);

      const state = yield* Effect.promise(() => readServiceState(statePath));
      assert.equal(state.update?.status, "failed");
      assert.equal(
        state.update?.status === "failed" ? state.update.reason : undefined,
        "db-backup-failed",
      );
      assert.isFalse(yield* fs.exists(trialMarker));
      assert.isTrue(yield* fs.exists(`${databasePath}-journal`));
    }),
  );

  it.effect("clears a failed trial's hot rollback journal before restoring", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "t3-service-launcher-trial-journal-",
      });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const observationsPath = path.join(root, "observations.json");
      const journalSizePath = path.join(root, "journal-size");
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      const seed = new NodeSqlite.DatabaseSync(databasePath);
      seed.exec(`
        PRAGMA journal_mode = delete;
        CREATE TABLE events (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);
        INSERT INTO events (payload) VALUES ('original');
      `);
      seed.close();

      const encoded = JSON.stringify({ databasePath, observationsPath, journalSizePath });
      const childSource = `
import { statSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const paths = ${encoded};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  const trial = new DatabaseSync(paths.databasePath);
  trial.exec("PRAGMA journal_mode = delete; UPDATE events SET payload = 'trial-committed'; PRAGMA cache_size = 1; BEGIN; UPDATE events SET payload = 'trial-uncommitted';");
  const insert = trial.prepare("INSERT INTO events (payload) VALUES (randomblob(5000))");
  for (let i = 0; i < 100; i++) insert.run();
  writeFileSync(paths.journalSizePath, String(statSync(paths.databasePath + "-journal").size));
  process.kill(process.pid, "SIGKILL");
} else if (context.update === undefined) {
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: paths.databasePath });
  setInterval(() => {}, 1_000);
} else {
  const restored = new DatabaseSync(paths.databasePath);
  writeFileSync(paths.observationsPath, JSON.stringify({
    rows: restored.prepare("SELECT payload FROM events ORDER BY id").all(),
    integrity: restored.prepare("PRAGMA integrity_check").get(),
  }));
  restored.close();
  process.exit(0);
}
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
        }),
      );

      const launcher = new Launcher(
        root,
        yield* Effect.promise(() => readServiceState(statePath)),
        { backupSpaceProbe: { canClone: async () => true } },
      );
      yield* Effect.promise(() =>
        launcher.run().then(
          () => Promise.reject(new Error("launcher unexpectedly completed")),
          () => Promise.resolve(),
        ),
      );

      const state = yield* Effect.promise(() => readServiceState(statePath));
      assert.equal(state.update?.status, "rolled-back");
      assert.isAbove(Number(yield* fs.readFileString(journalSizePath)), 0);
      assert.isFalse(yield* fs.exists(`${databasePath}-journal`));
      const observed = JSON.parse(yield* fs.readFileString(observationsPath));
      assert.equal(observed.integrity.integrity_check, "ok");
      assert.deepEqual(
        observed.rows.map((row: { readonly payload: string }) => row.payload),
        ["original"],
      );
    }),
  );

  it.effect.each([
    "valid after journal unlink",
    "valid between file copies",
    "legacy trial without reservation",
    "invalid metadata",
    "null metadata member",
    "missing member",
    "main retarget",
    "SHM aliases main",
    "SHM hard-links main",
    "sidecars alias each other",
    "SHM aliases the snapshot",
  ] as const)("recovers an interrupted restore with %s only when safe", (scenario, ctx) =>
    Effect.gen(function* () {
      if (
        !canCreateFileSymlinks &&
        [
          "main retarget",
          "SHM aliases main",
          "sidecars alias each other",
          "SHM aliases the snapshot",
        ].includes(scenario)
      )
        return ctx.skip(FILE_SYMLINK_SKIP);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "t3-service-launcher-restore-resume-",
      });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const backupDir = path.join(root, "runtime", "db-backup", "update-1");
      const observationsPath = path.join(root, "observations.json");
      const trialStartedPath = path.join(root, "trial-started");
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      yield* fs.makeDirectory(backupDir, { recursive: true });
      const seed = new NodeSqlite.DatabaseSync(databasePath);
      seed.exec(`
        PRAGMA journal_mode = delete;
        CREATE TABLE events (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);
        INSERT INTO events (payload) VALUES ('original');
      `);
      seed.close();
      yield* Effect.promise(() => NodeFSP.copyFile(databasePath, path.join(backupDir, "database")));
      const canonicalDatabasePath = yield* fs.realPath(databasePath);
      yield* fs.writeFileString(
        path.join(backupDir, "snapshot.json"),
        backupSnapshotMetadata({
          dbPath: databasePath,
          sqlitePath: canonicalDatabasePath,
          mainTargetPath: canonicalDatabasePath,
          shm: true,
        }),
      );

      const writerSource = `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(${JSON.stringify(databasePath)});
db.exec("PRAGMA journal_mode = delete; UPDATE events SET payload = 'trial-committed'; PRAGMA cache_size = 1; BEGIN; UPDATE events SET payload = 'trial-uncommitted';");
const insert = db.prepare("INSERT INTO events (payload) VALUES (randomblob(5000))");
for (let i = 0; i < 100; i++) insert.run();
process.kill(process.pid, "SIGKILL");
`;
      const childProcess = yield* Effect.promise(() => import("node:child_process"));
      const writerExited = Promise.withResolvers<void>();
      const writer = childProcess.spawn(process.execPath, ["-e", writerSource], {
        stdio: "ignore",
      });
      writer.once("error", () => writerExited.resolve());
      writer.once("exit", () => writerExited.resolve());
      yield* Effect.promise(() => writerExited.promise);
      assert.isAbove(Number((yield* fs.stat(`${databasePath}-journal`)).size), 0);
      yield* fs.writeFileString(path.join(backupDir, "database-shm"), "original shm");

      const encoded = JSON.stringify({ databasePath, observationsPath, trialStartedPath });
      const childSource = `
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const paths = ${encoded};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  writeFileSync(paths.trialStartedPath, "started");
  process.exit(1);
} else if (context.update !== undefined) {
  const restored = new DatabaseSync(paths.databasePath);
  writeFileSync(paths.observationsPath, JSON.stringify({
    rows: restored.prepare("SELECT payload FROM events ORDER BY id").all(),
    integrity: restored.prepare("PRAGMA integrity_check").get(),
  }));
  restored.close();
  process.exit(0);
}
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
          update: {
            id: "update-1",
            fromVersion: "1.0.0",
            targetVersion: "1.1.0",
            dbPath: databasePath,
            status: "pending",
            phase: "trial",
          },
        }),
      );

      const run = async () => new Launcher(root, await readServiceState(statePath)).run();
      if (scenario === "legacy trial without reservation") {
        const before = yield* fs.readFile(databasePath);
        const journalBefore = yield* fs.readFile(`${databasePath}-journal`);
        const spawnCount = spawnedChildren.length;
        yield* Effect.promise(() =>
          expect(run()).rejects.toThrow("no matching ownership reservation"),
        );
        assert.equal(
          (yield* Effect.promise(() => readServiceState(statePath))).update?.status,
          "pending",
        );
        assert.deepEqual(yield* fs.readFile(databasePath), before);
        assert.deepEqual(yield* fs.readFile(`${databasePath}-journal`), journalBefore);
        assert.isTrue(yield* fs.exists(path.join(backupDir, "snapshot.json")));
        assert.equal(spawnedChildren.length, spawnCount);
        return;
      }
      yield* fs.writeFileString(
        path.join(path.dirname(databasePath), "service-update-owner.json"),
        JSON.stringify({
          updateId: "update-1",
          selection: path.join("..", "runtime", "service-state.json"),
        }),
      );
      const snapshot = path.join(backupDir, "snapshot.json");
      const interruptedPath =
        canonicalDatabasePath + (scenario === "valid between file copies" ? "-wal" : "-journal");
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          interruptAfterRm.path = interruptedPath;
        }),
        () =>
          Effect.sync(() => {
            interruptAfterRm.path = undefined;
          }),
      );
      const spawnCount = spawnedChildren.length;
      yield* Effect.promise(() => expect(run()).rejects.toThrow("launcher interrupted"));
      interruptAfterRm.path = undefined;
      assert.isFalse(yield* fs.exists(databasePath + "-journal"));
      assert.isTrue(yield* fs.exists(path.join(backupDir, ".restore-pending")));
      assert.equal(spawnedChildren.length, spawnCount);
      const partialDatabase = yield* fs.readFile(databasePath);
      if (scenario === "valid between file copies") {
        assert.isFalse(yield* fs.exists(databasePath + "-shm"));
        assert.deepEqual(partialDatabase, yield* fs.readFile(path.join(backupDir, "database")));
      }

      switch (scenario) {
        case "invalid metadata":
          yield* fs.writeFileString(snapshot, "{");
          break;
        case "null metadata member": {
          const metadata = JSON.parse(yield* fs.readFileString(snapshot));
          metadata.files[1] = null;
          yield* fs.writeFileString(snapshot, JSON.stringify(metadata));
          break;
        }
        case "missing member":
          yield* fs.remove(path.join(backupDir, "database-shm"));
          break;
        case "main retarget": {
          const replacement = databasePath + ".replacement";
          yield* fs.rename(databasePath, replacement);
          yield* fs.symlink(replacement, databasePath);
          break;
        }
        case "SHM aliases main":
          yield* fs.symlink(databasePath, databasePath + "-shm");
          break;
        case "SHM hard-links main":
          yield* Effect.promise(() => NodeFSP.link(databasePath, databasePath + "-shm"));
          break;
        case "sidecars alias each other":
          yield* fs.writeFileString(databasePath + "-wal", "trial wal");
          yield* fs.symlink(databasePath + "-wal", databasePath + "-shm");
          break;
        case "SHM aliases the snapshot":
          yield* fs.symlink(path.join(backupDir, "database-shm"), databasePath + "-shm");
          break;
      }

      if (!scenario.startsWith("valid")) {
        for (let restart = 0; restart < 2; restart++) {
          const reason =
            scenario === "null metadata member"
              ? "has an unsupported format"
              : "SQLite rollback recovery required";
          yield* Effect.promise(() => expect(run()).rejects.toThrow(reason));
          assert.equal(
            (yield* Effect.promise(() => readServiceState(statePath))).update?.status,
            "pending",
          );
          assert.equal(spawnedChildren.length, spawnCount);
          assert.isTrue(yield* fs.exists(path.join(backupDir, ".restore-pending")));
          assert.deepEqual(yield* fs.readFile(databasePath), partialDatabase);
        }
        return;
      }
      yield* Effect.promise(() =>
        expect(run()).rejects.toThrow("Active child exited unexpectedly"),
      );
      assert.equal(spawnedChildren.length, spawnCount + 1);

      const state = yield* Effect.promise(() => readServiceState(statePath));
      assert.equal(state.update?.status, "rolled-back");
      assert.equal(
        state.update?.status === "rolled-back" ? state.update.reason : undefined,
        "rollback-interrupted",
      );
      assert.isFalse(yield* fs.exists(trialStartedPath));
      assert.isFalse(yield* fs.exists(`${databasePath}-journal`));
      assert.isFalse(yield* fs.exists(backupDir));
      const observed = JSON.parse(yield* fs.readFileString(observationsPath));
      assert.equal(observed.integrity.integrity_check, "ok");
      assert.deepEqual(
        observed.rows.map((row: { readonly payload: string }) => row.payload),
        ["original"],
      );
    }),
  );

  it.effect.each(["invalid metadata", "missing snapshot", "truncated snapshot"] as const)(
    "blocks startup after a trial changes the database and leaves %s",
    (problem) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-service-launcher-corrupt-provenance-",
        });
        const statePath = path.join(root, "runtime", "service-state.json");
        const databasePath = path.join(root, "userdata", "state.sqlite");
        const backupDir = path.join(root, "runtime", "db-backup", "update-1");
        const snapshotPath = path.join(backupDir, "snapshot.json");
        yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
        const seed = new NodeSqlite.DatabaseSync(databasePath);
        seed.exec("CREATE TABLE events (payload TEXT); INSERT INTO events VALUES ('original')");
        seed.close();
        const encoded = JSON.stringify({ snapshotPath, backupDir, problem });
        const childSource = `
import { rmSync, truncateSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
const paths = ${encoded};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  const db = new DatabaseSync(context.update.dbPath);
  db.exec("ALTER TABLE events RENAME TO trial_events");
  db.close();
  if (paths.problem === "missing snapshot") rmSync(paths.backupDir, { recursive: true });
  else if (paths.problem === "truncated snapshot") truncateSync(join(paths.backupDir, "database"), 0);
  else writeFileSync(paths.snapshotPath, "corrupted during the trial");
  process.exit(1);
} else if (context.update !== undefined) {
  process.exit(0);
}
`;
        for (const version of ["1.0.0", "1.1.0"]) {
          yield* writeFakeRuntime(
            fs,
            path,
            path.join(root, "runtime", "versions", version),
            childSource,
          );
        }
        yield* Effect.promise(() =>
          writeServiceState(statePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.0.0",
            update: {
              id: "update-1",
              fromVersion: "1.0.0",
              targetVersion: "1.1.0",
              dbPath: databasePath,
              status: "pending",
              phase: "backup",
            },
          }),
        );

        const spawnCount = spawnedChildren.length;
        for (let restart = 0; restart < 2; restart++) {
          const launcher = new Launcher(
            root,
            yield* Effect.promise(() => readServiceState(statePath)),
          );
          yield* Effect.promise(() =>
            expect(launcher.run()).rejects.toThrow("SQLite rollback recovery required"),
          );
          assert.equal(
            (yield* Effect.promise(() => readServiceState(statePath))).update?.status,
            "pending",
          );
          assert.equal(spawnedChildren.length, spawnCount + 1);
        }
        assert.isFalse(yield* fs.exists(path.join(backupDir, ".restore-pending")));
        const changed = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
        try {
          assert.equal(
            changed.prepare("SELECT payload FROM trial_events").get()?.payload,
            "original",
          );
        } finally {
          changed.close();
        }
        assert.equal(yield* fs.exists(backupDir), problem !== "missing snapshot");
        if (problem === "invalid metadata") {
          assert.equal(yield* fs.readFileString(snapshotPath), "corrupted during the trial");
          assert.isTrue(yield* fs.exists(path.join(backupDir, "database")));
          yield* Effect.promise(() =>
            writeServiceState(statePath, {
              protocol: SERVICE_LAUNCHER_PROTOCOL,
              activeVersion: "1.0.0",
              update: {
                id: "update-1",
                fromVersion: "1.0.0",
                targetVersion: "1.1.0",
                status: "failed",
                reason: "db-backup-ambiguous",
              },
            }),
          );
          const legacy = new Launcher(
            root,
            yield* Effect.promise(() => readServiceState(statePath)),
          );
          yield* Effect.promise(() =>
            expect(legacy.run()).rejects.toThrow("recovery required for legacy update"),
          );
          assert.equal(spawnedChildren.length, spawnCount + 1);
          assert.isTrue(yield* fs.exists(path.join(backupDir, "database")));
        }
      }),
  );

  it.effect(
    "audit: offline backup preserves committed WAL data through a database symlink",
    (ctx) =>
      Effect.gen(function* () {
        if (!canCreateFileSymlinks) return ctx.skip(FILE_SYMLINK_SKIP);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-service-launcher-offline-wal-",
        });
        const statePath = path.join(root, "runtime", "service-state.json");
        const databasePath = path.join(root, "userdata", "state.sqlite");
        const observationsPath = path.join(root, "observations.json");
        yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
        // SQLite keeps -wal beside the symlink's target, so the backup must copy it from there.
        yield* fs.symlink("actual.sqlite", databasePath);
        const seed = new NodeSqlite.DatabaseSync(databasePath);
        seed.exec(`
        PRAGMA journal_mode = wal;
        CREATE TABLE events (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
        INSERT INTO events (payload) SELECT 'before the update ' || i FROM n;
      `);
        seed.close();

        const encoded = JSON.stringify({ root, databasePath, observationsPath });
        const childSource = `
import { readdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const paths = ${encoded};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  writeFileSync(paths.observationsPath + ".trial", JSON.stringify(
    readdirSync(paths.root + "/runtime/db-backup/" + context.update.id).sort(),
  ));
  const trial = new DatabaseSync(context.update.dbPath);
  trial.exec("PRAGMA journal_mode = wal; INSERT INTO events (payload) VALUES ('trial');");
  trial.close();
  process.exit(1);
} else if (context.update === undefined) {
  const db = new DatabaseSync(paths.databasePath);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = wal;");
  const insert = db.prepare("INSERT INTO events (payload) VALUES (?)");
  const writer = setInterval(() => insert.run("written while serving"), 1);
  process.once("SIGTERM", () => {
    clearInterval(writer);
    insert.run("last write before stopping");
    const backupRoot = paths.root + "/runtime/db-backup";
    writeFileSync(paths.observationsPath, JSON.stringify({
      backupsAtStop: readdirSync(backupRoot).map((entry) => readdirSync(backupRoot + "/" + entry)),
      rows: db.prepare("SELECT count(*) AS n FROM events").get().n,
    }));
    process.kill(process.pid, "SIGKILL");
  });
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: paths.databasePath });
} else {
  process.exit(0);
}
`;
        for (const version of ["1.0.0", "1.1.0"]) {
          yield* writeFakeRuntime(
            fs,
            path,
            path.join(root, "runtime", "versions", version),
            childSource,
          );
        }
        yield* Effect.promise(() =>
          writeServiceState(statePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.0.0",
          }),
        );

        const launcher = new Launcher(
          root,
          yield* Effect.promise(() => readServiceState(statePath)),
          {
            backupSpaceProbe: { canClone: async () => true },
          },
        );
        yield* Effect.promise(() =>
          launcher.run().then(
            () => Promise.reject(new Error("launcher unexpectedly completed")),
            () => Promise.resolve(),
          ),
        );

        const state = yield* Effect.promise(() => readServiceState(statePath));
        assert.equal(state.update?.status, "rolled-back");
        const observed = JSON.parse(yield* fs.readFileString(observationsPath));
        // Cloneable databases skip the online copy, so the offline backup starts only after the stop.
        assert.deepEqual(observed.backupsAtStop, []);
        assert.isAbove(observed.rows, 501);
        assert.include(
          JSON.parse(yield* fs.readFileString(`${observationsPath}.trial`)),
          "database-wal",
        );
        const restored = new NodeSqlite.DatabaseSync(databasePath);
        try {
          assert.equal(restored.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
          assert.equal(
            restored.prepare("SELECT count(*) AS n FROM events").get()?.n,
            observed.rows,
          );
          assert.equal(
            restored
              .prepare(
                "SELECT count(*) AS n FROM events WHERE payload = 'last write before stopping'",
              )
              .get()?.n,
            1,
          );
        } finally {
          restored.close();
        }
      }),
  );

  it.effect.each([
    "ordinary",
    "directory-link",
    "WAL file link",
    "same-directory-file-link",
    "cross-directory-file-link",
  ] as const)("restores simulated Windows alias sidecars for an %s database path", (kind, ctx) =>
    Effect.gen(function* () {
      if (!canCreateFileSymlinks && kind !== "ordinary" && kind !== "directory-link")
        return ctx.skip(FILE_SYMLINK_SKIP);
      yield* stubProcessPlatform("win32");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "t3-service-launcher-windows-layout-",
      });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const observationsPath = path.join(root, "trial-backup.json");
      let mainPath = databasePath;
      let fileLinkTarget: string | undefined;

      if (kind === "directory-link") {
        const targetDirectory = path.join(root, "real-userdata");
        yield* fs.makeDirectory(targetDirectory, { recursive: true });
        yield* linkDirectory(fs, targetDirectory, path.dirname(databasePath));
        mainPath = path.join(targetDirectory, "state.sqlite");
      } else {
        yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
        if (kind === "same-directory-file-link") {
          mainPath = path.join(path.dirname(databasePath), "actual.sqlite");
          fileLinkTarget = "actual.sqlite";
        } else if (kind === "cross-directory-file-link") {
          mainPath = path.join(root, "target", "actual.sqlite");
          fileLinkTarget = mainPath;
        }
        yield* fs.makeDirectory(path.dirname(mainPath), { recursive: true });
      }
      yield* fs.writeFileString(mainPath, "before");
      if (fileLinkTarget !== undefined) yield* fs.symlink(fileLinkTarget, databasePath);
      const elsewhere = path.join(root, "linked-wal");
      if (kind === "WAL file link") yield* fs.symlink(elsewhere, databasePath + "-wal");
      yield* fs.writeFileString(`${databasePath}-wal`, "before wal");
      yield* fs.writeFileString(`${databasePath}-shm`, "before shm");

      const encoded = JSON.stringify({ databasePath, observationsPath });
      const runtimeChildSource = `
import { readdirSync, writeFileSync } from "node:fs";
const paths = ${encoded};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  writeFileSync(paths.observationsPath, JSON.stringify(
    readdirSync(${JSON.stringify(root)} + "/runtime/db-backup/" + context.update.id).sort(),
  ));
  writeFileSync(context.update.dbPath, "after");
  writeFileSync(context.update.dbPath + "-wal", "after wal");
  writeFileSync(context.update.dbPath + "-shm", "after shm");
  process.exit(1);
} else if (context.update === undefined) {
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: paths.databasePath });
  setInterval(() => {}, 1_000);
} else {
  process.exit(0);
}
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          runtimeChildSource,
        );
      }
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
        }),
      );

      const launcher = new Launcher(
        root,
        yield* Effect.promise(() => readServiceState(statePath)),
        {
          backupSpaceProbe: { canClone: async () => true },
          stopChildOverIpc: false,
        },
      );
      yield* Effect.promise(() =>
        launcher.run().then(
          () => Promise.reject(new Error("launcher unexpectedly completed")),
          () => Promise.resolve(),
        ),
      );

      const state = yield* Effect.promise(() => readServiceState(statePath));
      assert.equal(state.update?.status, "rolled-back");
      assert.deepEqual(JSON.parse(yield* fs.readFileString(observationsPath)), [
        "database",
        "database-shm",
        "database-wal",
        "snapshot.json",
      ]);
      assert.equal(yield* fs.readFileString(mainPath), "before");
      assert.equal(yield* fs.readFileString(`${databasePath}-wal`), "before wal");
      assert.equal(yield* fs.readFileString(`${databasePath}-shm`), "before shm");
      if (kind === "WAL file link")
        assert.equal(yield* fs.readLink(databasePath + "-wal"), elsewhere);
      if (fileLinkTarget !== undefined) {
        assert.equal(yield* fs.readLink(databasePath), fileLinkTarget);
        assert.isFalse(yield* fs.exists(`${mainPath}-wal`));
        assert.isFalse(yield* fs.exists(`${mainPath}-shm`));
      }
    }),
  );

  it.effect.each(["Windows link", "Windows regular path after link", "POSIX link"] as const)(
    "preserves committed WAL data when a metadata-free legacy backup used a %s",
    (kind, ctx) =>
      Effect.gen(function* () {
        if (!canCreateFileSymlinks && kind !== "Windows regular path after link")
          return ctx.skip(FILE_SYMLINK_SKIP);
        if (kind !== "POSIX link") yield* stubProcessPlatform("win32");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-service-launcher-legacy-backup-",
        });
        const statePath = path.join(root, "runtime", "service-state.json");
        const targetPath = path.join(root, "target", "actual.sqlite");
        const databasePath = path.join(root, "userdata", "state.sqlite");
        const backupDir = path.join(root, "runtime", "db-backup", "update-1");
        const trialStartedPath = path.join(root, "trial-started");
        yield* fs.makeDirectory(path.dirname(targetPath), { recursive: true });
        yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
        const seed = new NodeSqlite.DatabaseSync(targetPath);
        seed.exec(`
        PRAGMA journal_mode = wal;
        CREATE TABLE events (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);
        INSERT INTO events (payload) VALUES ('checkpointed');
      `);
        seed.close();
        if (kind !== "Windows regular path after link") yield* fs.symlink(targetPath, databasePath);

        const writerSource = `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(${JSON.stringify(targetPath)});
db.exec("INSERT INTO events (payload) VALUES ('committed-only-in-wal')");
process.kill(process.pid, "SIGKILL");
`;
        const childProcess = yield* Effect.promise(() => import("node:child_process"));
        const writerExited = Promise.withResolvers<void>();
        const writer = childProcess.spawn(process.execPath, ["-e", writerSource], {
          stdio: "ignore",
        });
        writer.once("error", () => writerExited.resolve());
        writer.once("exit", () => writerExited.resolve());
        yield* Effect.promise(() => writerExited.promise);
        assert.isTrue(yield* fs.exists(`${targetPath}-wal`));
        if (kind !== "POSIX link") {
          yield* Effect.promise(() => NodeFSP.rename(`${targetPath}-wal`, `${databasePath}-wal`));
          yield* fs.remove(`${targetPath}-shm`, { force: true });
        }
        if (kind === "Windows regular path after link") {
          yield* Effect.promise(() => NodeFSP.copyFile(targetPath, databasePath));
        }
        yield* fs.makeDirectory(backupDir, { recursive: true });
        yield* Effect.promise(() => NodeFSP.copyFile(targetPath, path.join(backupDir, "database")));

        const encoded = JSON.stringify({ trialStartedPath });
        const childSource = `
import { writeFileSync } from "node:fs";
const paths = ${encoded};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  writeFileSync(paths.trialStartedPath, "started");
  process.exit(1);
} else if (context.update !== undefined) {
  process.exit(0);
}
`;
        for (const version of ["1.0.0", "1.1.0"]) {
          yield* writeFakeRuntime(
            fs,
            path,
            path.join(root, "runtime", "versions", version),
            childSource,
          );
        }
        yield* Effect.promise(() =>
          writeServiceState(statePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.0.0",
            update: {
              id: "update-1",
              fromVersion: "1.0.0",
              targetVersion: "1.1.0",
              dbPath: databasePath,
              status: "pending",
            },
          }),
        );

        const launcher = new Launcher(
          root,
          yield* Effect.promise(() => readServiceState(statePath)),
          { stopChildOverIpc: false },
        );
        const spawnCount = spawnedChildren.length;
        yield* Effect.promise(() =>
          expect(launcher.run()).rejects.toThrow("the snapshot has no provenance"),
        );
        assert.equal(spawnedChildren.length, spawnCount);
        assert.equal(
          (yield* Effect.promise(() => readServiceState(statePath))).update?.status,
          "pending",
        );
        assert.isFalse(yield* fs.exists(trialStartedPath));
        assert.isTrue(yield* fs.exists(path.join(backupDir, "database")));
        const walPath = kind === "POSIX link" ? targetPath : databasePath;
        assert.isTrue(yield* fs.exists(`${walPath}-wal`));
        if (kind === "Windows link" && HOST_PLATFORM !== "win32") {
          yield* Effect.promise(() => NodeFSP.rename(`${databasePath}-wal`, `${targetPath}-wal`));
        }
        if (kind === "POSIX link" && HOST_PLATFORM === "win32") {
          yield* Effect.promise(() => NodeFSP.rename(`${targetPath}-wal`, `${databasePath}-wal`));
        }
        const recovered = new NodeSqlite.DatabaseSync(databasePath);
        try {
          assert.equal(recovered.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
          assert.deepEqual(
            recovered
              .prepare("SELECT payload FROM events ORDER BY id")
              .all()
              .map((row) => row.payload),
            ["checkpointed", "committed-only-in-wal"],
          );
        } finally {
          recovered.close();
        }
      }),
  );

  it.effect.each(["plain", "directory-link"] as const)(
    "rebuilds an ordinary legacy %s backup only in the pre-trial phase",
    (kind) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-service-launcher-legacy-plain-",
        });
        const statePath = path.join(root, "runtime", "service-state.json");
        const databasePath = path.join(root, "userdata", "state.sqlite");
        const backupDir = path.join(root, "runtime", "db-backup", "update-1");
        if (kind === "directory-link") {
          const targetDirectory = path.join(root, "real-userdata");
          yield* fs.makeDirectory(targetDirectory, { recursive: true });
          yield* linkDirectory(fs, targetDirectory, path.dirname(databasePath));
        } else {
          yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
        }
        yield* fs.writeFileString(databasePath, "before trial");
        yield* fs.makeDirectory(backupDir, { recursive: true });
        yield* fs.writeFileString(path.join(backupDir, "database"), "stale legacy copy");
        const childSource = `
import { writeFileSync } from "node:fs";
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  writeFileSync(context.update.dbPath, "trial");
  process.exit(1);
} else if (context.update !== undefined) {
  process.exit(0);
}
`;
        for (const version of ["1.0.0", "1.1.0"]) {
          yield* writeFakeRuntime(
            fs,
            path,
            path.join(root, "runtime", "versions", version),
            childSource,
          );
        }
        yield* Effect.promise(() =>
          writeServiceState(statePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.0.0",
            update: {
              id: "update-1",
              fromVersion: "1.0.0",
              targetVersion: "1.1.0",
              dbPath: databasePath,
              status: "pending",
              phase: "backup",
            },
          }),
        );

        const launcher = new Launcher(
          root,
          yield* Effect.promise(() => readServiceState(statePath)),
        );
        yield* Effect.promise(() =>
          launcher.run().then(
            () => Promise.reject(new Error("launcher unexpectedly completed")),
            () => Promise.resolve(),
          ),
        );

        const state = yield* Effect.promise(() => readServiceState(statePath));
        assert.equal(state.update?.status, "rolled-back");
        assert.equal(yield* fs.readFileString(databasePath), "before trial");
        assert.isFalse(yield* fs.exists(backupDir));
        const entries = yield* fs.readDirectory(path.dirname(backupDir));
        assert.equal(entries.length, 1);
        assert.equal(
          yield* fs.readFileString(path.join(path.dirname(backupDir), entries[0]!, "database")),
          "stale legacy copy",
        );
      }),
  );

  it.effect.each([
    "late sidecar conflict",
    "late hard-link conflict",
    "clone-probe conflict",
    "clone-probe provenance",
    "online lookup EACCES",
    "clone-probe EACCES",
  ] as const)("distinguishes ambiguity from ordinary I/O during handoff with %s", (scenario, ctx) =>
    Effect.gen(function* () {
      const fileLink = scenario === "late sidecar conflict" || scenario === "clone-probe conflict";
      if (!canCreateFileSymlinks && fileLink) return ctx.skip(FILE_SYMLINK_SKIP);
      yield* stubProcessPlatform("win32");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-handoff-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const backupRoot = path.join(root, "runtime", "db-backup");
      const targetPath = path.join(root, "data", "actual.sqlite");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      yield* fs.makeDirectory(path.dirname(targetPath), { recursive: true });
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      yield* fs.writeFileString(fileLink ? targetPath : databasePath, "before");
      if (fileLink) yield* fs.symlink(targetPath, databasePath);

      const encoded = JSON.stringify({ databasePath, targetPath, scenario });
      const childSource = `
import { linkSync, rmSync, writeFileSync } from "node:fs";
const paths = ${encoded};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") process.exit(1);
if (context.update !== undefined) process.exit(0);
const request = () => process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: paths.databasePath });
let firstId;
process.on("message", (message) => {
  if (message.type === "update-accepted") {
    if (firstId) {
      process.send({ type: "retried", firstId, id: message.updateId, pid: process.pid });
      return;
    }
    firstId = message.updateId;
    if (paths.scenario === "late sidecar conflict") writeFileSync(paths.targetPath + "-wal", "late conflict");
    if (paths.scenario === "late hard-link conflict") linkSync(paths.databasePath, paths.targetPath);
  }
  if (message.type === "update-cancelled") {
    process.send({ type: "cancelled", outcome: message.outcome, pid: process.pid });
    rmSync(paths.targetPath + "-wal", { force: true });
    if (paths.scenario === "late hard-link conflict") rmSync(paths.targetPath);
    request();
  }
  if (message.type === "stop") process.exit(0);
});
request();
setInterval(() => {}, 1_000);
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
        }),
      );

      const eacces = () => Object.assign(new Error("injected EACCES"), { code: "EACCES" });
      let lookups = 0;
      let probes = 0;
      const cancelled = Promise.withResolvers<{
        pid: number;
        outcome: { id: string; reason: string };
      }>();
      const retried = Promise.withResolvers<{ pid: number; firstId: string; id: string }>();
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          if (scenario === "online lookup EACCES")
            failAccess.run = (name) => {
              if (path.dirname(name) === backupRoot && ++lookups === 2) throw eacces();
            };
          spawnHook.current = (child) =>
            child.on("message", (message) => {
              const value = message as {
                type?: string;
                pid: number;
                outcome: { id: string; reason: string };
                firstId: string;
                id: string;
              };
              if (value.type === "cancelled") cancelled.resolve(value);
              if (value.type === "retried") retried.resolve(value);
            });
        }),
        () =>
          Effect.sync(() => {
            failAccess.run = undefined;
            spawnHook.current = undefined;
          }),
      );
      const spawnCount = spawnedChildren.length;
      const launcher = new Launcher(
        root,
        yield* Effect.promise(() => readServiceState(statePath)),
        {
          backupSpaceProbe: {
            readFreeBytes: async () => 10 * 1024 ** 3,
            canClone: async () => {
              probes += 1;
              if (scenario === "clone-probe conflict") {
                await NodeFSP.writeFile(targetPath + "-wal", "clone probe conflict");
              }
              if (scenario === "clone-probe provenance") {
                const { update } = await readServiceState(statePath);
                const backup = path.join(backupRoot, update!.id);
                await NodeFSP.mkdir(backup);
                await NodeFSP.copyFile(databasePath, path.join(backup, "database"));
                await NodeFSP.writeFile(path.join(backup, "snapshot.json"), "{");
              }
              if (scenario === "clone-probe EACCES") throw eacces();
              return true;
            },
          },
        },
      );
      const running = launcher.run();
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          await launcher.stop("SIGTERM");
          await running.catch(() => undefined);
        }),
      );
      if (!scenario.endsWith("EACCES")) {
        const retry = yield* Effect.promise(() =>
          Promise.race([
            retried.promise,
            running.then(() => {
              throw new Error("launcher stopped");
            }),
          ]),
        );
        const cancellation = yield* Effect.promise(() => cancelled.promise);
        assert.equal(
          cancellation.outcome.reason,
          scenario === "clone-probe provenance" ? "db-backup-ambiguous" : "db-backup-conflict",
        );
        assert.equal(cancellation.outcome.id, retry.firstId);
        assert.notEqual(retry.firstId, retry.id);
        assert.equal(retry.pid, cancellation.pid);
        assert.equal(spawnedChildren.length, spawnCount + 1);
      } else {
        yield* Effect.promise(() =>
          expect(running).rejects.toThrow("Active child exited unexpectedly"),
        );
        assert.equal(
          (yield* Effect.promise(() => readServiceState(statePath))).update?.status,
          "rolled-back",
        );
        assert.equal(spawnedChildren.length, spawnCount + 3);
      }
      if (scenario === "online lookup EACCES") assert.isAtLeast(lookups, 2);
      if (scenario.startsWith("clone-")) assert.equal(probes, 1);
    }),
  );

  it.effect(
    "rechecks a cancelled update's live layout before restarting the previous runtime",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-cancelled-layout-" });
        const statePath = path.join(root, "runtime", "service-state.json");
        const dbPath = path.join(root, "userdata", "state.sqlite");
        const shmPath = dbPath + "-shm";
        yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });
        yield* fs.writeFileString(dbPath, "previous database");
        yield* Effect.promise(() => NodeFSP.link(dbPath, shmPath));
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", "1.0.0"),
          "process.exit(0);\n",
        );
        const failed = {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
          update: {
            id: "cancelled",
            fromVersion: "1.0.0",
            targetVersion: "1.1.0",
            status: "failed",
            reason: "db-backup-conflict",
            cancelledDbPath: dbPath,
          },
        } as const;
        yield* Effect.promise(() => writeServiceState(statePath, failed));
        const unit = yield* fakeServiceUnit(fs, path, root, "1.1.0");
        const run = async () =>
          new Launcher(root, await readServiceState(statePath), { serviceUnit: unit }).run();
        const spawnCount = spawnedChildren.length;
        yield* Effect.promise(() => expect(run()).rejects.toThrow("alias each other"));
        assert.equal(spawnedChildren.length, spawnCount);
        assert.equal(yield* fs.readFileString(dbPath), "previous database");
        yield* fs.remove(shmPath);
        yield* Effect.promise(() =>
          expect(run()).rejects.toThrow("Active child exited unexpectedly"),
        );
        assert.equal(spawnedChildren.length, spawnCount + 1);
        assert.equal(unit.reloads, 0);
      }),
  );

  it.effect("preserves the first WAL backup when a pending update resumes after restart", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "t3-service-launcher-wal-restart-",
      });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const backupDir = path.join(root, "runtime", "db-backup", "update-1");
      const seedRows = 20;
      const writerRows = 25;
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      if (HOST_PLATFORM !== "win32") yield* fs.symlink("actual.sqlite", databasePath);
      const seed = new NodeSqlite.DatabaseSync(databasePath);
      seed.exec(`
        PRAGMA journal_mode = wal;
        CREATE TABLE events (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${seedRows})
        INSERT INTO events (payload) SELECT 'before the update ' || i FROM n;
      `);
      seed.close();

      const writerSource = `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(${JSON.stringify(databasePath)});
db.exec("PRAGMA journal_mode = wal;");
const insert = db.prepare("INSERT INTO events (payload) VALUES ('uncheckpointed')");
for (let i = 0; i < ${writerRows}; i++) insert.run();
process.kill(process.pid, "SIGKILL");
`;
      const childProcess = yield* Effect.promise(() => import("node:child_process"));
      const writerExited = Promise.withResolvers<number | null>();
      const writer = childProcess.spawn(process.execPath, ["-e", writerSource], {
        stdio: "ignore",
      });
      writer.once("error", () => writerExited.resolve(null));
      writer.once("exit", (code) => writerExited.resolve(code));
      assert.notEqual(yield* Effect.promise(() => writerExited.promise), 0);
      assert.isTrue(
        yield* fs.exists(
          HOST_PLATFORM === "win32"
            ? `${databasePath}-wal`
            : path.join(root, "userdata", "actual.sqlite-wal"),
        ),
      );

      const childSource = `
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status !== "pending") process.send("active");
setInterval(() => {}, 1_000);
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
          update: {
            id: "update-1",
            fromVersion: "1.0.0",
            targetVersion: "1.1.0",
            dbPath: databasePath,
            status: "pending",
            phase: "backup",
          },
        }),
      );

      const trialSpawned = Promise.withResolvers<void>();
      const activeStarted = Promise.withResolvers<void>();
      let spawns = 0;
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          spawnHook.current = (child) => {
            spawns += 1;
            if (spawns === 1) trialSpawned.resolve();
            child.on("message", (message) => {
              if (message === "active") activeStarted.resolve();
            });
          };
        }),
        () =>
          Effect.sync(() => {
            spawnHook.current = undefined;
          }),
      );
      const launchers: Array<{ readonly launcher: Launcher; readonly running: Promise<void> }> = [];
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          for (const { launcher, running } of [...launchers].reverse()) {
            await launcher.stop("SIGTERM");
            await running.catch(() => undefined);
          }
        }),
      );
      const startLauncher = async () => {
        const launcher = new Launcher(root, await readServiceState(statePath));
        const running = launcher.run();
        launchers.push({ launcher, running });
        return { launcher, running };
      };

      const first = yield* Effect.promise(() => startLauncher());
      yield* Effect.promise(() => trialSpawned.promise);
      yield* Effect.promise(() => first.launcher.stop("SIGTERM"));
      yield* Effect.promise(() => first.running);
      assert.deepEqual(
        (yield* Effect.promise(() => readServiceState(statePath))).update?.status,
        "pending",
      );
      assert.include(yield* fs.readDirectory(backupDir), "database-wal");

      // A trial can write before its launcher dies. The resumed update must keep the first snapshot.
      const afterBackup = new NodeSqlite.DatabaseSync(databasePath);
      afterBackup.exec("INSERT INTO events (payload) VALUES ('written after the first backup')");
      afterBackup.close();

      const second = yield* Effect.promise(() => startLauncher());
      yield* Effect.promise(() => activeStarted.promise);
      yield* Effect.promise(() => second.launcher.stop("SIGTERM"));
      yield* Effect.promise(() => second.running);

      const state = yield* Effect.promise(() => readServiceState(statePath));
      assert.equal(state.activeVersion, "1.0.0");
      assert.equal(state.update?.status, "rolled-back");
      assert.equal(spawns, 2);
      assert.isFalse(yield* fs.exists(backupDir));
      if (HOST_PLATFORM !== "win32") {
        assert.equal(yield* fs.readLink(databasePath), "actual.sqlite");
      }
      const restored = new NodeSqlite.DatabaseSync(databasePath);
      try {
        assert.equal(restored.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
        assert.equal(
          restored.prepare("SELECT count(*) AS n FROM events").get()?.n,
          seedRows + writerRows,
        );
        assert.equal(
          restored
            .prepare("SELECT count(*) AS n FROM events WHERE payload = 'uncheckpointed'")
            .get()?.n,
          writerRows,
        );
        assert.equal(
          restored
            .prepare(
              "SELECT count(*) AS n FROM events WHERE payload = 'written after the first backup'",
            )
            .get()?.n,
          0,
        );
        assert.equal(
          restored.prepare("SELECT count(*) AS n FROM events WHERE payload = 'trial'").get()?.n,
          0,
        );
      } finally {
        restored.close();
      }
    }),
  );

  const requestRejectedUpdate = (
    backupSpaceProbe: Partial<BackupSpaceProbe>,
    { holdCliLock = false }: { readonly holdCliLock?: boolean } = {},
  ) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-space-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const replyPath = path.join(root, "rejection.txt");
      const trialMarker = path.join(root, "trial-started");
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      yield* fs.writeFileString(databasePath, "database");
      const encoded = JSON.stringify({ databasePath, replyPath, trialMarker });
      const childSource = `
import { writeFileSync } from "node:fs";
const paths = ${encoded};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  writeFileSync(paths.trialMarker, "started");
  process.exit(1);
} else if (context.update === undefined) {
  process.on("message", (message) => {
    if (message.type === "update-rejected") {
      writeFileSync(paths.replyPath, message.reason);
      process.exit(0);
    }
  });
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: paths.databasePath });
  setInterval(() => {}, 1_000);
} else {
  process.exit(0);
}
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
        }),
      );

      if (holdCliLock) {
        yield* Effect.acquireRelease(
          Effect.promise(() => tryAcquireCliDatabaseLock(path.dirname(databasePath), "shared")),
          (lock) => Effect.sync(() => lock?.close()),
        );
      }
      const launcher = new Launcher(
        root,
        yield* Effect.promise(() => readServiceState(statePath)),
        { backupSpaceProbe },
      );
      yield* Effect.promise(() =>
        launcher.run().then(
          () => Promise.reject(new Error("launcher unexpectedly completed")),
          () => Promise.resolve(),
        ),
      );

      return {
        reason: yield* fs.readFileString(replyPath),
        trialStarted: yield* fs.exists(trialMarker),
        state: yield* Effect.promise(() => readServiceState(statePath)),
      };
    });

  it.effect("refuses a backup that cannot fit and leaves the server running", () =>
    Effect.gen(function* () {
      const { reason, trialStarted, state } = yield* requestRejectedUpdate({
        readFreeBytes: () => Promise.resolve(0),
        canClone: () => Promise.resolve(true),
      });

      assert.include(reason, "Not enough free disk space");
      assert.include(reason, "The server was not stopped");
      assert.isFalse(trialStarted);
      assert.equal(state.activeVersion, "1.0.0");
      assert.isUndefined(state.update);
    }),
  );

  it.effect("refuses an update while a CLI command has the database open, server running", () =>
    Effect.gen(function* () {
      const { reason, trialStarted, state } = yield* requestRejectedUpdate(
        { readFreeBytes: () => Promise.resolve(1024 ** 4), canClone: () => Promise.resolve(true) },
        { holdCliLock: true },
      );

      assert.include(reason, "A t3 CLI command has the database open");
      assert.include(reason, "The server was not stopped");
      assert.isFalse(trialStarted);
      assert.equal(state.activeVersion, "1.0.0");
      assert.isUndefined(state.update);
    }),
  );

  it.effect("refuses the update when free space cannot be checked", () =>
    Effect.gen(function* () {
      const { reason, trialStarted, state } = yield* requestRejectedUpdate({
        readFreeBytes: () => Promise.reject(new Error("statfs unavailable")),
      });

      assert.include(
        reason,
        "Could not check that the database backup fits before updating: statfs unavailable",
      );
      assert.isFalse(trialStarted);
      assert.equal(state.activeVersion, "1.0.0");
      assert.isUndefined(state.update);
    }),
  );

  it.effect("holds its lock while it serves and stops the server over IPC, marker set", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-control-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const reportPath = path.join(root, "stopped-with-marker");
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      yield* fs.writeFileString(databasePath, "database");
      const encoded = JSON.stringify({
        databasePath,
        reportPath,
        markerPath: path.join(root, "runtime", SERVICE_STOP_MARKER_FILE),
      });
      const childSource = `
const fs = require("node:fs");
const paths = ${encoded};
process.on("message", (message) => {
  if (message.type !== "stop") return;
  fs.writeFileSync(paths.reportPath, String(fs.existsSync(paths.markerPath)));
  process.exit(0);
});
process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: paths.databasePath });
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
        }),
      );
      const lockPath = serviceLauncherLockPath(root);
      const serving = Promise.withResolvers<void>();
      const launcher = new Launcher(
        root,
        yield* Effect.promise(() => readServiceState(statePath)),
        {
          lockPath,
          stopChildOverIpc: true,
          // The update request proves the child is up; refusing it leaves the server running.
          backupSpaceProbe: {
            readFreeBytes: () => {
              serving.resolve();
              return Promise.resolve(0);
            },
            canClone: () => Promise.resolve(false),
          },
        },
      );
      const running = launcher.run();
      yield* Effect.promise(() => Promise.race([serving.promise, running]));

      assert.isTrue(yield* Effect.promise(() => serviceLauncherIsRunning(lockPath)));
      // What losing the task's console does.
      yield* Effect.promise(() => launcher.stop("SIGTERM"));
      yield* Effect.promise(() => running);
      assert.equal(yield* fs.readFileString(reportPath), "true");
      assert.isFalse(yield* Effect.promise(() => serviceLauncherIsRunning(lockPath)));
    }),
  );

  it.effect("leaves a pending update alone when stopped while it starts up", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-startup-stop-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      // Recovery would roll this back: the target runtime is missing.
      const pending = {
        protocol: SERVICE_LAUNCHER_PROTOCOL,
        activeVersion: "1.0.0",
        update: {
          id: "update-1",
          fromVersion: "1.0.0",
          targetVersion: "1.1.0",
          dbPath: path.join(root, "userdata", "state.sqlite"),
          status: "pending",
        },
      } as const;
      yield* Effect.promise(() => writeServiceState(statePath, pending));
      const lockPath = serviceLauncherLockPath(root);
      const launcher = new Launcher(root, pending, { lockPath });

      const running = launcher.run();
      yield* Effect.promise(() => launcher.stop("SIGTERM"));
      yield* Effect.promise(() => running);

      // The lock is released only once the launcher is done with the home.
      assert.isFalse(yield* Effect.promise(() => serviceLauncherIsRunning(lockPath)));
      assert.deepEqual(yield* Effect.promise(() => readServiceState(statePath)), pending);
    }),
  );

  it.effect("starts no trial when stopped during the pre-update backup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-backup-stop-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const childSource = "setInterval(() => {}, 1000);\n";
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      const dbPath = path.join(root, "userdata", "state.sqlite");
      yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });
      yield* fs.writeFileString(dbPath, "database");
      const pending = {
        protocol: SERVICE_LAUNCHER_PROTOCOL,
        activeVersion: "1.0.0",
        update: {
          id: "update-1",
          fromVersion: "1.0.0",
          targetVersion: "1.1.0",
          dbPath,
          status: "pending",
          phase: "backup",
        },
      } as const;
      yield* Effect.promise(() => writeServiceState(statePath, pending));
      const childCount = spawnedChildren.length;
      const launcher = new Launcher(root, pending);

      // Recovery is already queued, so this stop lands while the backup runs.
      const running = launcher.run();
      yield* Effect.promise(() => launcher.stop("SIGTERM"));
      yield* Effect.promise(() => running);

      // A trial started here arms its 30-minute prepared timer, which keeps the stopped launcher alive.
      assert.deepEqual(
        spawnedChildren.slice(childCount).map((child) => child.spawnargs.join(" ")),
        [],
      );
      assert.deepEqual(yield* Effect.promise(() => readServiceState(statePath)), pending);
      const backupDir = path.join(root, "runtime", "db-backup", "update-1");
      assert.isFalse(yield* fs.exists(backupDir));
      assert.isFalse(yield* fs.exists(`${backupDir}.staging`));
    }),
  );

  it.effect("records no update when the server exits during the backup check", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-exit-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const databasePath = path.join(root, "userdata", "state.sqlite");
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      yield* fs.writeFileString(databasePath, "database");
      const encoded = JSON.stringify({ databasePath });
      const childSource = `
const paths = ${encoded};
process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: paths.databasePath }, () =>
  process.exit(3),
);
setInterval(() => {}, 1_000);
`;
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          childSource,
        );
      }
      yield* Effect.promise(() =>
        writeServiceState(statePath, {
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.0.0",
        }),
      );
      const launcher = new Launcher(
        root,
        yield* Effect.promise(() => readServiceState(statePath)),
        {
          backupSpaceProbe: {
            readFreeBytes: () => {
              const child = spawnedChildren.at(-1)!;
              return new Promise((resolve) => {
                if (!child.connected) resolve(Number.MAX_SAFE_INTEGER);
                else child.once("disconnect", () => resolve(Number.MAX_SAFE_INTEGER));
              });
            },
          },
        },
      );
      const failure = yield* Effect.promise(() =>
        launcher.run().then(
          () => new Error("launcher unexpectedly completed"),
          (cause: unknown) => cause as Error,
        ),
      );

      assert.include(failure.message, "Active child exited unexpectedly (3)");
      const state = yield* Effect.promise(() => readServiceState(statePath));
      assert.equal(state.activeVersion, "1.0.0");
      assert.isUndefined(state.update);
    }),
  );

  it.effect("reclaims partial backups left by killed updates before checking space", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-orphan-" });
      const databasePath = path.join(root, "state.sqlite");
      yield* writeSparseFile(databasePath, 10 * 1024 ** 3);
      const backupRoot = path.join(root, "runtime", "db-backup");
      const orphan = path.join(backupRoot, "earlier-update.staging");
      const completed = path.join(backupRoot, "completed-update");
      yield* fs.makeDirectory(orphan, { recursive: true });
      yield* fs.writeFileString(path.join(orphan, "database"), "partial copy");
      yield* fs.makeDirectory(completed);
      yield* fs.writeFileString(path.join(completed, "database"), "complete copy");

      // The orphan is what keeps this disk too full for a full copy.
      const blocker = yield* Effect.promise(() =>
        databaseBackupBlocker(root, databasePath, {
          readFreeBytes: () => Promise.resolve((NodeFS.existsSync(orphan) ? 8 : 11) * 1024 ** 3),
          canClone: () => Promise.resolve(false),
        }),
      );

      assert.isUndefined(blocker);
      assert.isFalse(yield* fs.exists(orphan));
      assert.isTrue(yield* fs.exists(path.join(completed, "database")));
    }),
  );

  it.effect("sizes a simulated Windows backup from sidecars beside a file symlink", (ctx) =>
    Effect.gen(function* () {
      if (!canCreateFileSymlinks) return ctx.skip(FILE_SYMLINK_SKIP);
      yield* stubProcessPlatform("win32");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-windows-size-" });
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const targetPath = path.join(root, "target", "actual.sqlite");
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      yield* fs.makeDirectory(path.dirname(targetPath), { recursive: true });
      yield* writeSparseFile(targetPath, 10 * 1024 ** 3);
      yield* fs.symlink(targetPath, databasePath);
      yield* writeSparseFile(`${databasePath}-wal`, 2 * 1024 ** 3);

      const blocker = yield* Effect.promise(() =>
        databaseBackupBlocker(root, databasePath, {
          readFreeBytes: () => Promise.resolve(11 * 1024 ** 3),
          canClone: () => Promise.resolve(false),
        }),
      );

      assert.include(blocker ?? "", "12.9 GB needed, 11.0 GB free");
    }),
  );

  it.effect.each(["-wal", "-journal"] as const)(
    "refuses a simulated Windows file symlink with a target-side %s",
    (suffix, ctx) =>
      Effect.gen(function* () {
        if (!canCreateFileSymlinks) return ctx.skip(FILE_SYMLINK_SKIP);
        yield* stubProcessPlatform("win32");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-windows-refuse-" });
        const databasePath = path.join(root, "userdata", "state.sqlite");
        const targetPath = path.join(root, "target", "actual.sqlite");
        yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
        yield* fs.makeDirectory(path.dirname(targetPath), { recursive: true });
        yield* fs.writeFileString(targetPath, "database");
        yield* fs.symlink(targetPath, databasePath);
        yield* fs.writeFileString(`${targetPath}${suffix}`, "target-side rollback state");

        const blocker = yield* Effect.promise(() =>
          databaseBackupBlocker(root, databasePath, {
            readFreeBytes: () => Promise.resolve(1024 ** 3),
            canClone: () => Promise.resolve(false),
          }),
        );

        assert.include(blocker ?? "", "SQLite on Windows");
        assert.include(blocker ?? "", `${databasePath}-wal`);
        assert.include(blocker ?? "", `${targetPath}${suffix}`);
        assert.include(blocker ?? "", "Back up");
        assert.include(blocker ?? "", "The server was not stopped");
      }),
  );

  it.effect("refuses a simulated Windows file-link chain with intermediate rollback state", (ctx) =>
    Effect.gen(function* () {
      if (!canCreateFileSymlinks) return ctx.skip(FILE_SYMLINK_SKIP);
      yield* stubProcessPlatform("win32");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-windows-chain-" });
      const databasePath = path.join(root, "userdata", "state.sqlite");
      const intermediatePath = path.join(root, "userdata", "intermediate.sqlite");
      const targetPath = path.join(root, "target", "actual.sqlite");
      yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
      yield* fs.makeDirectory(path.dirname(targetPath), { recursive: true });
      yield* fs.writeFileString(targetPath, "database");
      yield* fs.symlink(targetPath, intermediatePath);
      yield* fs.symlink(intermediatePath, databasePath);
      yield* fs.writeFileString(`${intermediatePath}-wal`, "intermediate rollback state");

      const blocker = yield* Effect.promise(() =>
        databaseBackupBlocker(root, databasePath, {
          readFreeBytes: () => Promise.resolve(1024 ** 3),
          canClone: () => Promise.resolve(false),
        }),
      );

      assert.include(blocker ?? "", "SQLite on Windows");
      assert.include(blocker ?? "", `${intermediatePath}-wal`);
      assert.include(blocker ?? "", "The server was not stopped");
    }),
  );

  it.effect("refuses a simulated Windows main with multiple hard-link names", () =>
    Effect.gen(function* () {
      yield* stubProcessPlatform("win32");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-windows-hardlink-" });
      const databasePath = path.join(root, "state.sqlite");
      const otherPath = path.join(root, "other.sqlite");
      yield* fs.writeFileString(databasePath, "database");
      yield* Effect.promise(() => NodeFSP.link(databasePath, otherPath));
      yield* fs.writeFileString(`${otherPath}-wal`, "other-name rollback state");

      const blocker = yield* Effect.promise(() =>
        databaseBackupBlocker(root, databasePath, {
          readFreeBytes: () => Promise.resolve(Number.MAX_SAFE_INTEGER),
          canClone: () => Promise.resolve(false),
        }),
      );

      assert.include(blocker ?? "", "multiple hard-link names");
      assert.include(blocker ?? "", "The server was not stopped");
    }),
  );

  it.effect.skipIf(HOST_PLATFORM === "win32")(
    "allows a POSIX hard-linked main whose configured path is plain",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-posix-hardlink-" });
        const databasePath = path.join(root, "state.sqlite");
        const otherPath = path.join(root, "other.sqlite");
        yield* fs.writeFileString(databasePath, "database");
        yield* Effect.promise(() => NodeFSP.link(databasePath, otherPath));
        yield* fs.writeFileString(`${databasePath}-wal`, "configured-path rollback state");

        const blocker = yield* Effect.promise(() =>
          databaseBackupBlocker(root, databasePath, {
            readFreeBytes: () => Promise.resolve(Number.MAX_SAFE_INTEGER),
            canClone: () => Promise.resolve(false),
          }),
        );

        assert.isUndefined(blocker);
      }),
  );

  it.effect.skipIf(!["darwin", "linux"].includes(HostProcess.Platform.defaultValue()))(
    "checks cloneability through the database file's resolved sidecars",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const platform = HostProcess.Platform.defaultValue();
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-clone-" }),
        );
        const databasePath = path.join(root, "userdata", "state.sqlite");
        const targetPath = path.join(root, "target", "actual.sqlite");
        yield* fs.makeDirectory(path.dirname(databasePath), { recursive: true });
        yield* fs.makeDirectory(path.dirname(targetPath), { recursive: true });
        yield* writeSparseFile(targetPath, 10 * 1024 ** 3);
        yield* writeSparseFile(`${targetPath}-wal`, 1024 ** 3);
        yield* fs.symlink(targetPath, databasePath);
        const readFreeBytes = () => Promise.resolve(1.5 * 1024 ** 3);

        if (platform === "darwin") {
          // The second link makes the WAL ineligible for cloning. Looking beside the alias misses it.
          yield* Effect.promise(() =>
            NodeFSP.link(`${targetPath}-wal`, path.join(root, "wal-copy")),
          );
          const blocker = yield* Effect.promise(() =>
            databaseBackupBlocker(root, databasePath, { readFreeBytes }),
          );
          assert.isDefined(blocker);
          return;
        }

        const binDir = path.join(root, "bin");
        const cpLogPath = path.join(root, "cp-sources.log");
        yield* fs.makeDirectory(binDir);
        yield* fs.writeFileString(
          path.join(binDir, "cp"),
          '#!/bin/sh\nprintf \'%s\\n\' "$2" >> "$T3_CP_LOG"\n',
          { mode: 0o755 },
        );
        const environment = yield* HostProcess.Environment;
        vi.stubEnv("T3_CP_LOG", cpLogPath);
        vi.stubEnv("PATH", `${binDir}:${environment.PATH ?? ""}`);
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()));

        const blocker = yield* Effect.promise(() =>
          databaseBackupBlocker(root, databasePath, { readFreeBytes }),
        );
        assert.isUndefined(blocker);
        const canonicalDatabasePath = yield* fs.realPath(databasePath);
        assert.deepEqual((yield* fs.readFileString(cpLogPath)).trim().split("\n"), [
          canonicalDatabasePath,
          `${canonicalDatabasePath}-wal`,
        ]);
      }),
  );

  it.effect("checks database backup space against clone or full-copy needs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-blocker-" });
      const databasePath = path.join(root, "state.sqlite");
      yield* writeSparseFile(databasePath, 10 * 1024 ** 3);
      const check = (free: number, cloneable: boolean) =>
        Effect.promise(() =>
          databaseBackupBlocker(root, databasePath, {
            readFreeBytes: () => Promise.resolve(free),
            canClone: () => Promise.resolve(cloneable),
          }),
        );

      assert.isUndefined(yield* check(11 * 1024 ** 3, false));
      assert.isUndefined(yield* check(1.5 * 1024 ** 3, true));
      assert.include((yield* check(0.5 * 1024 ** 3, true)) ?? "", "1.0 GB needed, 0.5 GB free");
      const blocker = yield* check(8 * 1024 ** 3, false);
      assert.include(blocker ?? "", "Not enough free disk space");
      assert.include(blocker ?? "", "10.8 GB needed, 8.0 GB free");
      assert.include(blocker ?? "", "The server was not stopped");
    }),
  );

  it.effect("checks database backup space through a file symlink", (ctx) =>
    Effect.gen(function* () {
      if (!canCreateFileSymlinks) return ctx.skip(FILE_SYMLINK_SKIP);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-blocker-" });
      const linkedDatabasePath = path.join(root, "linked", "state.sqlite");
      const targetPath = path.join(root, "target", "actual.sqlite");
      yield* fs.makeDirectory(path.dirname(linkedDatabasePath), { recursive: true });
      yield* fs.makeDirectory(path.dirname(targetPath), { recursive: true });
      yield* writeSparseFile(targetPath, 10 * 1024 ** 3);
      yield* writeSparseFile(`${targetPath}-wal`, 2 * 1024 ** 3);
      yield* fs.symlink(targetPath, linkedDatabasePath);
      const linkedBlocker = yield* Effect.promise(() =>
        databaseBackupBlocker(root, linkedDatabasePath, {
          readFreeBytes: () => Promise.resolve(11 * 1024 ** 3),
          canClone: () => Promise.resolve(false),
        }),
      );
      assert.isDefined(linkedBlocker);
    }),
  );
});
