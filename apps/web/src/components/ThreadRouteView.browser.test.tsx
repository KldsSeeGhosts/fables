import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useParams,
  type AnyRouter,
} from "@tanstack/react-router";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { CaptainId, EnvironmentId, ThreadId, type Captain } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";
import { ThreadRouteView } from "./ThreadRouteView";

const live = vi.hoisted(() => ({
  captains: [] as Captain[],
  shells: new Map<
    string,
    { readonly deletedAt: string | null; readonly archivedAt: string | null }
  >(),
  listeners: new Set<() => void>(),
  shortcuts: [] as ThreadId[],
  phaseAtom: undefined as unknown as Atom.Writable<
    EnvironmentConnectionPhase | undefined,
    EnvironmentConnectionPhase | undefined
  >,
  unreachableAtom: undefined as unknown as Atom.Writable<boolean, boolean>,
  hiddenKeysAtom: undefined as unknown as Atom.Writable<ReadonlySet<string>, ReadonlySet<string>>,
}));

function resetLive() {
  live.captains = [];
  live.shells = new Map();
  live.shortcuts = [];
  live.phaseAtom = Atom.make<EnvironmentConnectionPhase | undefined>("connected");
  live.unreachableAtom = Atom.make(false);
  live.hiddenKeysAtom = Atom.make<ReadonlySet<string>>(new Set<string>());
}

function notifyLive() {
  for (const notify of live.listeners) notify();
}

vi.mock(import("./captains/useCaptain"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    live.listeners.add(listener);
    return () => {
      live.listeners.delete(listener);
    };
  };
  const read = () => live.captains;
  const useLive = () => useSyncExternalStore(subscribe, read, read);
  return {
    ...(await original()),
    useCaptain: (ref) => useLive().find((captain) => captain.primaryThreadId === ref?.threadId),
    useCaptainPrimaryReplacement: (ref) => {
      const captains = useLive();
      return ref === null
        ? undefined
        : captains.find((captain) => captain.earlierThreadIds.includes(ref.threadId))
            ?.primaryThreadId;
    },
  };
});

vi.mock(import("./ChatView"), async () => {
  const { useLayoutPane } = await import("../layout/layoutPaneContext");
  const { useEffect } = await import("react");
  return {
    default: (props) => {
      const pane = useLayoutPane();
      const { threadId } = props;
      useEffect(() => {
        const onKeyDown = () => live.shortcuts.push(threadId);
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
      }, [threadId]);
      return (
        <div
          data-thread-id={props.threadId}
          data-pane-visible={pane.visible ? "true" : "false"}
          data-pane-focused={pane.focused ? "true" : "false"}
        >
          <p>{props.threadId}</p>
          <input aria-label="Draft" />
          {"earlierConversationJustEnded" in props &&
          props.earlierConversationJustEnded !== undefined ? (
            <p>{`Ended: ${props.earlierConversationJustEnded}`}</p>
          ) : null}
        </div>
      );
    },
  };
});

vi.mock(import("../state/entities"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const fallbackShell = { deletedAt: null, archivedAt: null };
  const subscribe = (listener: () => void) => {
    live.listeners.add(listener);
    return () => {
      live.listeners.delete(listener);
    };
  };
  return {
    ...(await original()),
    useQuietThreadShell: (ref) =>
      useSyncExternalStore(
        subscribe,
        () => (ref === null ? null : ((live.shells.get(ref.threadId) ?? fallbackShell) as never)),
        () => null,
      ),
    useEnvironmentThreadRefs: () => [],
    useAnyEnvironmentHiding: () => false,
  };
});
vi.mock(import("../state/shell"), async (original) => ({
  ...(await original()),
  useEnvironmentShellStatus: () => "live",
}));
vi.mock(import("../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      get hiddenThreadKeysAtom() {
        return live.hiddenKeysAtom;
      },
    },
  };
});
vi.mock(import("../state/presentation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentUnreachableAtom: () => live.unreachableAtom,
    environmentPresentations: {
      ...actual.environmentPresentations,
      connectionPhaseAtom: () => live.phaseAtom,
    },
  };
});

const environmentId = EnvironmentId.make("local");
const original = ThreadId.make("captain:maria:0");
const replacement = ThreadId.make("captain:maria:1");

const rootRoute = createRootRoute();
const thread = createRoute({
  getParentRoute: () => rootRoute,
  path: "$environmentId/$threadId",
  component: function PlainRoute() {
    const params = useParams({ strict: false });
    if (params.environmentId === undefined || params.threadId === undefined) return null;
    return (
      <ThreadRouteView
        target={{
          kind: "server",
          threadRef: scopeThreadRef(
            EnvironmentId.make(params.environmentId),
            ThreadId.make(params.threadId),
          ),
        }}
      />
    );
  },
});

function makeCaptain(primaryThreadId: ThreadId, earlierThreadIds: ThreadId[] = []): Captain {
  return {
    id: CaptainId.make(primaryThreadId),
    primaryThreadId,
    earlierThreadIds,
    name: "Maria",
    role: "Coordinator",
    instructions: "",
    avatar: { preset: "compass", color: "violet" },
    scopedProjectIds: [],
    reportPolicy: "context",
    coordinatorOnly: false,
    kind: "duet",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
  };
}

async function renderThreadRouter(initialThreadId: ThreadId) {
  const router = createRouter({
    routeTree: rootRoute.addChildren([thread]),
    history: createMemoryHistory({ initialEntries: [`/${environmentId}/${initialThreadId}`] }),
  });
  await router.load();
  // These tests bring their own router to exercise real route changes.
  const screen = await render(
    <AppAtomRegistryProvider>
      <RouterProvider router={router} />
    </AppAtomRegistryProvider>,
    { router: false },
  );
  return { router, screen };
}

async function navigateToThread(router: AnyRouter, threadId: ThreadId) {
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    }),
  );
}

function chatElement(container: HTMLElement, threadId: ThreadId) {
  return container.querySelector(`[data-thread-id="${threadId}"]`);
}

it("follows a live rollover on a plain route, evicts the ended conversation, and allows explicit navigation back", async () => {
  resetLive();
  const captain = makeCaptain(original);
  live.captains = [captain];
  const { router, screen: rendered } = await renderThreadRouter(original);
  await using screen = rendered;
  await expect.element(screen.getByText(original, { exact: true })).toBeVisible();

  await act(() => {
    live.captains = [{ ...captain, primaryThreadId: replacement, earlierThreadIds: [original] }];
    notifyLive();
  });
  await expect.element(screen.getByText(replacement, { exact: true })).toBeVisible();
  await expect.element(screen.getByText(`Ended: ${original}`, { exact: true })).toBeVisible();
  expect(chatElement(screen.container, original)).toBeNull();

  await navigateToThread(router, original);
  await expect.element(screen.getByText(original, { exact: true })).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${environmentId}/${encodeURIComponent(original)}`);
  await expect
    .element(screen.getByText(`Ended: ${original}`, { exact: true }))
    .not.toBeInTheDocument();
});

it("keeps up to six Duets with inactive entries inert and their pane context quiet", async () => {
  resetLive();
  const names = ["atlas", "nova", "sage", "echo", "ye", "chorus", "scout"].map((name) =>
    ThreadId.make(`captain:${name}:0`),
  );
  live.captains = names.map((id) => makeCaptain(id));
  const { router, screen: rendered } = await renderThreadRouter(names[0]!);
  await using screen = rendered;
  for (const threadId of names.slice(1)) {
    await navigateToThread(router, threadId);
    await expect.element(screen.getByText(threadId, { exact: true })).toBeVisible();
  }

  const entries = Array.from(
    screen.container.querySelectorAll<HTMLElement>("[data-duet-activity-entry]"),
  );
  expect(entries).toHaveLength(6);
  expect(chatElement(screen.container, names[0]!)).toBeNull();
  expect(entries.filter((entry) => entry.dataset.active === "true")).toHaveLength(1);

  for (const entry of entries.filter((entry) => entry.dataset.active !== "true")) {
    expect(entry.hasAttribute("inert")).toBe(true);
    const chat = entry.querySelector<HTMLElement>("[data-thread-id]");
    expect(chat?.dataset.paneVisible).toBe("false");
    expect(chat?.dataset.paneFocused).toBe("false");
  }
  const active = entries.find((entry) => entry.dataset.active === "true");
  expect(active?.hasAttribute("inert")).toBe(false);
  expect(active?.querySelector<HTMLElement>("[data-thread-id]")?.dataset.paneVisible).toBe("true");
});

it("restores the same chat and draft while the hidden chat stops handling input", async () => {
  resetLive();
  live.captains = [makeCaptain(original), makeCaptain(replacement)];
  const { router, screen: rendered } = await renderThreadRouter(original);
  await using screen = rendered;
  const draft = screen.getByRole("textbox", { name: "Draft" });
  const originalInput = draft.element();
  await draft.fill("unfinished note");

  await navigateToThread(router, replacement);
  expect(draft.element()).not.toBe(originalInput);
  expect(originalInput).not.toHaveFocus();
  await draft.click();
  await userEvent.keyboard("x");
  expect(live.shortcuts).toEqual([replacement]);

  await navigateToThread(router, original);
  expect(draft.element()).toBe(originalInput);
  await expect.element(draft).toHaveValue("unfinished note");
  await expect.element(draft).not.toHaveFocus();
});

it("evicts inactive Duets on deletion, archive, rollover, removal, and disconnect", async () => {
  resetLive();
  const first = ThreadId.make("captain:first:0");
  const second = ThreadId.make("captain:second:0");
  const third = ThreadId.make("captain:third:0");
  const fourth = ThreadId.make("captain:fourth:0");
  const active = ThreadId.make("captain:active:0");
  live.captains = [first, second, third, fourth, active].map((id) => makeCaptain(id));
  const { router, screen: rendered } = await renderThreadRouter(first);
  await using screen = rendered;
  for (const id of [second, third, fourth, active]) await navigateToThread(router, id);
  expect(chatElement(screen.container, first)).not.toBeNull();

  await act(() => {
    const timestamp = "2026-01-01T00:00:00.000Z";
    live.shells.set(first, { deletedAt: timestamp, archivedAt: null });
    live.captains = live.captains
      .filter((captain) => captain.primaryThreadId !== fourth)
      .map((captain) =>
        captain.primaryThreadId === second
          ? { ...captain, archivedAt: timestamp }
          : captain.primaryThreadId === third
            ? { ...captain, primaryThreadId: replacement, earlierThreadIds: [third] }
            : captain,
      );
    notifyLive();
  });
  for (const id of [first, second, third, fourth]) {
    expect(chatElement(screen.container, id)).toBeNull();
  }

  await act(() => {
    appAtomRegistry.set(live.phaseAtom, "reconnecting");
  });
  expect(screen.container.querySelector("[data-duet-activity-entry]")).toBeNull();
  expect(chatElement(screen.container, active)).not.toBeNull();

  await act(() => appAtomRegistry.set(live.phaseAtom, "connected"));
  expect(screen.container.querySelector("[data-duet-activity-entry]")).not.toBeNull();
  await act(() => {
    appAtomRegistry.set(live.phaseAtom, undefined);
    appAtomRegistry.set(live.unreachableAtom, true);
  });
  expect(screen.container.querySelector("[data-duet-activity-entry]")).toBeNull();
});

it("does not render a pooled Duet blocked by the tag filter", async () => {
  resetLive();
  live.captains = [makeCaptain(original), makeCaptain(replacement)];
  const { router, screen: rendered } = await renderThreadRouter(original);
  await using screen = rendered;
  await navigateToThread(router, replacement);
  await act(() =>
    appAtomRegistry.set(
      live.hiddenKeysAtom,
      new Set([threadKey(scopeThreadRef(environmentId, original))]),
    ),
  );
  expect(chatElement(screen.container, original)).toBeNull();
  await navigateToThread(router, original);
  expect(chatElement(screen.container, original)).toBeNull();
});
