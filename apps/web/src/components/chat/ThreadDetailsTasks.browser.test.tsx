import type { TaskListPlan } from "@t3tools/client-runtime/state/thread-execution";
import { NodeId, PlanId, RunId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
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
    <ThreadDetailsTasks plan={plan(["completed", "running", "pending"])} compact={false} />,
  );
  const steps = screen.getByRole("listitem");
  await expect.element(steps.nth(0)).toHaveTextContent("Completed: Step 1");
  await expect.element(steps.nth(1)).toHaveTextContent("Running: Step 2");
  await expect.element(steps.nth(2)).toHaveTextContent("Pending: Step 3");

  await screen.rerender(
    <ThreadDetailsTasks plan={plan(["completed", "completed", "completed"])} compact={false} />,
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
  await using screen = await render(
    <ThreadDetailsTasks plan={plan(["completed", "running"])} compact={false} />,
  );
  await screen.getByRole("button", { name: "Collapse tasks, 1 of 2 completed" }).click();
  await expect.element(screen.getByRole("listitem")).toHaveTextContent("Running: Step 2");
});

it("names the count instead of a bare All done in a short card", async () => {
  await using screen = await render(
    <ThreadDetailsTasks plan={plan(["completed", "completed"])} compact />,
  );
  await expect.element(screen.getByText("2/2 done")).toBeVisible();
  await expect.element(screen.getByText("All done")).not.toBeInTheDocument();
});

it("folds a finished list again after a manual expand and another run", async () => {
  await using screen = await render(
    <ThreadDetailsTasks plan={plan(["completed", "completed"])} compact={false} />,
  );
  await screen.getByRole("button", { name: "Expand tasks, 2 of 2 completed" }).click();
  await screen.rerender(
    <ThreadDetailsTasks plan={plan(["completed", "completed", "running"])} compact={false} />,
  );
  await screen.rerender(
    <ThreadDetailsTasks plan={plan(["completed", "completed", "completed"])} compact={false} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Expand tasks, 3 of 3 completed" }))
    .toBeVisible();
  await expect.element(screen.getByRole("listitem").first()).not.toBeInTheDocument();
});
