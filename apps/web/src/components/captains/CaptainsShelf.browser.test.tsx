import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import type { EnvironmentShellStatus } from "@t3tools/client-runtime/state/shell";
import {
  scopeThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  CaptainId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type Captain,
  type ContextMenuItem,
  type ContextMenuSource,
  type LocalApi,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { setDuetShellForTest } from "../../../test/duetShell";
import { act, render } from "../../../test/render";
import { setTheme } from "../../hooks/useTheme";
import { environmentCatalog } from "../../connection/catalog";
import { readLocalApi } from "../../localApi";
import {
  captainActivityKey,
  captainShelfActivity,
  useCaptainActivity,
  useCaptainShelfRequestItems,
} from "../../state/captainActivity";
import type {
  CaptainAssignmentCard,
  CaptainInboxItem,
} from "@t3tools/client-runtime/state/captains";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useProjects } from "../../state/entities";
import { environmentShell } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";

vi.mock(import("../../hooks/useNowMinute"), () => ({ useNowMinute: () => "2026-11-24T10:00" }));
vi.mock("../../localApi", { spy: true });
vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/captainActivity", { spy: true });

import { CaptainShelfList } from "./CaptainsShelf";

const environmentId = EnvironmentId.make("environment");
const now = DateTime.makeUnsafe("2026-11-24T10:00:00.000Z");
const duetOrderStorageKey = "t3code:sidebar:duet-order";
const captain = {
  id: CaptainId.make("maria"),
  primaryThreadId: ThreadId.make("captain:maria:0"),
  earlierThreadIds: [],
  name: "Maria",
  role: "Coordinator",
  instructions: "",
  avatar: { preset: "compass", color: "violet" },
  scopedProjectIds: [],
  reportPolicy: "context",
  coordinatorOnly: false,
  kind: "duet",
  createdAt: DateTime.formatIso(now),
  updatedAt: DateTime.formatIso(now),
  archivedAt: null,
} satisfies Captain;

const providerInstanceId = ProviderInstanceId.make("codex");
const baseThread: OrchestrationV2ThreadShell = {
  id: captain.primaryThreadId,
  projectId: ProjectId.make("project"),
  title: "Maria",
  providerInstanceId,
  modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: {
    rootThreadId: captain.primaryThreadId,
    parentThreadId: null,
    relationshipToParent: null,
  },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  latestRunId: null,
  activeRunId: null,
  status: "idle",
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  latestUserMessageAt: null,
  hasActionableProposedPlan: false,
  itemCount: 0,
  visibleItemCount: 0,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
};
const primary = {
  ...scopeThreadShell(environmentId, baseThread),
  updatedAt: "2026-11-24T09:50:00.000Z",
};
const child = {
  ...primary,
  id: ThreadId.make("child"),
  title: "Fix the login flow",
  runtime: { ...primary.runtime, status: "running" } as EnvironmentThreadShell["runtime"],
  lineage: {
    rootThreadId: captain.primaryThreadId,
    parentThreadId: captain.primaryThreadId,
    relationshipToParent: "subagent" as const,
  },
};

const completedRun = {
  runId: "run:maria" as never,
  status: "completed" as const,
  requestedAt: "2026-11-24T09:40:00.000Z",
  startedAt: "2026-11-24T09:40:00.000Z",
  completedAt: "2026-11-24T09:50:00.000Z",
  assistantMessageId: null,
};
const visitedBeforeReply = "2026-11-24T09:45:00.000Z";

function captainNamed(id: string, name: string): Captain {
  return {
    ...captain,
    id: CaptainId.make(id),
    primaryThreadId: ThreadId.make(`captain:${id}:0`),
    name,
  };
}

function renderDuet(ui: ReactNode) {
  setDuetShellForTest(true);
  return render(ui);
}

function renderList(
  row: Partial<Parameters<typeof CaptainShelfList>[0]["rows"][number]>,
  options: {
    rows?: Parameters<typeof CaptainShelfList>[0]["rows"];
    projects?: ReturnType<typeof useProjects>;
    onOpen?: Parameters<typeof CaptainShelfList>[0]["onOpen"];
  } = {},
) {
  window.localStorage.removeItem(duetOrderStorageKey);
  vi.mocked(useProjects).mockReturnValue(options.projects ?? []);
  return renderDuet(
    <ul>
      <CaptainShelfList
        rows={
          options.rows ?? [
            { environmentId, captain, attention: 0, working: false, primary, ...row },
          ]
        }
        activeThread={null}
        onOpen={options.onOpen ?? (() => {})}
      />
    </ul>,
  );
}

function stubContextMenu() {
  const show = vi
    .fn<
      (
        items: readonly ContextMenuItem<string>[],
        position?: { x: number; y: number },
        source?: ContextMenuSource,
      ) => Promise<string | null>
    >()
    .mockResolvedValue(null);
  vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show } } as unknown as LocalApi);
  return show;
}

/** A row's words without the emblem's count badge. */
function rowText(element: Element) {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll("[data-duet-request-count], [data-chorus-badge]").forEach((badge) => {
    badge.remove();
  });
  return copy.textContent ?? "";
}

function rowOrder(container: HTMLElement) {
  return Array.from(container.querySelectorAll("[data-duet-channel-card]")).map(rowText);
}

const pointerEvent = (
  type: string,
  x: number,
  y: number,
  button = 0,
  init: Partial<PointerEventInit> = {},
) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    isPrimary: true,
    button,
    buttons: type === "pointerup" ? 0 : button === 2 ? 2 : 1,
    clientX: x,
    clientY: y,
    ...init,
  });

async function pointerDrag(start: HTMLElement, distance?: number, button = 0) {
  const bounds = start.getBoundingClientRect();
  const rowHeight = start.closest("[data-duet-channel-card]")?.getBoundingClientRect().height;
  const dragDistance = distance ?? rowHeight ?? bounds.height;
  const x = bounds.x + 24;
  const y = bounds.y + 24;
  await act(() => {
    start.dispatchEvent(pointerEvent("pointerdown", x, y, button));
  });
  for (const offset of [dragDistance, dragDistance + 2]) {
    await act(() => {
      document.dispatchEvent(pointerEvent("pointermove", x, y + offset, button));
    });
  }
  await act(() => {
    document.dispatchEvent(pointerEvent("pointerup", x, y + dragDistance + 2, button));
  });
}

async function openCustomizeFromControlClick(row: HTMLElement) {
  const bounds = row.getBoundingClientRect();
  const x = bounds.x + 24;
  const y = bounds.y + 24;

  // macOS turns Control+primary click into the context menu. The native menu can
  // consume the pointer release, so this sequence intentionally never sends it.
  await act(() => {
    row.dispatchEvent(pointerEvent("pointerdown", x, y, 0, { ctrlKey: true }));
    row.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 0,
        ctrlKey: true,
        clientX: x,
        clientY: y,
      }),
    );
  });
  const dialog = page.getByRole("dialog", { name: "Edit Duet" });
  await expect.element(dialog).toBeVisible();
  return dialog;
}

it("renders the compact Duet rows in a non-Salon theme", async () => {
  setTheme("claude");
  using _theme = { [Symbol.dispose]: () => setTheme("system") };
  expect(document.documentElement.dataset.themeId).toBe("claude");
  await using screen = await renderList({});
  const header = screen.container.querySelector('[data-sidebar-row="shelf:captains"]');
  expect(header?.textContent).toBe("Duets");
  const row = screen.getByRole("button", { name: "Maria, Ready, All workspace, Coordinator" });
  await expect.element(row).toBeVisible();
  const item = row.element().closest("li")!;
  expect(getComputedStyle(item, "::before").content).toBe("none");
  expect(getComputedStyle(row.element()).boxShadow).toBe("none");
  const avatar = row.element().querySelector<HTMLElement>("[data-captain-avatar]")!;
  expect(avatar.className).toContain("size-7");
  expect(getComputedStyle(avatar).backgroundColor).toBe("rgba(0, 0, 0, 0)");
});

it("shows an idle channel's scope and compact activity time, with its details on hover", async () => {
  await using screen = await renderList({});
  const row = screen.getByRole("button", { name: "Maria, Ready, All workspace, Coordinator" });
  await expect.element(row).toBeVisible();
  expect(row.element().textContent).toBe("Maria10m");
  await expect.element(row.getByRole("img", { name: "All workspace" })).toBeVisible();
  const avatar = row.element().querySelector("[data-captain-avatar]");
  expect(avatar?.getAttribute("data-captain-state")).toBe("idle");
  expect(avatar?.querySelector("img")).not.toBeNull();
  expect(avatar?.querySelector("[data-captain-mascot-eyes]")).toBeNull();
  expect(screen.container.querySelector("[data-duet-live]")).toBeNull();

  await userEvent.hover(row);
  const card = page.getByText("Coordinator", { exact: true });
  await expect.element(card).toBeVisible();
  await expect.element(page.getByText("All workspace", { exact: true }).last()).toBeVisible();
  await expect.element(page.getByText("Ready", { exact: true })).toBeVisible();
});

it("puts working status beside the Duet name and project icons before Solo moons below", async () => {
  const project = {
    id: ProjectId.make("project"),
    environmentId,
    title: "Fables",
    workspaceRoot: "/repo/ksgcode",
    faviconPath: null,
    projectIcon: null,
  } as ReturnType<typeof useProjects>[number];
  const scopedCaptain = { ...captain, scopedProjectIds: [project.id] };
  await using screen = await renderList(
    { captain: scopedCaptain, working: true, children: [child] },
    { projects: [project] },
  );
  const row = screen.getByRole("button", { name: "Maria, Working, 1 running, Fix the login flow" });
  await expect.element(row).toBeVisible();
  const lines = row.element().querySelector(":scope > span.grid")?.children;
  expect(lines?.[0]?.textContent).toBe("MariaWorking");
  expect(lines?.[1]?.querySelector('[aria-label="Fables"]')).not.toBeNull();
  expect(lines?.[1]?.querySelector('[data-slot="project-monogram"]')).not.toBeNull();
  // Project icons hold the start of the second line; running Solos follow as mini-moons.
  const moons = lines?.[1]?.querySelectorAll<HTMLElement>(
    "[data-duet-solo-moons] [data-solo-moon]",
  );
  expect([...(moons ?? [])].map((moon) => moon.dataset.soloMoon)).toEqual(["working"]);
  expect(
    [...(lines?.[1]?.children ?? [])].map((part) =>
      part.hasAttribute("data-duet-scope-icons")
        ? "projects"
        : part.hasAttribute("data-duet-solo-moons")
          ? "moons"
          : "other",
    ),
  ).toEqual(["projects", "moons"]);
  const avatar = row.element().querySelector("[data-captain-avatar]")!;
  expect(avatar.getAttribute("data-captain-state")).toBe("working");
  expect(getComputedStyle(avatar).animationName).toBe("none");

  await userEvent.hover(row);
  await expect.element(page.getByText("1 running", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Fix the login flow", { exact: true })).toBeVisible();
});

it("gives a question precedence over working with a Needs you status", async () => {
  const waiting = { ...child, hasPendingUserInput: true };
  await using screen = await renderList({ attention: 1, working: true, children: [waiting] });
  const row = screen.getByRole("button", { name: "Maria, Needs you, Fix the login flow" });
  await expect.element(row).toBeVisible();
  expect(rowText(row.element())).toBe("MariaNeeds you");
  expect(row.element().querySelector("[data-duet-request-count]")?.textContent).toBe("1");
  expect(screen.container.querySelector('[data-captain-state="waiting"]')).not.toBeNull();
  expect(row.element().querySelector('[data-duet-live="input"]')).not.toBeNull();
  expect(
    row
      .element()
      .querySelector("[data-duet-solo-moons] [data-solo-moon]")
      ?.getAttribute("data-solo-moon"),
  ).toBe("waiting");
  expect(
    screen.container
      .querySelector('[data-sidebar-row="shelf:captains"] [data-duet-live="needs-input"]')
      ?.getAttribute("aria-label"),
  ).toBe("1 Duet needs input");
});

it("shows a quiet Duet's project favicon and puts its project name in the hover card", async () => {
  const project = {
    id: ProjectId.make("project"),
    environmentId,
    title: "Atlas",
    workspaceRoot: "/repo/ksgcode",
    faviconPath: null,
    projectIcon: null,
  } as ReturnType<typeof useProjects>[number];
  const scopedCaptain = { ...captain, scopedProjectIds: [project.id] };
  await using screen = await renderList({ captain: scopedCaptain }, { projects: [project] });
  const row = screen.getByRole("button", {
    name: "Maria, Ready, Atlas, Coordinator",
  });
  await expect.element(row).toBeVisible();
  expect(row.element().textContent).not.toContain("Atlas");
  await expect.element(row.getByRole("img", { name: "Atlas" })).toBeVisible();
  await userEvent.hover(row);
  await expect.element(page.getByText("Atlas", { exact: true })).toBeVisible();
});

it("names the machine only in the row's hover card when Duets span machines", async () => {
  await using screen = await renderList({ label: "Mac Studio", machineKind: "mac-studio" });
  const row = screen.getByRole("button", {
    name: "Maria, Ready, Mac Studio, All workspace, Coordinator",
  });
  await expect.element(row).toBeVisible();
  expect(row.element().textContent).toBe("Maria10m");
  expect(screen.container.querySelector('[role="img"][aria-label="Mac Studio"]')).toBeNull();
  await userEvent.hover(row);
  await vi.waitFor(() => {
    const popups = Array.from(document.querySelectorAll('[data-slot="tooltip-popup"]'));
    expect(popups).toHaveLength(1);
    expect(popups[0]?.textContent).toContain("Mac Studio");
  });
});

it("recedes an archived channel without live status", async () => {
  await using screen = await renderList({
    captain: { ...captain, archivedAt: DateTime.formatIso(now) },
    attention: 1,
    working: true,
  });
  const row = screen.getByRole("button", { name: "Maria, Archived" });
  await expect.element(row).toBeVisible();
  expect(row.element().textContent).toBe("MariaArchived");
  expect(screen.container.querySelector('[data-captain-state="archived"]')).not.toBeNull();
  expect(screen.container.querySelector("[data-duet-live]")).toBeNull();
});

it("opens the Duets page from the section label, which counts Duets needing input", async () => {
  const onOpenOverview = vi.fn();
  window.localStorage.removeItem(duetOrderStorageKey);
  vi.mocked(useProjects).mockReturnValue([]);
  await using screen = await renderDuet(
    <ul>
      <CaptainShelfList
        rows={[{ environmentId, captain, attention: 1, working: false, primary }]}
        activeThread={null}
        onOpen={() => {}}
        onOpenOverview={onOpenOverview}
      />
    </ul>,
  );
  await expect.element(screen.getByLabelText("1 Duet needs input")).toHaveTextContent("1");
  const link = screen.container.querySelector<HTMLElement>("[data-captains-overview-link]")!;
  expect(link.textContent).toBe("Duets1");
  await userEvent.click(link);
  expect(onOpenOverview).toHaveBeenCalledOnce();
});

it("sorts Duets by status by default and lets a drag override that order", async () => {
  const ada = captainNamed("ada", "Ada");
  const byte = captainNamed("byte", "Byte");
  const kai = captainNamed("kai", "Kai");
  const mina = captainNamed("mina", "Mina");
  const finished = { ...primary, lastVisitedAt: visitedBeforeReply, latestRun: completedRun };
  const failed = { ...finished, latestRun: { ...completedRun, status: "failed" as const } };
  const rows = [
    { captain: byte, activityUnknown: true },
    { captain: mina, primary: { ...finished, title: "Mina" } },
    { captain: kai, primary: { ...failed, title: "Kai" } },
    { captain, working: true },
    { captain: ada, attention: 1 },
  ].map((row) => ({ environmentId, attention: 0, working: false, ...row }));
  await using screen = await renderList({}, { rows });
  const defaultOrder = ["Ada", "Maria", "Kai", "Mina", "Byte"];
  const names = () =>
    rowOrder(screen.container).map((text) => defaultOrder.find((name) => text.startsWith(name)));
  expect(names()).toEqual(defaultOrder);
  const first = screen.getByRole("button", { name: /^Ada,/ }).element() as HTMLElement;
  await pointerDrag(first);

  const saved = [
    `${environmentId}:maria`,
    `${environmentId}:ada`,
    `${environmentId}:kai`,
    `${environmentId}:mina`,
    `${environmentId}:byte`,
  ];
  await vi.waitFor(() => {
    expect(window.localStorage.getItem(duetOrderStorageKey)).toBe(JSON.stringify(saved));
    expect(names()).toEqual(["Maria", "Ada", "Kai", "Mina", "Byte"]);
  });
});

it("does not start a drag from a right-click", async () => {
  const ada = captainNamed("ada", "Ada");
  const rows = [
    { environmentId, captain: ada, attention: 0, working: false },
    { environmentId, captain, attention: 0, working: false },
  ];
  await using screen = await renderList({}, { rows });
  const row = screen.getByRole("button", { name: /^Ada,/ }).element() as HTMLElement;

  const rowHeight = row.closest("[data-duet-channel-card]")!.getBoundingClientRect().height;
  await pointerDrag(row, rowHeight, 2);

  expect(window.localStorage.getItem(duetOrderStorageKey)).toBeNull();
  expect(rowOrder(screen.container).map((text) => text.startsWith("Ada"))).toEqual([true, false]);
});

it("keeps the Customize editor out of the sidebar drag after a macOS control-click menu", async () => {
  const ada = {
    ...captainNamed("ada", "Ada"),
    instructions: "Coordinate the release carefully.",
  };
  const rows = [
    { environmentId, captain: ada, attention: 0, working: false },
    { environmentId, captain, attention: 0, working: false },
  ];
  const show = stubContextMenu();
  show.mockResolvedValueOnce("customize");
  const onOpen = vi.fn();
  await using screen = await renderList({}, { rows, onOpen });
  const row = screen.getByRole("button", { name: /^Ada,/ }).element() as HTMLElement;
  const dialog = await openCustomizeFromControlClick(row);
  expect(show).toHaveBeenCalledOnce();
  const orderBeforeEditor = rowOrder(screen.container);

  const instructions = dialog.getByRole("textbox", { name: "Instructions" });
  await userEvent.pointer([
    { target: instructions.element(), coords: { x: 120, y: 14 }, keys: "[MouseLeft>]" },
    { target: instructions.element(), coords: { x: 8, y: 14 }, keys: "[/MouseLeft]" },
  ]);
  const textarea = instructions.element() as HTMLTextAreaElement;
  expect(textarea.selectionStart).toBeLessThan(textarea.selectionEnd);
  await expect.element(dialog).toBeVisible();
  expect(rowOrder(screen.container)).toEqual(orderBeforeEditor);
  expect(window.localStorage.getItem(duetOrderStorageKey)).toBeNull();

  const name = dialog.getByRole("textbox", { name: "Name" });
  (name.element() as HTMLInputElement).blur();
  await userEvent.click(name);
  expect(document.activeElement).toBe(name.element());
  await userEvent.click(dialog.getByRole("button", { name: "Comet" }));
  expect(dialog.getByRole("button", { name: "Comet" }).element().hasAttribute("data-pressed")).toBe(
    true,
  );
  await userEvent.click(dialog.getByText("A Duet keeps its own conversation", { exact: false }));
  await expect.element(dialog).toBeVisible();
  expect(onOpen).not.toHaveBeenCalled();
  expect(rowOrder(screen.container)).toEqual(orderBeforeEditor);
  expect(window.localStorage.getItem(duetOrderStorageKey)).toBeNull();

  await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await expect.element(dialog).not.toBeInTheDocument();
  await pointerDrag(row);
  await vi.waitFor(() => {
    expect(rowOrder(screen.container).map((text) => text.startsWith("Maria"))).toEqual([
      true,
      false,
    ]);
  });
});

it("takes the first Customize click inside the editor instead of finishing a stale row drag", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 900);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const ada = captainNamed("ada", "Ada");
  const rows = [
    { environmentId, captain: ada, attention: 0, working: false },
    { environmentId, captain, attention: 0, working: false },
  ];
  const show = stubContextMenu();
  show.mockResolvedValue("customize");
  const onOpen = vi.fn();
  await using screen = await renderList({}, { rows, onOpen });
  const row = screen.getByRole("button", { name: /^Ada,/ }).element() as HTMLElement;
  const mariaRow = screen.getByRole("button", { name: /^Maria,/ }).element() as HTMLElement;
  const dialog = await openCustomizeFromControlClick(row);
  const orderBeforeEditor = rowOrder(screen.container);

  const comet = dialog.getByRole("button", { name: "Comet" });
  await userEvent.click(comet);
  expect(comet.element().hasAttribute("data-pressed")).toBe(true);
  await expect.element(dialog).toBeVisible();

  const name = dialog.getByRole("textbox", { name: "Name" });
  (name.element() as HTMLInputElement).blur();
  await userEvent.click(name);
  expect(document.activeElement).toBe(name.element());
  await userEvent.click(dialog.getByText("A Duet keeps its own conversation", { exact: false }));
  await expect.element(dialog).toBeVisible();
  expect(rowOrder(screen.container)).toEqual(orderBeforeEditor);
  expect(window.localStorage.getItem(duetOrderStorageKey)).toBeNull();

  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(rowOrder(screen.container)).toEqual(orderBeforeEditor);
  expect(window.localStorage.getItem(duetOrderStorageKey)).toBeNull();
  await openCustomizeFromControlClick(row);

  const outside = mariaRow.getBoundingClientRect();
  const dialogViewport = document.querySelector<HTMLElement>('[data-slot="dialog-viewport"]')!;
  await userEvent.pointer({
    target: dialogViewport,
    coords: { x: outside.x + 12, y: outside.y + 12 },
    keys: "[MouseLeft]",
  });
  await expect.element(dialog).not.toBeInTheDocument();
  expect(onOpen).not.toHaveBeenCalled();
  expect(rowOrder(screen.container)).toEqual(orderBeforeEditor);
  expect(window.localStorage.getItem(duetOrderStorageKey)).toBeNull();
});

it("moves Duets from the row context menu and persists the order", async () => {
  const ada = captainNamed("ada", "Ada");
  const archived = {
    ...captainNamed("renata", "Renata"),
    archivedAt: DateTime.formatIso(now),
  };
  const rows = [
    { environmentId, captain: ada, attention: 0, working: false },
    { environmentId, captain, attention: 0, working: false },
    { environmentId, captain: archived, attention: 0, working: false },
  ];
  const show = stubContextMenu();
  show.mockResolvedValueOnce("move-down");
  await using screen = await renderList({}, { rows });
  const openMenu = async (name: string, callCount: number) => {
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${name},`) }), {
      button: "right",
    });
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(callCount));
    return show.mock.lastCall?.[0] ?? [];
  };

  let items = await openMenu("Ada", 1);
  expect(items.find((item) => item.id === "move-up")?.disabled).toBe(true);
  expect(items.find((item) => item.id === "move-down")?.disabled).toBe(false);

  const expectedOrder = [
    `${environmentId}:maria`,
    `${environmentId}:ada`,
    `${environmentId}:renata`,
  ];
  await vi.waitFor(() => {
    expect(window.localStorage.getItem(duetOrderStorageKey)).toBe(JSON.stringify(expectedOrder));
  });
  await vi.waitFor(() => {
    expect(rowOrder(screen.container).map((text) => text.startsWith("Maria"))).toEqual([
      true,
      false,
      false,
    ]);
  });

  items = await openMenu("Ada", 2);
  expect(items.find((item) => item.id === "move-up")?.disabled).toBe(false);
  expect(items.find((item) => item.id === "move-down")?.disabled).toBe(true);

  items = await openMenu("Renata", 3);
  expect(items.find((item) => item.id === "move-up")?.disabled).toBe(true);
  expect(items.find((item) => item.id === "move-down")?.disabled).toBe(true);
});

it("right-clicking a Duet row offers reorder actions and Restore for an archived Duet", async () => {
  const archived = {
    ...captainNamed("renata", "Renata"),
    archivedAt: DateTime.formatIso(now),
  };
  const rows = [
    { environmentId, captain, attention: 0, working: false },
    { environmentId, captain: archived, attention: 0, working: false },
  ];
  const show = stubContextMenu();
  await using screen = await renderList({}, { rows });

  await userEvent.click(screen.getByRole("button", { name: /^Maria,/ }), { button: "right" });
  await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
  const items = show.mock.lastCall?.[0] ?? [];
  expect(items.map((item) => item.id)).toEqual([
    "open-profile",
    "memory",
    "customize",
    "move-up",
    "move-down",
    "archive",
    "delete",
  ]);
  expect(items.find((item) => item.id === "archive")?.label).toBe("Archive");
  expect(items.find((item) => item.id === "customize")?.separatorBefore).toBe(true);
  expect(items.find((item) => item.id === "delete")).toMatchObject({
    destructive: true,
    separatorBefore: true,
  });
  expect(show.mock.lastCall?.[2]).toBe("mouse");

  await userEvent.click(screen.getByRole("button", { name: /^Renata,/ }), { button: "right" });
  await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
  const archivedItems = show.mock.lastCall?.[0] ?? [];
  expect(archivedItems.find((item) => item.id === "move-up")).toBeDefined();
  expect(archivedItems.find((item) => item.id === "move-down")).toBeDefined();
  expect(archivedItems.find((item) => item.id === "archive")?.label).toBe("Restore");
});

it("opens the Duet row menu from the keyboard without a three-dot button", async () => {
  const show = stubContextMenu();
  await using screen = await renderList({});
  expect(screen.container.querySelector('[aria-label="Actions for Maria"]')).toBeNull();
  const row = screen.getByRole("button", { name: /^Maria,/ });

  row.element().focus();
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");

  await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
  expect(show.mock.lastCall?.[2]).toBe("keyboard");
});

it("pins the fleet Chorus above Duets without a machine label or a context menu", async () => {
  const show = stubContextMenu();
  const chorus = {
    ...captainNamed("chorus", "Chorus"),
    kind: "chorus" as const,
    avatar: { preset: "circle" as const, color: "orange" as const },
  };
  const rows = [
    { captain: captainNamed("alpha", "Alpha"), label: "Studio" },
    { captain: chorus, fleetState: "ready" as const },
  ].map((row) => ({ ...row, environmentId, attention: 0, working: false }));
  await using screen = await renderList({}, { rows });
  const ordered = rowOrder(screen.container);
  expect(ordered[0]).toContain("Fleet coordinator");
  expect(ordered[0]).not.toContain("Studio");
  expect(ordered[1]).toContain("Alpha");

  await userEvent.click(screen.getByRole("button", { name: /^Chorus, Ready/ }), {
    button: "right",
  });
  expect(show).not.toHaveBeenCalled();
});

const chorus = {
  ...captainNamed("chorus", "Chorus"),
  role: "",
  kind: "chorus" as const,
  avatar: { preset: "circle" as const, color: "orange" as const },
};
const chorusKey = captainActivityKey({ environmentId, captain: chorus, liveOnly: true });
const chorusPrimary = { ...primary, id: chorus.primaryThreadId, title: "Chorus" };

function renderChorus(
  live: ReturnType<typeof useCaptainActivity>,
  row: Partial<Parameters<typeof CaptainShelfList>[0]["rows"][number]> = {},
) {
  vi.mocked(useCaptainActivity).mockReturnValue(live);
  return renderList(
    {},
    {
      rows: [
        {
          environmentId,
          captain: chorus,
          attention: 0,
          working: false,
          fleetState: "ready",
          activityKey: chorusKey,
          ...row,
        },
      ],
    },
  );
}

const liveChorus = (activity: Partial<Parameters<typeof captainShelfActivity>[0]> = {}) =>
  captainShelfActivity({ primary: chorusPrimary, attention: 0, working: false, ...activity });

async function renderSidebarShelf(rows: Parameters<typeof CaptainShelfList>[0]["rows"]) {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  window.localStorage.removeItem(duetOrderStorageKey);
  vi.mocked(useProjects).mockReturnValue([]);
  const screen = await renderDuet(
    <div data-testid="sidebar-group" className="w-52 bg-sidebar p-(--sidebar-content-inset)">
      <ul>
        <CaptainShelfList
          rows={rows}
          activeThread={null}
          onOpen={() => {}}
          navigation={{ assignments: null, reviews: [] }}
        />
      </ul>
    </div>,
  );
  return {
    screen,
    group: screen.getByTestId("sidebar-group").element(),
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      await page.viewport(viewport.width, viewport.height);
    },
  };
}

it("spreads the Chorus shooting-star band to the sidebar edges", async () => {
  vi.mocked(useCaptainActivity).mockReturnValue(liveChorus());
  await using shelf = await renderSidebarShelf([
    {
      environmentId,
      captain: chorus,
      attention: 0,
      working: false,
      fleetState: "ready",
      activityKey: chorusKey,
    },
    { environmentId, captain: captainNamed("alpha", "Alpha"), attention: 0, working: false },
  ]);
  const medallion = shelf.screen.getByRole("button", { name: /^Chorus, Ready/ });
  await expect.element(medallion).toBeVisible();

  const group = shelf.group.getBoundingClientRect();
  const sky = shelf.group
    .querySelector("[data-chorus-shooting-star]")!
    .parentElement!.parentElement!.getBoundingClientRect();
  expect(sky.left).toBe(group.left);
  expect(sky.right).toBe(group.right);
  expect(sky.top).toBe(group.top);
  const button = medallion.element().getBoundingClientRect();
  expect(button.left).toBeGreaterThan(sky.left);
  expect(button.right).toBeLessThan(sky.right);
  const duets = shelf.group.querySelector('[data-sidebar-row="shelf:captains"]')!;
  const gap = duets.getBoundingClientRect().top - sky.bottom;
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(12);
  // The rotated shooting-star layer must not widen the scrolling sidebar.
  expect(shelf.group.scrollWidth).toBe(shelf.group.clientWidth);
});

it("shows a running Chorus from its live activity, not the row's placeholder", async () => {
  await using screen = await renderChorus(liveChorus({ working: true }));
  const row = screen.getByRole("button", { name: "Chorus, Working" });
  await expect.element(row).toBeVisible();
  expect(vi.mocked(useCaptainActivity)).toHaveBeenCalledWith(chorusKey);
  expect(
    row.element().querySelector("[data-captain-avatar]")?.getAttribute("data-captain-state"),
  ).toBe("working");
  expect(row.element().textContent).toContain("Fleet coordinator");
});

it("labels a Chorus approval and a Chorus question like the thread sidebar", async () => {
  for (const [pending, label] of [
    [{ hasPendingApprovals: true }, "Approval"],
    [{ hasPendingUserInput: true }, "Input"],
  ] as const) {
    await using screen = await renderChorus(
      liveChorus({ primary: { ...chorusPrimary, ...pending }, attention: 1, working: true }),
    );
    const row = screen.getByRole("button", { name: `Chorus, ${label}` });
    await expect.element(row).toBeVisible();
    expect(
      row.element().querySelector(`[data-duet-live="${label.toLowerCase()}"]`)?.textContent,
    ).toBe(label);
    expect(
      row.element().querySelector("[data-captain-avatar]")?.getAttribute("data-captain-state"),
    ).toBe("waiting");
    expect(row.element().querySelector('[data-part="comet"]')).toBeNull();
  }
});

it("shows a Chorus Solo, here or on a linked machine, as running work", async () => {
  const solo = {
    ...child,
    title: "Route the release check",
    environmentId: EnvironmentId.make("linked"),
  };
  await using screen = await renderChorus(liveChorus({ children: [solo], working: true }));
  await expect
    .element(
      screen.getByRole("button", { name: "Chorus, Working, 1 running, Route the release check" }),
    )
    .toBeVisible();
});

it("returns a Chorus to ready once its request is answered", async () => {
  await using screen = await renderChorus(liveChorus());
  const row = screen.getByRole("button", { name: "Chorus, Ready, Fleet coordinator" });
  await expect.element(row).toBeVisible();
  expect(screen.container.querySelector("[data-duet-live]")).toBeNull();
});

it("says a Chorus seen only through a relay has unknown activity, not that it is idle", async () => {
  vi.mocked(useCaptainActivity).mockClear();
  await using screen = await renderChorus(null, { activityKey: undefined, activityUnknown: true });
  const row = screen.getByRole("button", { name: "Chorus, Activity unknown, Fleet coordinator" });
  await expect.element(row).toBeVisible();
  await expect.element(row.getByText("Activity unknown")).toBeVisible();
  expect(vi.mocked(useCaptainActivity)).not.toHaveBeenCalled();
  expect(
    row.element().querySelector("[data-captain-avatar]")?.getAttribute("data-captain-state"),
  ).toBe("idle");
  expect(screen.container.querySelector("[data-duet-live]")).toBeNull();
});

it("waits for fresh Chorus and linked Solo shells after reconnecting", async () => {
  vi.mocked(useCaptainActivity).mockReset();
  const linked = EnvironmentId.make("linked");
  const shellStatuses = Atom.family((id: EnvironmentId) =>
    Atom.make<EnvironmentShellStatus>(id === environmentId ? "cached" : "live"),
  );
  const solo: OrchestrationV2ThreadShell = {
    ...baseThread,
    id: ThreadId.make("linked-solo"),
    status: "waiting",
    activityRunStatus: "waiting",
    latestRunId: RunId.make("solo-run"),
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("approve"),
      kind: "command",
      createdAt: now,
    },
    delegatedFrom: { environmentId, threadId: chorus.primaryThreadId, title: "Chorus" },
  };
  const emptySnapshot = {
    schemaVersion: 1,
    snapshotSequence: 0,
    projects: [],
    archivedThreads: [],
    threads: [],
  } satisfies OrchestrationV2ShellSnapshot;
  const snapshots = Atom.family((id: EnvironmentId) =>
    Atom.make<OrchestrationV2ShellSnapshot>({
      ...emptySnapshot,
      threads: id === environmentId ? [{ ...baseThread, id: chorus.primaryThreadId }] : [solo],
    }),
  );
  using _shells = vi.spyOn(environmentShell, "statusAtom").mockImplementation(shellStatuses);
  using _snapshots = vi.spyOn(threadEnvironment, "snapshotAtom").mockImplementation(snapshots);
  using _catalog = vi.spyOn(environmentCatalog.catalogValueAtom, "read").mockReturnValue({
    isReady: true,
    entries: new Map(
      [environmentId, linked].map((id) => [
        id,
        {
          enabled: true,
          profile: Option.none(),
          target: new PrimaryConnectionTarget({
            environmentId: id,
            label: id,
            httpBaseUrl: "https://example.test",
            wsBaseUrl: "wss://example.test",
          }),
        },
      ]),
    ),
  });
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  registry.mount(shellStatuses(linked));
  registry.mount(snapshots(linked));
  await using screen = await renderDuet(
    <RegistryContext.Provider value={registry}>
      <ul>
        <CaptainShelfList
          activeThread={null}
          onOpen={() => {}}
          rows={[
            {
              environmentId,
              captain: chorus,
              attention: 0,
              working: false,
              fleetState: "ready",
              activityKey: captainActivityKey({ environmentId, captain: chorus, liveOnly: true }),
            },
          ]}
        />
      </ul>
    </RegistryContext.Provider>,
  );
  const unknown = screen.getByRole("button", {
    name: "Chorus, Activity unknown, Fleet coordinator",
  });
  const ready = screen.getByRole("button", { name: "Chorus, Ready, Fleet coordinator" });
  await expect.element(unknown).toBeVisible();
  await act(() => registry.set(shellStatuses(environmentId), "live"));
  const waiting = screen.getByRole("button", { name: /^Chorus, (Approval|Input)/ });
  await expect.element(waiting).toBeVisible();
  await act(() => registry.set(shellStatuses(linked), "cached"));
  await expect.element(ready).toBeVisible();
  await act(() => {
    registry.set(shellStatuses(environmentId), "synchronizing");
    registry.set(snapshots(linked), { ...emptySnapshot, snapshotSequence: 1 });
    registry.set(shellStatuses(linked), "live");
  });
  await expect.element(unknown).toBeVisible();
  await act(() => registry.set(shellStatuses(environmentId), "live"));
  await expect.element(ready).toBeVisible();

  const chorusShell = {
    ...baseThread,
    id: chorus.primaryThreadId,
    status: "running" as const,
    activityRunStatus: "running" as const,
    latestRunId: RunId.make("chorus-run"),
    activeRunId: RunId.make("chorus-run"),
    lastVisitedAt: DateTime.makeUnsafe(visitedBeforeReply),
    latestRunCompletedAt: null,
  };
  const updateChorus = (thread: OrchestrationV2ThreadShell, snapshotSequence: number) =>
    act(() =>
      registry.set(snapshots(environmentId), {
        ...emptySnapshot,
        snapshotSequence,
        threads: [thread],
      }),
    );
  await updateChorus(chorusShell, 1);
  await expect.element(screen.getByRole("button", { name: "Chorus, Working" })).toBeVisible();
  const rendersBeforeTick = vi.mocked(useCaptainActivity).mock.calls.length;
  await updateChorus(
    {
      ...chorusShell,
      updatedAt: DateTime.makeUnsafe("2026-11-24T10:00:01.000Z"),
      itemCount: 1,
      visibleItemCount: 1,
    },
    2,
  );
  expect(vi.mocked(useCaptainActivity)).toHaveBeenCalledTimes(rendersBeforeTick);

  const finishedChorus = {
    ...chorusShell,
    status: "idle" as const,
    activityRunStatus: null,
    activeRunId: null,
    latestRunCompletedAt: now,
  };
  await updateChorus(finishedChorus, 3);
  await expect.element(screen.getByRole("button", { name: /^Chorus, Done/ })).toBeVisible();
  await updateChorus({ ...finishedChorus, lastVisitedAt: now }, 4);
  await expect.element(ready).toBeVisible();
});

it("keeps an offline Chorus home's reachability apart from its work", async () => {
  await using screen = await renderChorus(null, {
    activityKey: undefined,
    activityUnknown: true,
    fleetState: "offline",
  });
  const row = screen.getByRole("button", { name: "Chorus, Home machine offline" });
  await expect.element(row).toBeVisible();
  expect(row.element().getAttribute("aria-disabled")).toBe("true");
  expect(screen.container.querySelector("[data-duet-live]")).toBeNull();
  await userEvent.hover(row);
  await expect.element(page.getByText("Activity unknown", { exact: true })).toBeVisible();
});

it("labels a finished reply Done until opened, then shows a muted time", async () => {
  const running = {
    ...primary,
    lastVisitedAt: visitedBeforeReply,
    latestRun: { ...completedRun, status: "running" as const, completedAt: null },
  };
  const rowOf = (row: Partial<Parameters<typeof CaptainShelfList>[0]["rows"][number]>) => (
    <ul>
      <CaptainShelfList
        rows={[{ environmentId, captain, attention: 0, working: false, primary, ...row }]}
        activeThread={null}
        onOpen={() => {}}
      />
    </ul>
  );
  await using screen = await renderList({ working: true, primary: running });
  await expect.element(screen.getByRole("button", { name: /^Maria, Working/ })).toBeVisible();

  const finished = { ...running, latestRun: completedRun };
  await screen.rerender(rowOf({ primary: finished }));
  const done = screen.getByRole("button", { name: "Maria, Done, All workspace, Coordinator" });
  await expect.element(done).toBeVisible();
  expect(done.element().textContent).toBe("MariaDone");
  const doneLabel = done.element().querySelector('[data-duet-live="done"]');
  expect(doneLabel?.className).toContain("text-(--duet-ready-text)");
  expect(done.element().querySelector(".tabular-nums")).toBeNull();
  expect(
    done.element().querySelector("[data-captain-avatar]")?.getAttribute("data-captain-state"),
  ).toBe("idle");

  await screen.rerender(
    rowOf({ primary: { ...finished, lastVisitedAt: completedRun.completedAt } }),
  );
  const quiet = screen.getByRole("button", { name: "Maria, Ready, All workspace, Coordinator" });
  await expect.element(quiet).toBeVisible();
  expect(quiet.element().textContent).toBe("Maria10m");
  expect(quiet.element().querySelector(".tabular-nums")?.className).toContain(
    "text-muted-foreground",
  );
});

it("ranks Approval over Input over Done, and labels an unseen failure Failed", async () => {
  const finished = { ...primary, lastVisitedAt: visitedBeforeReply, latestRun: completedRun };
  {
    await using screen = await renderList({
      attention: 2,
      primary: { ...finished, hasPendingUserInput: true },
      children: [
        { ...child, hasPendingApprovals: true, runtime: { ...child.runtime!, status: "waiting" } },
      ],
    });
    const row = screen.getByRole("button", { name: /^Maria, Needs you/ });
    await expect.element(row).toBeVisible();
    expect(row.element().querySelector('[data-duet-live="approval"]')?.textContent).toBe(
      "Needs you",
    );
  }
  {
    await using screen = await renderList({
      attention: 1,
      working: true,
      primary: { ...finished, hasPendingUserInput: true },
    });
    const row = screen.getByRole("button", { name: /^Maria, Needs you/ });
    await expect.element(row).toBeVisible();
    expect(row.element().querySelector('[data-duet-live="input"]')?.textContent).toBe("Needs you");
  }
  {
    await using screen = await renderList({
      primary: { ...finished, latestRun: { ...completedRun, status: "failed" } },
    });
    const row = screen.getByRole("button", { name: "Maria, Failed, All workspace, Coordinator" });
    await expect.element(row.getByText("Failed", { exact: true })).toBeVisible();
    expect(row.element().textContent).toBe("MariaFailed");
    expect(row.element().querySelector('[data-duet-live="failed"]')?.className).toContain(
      "text-(--duet-failed-text)",
    );
    expect(
      row.element().querySelector("[data-captain-avatar]")?.getAttribute("data-captain-state"),
    ).toBe("failed");
  }
});

it("holds a failed creature until the Duet works again, and lets offline win", async () => {
  const failedRun = { ...completedRun, status: "failed" as const };
  const failed = { ...primary, lastVisitedAt: visitedBeforeReply, latestRun: failedRun };
  const stateOf = (screen: Awaited<ReturnType<typeof renderList>>) =>
    screen.container.querySelector("[data-captain-avatar]")?.getAttribute("data-captain-state");
  {
    // Seen failures keep the creature's failed pose; only the row label clears.
    await using screen = await renderList({
      primary: { ...failed, lastVisitedAt: "2026-12-01T00:00:00.000Z" },
    });
    await expect.element(screen.getByRole("button", { name: /^Maria,/ })).toBeVisible();
    expect(stateOf(screen)).toBe("failed");
  }
  {
    await using screen = await renderList({ primary: failed, working: true, children: [child] });
    await expect.element(screen.getByRole("button", { name: /^Maria, Working/ })).toBeVisible();
    expect(stateOf(screen)).toBe("working");
  }
  {
    await using screen = await renderList({ primary: failed, activityUnknown: true });
    await expect.element(screen.getByRole("button", { name: /^Maria, Offline/ })).toBeVisible();
    expect(stateOf(screen)).toBe("offline");
  }
});

it("shows Needs you for a remote assignment request on a Duet with an unseen reply", async () => {
  const finished = { ...primary, lastVisitedAt: visitedBeforeReply, latestRun: completedRun };
  vi.mocked(useCaptainActivity).mockReturnValue(
    captainShelfActivity({ primary: finished, attention: 0, working: false }),
  );
  await using screen = await renderList({
    activityKey: captainActivityKey({ environmentId, captain }),
    remoteAttention: 1,
  });
  const row = screen.getByRole("button", { name: /^Maria, Needs you/ });
  await expect.element(row.getByText("Needs you", { exact: true })).toBeVisible();
});

const alpha = captainNamed("alpha", "Alpha");
const request = (
  owner: Captain,
  id: string,
  updatedAt: string,
  kind: CaptainInboxItem["kind"] = "approval",
): CaptainInboxItem => ({
  kind,
  environmentId,
  captainId: owner.id,
  threadRef: { environmentId, threadId: ThreadId.make(`thread:${id}`) },
  requestId: RuntimeRequestId.make(`request:${id}`),
  title: id,
  isChild: true,
  updatedAt,
});
const review = (owner: Captain) =>
  ({ ownerEnvironmentId: environmentId, captainId: owner.id }) as CaptainAssignmentCard;

function renderNavigation(navigation: Parameters<typeof CaptainShelfList>[0]["navigation"]) {
  const onOpenOverview = vi.fn();
  const onOpen = vi.fn();
  window.localStorage.removeItem(duetOrderStorageKey);
  vi.mocked(useProjects).mockReturnValue([]);
  const rows = [
    { captain: alpha, attention: 0, remoteAttention: 1 },
    { captain: captain, attention: 2, primary },
    { captain: chorus, attention: 0, fleetState: "ready" as const },
  ].map((row) => ({ working: false, ...row, environmentId }));
  return renderDuet(
    <ul>
      <CaptainShelfList
        rows={rows}
        activeThread={null}
        onOpen={onOpen}
        onOpenOverview={onOpenOverview}
        navigation={navigation}
      />
    </ul>,
  ).then((screen) => ({ screen, onOpen, onOpenOverview }));
}

it("leads with the Chorus medallion, and counts what waits on the Duets in their label", async () => {
  const older = {
    ...request(alpha, "older", "2026-11-24T09:59:00.000Z"),
    createdAt: "2026-11-24T09:00:00.000Z",
  };
  const newer = {
    ...request(alpha, "newer", "2026-11-24T09:30:00.000Z", "input"),
    createdAt: "2026-11-24T09:15:00.000Z",
  };
  vi.mocked(useCaptainShelfRequestItems).mockReturnValue([
    older,
    request(chorus, "chorus", "2026-11-24T09:58:00.000Z", "input"),
    newer,
    request(captainNamed("unlisted", "Unlisted"), "unlisted", "2026-11-24T09:20:00.000Z"),
  ]);
  const { screen, onOpen, onOpenOverview } = await renderNavigation({
    assignments: null,
    reviews: [review(captain)],
  });
  await using _ = screen;
  const medallion = screen.getByRole("button", { name: "Chorus, Input" });
  await expect.element(medallion).toBeVisible();
  expect(
    medallion.element().querySelector("[data-captain-avatar]")?.hasAttribute("data-captain-chorus"),
  ).toBe(true);
  expect(medallion.element().textContent).toBe("Chorus");
  const header = screen.container.querySelector('[data-sidebar-row="shelf:captains"]')!;
  expect(
    medallion.element().compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  const order = rowOrder(screen.container);
  expect(order).toHaveLength(2);
  expect(order[0]).toContain("Alpha");
  expect(order[1]).toContain("Maria");
  expect(screen.container.querySelector('[data-sidebar-row="shelf:needs-you"]')).toBeNull();
  expect(screen.container.textContent).not.toContain("machines online");

  const link = screen.container.querySelector<HTMLElement>("[data-captains-overview-link]")!;
  expect(link.textContent).toBe("Duets4");
  await userEvent.click(link);
  expect(onOpenOverview).toHaveBeenCalledOnce();

  const cards = screen.container.querySelectorAll("[data-duet-channel-card]");
  expect(cards[0]?.querySelector("[data-duet-request-count]")?.textContent).toBe("2");
  expect(cards[1]?.querySelector("[data-duet-request-count]")?.textContent).toBe("1");

  await userEvent.click(screen.getByRole("button", { name: "Open the oldest request for Chorus" }));
  expect(onOpen).toHaveBeenCalledWith(
    { environmentId, threadId: ThreadId.make("thread:chorus") },
    RuntimeRequestId.make("request:chorus"),
  );
  const alphaRequest = screen.getByRole("button", { name: "Open the oldest request for Alpha" });
  await expect.element(alphaRequest).toHaveTextContent("Needs you");
  await userEvent.click(alphaRequest);
  expect(onOpen).toHaveBeenCalledWith(
    { environmentId, threadId: ThreadId.make("thread:older") },
    RuntimeRequestId.make("request:older"),
  );
  await userEvent.click(screen.getByRole("button", { name: /^Alpha, Needs you/ }));
  expect(onOpen).toHaveBeenLastCalledWith({ environmentId, threadId: alpha.primaryThreadId });
  vi.mocked(useCaptainShelfRequestItems).mockReset();
});

it("marks the Duets total partial when a server left open work unloaded", async () => {
  vi.mocked(useCaptainShelfRequestItems).mockReturnValue([
    request(alpha, "only", "2026-11-24T09:59:00.000Z"),
  ]);
  const { screen } = await renderNavigation({
    assignments: {
      byEnvironment: new Map(),
      needsYou: new Map(),
      partial: new Map([
        [environmentId, { open: true, updatedAt: DateTime.formatIso(now), id: "task" }],
      ]),
    },
    reviews: [],
  });
  await using _ = screen;
  await expect.element(screen.getByLabelText("1+ waiting on you")).toHaveTextContent("1+");
  vi.mocked(useCaptainShelfRequestItems).mockReset();
});

it("shows a Chorus that needs input, or whose home is offline, as a medallion badge", async () => {
  vi.mocked(useCaptainActivity).mockReturnValue(
    liveChorus({ primary: { ...chorusPrimary, hasPendingUserInput: true }, attention: 1 }),
  );
  window.localStorage.removeItem(duetOrderStorageKey);
  vi.mocked(useProjects).mockReturnValue([]);
  const list = (fleetState: "ready" | "offline") => (
    <ul>
      <CaptainShelfList
        rows={[
          {
            environmentId,
            captain: chorus,
            attention: 0,
            working: false,
            fleetState,
            ...(fleetState === "ready" ? { activityKey: chorusKey } : { activityUnknown: true }),
          },
        ]}
        activeThread={null}
        onOpen={() => {}}
        navigation={{ assignments: null, reviews: [] }}
      />
    </ul>
  );
  await using screen = await renderDuet(list("ready"));
  const waiting = screen.getByRole("button", { name: "Chorus, Input" });
  await expect.element(waiting).toBeVisible();
  expect(
    waiting.element().querySelector("[data-chorus-badge]")?.getAttribute("data-chorus-badge"),
  ).toBe("input");
  expect(
    waiting.element().querySelector("[data-captain-avatar]")?.getAttribute("data-captain-state"),
  ).toBe("waiting");
  expect(rowText(waiting.element())).toBe("Chorus");

  await screen.rerender(list("offline"));
  const offline = screen.getByRole("button", { name: /^Chorus, / });
  expect(
    offline.element().querySelector("[data-chorus-badge]")?.getAttribute("data-chorus-badge"),
  ).toBe("offline");
  expect(
    offline.element().querySelector("[data-captain-avatar]")?.getAttribute("data-captain-state"),
  ).toBe("offline");
});

it("pins a needs-you pill while a waiting Duet is scrolled out of view", async () => {
  vi.mocked(useCaptainShelfRequestItems).mockReturnValue([
    request(alpha, "late", "2026-11-24T09:59:00.000Z"),
  ]);
  window.localStorage.removeItem(duetOrderStorageKey);
  vi.mocked(useProjects).mockReturnValue([]);
  const quiet = Array.from({ length: 8 }, (_, index) => ({
    environmentId,
    captain: captainNamed(`quiet-${index}`, `Quiet ${index}`),
    attention: 0,
    working: false,
  }));
  await using screen = await renderDuet(
    <div data-testid="scroller" style={{ height: "200px", overflowY: "auto" }}>
      <ul>
        <CaptainShelfList
          rows={[
            { environmentId, captain: alpha, attention: 0, working: false, remoteAttention: 1 },
            ...quiet,
          ]}
          activeThread={null}
          onOpen={() => {}}
          navigation={{ assignments: null, reviews: [] }}
        />
      </ul>
    </div>,
  );
  const scroller = screen.getByTestId("scroller").element();
  scroller.scrollTop = scroller.scrollHeight;
  const pill = screen.getByRole("button", { name: "1 needs you" });
  await expect.element(pill).toBeVisible();
  const lastRow = screen.getByRole("button", { name: /^Quiet 7,/ }).element();
  expect(pill.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
    lastRow.getBoundingClientRect().bottom,
  );
  await userEvent.click(pill);
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-duet-hidden-waiting]")).toBeNull(),
  );
  vi.mocked(useCaptainShelfRequestItems).mockReset();
});

it("says Offline for a Duet whose machine is unreachable, keeping its creature's colors", async () => {
  await using screen = await renderList({ label: "Windows", activityUnknown: true });
  const row = screen.getByRole("button", { name: /^Maria, Offline/ });
  await expect.element(row).toBeVisible();
  expect(row.element().textContent).toBe("MariaOffline");
  expect(row.element().querySelector("[data-duet-offline]")?.textContent).toBe("Offline");
  const avatar = row.element().querySelector<HTMLElement>("[data-captain-avatar]")!;
  expect(avatar.getAttribute("data-captain-state")).toBe("offline");
  expect(avatar.className).not.toContain("grayscale");
  expect(screen.container.textContent).not.toContain("Activity unknown");
});

it("draws up to three project icons, or two and a count, and lists every project on hover", async () => {
  const projects = ["Mina", "Nami", "free-my-tv", "orime"].map(
    (title) =>
      ({
        id: ProjectId.make(title),
        environmentId,
        title,
        workspaceRoot: `/repo/${title}`,
        faviconPath: null,
        projectIcon: null,
      }) as ReturnType<typeof useProjects>[number],
  );
  const scopedTo = (count: number) => ({
    ...captain,
    scopedProjectIds: projects.slice(0, count).map(({ id }) => id),
  });
  {
    await using screen = await renderList({ captain: scopedTo(3) }, { projects });
    const icons = screen.container.querySelector("[data-duet-scope-icons]")!;
    expect(
      Array.from(icons.querySelectorAll('[role="img"]')).map((icon) =>
        icon.getAttribute("aria-label"),
      ),
    ).toEqual(["Mina", "Nami", "free-my-tv"]);
  }
  await using screen = await renderList({ captain: scopedTo(4) }, { projects });
  const icons = screen.container.querySelector("[data-duet-scope-icons]")!;
  expect(
    Array.from(icons.querySelectorAll('[role="img"]')).map((icon) =>
      icon.getAttribute("aria-label"),
    ),
  ).toEqual(["Mina", "Nami", "2 more projects"]);
  expect(icons.textContent).toContain("+2");
  await userEvent.hover(screen.getByRole("button", { name: /^Maria, Ready/ }));
  await expect.element(page.getByText("4 projects", { exact: true })).toBeVisible();
  await vi.waitFor(() => {
    const lines = document.querySelector("[data-duet-hover-projects]")?.children ?? [];
    expect(
      Array.from(lines)
        .slice(1)
        .map((line) => line.lastElementChild?.textContent),
    ).toEqual(projects.map(({ title }) => title));
  });
});

it("keeps today's Duets section when Duet navigation is off", async () => {
  const { screen } = await renderNavigation(undefined);
  await using _ = screen;
  expect(screen.container.querySelector('[data-sidebar-row="shelf:needs-you"]')).toBeNull();
  expect(screen.container.querySelector("[data-duet-fleet-availability]")).toBeNull();
  const link = screen.container.querySelector<HTMLElement>("[data-captains-overview-link]")!;
  expect(link.textContent).toBe("Duets2");
  const order = rowOrder(screen.container);
  expect(order[0]).toContain("Chorus");
  expect(order.slice(1).map((text) => text.slice(0, 5))).toEqual(["Alpha", "Maria"]);
});

it("keeps the deep-linked thread selected and its draft when Duet navigation turns on and off", async () => {
  window.localStorage.removeItem(duetOrderStorageKey);
  vi.mocked(useProjects).mockReturnValue([]);
  const threadRef = { environmentId, threadId: captain.primaryThreadId };
  useComposerDraftStore.getState().setPrompt(threadRef, "Half-written reply");
  const onOpen = vi.fn();
  const list = (navigation: Parameters<typeof CaptainShelfList>[0]["navigation"]) => (
    <ul>
      <CaptainShelfList
        rows={[{ environmentId, captain, attention: 0, working: false, primary }]}
        activeThread={threadRef}
        onOpen={onOpen}
        navigation={navigation}
      />
    </ul>
  );
  await using screen = await renderDuet(list({ assignments: null, reviews: [] }));
  const selected = () => screen.container.querySelector('[aria-current="page"]')?.textContent;
  expect(selected()).toContain("Maria");
  await screen.rerender(list(undefined));
  expect(selected()).toContain("Maria");
  await screen.rerender(list({ assignments: null, reviews: [] }));
  expect(selected()).toContain("Maria");
  expect(onOpen).not.toHaveBeenCalled();
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
    "Half-written reply",
  );
});
