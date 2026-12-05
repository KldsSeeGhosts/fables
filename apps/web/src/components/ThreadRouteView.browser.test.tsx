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
import { CaptainId, EnvironmentId, ThreadId, type Captain } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";
import { ThreadRouteView } from "./ThreadRouteView";

const live = vi.hoisted(() => ({
  captain: undefined as Captain | undefined,
  shells: new Map<
    string,
    { readonly deletedAt: string | null; readonly archivedAt: string | null }
  >(),
  unreachable: false,
  phase: "connected",
  listeners: new Set<() => void>(),
  phaseAtom: undefined as unknown as Atom.Writable<
    EnvironmentConnectionPhase | undefined,
    EnvironmentConnectionPhase | undefined
  >,
  unreachableAtom: undefined as unknown as Atom.Atom<boolean>,
}));

function resetLive() {
  live.captain = undefined;
  live.shells = new Map();
  live.unreachable = false;
  live.phase = "connected";
  live.phaseAtom = Atom.make<EnvironmentConnectionPhase | undefined>("connected");
  live.unreachableAtom = Atom.make(false);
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
  const read = () => live.captain;
  const useLive = () => useSyncExternalStore(subscribe, read, read);
  return {
    ...(await original()),
    useCaptain: (ref) => {
      const captain = useLive();
      return captain?.primaryThreadId === ref?.threadId ? captain : undefined;
    },
    useCaptainPrimaryReplacement: (ref) => {
      const captain = useLive();
      return ref !== null && captain?.earlierThreadIds.includes(ref.threadId)
        ? captain.primaryThreadId
        : undefined;
    },
  };
});

vi.mock(import("./ChatView"), async () => {
  const { useLayoutPane } = await import("../layout/layoutPaneContext");
  return {
    default: (props) => {
      const pane = useLayoutPane();
      return (
        <div
          data-thread-id={props.threadId}
          data-pane-visible={pane.visible ? "true" : "false"}
          data-pane-focused={pane.focused ? "true" : "false"}
        >
          <p>{props.threadId}</p>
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
    id: CaptainId.make("maria"),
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
  live.captain = captain;
  const { router, screen } = await renderThreadRouter(original);
  await expect.element(screen.getByText(original, { exact: true })).toBeVisible();

  await act(() => {
    live.captain = { ...captain, primaryThreadId: replacement, earlierThreadIds: [original] };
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
  await screen.unmount();
});

it("keeps up to six Duets with inactive entries inert and their pane context quiet", async () => {
  resetLive();
  const names = ["atlas", "nova", "sage", "echo", "ye", "chorus", "scout"].map((name) =>
    ThreadId.make(`captain:${name}:0`),
  );
  const { router, screen } = await renderThreadRouter(names[0]!);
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
  await screen.unmount();
});

it("evicts a pooled Duet when its thread is deleted or its environment disconnects", async () => {
  resetLive();
  const first = ThreadId.make("captain:first:0");
  const second = ThreadId.make("captain:second:0");
  const { router, screen } = await renderThreadRouter(first);
  await navigateToThread(router, second);
  expect(chatElement(screen.container, first)).not.toBeNull();

  await act(() => {
    live.shells.set(first, { deletedAt: "2026-01-01T00:00:00.000Z", archivedAt: null });
    notifyLive();
  });
  await vi.waitFor(() => expect(chatElement(screen.container, first)).toBeNull());
  expect(chatElement(screen.container, second)).not.toBeNull();

  await act(() => {
    appAtomRegistry.set(live.phaseAtom, "reconnecting");
    live.captain = makeCaptain(second);
    live.shells.set(second, { deletedAt: null, archivedAt: null });
    notifyLive();
  });
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-duet-activity-entry]")).toBeNull(),
  );
  expect(chatElement(screen.container, second)).not.toBeNull();
  await screen.unmount();
});
