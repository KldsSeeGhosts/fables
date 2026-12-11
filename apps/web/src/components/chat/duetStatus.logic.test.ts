import { describe, expect, it } from "vite-plus/test";

import {
  advanceDuetLiveStatus,
  DUET_LIVE_CELEBRATE_MS,
  DUET_LIVE_FADE_MS,
  DUET_LIVE_HIDE_DELAY_MS,
  DUET_LIVE_LABEL_HOLD_MS,
  initialDuetLiveStatusMachine,
  resolveDuetActivityStep,
  duetTurnFailed,
  resolveDuetOrbState,
  type DuetLiveStatusInput,
  type DuetLiveStatusMachine,
} from "./duetStatus.logic";

describe("resolveDuetOrbState", () => {
  it("holds a failed latest turn below attention and work, and lets a new turn clear it", () => {
    const quiet = { connected: true, backgroundTasks: 0, attention: 0, activeChildren: 0 };
    expect(resolveDuetOrbState({ ...quiet, runtimeActive: false, failed: true })).toBe("failed");
    expect(resolveDuetOrbState({ ...quiet, runtimeActive: true, failed: true })).toBe("working");
    expect(
      resolveDuetOrbState({ ...quiet, runtimeActive: false, attention: 1, failed: true }),
    ).toBe("waiting");
    expect(
      resolveDuetOrbState({ ...quiet, connected: false, runtimeActive: false, failed: true }),
    ).toBe("offline");
    expect(duetTurnFailed({ status: "failed" })).toBe(true);
    expect(duetTurnFailed({ status: "running" })).toBe(false);
    expect(duetTurnFailed(null)).toBe(false);
  });

  it("reports offline before attention or work", () => {
    expect(
      resolveDuetOrbState({
        connected: false,
        runtimeActive: true,
        backgroundTasks: 2,
        attention: 3,
        activeChildren: 4,
      }),
    ).toBe("offline");
  });

  it("reports waiting before active work", () => {
    expect(
      resolveDuetOrbState({
        connected: true,
        runtimeActive: true,
        backgroundTasks: 1,
        attention: 1,
        activeChildren: 1,
      }),
    ).toBe("waiting");
  });

  it.each([
    { runtimeActive: true, backgroundTasks: 0, activeChildren: 0 },
    { runtimeActive: false, backgroundTasks: 1, activeChildren: 0 },
    { runtimeActive: false, backgroundTasks: 0, activeChildren: 1 },
  ])("reports working for active input %#", (work) => {
    expect(
      resolveDuetOrbState({
        connected: true,
        attention: 0,
        ...work,
      }),
    ).toBe("working");
  });

  it("reports idle when connected work is settled", () => {
    expect(
      resolveDuetOrbState({
        connected: true,
        runtimeActive: false,
        backgroundTasks: 0,
        attention: 0,
        activeChildren: 0,
      }),
    ).toBe("idle");
  });
});

describe("resolveDuetActivityStep", () => {
  const resolveDuetActivityLabel = (input: Parameters<typeof resolveDuetActivityStep>[0]) =>
    resolveDuetActivityStep(input).label;
  const base = {
    state: "working",
    runtimePhase: "running",
    activeTurnItem: null,
    activeChildren: 0,
    backgroundTasks: [],
  } as const;

  it.each([
    {
      name: "reads one file",
      item: { type: "dynamic_tool", toolName: "Read", input: { filePath: "a.ts" } },
      label: "Reading a.ts",
    },
    {
      name: "reads several files",
      item: {
        type: "dynamic_tool",
        toolName: "Read",
        input: { filePath: "a.ts", locations: [{ filePath: "b.ts" }] },
      },
      label: "Reading a.ts",
    },
    {
      name: "edits files",
      item: { type: "file_change" },
      label: "Editing files",
    },
    {
      name: "runs a command",
      item: { type: "command_execution", input: "pnpm test" },
      label: "Running pnpm test",
    },
    {
      name: "searches the codebase",
      item: { type: "file_search" },
      label: "Searching the codebase",
    },
    {
      name: "searches the web",
      item: { type: "web_search" },
      label: "Searching the web",
    },
    {
      name: "browses a browser surface",
      item: { type: "dynamic_tool", toolName: "browser", toolSurface: "browser" },
      label: "Browsing",
    },
    {
      name: "writes a response",
      item: { type: "assistant_message" },
      label: "Writing a response",
    },
    {
      name: "delegates a task item",
      item: { type: "subagent" },
      label: "Delegating a task",
    },
    {
      name: "compacts context",
      item: { type: "compaction" },
      label: "Compacting context",
    },
    {
      name: "thinks during reasoning",
      item: { type: "reasoning" },
      label: "Thinking",
    },
  ])("maps $name", ({ item, label }) => {
    expect(resolveDuetActivityLabel({ ...base, activeTurnItem: item })).toBe(label);
  });

  it("puts the Duet tool before active delegated tasks", () => {
    expect(
      resolveDuetActivityLabel({
        ...base,
        activeChildren: 3,
        activeTurnItem: { type: "command_execution", input: "pnpm test" },
      }),
    ).toBe("Running pnpm test");
  });

  it("uses specific attention, wait, and reasoning labels", () => {
    const step = {
      ...base,
      activeTurnItem: { type: "command_execution", input: "vp test" },
      reasoningHeading: "Checking History navigation",
      waitingOnSolo: { title: "Review History" },
    };
    expect(resolveDuetActivityLabel({ ...step, state: "waiting", pendingQuestion: true })).toBe(
      "Has a question for you",
    );
    expect(
      resolveDuetActivityLabel({
        ...step,
        state: "waiting",
        pendingApproval: { kind: "file-change" },
      }),
    ).toBe("Needs your approval to edit files");
    expect(resolveDuetActivityLabel(step)).toBe('Waiting on "Review History"');
    expect(resolveDuetActivityLabel({ ...step, waitingOnSolo: null })).toBe("Running vp test");
    expect(resolveDuetActivityLabel({ ...step, waitingOnSolo: null, activeTurnItem: null })).toBe(
      "Checking History navigation",
    );
  });

  it.each([
    { runtimePhase: "starting", label: "Starting" },
    { runtimePhase: "preparing", label: "Starting" },
    { runtimePhase: "queued", label: "Queued" },
    { runtimePhase: "running", label: "Thinking" },
  ])("uses the $runtimePhase runtime fallback", ({ runtimePhase, label }) => {
    expect(resolveDuetActivityLabel({ ...base, runtimePhase })).toBe(label);
  });

  it("maps waiting, offline, and idle states", () => {
    expect(resolveDuetActivityLabel({ ...base, state: "waiting" })).toBe("Waiting for you");
    expect(resolveDuetActivityLabel({ ...base, state: "offline" })).toBe("Offline");
    expect(resolveDuetActivityLabel({ ...base, state: "idle" })).toBe("Idle");
  });
});

describe("advanceDuetLiveStatus", () => {
  const input = (overrides: Partial<DuetLiveStatusInput> = {}): DuetLiveStatusInput => ({
    visible: true,
    retainOnHide: false,
    label: "Thinking",
    icon: "brain",
    waiting: false,
    ...overrides,
  });
  const advance = (machine: DuetLiveStatusMachine, desired: DuetLiveStatusInput, now: number) =>
    advanceDuetLiveStatus(machine, desired, now);

  it("shows the first label immediately", () => {
    const step = advance(initialDuetLiveStatusMachine, input(), 1_000);
    expect(step.output).toEqual({
      visible: true,
      label: "Thinking",
      icon: "brain",
      outgoing: null,
      celebrating: false,
    });
    expect(step.wakeAt).toBeNull();
  });

  it("holds a young label instead of flashing a replacement", () => {
    const first = advance(initialDuetLiveStatusMachine, input(), 1_000);
    const held = advance(first.machine, input({ label: "Reading a file", icon: "eye" }), 1_999);
    expect(held.output.label).toBe("Thinking");
    expect(held.output.icon).toBe("brain");
    expect(held.wakeAt).toBe(1_000 + DUET_LIVE_LABEL_HOLD_MS);
  });

  it("cross-fades a replacement after the hold", () => {
    const first = advance(initialDuetLiveStatusMachine, input(), 1_000);
    const replaced = advance(
      first.machine,
      input({ label: "Reading a file", icon: "eye" }),
      1_000 + DUET_LIVE_LABEL_HOLD_MS,
    );
    expect(replaced.output.label).toBe("Reading a file");
    expect(replaced.output.icon).toBe("eye");
    expect(replaced.output.outgoing).toMatchObject({ label: "Thinking", icon: "brain" });
    expect(replaced.wakeAt).toBe(2_000 + DUET_LIVE_FADE_MS);

    const settled = advance(
      replaced.machine,
      input({ label: "Reading a file", icon: "eye" }),
      2_000 + DUET_LIVE_FADE_MS,
    );
    expect(settled.output.outgoing).toBeNull();
    expect(settled.wakeAt).toBeNull();
  });

  it("waits before hiding after work finishes and celebrates once", () => {
    const working = advance(initialDuetLiveStatusMachine, input(), 1_000);
    const idle = input({
      visible: false,
      retainOnHide: true,
      label: "Idle",
      icon: null,
      waiting: false,
    });
    const held = advance(working.machine, idle, 2_000);
    expect(held.output.visible).toBe(true);
    expect(held.output.label).toBe("Thinking");
    expect(held.output.celebrating).toBe(true);
    expect(held.wakeAt).toBe(2_000 + DUET_LIVE_CELEBRATE_MS);

    const celebrationEnds = advance(held.machine, idle, held.wakeAt!);
    expect(celebrationEnds.output.visible).toBe(true);
    expect(celebrationEnds.output.celebrating).toBe(false);
    expect(celebrationEnds.wakeAt).toBe(2_000 + DUET_LIVE_HIDE_DELAY_MS);

    const hidden = advance(celebrationEnds.machine, idle, celebrationEnds.wakeAt!);
    expect(hidden.output.visible).toBe(false);
    expect(hidden.output.label).toBe("Idle");
    expect(hidden.machine.celebrateUntil).toBeNull();
    expect(hidden.wakeAt).toBeNull();
  });

  it("does not celebrate when waiting resolves without work", () => {
    let machine = initialDuetLiveStatusMachine;
    machine = advanceDuetLiveStatus(
      machine,
      {
        visible: true,
        retainOnHide: false,
        label: "Waiting for you",
        icon: "message",
        waiting: true,
      },
      1_000,
    ).machine;
    machine = advanceDuetLiveStatus(
      machine,
      { visible: false, retainOnHide: true, label: "Idle", icon: null, waiting: false },
      1_100,
    ).machine;
    const later = advanceDuetLiveStatus(
      machine,
      { visible: false, retainOnHide: true, label: "Idle", icon: null, waiting: false },
      1_200,
    );
    expect(later.output.celebrating).toBe(false);
  });

  it("hides immediately for states without an idle hold", () => {
    const working = advance(initialDuetLiveStatusMachine, input(), 1_000);
    const offline = advance(
      working.machine,
      input({ visible: false, retainOnHide: false, label: "Offline" }),
      2_000,
    );
    expect(offline.output.visible).toBe(false);
    expect(offline.output.celebrating).toBe(false);
  });
});
