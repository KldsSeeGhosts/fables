import * as NodeURL from "node:url";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodeChildProcess from "node:child_process";
import * as NodeAssert from "node:assert/strict";
import { chromium, _electron } from "playwright";
import { parseReplayTurns, streamChunks } from "../../../server/scripts/dev-replay-agent.ts";
import { RENDER_PROBE } from "../../../../scripts/metrics/web/probes.ts";

process.chdir(NodeURL.fileURLToPath(new URL("../../../..", import.meta.url)));
const root = NodePath.resolve(".t3/audit-24");
const [name, surface, mode = "timing"] = process.argv.slice(2);
NodeAssert.match(name ?? "", /^[a-z0-9][a-z0-9-]*$/, "Specify a unique run name");
NodeAssert.ok(["chromium", "electron"].includes(surface), "Select chromium or electron");
NodeAssert.ok(
  ["timing", "render", "soak", "interaction"].includes(mode),
  "Select a supported measurement mode",
);
const file = NodePath.resolve(root, name);
const base = NodePath.resolve(file, "base");
const totalSwitches = mode === "soak" ? 250 : 50;
const sampleAllocations = mode === "soak" && process.env.TIMELINE_BENCH_ALLOCATIONS === "1";
// The server rejects --port 0, so ask the OS for a free port. The server exits if it is taken.
const port = process.env.TIMELINE_BENCH_PORT
  ? Number(process.env.TIMELINE_BENCH_PORT)
  : await new Promise((resolve, reject) => {
      const probe = NodeNet.createServer().once("error", reject);
      probe.listen(0, "127.0.0.1", () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
      });
    });
const origin = `http://127.0.0.1:${port}`;
const args = ["--disable-background-timer-throttling", "--disable-renderer-backgrounding"];
if (mode === "soak") args.push("--js-flags=--no-sparkplug --no-maglev --no-turbofan");
const require = NodeModule.createRequire(NodePath.resolve("apps/desktop/package.json"));
const env = {
  ...process.env,
  T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
  T3CODE_TELEMETRY_ENABLED: "false",
  OTEL_SDK_DISABLED: "true",
};
delete env.T3CODE_HOME;
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_HTTP_URL;
delete env.VITE_WS_URL;
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const row = "[data-timeline-row-id]";
const scroll = ".messages-timeline-scroll";
const composer = '[data-testid="composer-editor"]';
const earlier = '[aria-label="Load earlier turns"]';
const id = (which) => `audit-long-${which}`;
const sidebar = (page, which) => page.locator(`[data-sidebar-row$=":${id(which)}"]`).first();
const fixtureRow = (which) => `[data-timeline-row-id^="${id(which)}-"]`;
const ready = async (page, which) => {
  await page.waitForURL(new RegExp(`/${id(which)}$`));
  await page.locator(fixtureRow(which)).first().waitFor({ state: "attached" });
  await page.locator(composer).first().waitFor();
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
};

const probe = () => {
  const bench = {
    frames: [],
    longTasks: [],
    longFrames: [],
    events: [],
    keys: [],
    active: false,
    switched: null,
    start() {
      this.frames = [];
      this.longTasks = [];
      this.longFrames = [];
      this.events = [];
      this.keys = [];
      this.active = true;
      this.startAt = performance.now();
      const tick = (ts) => {
        if (this.active) {
          this.frames.push(ts);
          requestAnimationFrame(tick);
        }
      };
      requestAnimationFrame(tick);
    },
    stop() {
      this.active = false;
      return {
        started: this.startAt,
        stopped: performance.now(),
        frames: this.frames,
        longTasks: this.longTasks,
        longFrames: this.longFrames,
        events: this.events,
        keys: this.keys,
      };
    },
  };
  window.timelineBench = bench;
  document.addEventListener("input", (event) => {
    if (
      !bench.active ||
      event.inputType !== "insertText" ||
      !event.target.closest('[data-testid="composer-editor"]')
    )
      return;
    const start = bench.keydown;
    if (start === undefined) return;
    requestAnimationFrame(() => {
      bench.keys.push(performance.now() - start);
    });
  });
  document.addEventListener(
    "keydown",
    (event) => {
      if (bench.active && event.key.length === 1) bench.keydown = event.timeStamp;
    },
    true,
  );
  for (const [type, key] of [
    ["longtask", "longTasks"],
    ["long-animation-frame", "longFrames"],
    ["event", "events"],
  ]) {
    if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
    new PerformanceObserver((list) => {
      if (bench.active) bench[key].push(...list.getEntries().map((entry) => entry.toJSON()));
    }).observe({ type, durationThreshold: 16 });
  }
  window.addEventListener(
    "click",
    (event) => {
      const pending = bench.switched;
      if (!pending || pending.clicked !== null) return;
      if (!event.target.closest(`[data-sidebar-row$=":${pending.id}"]`)) return;
      pending.clicked = event.timeStamp;
      const check = () => {
        if (bench.switched !== pending) return;
        if (
          location.pathname.endsWith(`/${pending.id}`) &&
          document.querySelector(`[data-timeline-row-id^="${pending.id}-"]`) &&
          !document.querySelector("[data-timeline-loading]") &&
          document.querySelector('[data-testid="composer-editor"]')?.getClientRects().length
        ) {
          pending.firstFrame = performance.now();
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    },
    true,
  );
};

const rowCommitProbe = () => {
  const hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  const original = hook.onCommitFiberRoot.bind(hook);
  const state = { rows: null, changed: new Map(), textBodies: 0 };
  window.timelineRowCommits = state;
  hook.onCommitFiberRoot = (id, root, ...rest) => {
    original(id, root, ...rest);
    if (!state.rows) return;
    const visit = (fiber, rowId) => {
      for (let item = fiber; item; item = item.sibling) {
        const row = item.memoizedProps?.["data-timeline-row-id"] ?? rowId;
        if (
          row &&
          state.rows.has(row) &&
          (item.tag === 0 || item.tag === 11 || item.tag === 15) &&
          item.alternate &&
          (item.flags & 1) !== 0
        ) {
          state.changed.set(row, (state.changed.get(row) ?? 0) + 1);
          if (
            typeof item.memoizedProps?.text === "string" &&
            item.memoizedProps.text.includes("fixture-")
          ) {
            state.textBodies++;
          }
        }
        if (item.child && item.child !== item.alternate?.child) visit(item.child, row);
      }
    };
    visit(root.current.child, null);
  };
};

async function memory(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const { usedSize } = await cdp.send("Runtime.getHeapUsage");
  return { usedSize, ...(await cdp.send("Memory.getDOMCounters")) };
}

async function loadHistory(page, which, limit) {
  const result = [];
  for (let count = 0; count < limit && (await page.locator(earlier).count()); count++) {
    const before = await page.locator(scroll).evaluate((e) => {
      e.scrollTop = 0;
      return e.scrollHeight;
    });
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    const anchor = await page.locator(scroll).evaluate((e) => {
      const top = e.getBoundingClientRect().top;
      const row = [...e.querySelectorAll("[data-timeline-row-id]")].find((row) => {
        const rect = row.getBoundingClientRect();
        return rect.height > 0 && rect.y >= top;
      });
      return row && { id: row.dataset.timelineRowId, y: row.getBoundingClientRect().y - top };
    });
    const start = Date.now();
    await page.locator(earlier).evaluate((button) => button.click());
    await page.waitForFunction(
      ({ selector, height, control }) =>
        (document.querySelector(selector)?.scrollHeight > height + 150 ||
          !document.querySelector(control)) &&
        !document.querySelector(control)?.disabled,
      { selector: scroll, height: before, control: earlier },
      { timeout: 10000 },
    );
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    const after = await page.locator(scroll).evaluate((e, anchor) => {
      const found = anchor && e.querySelector(`[data-timeline-row-id="${CSS.escape(anchor.id)}"]`);
      return {
        scrollTop: e.scrollTop,
        scrollHeight: e.scrollHeight,
        anchorOffset: found
          ? found.getBoundingClientRect().y - e.getBoundingClientRect().y - anchor.y
          : null,
      };
    }, anchor);
    result.push({ elapsed: Date.now() - start, before, anchor, ...after });
  }
  await page.locator(scroll).evaluate((e) => {
    e.scrollTop = e.scrollHeight;
  });
  await ready(page, which);
  return result;
}

async function switchMeasured(page, which) {
  await page.evaluate((id) => {
    window.timelineBench.switched = { id, clicked: null, firstFrame: null };
  }, id(which));
  await sidebar(page, which).click();
  try {
    await page.waitForFunction(() => window.timelineBench.switched.firstFrame !== null, null, {
      timeout: 8000,
    });
  } catch (error) {
    const state = await page.evaluate(() => ({
      path: location.pathname,
      switch: window.timelineBench.switched,
      rows: [...document.querySelectorAll("[data-timeline-row-id]")].map(
        (row) => row.dataset.timelineRowId,
      ),
    }));
    throw new Error(`Switch failed: ${JSON.stringify(state)}`, { cause: error });
  }
  return page.evaluate(() => {
    const { firstFrame, clicked } = window.timelineBench.switched;
    return firstFrame - clicked;
  });
}

async function stream(page, cdp, profile) {
  const input = page.locator(composer).first();
  await input.fill("Run the showcase for timeline measurement.");
  if (profile) {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 500 });
    await cdp.send("Profiler.start");
  }
  await page.evaluate((renders) => {
    window.timelineBench.start();
    if (renders) {
      window.__clientMetricsRenders.start([]);
      window.timelineRowCommits.rows = new Set(
        [...document.querySelectorAll('[data-timeline-row-id^="audit-long-a-"]')].map(
          (row) => row.dataset.timelineRowId,
        ),
      );
    }
  }, profile);
  await input.press("Enter");
  const approval = page.getByRole("button", { name: /^(Yes|Approve|Allow)(?:\s|$)/i }).first();
  const final = page.getByText("This turn is a replay.", { exact: false }).last();
  await Promise.race([approval.waitFor({ timeout: 16000 }), final.waitFor({ timeout: 16000 })]);
  const approvalSeen = await approval.isVisible();
  if (approvalSeen) await approval.click();
  if (mode === "interaction") {
    for (const key of "benchmarking") {
      await input.press(key);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
    }
  }
  await final.waitFor({ timeout: 20000 });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  const result = await page.evaluate(
    (renders) => ({
      ...window.timelineBench.stop(),
      renderReading: renders ? window.__clientMetricsRenders.stop() : null,
      historicalRows: renders ? [...window.timelineRowCommits.rows] : null,
      historicalDescendantRenders: renders
        ? Object.fromEntries(window.timelineRowCommits.changed)
        : null,
      historicalTextBodyRenders: renders ? window.timelineRowCommits.textBodies : null,
    }),
    profile,
  );
  if (profile) {
    const { profile } = await cdp.send("Profiler.stop");
    await NodeFSP.writeFile(NodePath.resolve(file, "stream.cpuprofile"), JSON.stringify(profile));
  }
  return { approvalSeen, ...result };
}

async function inspectFixture(page) {
  await page.locator(composer).focus();
  await page.keyboard.press("ControlOrMeta+f");
  const find = page.locator("[data-thread-find-bar] input");
  await find.waitFor();
  const start = performance.now();
  await find.fill("offscreen-needle");
  const match = page
    .locator('[data-timeline-row-id="audit-long-a-3-3"]')
    .getByText(/offscreen-needle/)
    .first();
  await match.waitFor();
  const offscreenResultMs = performance.now() - start;
  await find.press("Escape");
  const position = page.locator(scroll);
  await position.evaluate((e) => {
    e.scrollTop = e.scrollHeight;
  });
  const lastFold = page.locator('[data-timeline-row-id$="ordinal:140"] button').first();
  await lastFold.click();
  const command = page
    .getByRole("button", { name: /diff --stat main|Inspect fixture files/i })
    .first();
  await command.click();
  const commandOutput = await page
    .getByText(/module00.ts.*64/)
    .first()
    .waitFor({ timeout: 1500 })
    .then(
      () => true,
      () => false,
    );
  await page.locator(composer).focus();
  await page.keyboard.press("ControlOrMeta+d");
  await page.locator("[data-diff-file-key]").first().waitFor();
  const diffFilesInView = await page.locator("[data-diff-file-key]").count();
  return { diffFilesInView, offscreenResultMs, commandOutput };
}

let server;
let browser;
let electron;
const guardPids = new Set();
const guard = setInterval(() => {
  const lines = NodeChildProcess.execFileSync("ps", ["-axo", "pid=,ppid=,rss="], {
    encoding: "utf8",
  });
  const owned = new Set([process.pid, ...guardPids]);
  let grew;
  do {
    grew = false;
    for (const line of lines.trim().split("\n")) {
      const [pid, parent] = line.trim().split(/\s+/).map(Number);
      if (owned.has(parent) && !owned.has(pid)) {
        owned.add(pid);
        grew = true;
      }
    }
  } while (grew);
  const rss = lines
    .trim()
    .split("\n")
    .reduce((sum, line) => {
      const [pid, , rss] = line.trim().split(/\s+/).map(Number);
      return owned.has(pid) ? sum + rss : sum;
    }, 0);
  if (rss > 4 * 1024 * 1024) {
    console.error(`Benchmark RSS guard tripped at ${rss} KiB`);
    process.kill(process.pid, "SIGTERM");
  }
}, 2000).unref();

async function stop() {
  clearInterval(guard);
  await electron?.close().catch(() => undefined);
  await browser?.close().catch(() => undefined);
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise((done) => server.once("exit", done));
    server.kill("SIGTERM");
    const deadline = setTimeout(() => server.kill("SIGKILL"), 5000);
    await exited;
    clearTimeout(deadline);
  }
}
process.once("SIGTERM", () => {
  void stop().finally(() => process.exit(143));
});
process.once("SIGINT", () => {
  void stop().finally(() => process.exit(130));
});

try {
  await NodeFSP.mkdir(file, { recursive: true });
  await NodeFSP.cp(NodePath.resolve(root, "template"), base, {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
  const serverLog = NodeFS.createWriteStream(NodePath.resolve(file, "server.log"));
  server = NodeChildProcess.spawn(
    process.execPath,
    [
      "apps/server/src/bin.ts",
      "serve",
      "--base-dir",
      base,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  server.stdout.pipe(serverLog, { end: false });
  server.stderr.pipe(serverLog);
  guardPids.add(server.pid);
  for (let i = 0; i < 150; i++) {
    NodeAssert.equal(server.exitCode, null, "Server exited before listening");
    if (
      await NodeFSP.stat(NodePath.resolve(base, "userdata/server-runtime.json")).then(
        () => true,
        () => false,
      )
    )
      break;
    await delay(100);
  }
  await NodeFSP.stat(NodePath.resolve(base, "userdata/server-runtime.json"));
  const pair = NodeChildProcess.execFileSync(
    process.execPath,
    ["apps/server/src/bin.ts", "pair", "--base-dir", base, "--label", "timeline-metrics"],
    { encoding: "utf8", env },
  );
  const url = pair.match(/https?:\/\/\S+\/pair#token=\S+/)?.[0];
  NodeAssert.ok(url, "CLI produced a pairing URL");
  let page;
  let context;
  if (surface === "electron") {
    const entry = NodePath.resolve(file, "electron.cjs");
    await NodeFSP.writeFile(
      entry,
      `const { app, BrowserWindow } = require("electron");
app.setPath("userData", process.env.TIMELINE_ELECTRON_DATA);
app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 1512, height: 900, useContentSize: true, show: false,
    webPreferences: { backgroundThrottling: false },
  });
  window.loadURL("about:blank");
});
`,
    );
    electron = await _electron.launch({
      executablePath: require("electron"),
      args: [...args, entry],
      env: { ...env, TIMELINE_ELECTRON_DATA: NodePath.resolve(file, "profile") },
    });
    guardPids.add(electron.process().pid);
    page = await electron.firstWindow();
    context = electron.context();
  } else {
    browser = await chromium.launch({ args });
    context = await browser.newContext({ viewport: { width: 1512, height: 900 } });
    page = await context.newPage();
  }
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => console.warn("page error:", error.message));
  await context.addInitScript(probe);
  if (mode === "render") {
    await context.addInitScript({
      content: RENDER_PROBE + ";(" + rowCommitProbe.toString() + ")()",
    });
  }
  await page.goto(url.replace(/^https?:\/\/[^/]+/, origin));
  await page
    .getByRole("button", { name: /^Settled\b/ })
    .first()
    .click();
  const cdp = await context.newCDPSession(page);
  const runtime = await cdp.send("Browser.getVersion");
  if (sampleAllocations) {
    await cdp.send("HeapProfiler.startSampling", { samplingInterval: 8192 });
  }
  const result = {
    name,
    surface,
    mode,
    runtime,
    loadStart: NodeOS.loadavg(),
    loaded: {},
    memory: [],
    switches: [],
  };
  for (const which of ["a", "b"]) {
    await sidebar(page, which).click();
    await ready(page, which);
    result.loaded[which] = await loadHistory(page, which, 8);
    console.log(`${name}: loaded ${result.loaded[which].length} pages in ${which}`);
  }
  if (mode === "timing" || mode === "soak") {
    await delay(500);
    result.memory.push({ switches: 0, ...(await memory(cdp)) });
    if (sampleAllocations) {
      const { profile } = await cdp.send("HeapProfiler.getSamplingProfile");
      await NodeFSP.writeFile(
        NodePath.resolve(file, "allocations-start.json"),
        JSON.stringify(profile),
      );
    }
    for (let index = 1; index <= totalSwitches; index++) {
      const which = index % 2 === 0 ? "b" : "a";
      result.switches.push(await switchMeasured(page, which));
      if (index % (mode === "soak" ? 50 : 10) === 0) {
        await delay(250);
        result.memory.push({ switches: index, ...(await memory(cdp)) });
        console.log(`${name}: ${index} switches`);
      }
    }
  }
  if (sampleAllocations) {
    const { profile } = await cdp.send("HeapProfiler.stopSampling");
    await NodeFSP.writeFile(
      NodePath.resolve(file, "allocations-end.json"),
      JSON.stringify(profile),
    );
  }
  await sidebar(page, "a").click();
  await ready(page, "a");
  const streamHistory = await loadHistory(page, "a", 8);
  result.loaded.stream = streamHistory;
  result.mountedBeforeStream = await page.locator(row).count();
  if (mode === "interaction") result.interaction = await inspectFixture(page);
  if (mode !== "soak") result.streaming = await stream(page, cdp, mode === "render");
  if (result.streaming) {
    const transcript = await NodeFSP.readFile(
      "apps/server/scripts/dev-replay/showcase_transcript.ndjson",
      "utf8",
    );
    result.streaming.replayChunks = parseReplayTurns(transcript)[0].frames.reduce(
      (sum, { frame }) => {
        const update = frame.params?.update;
        return update?.sessionUpdate === "agent_message_chunk" ||
          update?.sessionUpdate === "agent_thought_chunk"
          ? sum + streamChunks(update.content.text).length
          : sum;
      },
      0,
    );
  }
  result.loadEnd = NodeOS.loadavg();
  await NodeFSP.writeFile(NodePath.resolve(file, "raw.json"), JSON.stringify(result, null, 2));
  console.log(`${name}: saved raw readings`);
} catch (error) {
  await NodeFSP.writeFile(
    NodePath.resolve(file, "failure.txt"),
    String(error.stack || error),
  ).catch(() => undefined);
  throw error;
} finally {
  await stop();
}
