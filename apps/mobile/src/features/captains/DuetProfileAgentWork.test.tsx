import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  NodeId,
  PlanId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  plans: [] as EnvironmentThreadStructure["projection"]["plans"],
  tasks: [] as ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  subagents: [] as ReadonlyArray<OrchestrationV2Subagent>,
  interrupt: vi.fn(async (_input: unknown) => ({ _tag: "Success" as const })),
}));
vi.mock("../../state/use-thread-detail", () => ({
  useQuietThreadStructure: (ref: unknown) => ({
    ref,
    projection: { runs: [], plans: state.plans, subagents: state.subagents },
  }),
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: () => ({ runtime: null, pendingBackgroundTasks: state.tasks }),
}));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}) }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/threads", () => ({ threadEnvironment: { interruptTurn: {} } }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => state.interrupt,
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: () => undefined }));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: (props: { children: ReactNode; accessibilityLabel: string; onPress?: () => void }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));

import { DuetProfileAgentWork } from "./DuetProfileAgentWork";

it("renders the scoped provider list and live background roster as separate sections", async () => {
  const threadRef = {
    environmentId: EnvironmentId.make("test"),
    threadId: ThreadId.make("captain:maria:0"),
  };
  const step = { id: "task-178", text: "Run the evaluation", status: "running" } as const;
  const plan = {
    id: PlanId.make("task-list"),
    threadId: threadRef.threadId,
    runId: RunId.make("run"),
    nodeId: NodeId.make("node"),
    kind: "todo_list",
    status: "active",
    steps: [step],
  } as const;
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () => act(() => root.render(<DuetProfileAgentWork threadRef={threadRef} />));
  state.plans = [plan];
  const solo = {
    id: NodeId.make("solo-evaluation"),
    threadId: threadRef.threadId,
    runId: plan.runId,
    parentNodeId: plan.nodeId,
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("claudeAgent"),
    providerInstanceId: ProviderInstanceId.make("claude"),
    providerThreadId: null,
    childThreadId: ThreadId.make("solo-thread"),
    nativeTaskRef: null,
    prompt: "",
    title: "Delegated Solo",
    model: null,
    status: "running",
    result: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-12-07T00:00:00Z"),
  } satisfies OrchestrationV2Subagent;
  state.subagents = [solo];
  state.tasks = [
    { taskId: "bg-evaluation-178", kind: "command", description: "pwsh ./evaluate.ps1" },
    { taskId: solo.id, kind: "subagent", description: "Delegated Solo" },
    { taskId: "native-agent", kind: "subagent", description: "Read provider output" },
  ];
  try {
    await render();
    expect(container.querySelector("button")?.ariaLabel).toBe(
      "Run the evaluation, task-178, Running",
    );
    expect(container.textContent).toContain("Agent tasks");
    expect(container.textContent).toContain("Background work");
    expect(container.textContent).toContain("pwsh ./evaluate.ps1");
    expect(container.textContent).toContain("bg-evaluation-178");
    expect(container.textContent).toContain("native-agent");
    expect(container.textContent).not.toContain("solo-evaluation");
    expect(
      [...container.querySelectorAll("button")].filter((button) =>
        button.ariaLabel?.startsWith("Stop"),
      ),
    ).toHaveLength(1);
    const stop = [...container.querySelectorAll("button")].find(
      (button) => button.ariaLabel === "Stop all background work and running Solos",
    );
    await act(() => stop!.click());
    expect(state.interrupt).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });

    state.plans = [{ ...plan, steps: [{ ...step, status: "completed" }] }];
    state.tasks = [];
    await render();
    expect(container.textContent).toContain("1 of 1 completed");
    expect(container.textContent).not.toContain("Background work");
    expect(container.textContent).not.toContain("bg-evaluation-178");
    await act(() => container.querySelector("button")!.click());
    expect(container.textContent).toContain("Run the evaluationtask-178Completed");

    state.plans = [{ ...plan, steps: [] }];
    await render();
    expect(container.textContent).toBe("");
  } finally {
    await act(() => root.unmount());
    state.plans = [];
    state.tasks = [];
    state.subagents = [];
  }
});
