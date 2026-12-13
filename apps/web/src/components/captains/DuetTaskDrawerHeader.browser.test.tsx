import "~/index.css";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { PanelTabSlotsContext, type PanelTabSlots } from "../PanelTabBreadcrumb";

const environmentId = EnvironmentId.make("environment");
const childThreadId = ThreadId.make("solo");
const shell = {
  environmentId,
  id: childThreadId,
  title: "Rebuild the Duets overview with active cards and compact identity rows",
  branch: "ksg/duets-overview-m4-redesign",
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

vi.mock("../../state/entities", () => ({ useQuietThreadShell: () => shell }));

import { DuetTaskDrawerHeader } from "./DuetTaskDrawerHeader";

async function renderDrawer(width: number, slots: PanelTabSlots | null = null) {
  const onBack = vi.fn();
  const onClose = vi.fn();
  const container = document.createElement("div");
  container.style.width = `${width}px`;
  const screen = await render(
    <AppAtomRegistryProvider>
      <div data-duet-task-header={childThreadId} tabIndex={-1}>
        Solo card in the Duet
      </div>
      <div data-right-panel-surface-content="" className="h-80">
        <PanelTabSlotsContext value={slots}>
          <DuetTaskDrawerHeader
            parentThreadRef={{ environmentId, threadId: ThreadId.make("captain:ye:0") }}
            childThreadId={childThreadId}
            channelName="Ye"
            onBack={onBack}
            onClose={onClose}
          >
            <div data-chat-column="">Solo chat</div>
          </DuetTaskDrawerHeader>
        </PanelTabSlotsContext>
      </div>
    </AppAtomRegistryProvider>,
    { container },
  );
  return { screen, onBack, onClose };
}

it("names the Solo once, with its moon, live status, model and branch in one header", async () => {
  const { screen } = await renderDrawer(560);
  await using _ = screen;
  const drawer = screen.container.querySelector<HTMLElement>("[data-duet-task-drawer]")!;
  expect(drawer.querySelectorAll("h2")).toHaveLength(1);
  expect(drawer.querySelectorAll("[data-solo-pane-header]")).toHaveLength(0);
  const headerText = drawer.querySelector("[data-duet-task-drawer-header]")!.textContent ?? "";
  expect(headerText.match(/Working/g)).toHaveLength(1);
  expect(headerText).toContain("Codex");
  expect(headerText).toContain("ksg/duets-overview-m4-redesign");
  expect(drawer.querySelector<HTMLElement>("[data-solo-moon]")?.dataset.soloMoon).toBe("working");
});

it.each([585, 530, 360])("keeps every control inside a %ipx drawer", async (width) => {
  const { screen } = await renderDrawer(width);
  await using _ = screen;
  const header = screen.container.querySelector<HTMLElement>("[data-duet-task-drawer-header]")!;
  expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
  const bounds = header.getBoundingClientRect();
  for (const control of header.querySelectorAll("button")) {
    const rect = control.getBoundingClientRect();
    expect(rect.width, control.getAttribute("aria-label") ?? "").toBeGreaterThan(0);
    expect(rect.right).toBeLessThanOrEqual(bounds.right + 0.5);
  }
});

it("reaches back, channel, menu and close from the keyboard", async () => {
  const { screen, onBack, onClose } = await renderDrawer(530);
  await using _ = screen;
  const card = screen.container.querySelector<HTMLElement>("[data-duet-task-header]")!;
  card.scrollIntoView = vi.fn();

  screen.getByRole("button", { name: "Back to the Duet" }).element().focus();
  await userEvent.keyboard("{Enter}");
  expect(onBack).toHaveBeenCalledOnce();

  await userEvent.tab();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Show in #Ye");
  await userEvent.keyboard("{Enter}");
  expect(card.scrollIntoView).toHaveBeenCalledOnce();
  expect(card.dataset.duetTaskHighlight).toBe("true");

  await userEvent.tab();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Thread actions");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("menuitem", { name: "Show in #Ye" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Open full thread" })).toBeVisible();
  await userEvent.keyboard("{Escape}");

  await userEvent.tab();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Close panel");
  await userEvent.keyboard("{Enter}");
  expect(onClose).toHaveBeenCalledOnce();
});

it("shows the full title, model and branch from the truncated meta line", async () => {
  const { screen } = await renderDrawer(360);
  await using _ = screen;
  const meta = screen.container.querySelector<HTMLElement>("[data-duet-task-drawer-header] p")!;
  await userEvent.hover(meta);
  await expect
    .element(page.getByText(/^Working · Codex · .+ · ksg\/duets-overview-m4-redesign$/))
    .toBeVisible();
});

it("leaves the Solo's name and moon to its tab when the panel shows tabs", async () => {
  const slots: PanelTabSlots = {
    breadcrumb: null,
    actions: null,
    registerActions: () => () => {},
    showPanelTabs: true,
  };
  const { screen, onBack, onClose } = await renderDrawer(360, slots);
  await using _ = screen;
  const header = screen.container.querySelector<HTMLElement>("[data-duet-task-drawer-header]")!;
  expect(header.querySelector("h2")).toBeNull();
  expect(header.querySelector("[data-solo-moon]")).toBeNull();
  expect(header.textContent).toContain("Working");
  expect(header.textContent).toContain("ksg/duets-overview-m4-redesign");
  expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);

  await userEvent.click(screen.getByRole("button", { name: "Back to the Duet" }));
  expect(onBack).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("button", { name: "Close panel" }));
  expect(onClose).toHaveBeenCalledOnce();
});
