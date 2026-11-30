import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import type { EnvironmentShellStatus } from "@t3tools/client-runtime/state/shell";
import { scopeThreadShell } from "@t3tools/client-runtime/state/models";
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
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { environmentCatalog } from "../../connection/catalog";
import { readLocalApi } from "../../localApi";
import {
  captainActivityKey,
  captainShelfActivity,
  useCaptainActivity,
  useCaptainShelfRequests,
} from "../../state/captainActivity";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useProjects } from "../../state/entities";
import { environmentShell } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";

vi.mock(import("../../hooks/useTheme"), async (original) => {
  const actual = await original();
  return { ...actual, useTheme: () => ({ ...actual.useTheme(), theme: "ksg-salon" }) };
});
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

function renderList(
  row: Partial<Parameters<typeof CaptainShelfList>[0]["rows"][number]>,
  options: {
    rows?: Parameters<typeof CaptainShelfList>[0]["rows"];
    projects?: ReturnType<typeof useProjects>;
  } = {},
) {
  window.localStorage.removeItem(duetOrderStorageKey);
  vi.mocked(useProjects).mockReturnValue(options.projects ?? []);
  return render(
    <ul>
      <CaptainShelfList
        rows={
          options.rows ?? [
            { environmentId, captain, attention: 0, working: false, primary, ...row },
          ]
        }
        activeThread={null}
        onOpen={() => {}}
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

function rowOrder(container: HTMLElement) {
  return Array.from(container.querySelectorAll("[data-duet-channel-card]")).map(
    (row) => row.textContent ?? "",
  );
}

const pointerEvent = (type: string, x: number, y: number, button = 0) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    isPrimary: true,
    button,
    buttons: type === "pointerup" ? 0 : button === 2 ? 2 : 1,
    clientX: x,
    clientY: y,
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

it("lists Duets as prominent two-line rows under one Duets section, without tree chrome", async () => {
  await using screen = await renderList({});
  const header = screen.container.querySelector('[data-sidebar-row="shelf:captains"]');
  expect(header?.textContent).toBe("Duets");
  const row = screen.getByRole("button", { name: "Maria, Ready, All workspace, Coordinator" });
  await expect.element(row).toBeVisible();
  expect(row.element().className).toContain("h-12");
  const item = row.element().closest("li")!;
  expect(getComputedStyle(item, "::before").content).toBe("none");
  expect(getComputedStyle(row.element()).boxShadow).toBe("none");
  const avatar = row.element().querySelector<HTMLElement>("[data-captain-avatar]")!;
  expect(avatar.hasAttribute("data-captain-disc")).toBe(false);
  expect(avatar.className).toContain("size-7");
  expect(getComputedStyle(avatar).backgroundColor).toBe("rgba(0, 0, 0, 0)");
});

it("shows an idle channel's scope and compact activity time, with its details on hover", async () => {
  await using screen = await renderList({});
  const row = screen.getByRole("button", { name: "Maria, Ready, All workspace, Coordinator" });
  await expect.element(row).toBeVisible();
  expect(row.element().textContent).toBe("Maria10mAll workspace");
  const avatar = row.element().querySelector("[data-captain-avatar]");
  expect(avatar?.getAttribute("data-captain-state")).toBe("idle");
  expect(avatar?.querySelector("[data-captain-creature-line]")).not.toBeNull();
  expect(avatar?.querySelector("[data-captain-mascot-eyes]")).toBeNull();
  expect(screen.container.querySelector("[data-duet-live]")).toBeNull();

  await userEvent.hover(row);
  const card = page.getByText("Coordinator", { exact: true });
  await expect.element(card).toBeVisible();
  await expect.element(page.getByText("All workspace", { exact: true }).last()).toBeVisible();
  await expect.element(page.getByText("Ready", { exact: true })).toBeVisible();
});

it("shows a working status on the first line and the scoped project on the second", async () => {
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
  expect(lines?.[0]?.textContent).toContain("Working");
  expect(lines?.[1]?.textContent).toContain("Fables");
  expect(lines?.[1]?.textContent).not.toContain("Fix the login flow");
  expect(lines?.[1]?.textContent).not.toContain("Working");
  expect(lines?.[1]?.querySelector('[data-slot="project-monogram"]')).not.toBeNull();
  const avatar = row.element().querySelector("[data-captain-avatar]")!;
  expect(avatar.getAttribute("data-captain-state")).toBe("working");
  const motion = (selector: string) =>
    getComputedStyle(avatar.querySelector(selector)!).animationName;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  expect(motion("[data-captain-creature-body]")).toBe(
    reduced ? "none" : "captain-creature-breathe",
  );
  expect(motion("[data-captain-creature-line]")).toBe(reduced ? "none" : "captain-creature-roll");
  const shine = lines?.[0]?.querySelector(".working-status-shine");
  if (!(shine instanceof HTMLElement)) throw new Error("Working shine element missing");
  expect(shine.textContent).toBe("Working");
  const shineStyle = getComputedStyle(shine);
  expect(shineStyle.animationName).toBe(reduced ? "none" : "live-tool-shine");
  if (!reduced) {
    expect(shineStyle.backgroundImage).toContain("linear-gradient");
    await vi.waitFor(() => {
      expect(getComputedStyle(shine).animationPlayState).toBe("running");
    });
  }

  await userEvent.hover(row);
  await expect.element(page.getByText("Fix the login flow", { exact: true })).toBeVisible();
});

it("gives a question precedence over working with the sidebar's Input status", async () => {
  const waiting = { ...child, hasPendingUserInput: true };
  await using screen = await renderList({ attention: 1, working: true, children: [waiting] });
  const row = screen.getByRole("button", { name: "Maria, Input, Fix the login flow" });
  await expect.element(row).toBeVisible();
  expect(row.element().textContent).toBe("MariaInputAll workspace");
  expect(screen.container.querySelector('[data-captain-state="waiting"]')).not.toBeNull();
  expect(row.element().querySelector('[data-duet-live="input"]')).not.toBeNull();
  expect(
    screen.container
      .querySelector('[data-sidebar-row="shelf:captains"] [data-duet-live="needs-input"]')
      ?.getAttribute("aria-label"),
  ).toBe("1 Duet needs input");
});

it("line two shows the scope in every state", async () => {
  const secondLine = (row: Element) => row.querySelector(":scope > span.grid")?.children[1];
  {
    await using screen = await renderList({ working: true });
    const row = screen.getByRole("button", { name: /^Maria, Working/ });
    await expect.element(row).toBeVisible();
    expect(secondLine(row.element())?.textContent).toBe("All workspace");
    expect(secondLine(row.element())?.className).toContain("text-muted-foreground");
  }
  {
    await using screen = await renderList({
      attention: 1,
      primary: { ...primary, hasPendingApprovals: true },
    });
    const row = screen.getByRole("button", { name: /^Maria, Approval/ });
    await expect.element(row).toBeVisible();
    expect(secondLine(row.element())?.textContent).toBe("All workspace");
    expect(secondLine(row.element())?.className).toContain("text-muted-foreground");
  }
});

it("shows the scoped project's favicon and name when quiet", async () => {
  const project = {
    id: ProjectId.make("project"),
    environmentId,
    title: "Fables",
    workspaceRoot: "/repo/ksgcode",
    faviconPath: null,
    projectIcon: null,
  } as ReturnType<typeof useProjects>[number];
  const scopedCaptain = { ...captain, scopedProjectIds: [project.id] };
  await using screen = await renderList({ captain: scopedCaptain }, { projects: [project] });
  const row = screen.getByRole("button", {
    name: "Maria, Ready, Fables, Coordinator",
  });
  await expect.element(row).toBeVisible();
  expect(row.element().textContent).toContain("Fables");
});

it("shows the machine as an icon, named in the row's hover card, when Duets span machines", async () => {
  await using screen = await renderList({ label: "Mac Studio", machineKind: "mac-studio" });
  const row = screen.getByRole("button", {
    name: "Maria, Ready, Mac Studio, All workspace, Coordinator",
  });
  await expect.element(row).toBeVisible();
  expect(row.element().textContent).toBe("Maria10mAll workspace");
  const machine = screen.getByRole("img", { name: "Mac Studio" });
  await expect.element(machine).toBeVisible();
  await userEvent.hover(machine);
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
  await using screen = await render(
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

it("drags Duets into a device order that later renders use", async () => {
  const ada = captainNamed("ada", "Ada");
  const rows = [
    { environmentId, captain: ada, attention: 0, working: false },
    { environmentId, captain, attention: 0, working: false },
  ];
  await using screen = await renderList({}, { rows });
  expect(rowOrder(screen.container).map((text) => text.startsWith("Ada"))).toEqual([true, false]);
  const first = screen.getByRole("button", { name: /Ada,/ }).element() as HTMLElement;
  await pointerDrag(first);

  await vi.waitFor(() => {
    expect(window.localStorage.getItem(duetOrderStorageKey)).toBe(
      JSON.stringify([`${environmentId}:maria`, `${environmentId}:ada`]),
    );
  });
  await vi.waitFor(() => {
    expect(rowOrder(screen.container).map((text) => text.startsWith("Maria"))).toEqual([
      true,
      false,
    ]);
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
    "open-tasks",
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
    // Only a working row moves; a waiting one holds still.
    const body = row.element().querySelector("[data-captain-creature-body]");
    expect(body && getComputedStyle(body).animationName).toBe("none");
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
  await using screen = await render(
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

it("marks an unseen finished reply Done until the conversation is opened", async () => {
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
  expect(screen.container.querySelector('[data-duet-live="done"]')).toBeNull();

  const finished = { ...running, latestRun: completedRun };
  await screen.rerender(rowOf({ primary: finished }));
  const done = screen.getByRole("button", { name: "Maria, Done, All workspace, Coordinator" });
  await expect.element(done).toBeVisible();
  const badge = done.element().querySelector('[data-duet-live="done"]');
  expect(badge?.textContent).toBe("Done");
  expect(badge?.querySelector("svg")).not.toBeNull();
  expect(
    done.element().querySelector("[data-captain-avatar]")?.getAttribute("data-captain-state"),
  ).toBe("idle");

  await screen.rerender(
    rowOf({ primary: { ...finished, lastVisitedAt: completedRun.completedAt } }),
  );
  const quiet = screen.getByRole("button", { name: "Maria, Ready, All workspace, Coordinator" });
  await expect.element(quiet).toBeVisible();
  expect(quiet.element().textContent).toBe("Maria10mAll workspace");
  expect(screen.container.querySelector('[data-duet-live="done"]')).toBeNull();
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
    const row = screen.getByRole("button", { name: /^Maria, Approval/ });
    await expect.element(row).toBeVisible();
    expect(row.element().querySelector('[data-duet-live="approval"]')?.textContent).toBe(
      "Approval",
    );
  }
  {
    await using screen = await renderList({
      attention: 1,
      working: true,
      primary: { ...finished, hasPendingUserInput: true },
    });
    const row = screen.getByRole("button", { name: /^Maria, Input/ });
    await expect.element(row).toBeVisible();
    expect(row.element().querySelector('[data-duet-live="input"]')?.textContent).toBe("Input");
    expect(row.element().querySelector('[data-duet-live="done"]')).toBeNull();
  }
  {
    await using screen = await renderList({
      primary: { ...finished, latestRun: { ...completedRun, status: "failed" } },
    });
    const row = screen.getByRole("button", { name: "Maria, Failed, All workspace, Coordinator" });
    await expect.element(row.getByText("Failed", { exact: true })).toBeVisible();
  }
});

it("shows Input for a remote assignment request on a Duet with an unseen reply", async () => {
  const finished = { ...primary, lastVisitedAt: visitedBeforeReply, latestRun: completedRun };
  vi.mocked(useCaptainActivity).mockReturnValue(
    captainShelfActivity({ primary: finished, attention: 0, working: false }),
  );
  await using screen = await renderList({
    activityKey: captainActivityKey({ environmentId, captain }),
    remoteAttention: 1,
  });
  const row = screen.getByRole("button", { name: /^Maria, Input/ });
  await expect.element(row.getByText("Input", { exact: true })).toBeVisible();
});

function renderNavigation(navigation: Parameters<typeof CaptainShelfList>[0]["navigation"]) {
  const onOpenOverview = vi.fn();
  window.localStorage.removeItem(duetOrderStorageKey);
  vi.mocked(useProjects).mockReturnValue([]);
  const rows = [
    { captain: captainNamed("alpha", "Alpha"), attention: 0, remoteAttention: 1 },
    { captain: captain, attention: 2, primary },
    { captain: chorus, attention: 0, fleetState: "ready" as const },
  ].map((row) => ({ working: false, ...row, environmentId }));
  return render(
    <ul>
      <CaptainShelfList
        rows={rows}
        activeThread={null}
        onOpen={() => {}}
        onOpenOverview={onOpenOverview}
        navigation={navigation}
      />
    </ul>,
  ).then((screen) => ({ screen, onOpenOverview }));
}

it("leads with Chorus, then Needs you counting requests and reviews, then the Duets", async () => {
  vi.mocked(useCaptainShelfRequests).mockReturnValueOnce(3);
  const { screen, onOpenOverview } = await renderNavigation({
    assignments: null,
    reviews: 3,
    fleet: { online: 1, total: 2 },
  });
  await using _ = screen;
  const needsYou = screen.getByRole("button", {
    name: "Needs you: 3 requests, 3 results to review",
  });
  await expect.element(needsYou).toHaveTextContent("Needs you6");
  const chorusRow = screen.container.querySelector("[data-fleet-chorus]")!;
  const header = screen.container.querySelector('[data-sidebar-row="shelf:captains"]')!;
  const follows = (a: Node, b: Node) =>
    Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(follows(chorusRow, needsYou.element())).toBe(true);
  expect(follows(needsYou.element(), header)).toBe(true);
  expect(
    rowOrder(screen.container)
      .slice(1)
      .map((text) => text.slice(0, 5)),
  ).toEqual(["Alpha", "Maria"]);
  // The heading no longer duplicates the count or the overview link; Needs you owns both.
  expect(header.textContent).toBe("Duets");
  expect(screen.container.querySelector("[data-captains-overview-link]")).toBeNull();
  await expect
    .element(screen.getByText("1 of 2 machines online"))
    .toHaveAttribute("data-duet-fleet-availability", "");
  await userEvent.click(needsYou);
  expect(onOpenOverview).toHaveBeenCalledOnce();
});

it("marks the Needs you count partial when a server left open work unloaded", async () => {
  vi.mocked(useCaptainShelfRequests).mockReturnValueOnce(1);
  const { screen } = await renderNavigation({
    assignments: {
      byEnvironment: new Map(),
      needsYou: new Map(),
      partial: new Map([
        [environmentId, { open: true, updatedAt: DateTime.formatIso(now), id: "task" }],
      ]),
    },
    reviews: 2,
    fleet: { online: 1, total: 1 },
  });
  await using _ = screen;
  const needsYou = screen.getByRole("button", {
    name: "Needs you: 1 request, 2+ results to review",
  });
  await expect.element(needsYou).toHaveTextContent("Needs you3+");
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
  await using screen = await render(
    list({ assignments: null, reviews: 0, fleet: { online: 1, total: 1 } }),
  );
  const selected = () => screen.container.querySelector('[aria-current="page"]')?.textContent;
  expect(selected()).toContain("Maria");
  await screen.rerender(list(undefined));
  expect(selected()).toContain("Maria");
  await screen.rerender(list({ assignments: null, reviews: 0, fleet: { online: 1, total: 1 } }));
  expect(selected()).toContain("Maria");
  expect(onOpen).not.toHaveBeenCalled();
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
    "Half-written reply",
  );
});
