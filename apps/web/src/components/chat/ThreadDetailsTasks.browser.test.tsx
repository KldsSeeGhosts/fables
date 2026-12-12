import type { TaskListPlan } from "@t3tools/client-runtime/state/thread-execution";
import { NodeId, PlanId, RunId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { compositeInk, contrastRatio, cssColorChannels } from "../../../test/contrast";
import { render } from "../../../test/render";
import { applyThemePalette } from "../../themePalette";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";

const plan = (statuses: ReadonlyArray<TaskListPlan["steps"][number]["status"]>): TaskListPlan => ({
  id: PlanId.make("plan"),
  threadId: ThreadId.make("thread"),
  runId: RunId.make("run"),
  nodeId: NodeId.make("node"),
  kind: "todo_list",
  status: "active",
  steps: statuses.map((status, index) => ({
    id: `step-${index}`,
    text: `Step ${index + 1}`,
    status,
  })),
});

it("shows every step while one remains, then folds to its count when all are done", async () => {
  await using screen = await render(
    <ThreadDetailsTasks plan={plan(["completed", "running", "pending"])} />,
  );
  const steps = screen.getByRole("listitem");
  await expect.element(steps.nth(0)).toHaveTextContent("Completed: Step 1");
  await expect.element(steps.nth(1)).toHaveTextContent("Running: Step 2");
  await expect.element(steps.nth(2)).toHaveTextContent("Pending: Step 3");

  await screen.rerender(
    <ThreadDetailsTasks plan={plan(["completed", "completed", "completed"])} />,
  );
  const toggle = screen.getByRole("button", { name: "Expand tasks, 3 of 3 completed" });
  await expect.element(toggle).toHaveTextContent("3/3 done");
  await expect.element(steps.first()).not.toBeInTheDocument();
  await expect.element(screen.getByText("All done")).not.toBeInTheDocument();

  await toggle.click();
  await expect.element(steps.nth(2)).toHaveTextContent("Completed: Step 3");
  await screen.getByRole("button", { name: "Collapse tasks, 3 of 3 completed" }).click();
  await expect.element(steps.first()).not.toBeInTheDocument();
});

it("keeps the current step when folded mid-run", async () => {
  await using screen = await render(<ThreadDetailsTasks plan={plan(["completed", "running"])} />);
  await screen.getByRole("button", { name: "Collapse tasks, 1 of 2 completed" }).click();
  await expect.element(screen.getByRole("listitem")).toHaveTextContent("Running: Step 2");
});

it("folds a finished list again after a manual expand and another run", async () => {
  await using screen = await render(<ThreadDetailsTasks plan={plan(["completed", "completed"])} />);
  await screen.getByRole("button", { name: "Expand tasks, 2 of 2 completed" }).click();
  await screen.rerender(<ThreadDetailsTasks plan={plan(["completed", "completed", "running"])} />);
  await screen.rerender(
    <ThreadDetailsTasks plan={plan(["completed", "completed", "completed"])} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Expand tasks, 3 of 3 completed" }))
    .toBeVisible();
  await expect.element(screen.getByRole("listitem").first()).not.toBeInTheDocument();
});

it("keeps completed steps and durations readable in the Duet details groups", async () => {
  const root = document.documentElement;
  const previousShell = root.dataset.appShell;
  root.dataset.appShell = "duet";
  const basePlan = plan(["completed", "running"]);
  const timedPlan = {
    ...basePlan,
    steps: basePlan.steps.map((step, index) =>
      index === 0 ? { ...step, durationMs: 61_000 } : step,
    ),
  };
  await using screen = await render(<ThreadDetailsTasks flat plan={timedPlan} />);
  const first = screen.container.querySelector("li")!;
  const completed = first.children[1]!;
  const duration = first.children[2]!;
  const group = first.closest("ul")!.parentElement!;
  try {
    for (const appearance of ["light", "dark"] as const) {
      root.classList.toggle("dark", appearance === "dark");
      applyThemePalette("ksg-salon", appearance);
      const surface = cssColorChannels(getComputedStyle(group).backgroundColor).rgb;
      for (const [name, element] of [
        ["completed step", completed],
        ["duration", duration],
      ] as const) {
        const ink = compositeInk(getComputedStyle(element).color, surface);
        const ratio = contrastRatio(ink, surface);
        expect(ratio, `${appearance} ${name}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
      }
    }

    await screen.rerender(<ThreadDetailsTasks flat plan={plan(["completed", "completed"])} />);
    const summary = screen
      .getByRole("button", { name: "Expand tasks, 2 of 2 completed" })
      .element()
      .querySelector(".text-caption");
    expect(summary?.className).toContain("text-(--duet-ready-text");
  } finally {
    root.classList.remove("dark");
    if (previousShell === undefined) delete root.dataset.appShell;
    else root.dataset.appShell = previousShell;
    applyThemePalette("system", "light");
  }
});
