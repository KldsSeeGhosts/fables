import "~/index.css";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { SoloPaneHeader } from "./SoloPaneHeader";

const shell = {
  environmentId: EnvironmentId.make("environment"),
  id: ThreadId.make("solo"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" },
  archivedAt: null,
  settledAt: null,
  hasPendingUserInput: false,
  hasPendingApprovals: false,
  pendingSubagentRequest: null,
  runtime: { status: "running" },
  latestRun: { status: "running" },
} as unknown as EnvironmentThreadShell;

it("leads a Duet's Solo pane with a 56px provider moon, its title and state", async () => {
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SoloPaneHeader shell={shell} title="Build 0.8.1 installers" />
    </AppAtomRegistryProvider>,
  );
  await expect
    .element(screen.getByRole("heading", { name: "Build 0.8.1 installers" }))
    .toBeVisible();
  await expect.element(screen.getByText("Codex", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Working", { exact: true })).toBeVisible();
  const moon = screen.container.querySelector<HTMLElement>("[data-solo-moon]");
  expect(moon?.dataset.soloMoon).toBe("working");
  expect(moon?.getBoundingClientRect().width).toBe(56);
});
