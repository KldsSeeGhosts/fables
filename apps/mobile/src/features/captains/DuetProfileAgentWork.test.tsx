import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  NodeId,
  PlanId,
  RunId,
  ThreadId,
  type OrchestrationV2PendingBackgroundTask,
} from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  plans: [] as EnvironmentThreadStructure["projection"]["plans"],
  tasks: [] as ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
}));
vi.mock("../../state/use-thread-detail", () => ({
  useQuietThreadStructure: (ref: unknown) => ({
    ref,
    projection: { runs: [], plans: state.plans },
  }),
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: () => ({ runtime: null, pendingBackgroundTasks: state.tasks }),
}));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}) }));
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
  state.tasks = [
    { taskId: "bg-evaluation-178", kind: "command", description: "pwsh ./evaluate.ps1" },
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
  }
});
