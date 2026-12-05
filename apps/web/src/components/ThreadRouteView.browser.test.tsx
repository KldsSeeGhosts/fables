import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useParams,
  type AnyRouter,
} from "@tanstack/react-router";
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
  hiddenKeysAtom: undefined as unknown as Atom.Writable<ReadonlySet<string>, ReadonlySet<string>>,
}));

function setup() {
  live.captains = [];
  live.shells = new Map();
  live.shortcuts = [];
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

it("follows a live rollover on a plain route and allows explicit navigation back", async () => {
  setup();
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

it("reuses one direct chat view across Duet switches without hidden pooled trees", async () => {
  setup();
  live.captains = [makeCaptain(original), makeCaptain(replacement)];
  const { router, screen: rendered } = await renderThreadRouter(original);
  await using screen = rendered;
  await expect.element(screen.getByText(original, { exact: true })).toBeVisible();
  const firstElement = chatElement(screen.container, original);
  expect(firstElement).not.toBeNull();
  expect(screen.container.querySelectorAll("[data-thread-id]")).toHaveLength(1);

  await navigateToThread(router, replacement);
  await expect.element(screen.getByText(replacement, { exact: true })).toBeVisible();
  const replacementElement = chatElement(screen.container, replacement);
  expect(replacementElement).toBe(firstElement);
  expect(screen.container.querySelectorAll("[data-thread-id]")).toHaveLength(1);
  expect(screen.container.querySelector("[data-duet-activity-entry]")).toBeNull();
  expect(screen.container.querySelector("[inert]")).toBeNull();
  expect((replacementElement as HTMLElement).dataset.paneVisible).toBe("true");
  expect((replacementElement as HTMLElement).dataset.paneFocused).toBe("true");

  await screen.getByRole("textbox", { name: "Draft" }).click();
  await userEvent.keyboard("x");
  expect(live.shortcuts).toEqual([replacement]);

  await navigateToThread(router, original);
  await expect.element(screen.getByText(original, { exact: true })).toBeVisible();
  expect(chatElement(screen.container, original)).toBe(firstElement);
  expect(screen.container.querySelectorAll("[data-thread-id]")).toHaveLength(1);
});

it("unmounts the direct chat when its shell is deleted", async () => {
  setup();
  live.captains = [makeCaptain(original)];
  const { screen: rendered } = await renderThreadRouter(original);
  await using screen = rendered;
  await expect.element(screen.getByText(original, { exact: true })).toBeVisible();

  await act(() => {
    live.shells.set(original, {
      deletedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
    });
    notifyLive();
  });

  expect(chatElement(screen.container, original)).toBeNull();
  expect(screen.container.querySelector("[data-thread-id]")).toBeNull();
});

it("does not render a Duet blocked by the tag filter", async () => {
  setup();
  live.captains = [makeCaptain(original)];
  const { screen: rendered } = await renderThreadRouter(original);
  await using screen = rendered;
  await expect.element(screen.getByText(original, { exact: true })).toBeVisible();

  await act(() =>
    appAtomRegistry.set(
      live.hiddenKeysAtom,
      new Set([threadKey(scopeThreadRef(environmentId, original))]),
    ),
  );

  expect(chatElement(screen.container, original)).toBeNull();
  expect(screen.container.querySelector("[data-thread-id]")).toBeNull();
});
