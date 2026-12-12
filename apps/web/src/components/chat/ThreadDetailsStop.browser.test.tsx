import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ThreadId,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { DuetBackgroundWork } from "./ThreadDetailsDuet";
import { DuetDetailsSolo } from "./ThreadRelationshipsControl";
import { resolvePanelSubagentStopTarget } from "./threadSubagentsPanel.logic";
import { useSubagentStop } from "./useSubagentStop";

const commands = vi.hoisted(() => ({
  calls: [] as Array<{ readonly label: string; readonly value: unknown }>,
}));
const backgroundWork = vi.hoisted(() => ({
  subagents: [] as OrchestrationV2Subagent[],
  supported: false,
  allowed: true,
  active: false,
}));

vi.mock(import("~/state/use-atom-command"), async (importOriginal) => {
  const { AsyncResult } = await import("effect/reactivity");
  return {
    ...(await importOriginal()),
    useAtomCommand: ((command: { readonly label: string }) => async (value: unknown) => {
      commands.calls.push({ label: command.label, value });
      return AsyncResult.success({ sequence: 1 });
    }) as never,
  };
});
vi.mock(import("~/state/use-orchestration-command"), async (importOriginal) => {
  const { useAtomCommand } = await import("~/state/use-atom-command");
  return { ...(await importOriginal()), useOrchestrationCommand: useAtomCommand as never };
});
vi.mock(import("~/state/orchestration"), async (importOriginal) => {
  const actual = await importOriginal();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      stopBackgroundCommand: {
        ...actual.orchestrationEnvironment.stopBackgroundCommand,
        permissionAtom: () => Atom.make(backgroundWork.allowed),
      },
    },
  };
});
vi.mock(import("~/state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  readEnvironmentScope: (() => backgroundWork.allowed) as never,
  useEnvironmentScope: (() => backgroundWork.allowed) as never,
}));
vi.mock(import("~/state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useServerConfigs: (() =>
    new Map([
      [
        environmentId,
        { environment: { capabilities: { stopBackgroundCommand: backgroundWork.supported } } },
      ],
    ])) as never,
  useQuietThreadProjection: (() => ({
    projection: {
      subagents: backgroundWork.subagents,
      providerSessions: [],
      thread: { activeProviderThreadId: "provider", pullRequests: [] },
      providerThreads: [{ id: "provider", driver: "codex" }],
      runs: [
        { id: "prior", status: "completed", ordinal: 1 },
        { id: "active", status: "running", ordinal: 2 },
      ],
      turnItems: [...backgroundTasks, { ...command, taskId: "foreground" }].map((task) => ({
        type: task.kind === "monitor" ? "dynamic_tool" : "command_execution",
        id: task.taskId,
        nativeItemRef: { nativeId: task.taskId },
        input: task.description,
        runId: task.taskId === "foreground" ? "active" : "prior",
        status: "running",
      })),
    },
  })) as never,
  useQuietThreadShell: (() => ({
    pendingBackgroundTasks: backgroundWork.supported ? backgroundTasks : [command],
    runtime: backgroundWork.active ? { status: "running", activeRunId: "active" } : null,
  })) as never,
}));

const environmentId = EnvironmentId.make("environment");
const duetThreadId = ThreadId.make("duet");
const soloThreadId = ThreadId.make("solo");
const INTERRUPT = "environment-data:commands:thread:interrupt-turn";

const command = {
  taskId: "bash-1",
  kind: "command",
  description: "vp run dev",
} satisfies OrchestrationV2PendingBackgroundTask;

const backgroundTasks = [
  command,
  { ...command, taskId: "bash-2", description: "ssh test-host" },
  { kind: "monitor", taskId: "watch", description: "watch" },
] satisfies OrchestrationV2PendingBackgroundTask[];

const solo = {
  id: NodeId.make("solo-node"),
  threadId: duetThreadId,
  childThreadId: soloThreadId,
  origin: "app_owned",
  status: "running",
  driver: "claudeAgent",
  runId: null,
} as unknown as OrchestrationV2Subagent;

it.each([
  { name: "without Solos", subagents: [], tooltip: "Stops all background work" },
  {
    name: "with running Solos",
    subagents: [solo],
    tooltip: "Stops all background work and running Solos",
  },
])("interrupts background work from the header $name", async (fixture) => {
  commands.calls.length = 0;
  backgroundWork.subagents = fixture.subagents;
  await using screen = await render(
    <SharedTooltipProvider>
      <DuetBackgroundWork threadRef={scopeThreadRef(environmentId, duetThreadId)} />
    </SharedTooltipProvider>,
  );
  const section = screen.getByRole("region", { name: "Background work" });
  await expect.element(section.getByText(command.description)).toBeVisible();
  expect(screen.container.querySelectorAll("[data-background-work-row] button")).toHaveLength(0);

  const stop = section.getByRole("button", {
    name: fixture.subagents.length ? "Stop all work and Solos" : "Stop all work",
  });
  await userEvent.tab();
  await userEvent.tab();
  await expect.element(stop).toHaveFocus();
  await expect.element(page.getByText(fixture.tooltip, { exact: true })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => commands.calls)
    .toEqual([{ label: INTERRUPT, value: { environmentId, input: { threadId: duetThreadId } } }]);
  await expect.element(stop).toBeDisabled();
});

it.each([
  { active: true, bulk: false, allowed: true },
  { active: true, bulk: true, allowed: true },
  { active: false, bulk: true, allowed: true },
  { active: false, bulk: false, allowed: false },
])(
  "scopes keyboard command stop to the displayed commands %j",
  async ({ active, bulk, allowed }) => {
    commands.calls.length = 0;
    Object.assign(backgroundWork, { subagents: [solo], supported: true, active, allowed });
    try {
      await using screen = await render(
        <SharedTooltipProvider>
          <DuetBackgroundWork threadRef={scopeThreadRef(environmentId, duetThreadId)} />
        </SharedTooltipProvider>,
      );
      const all = screen.getByRole("button", { name: "Stop commands", exact: true });
      const one = screen.getByRole("button", { name: "Stop command vp run dev (bash-1)" });
      expect(screen.container.querySelectorAll("[data-background-work-row] button")).toHaveLength(
        2,
      );
      if (!allowed) {
        await expect.element(all).toBeDisabled();
        await expect.element(one).toBeDisabled();
        return;
      }
      await userEvent.tab();
      await userEvent.tab();
      if (!bulk) await userEvent.tab();
      await expect.element(bulk ? all : one).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await expect
        .poll(() => commands.calls)
        .toEqual(
          (bulk ? ["bash-1", "bash-2"] : ["bash-1"]).map((taskId) => ({
            label: "environment-data:orchestration:stop-background-command",
            value: {
              environmentId,
              input: { threadId: duetThreadId, providerThreadId: "provider", taskId },
            },
          })),
        );
    } finally {
      Object.assign(backgroundWork, {
        supported: false,
        active: false,
        allowed: true,
        subagents: [],
      });
    }
  },
);

function SoloStop() {
  const stop = useSubagentStop(environmentId, true);
  const target = resolvePanelSubagentStopTarget({
    subagent: solo,
    childThreadId: soloThreadId,
    childThread: null,
    active: true,
    canOperate: stop.canOperate,
    canOperateWorkflow: stop.canOperateWorkflow,
  });
  return (
    <DuetDetailsSolo
      panelRef={scopeThreadRef(environmentId, duetThreadId)}
      target={{ environmentId, threadId: soloThreadId }}
      title="Fix the build"
      driver={ProviderDriverKind.make("claudeAgent")}
      status="working"
      model="Opus 5.5"
      tokens={182_000}
      startedAtMs={0}
      minuteMs={0}
      stop={
        target === null
          ? null
          : {
              stopping: stop.stoppingId === "solo",
              disabled: stop.stoppingId !== null,
              onStop: () => void stop.stop("solo", target),
            }
      }
      unavailable={false}
    />
  );
}

it("reads like the sidebar and stops a live Solo through its interrupt", async () => {
  commands.calls.length = 0;
  await using screen = await render(<SoloStop />);
  const status = screen.getByText("Working", { exact: true });
  await expect.element(status).toBeVisible();
  await expect.element(screen.getByText("182k tokens")).toBeVisible();
  const stop = screen.getByRole("button", { name: "Stop Solo Fix the build", includeHidden: true });
  await expect.element(stop).not.toBeVisible();

  await userEvent.hover(screen.getByText("Fix the build"));
  await expect.element(stop).toBeVisible();
  await expect.element(status).not.toBeVisible();
  await stop.click();
  await expect
    .poll(() => commands.calls)
    .toEqual([
      {
        label: INTERRUPT,
        value: { environmentId, input: { threadId: duetThreadId, subagentId: solo.id } },
      },
    ]);
});

it("shows a live Solo's stop to keyboard focus", async () => {
  await using screen = await render(<SoloStop />);
  const stop = screen.getByRole("button", { name: "Stop Solo Fix the build", includeHidden: true });
  await expect.element(stop).not.toBeVisible();
  await userEvent.tab();
  await expect.element(stop).toBeVisible();
});
