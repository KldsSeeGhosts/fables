import "~/index.css";

import {
  AuthOrchestrationReadScope,
  CaptainId,
  EnvironmentId,
  ThreadId,
  type Captain,
  type CaptainSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  captains: null as unknown,
  connection: "connected" as "connected" | "offline",
  lineageThreadIds: [] as string[],
}));

vi.mock(import("./useCaptain"), async (importOriginal) => ({
  ...(await importOriginal()),
  useCaptains: (() => ({
    data: state.captains,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: state.captains !== null,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: (() => ({ connection: { phase: state.connection } })) as never,
}));
vi.mock(import("../../state/session"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useEnvironmentScope: ((id, scope) =>
      scope === AuthOrchestrationReadScope ||
      actual.useEnvironmentScope(id, scope)) as typeof actual.useEnvironmentScope,
  };
});
vi.mock(import("../../state/query"), async (importOriginal) => {
  const actual = await importOriginal();
  const { serverEnvironment } = await import("../../state/server");
  return {
    ...actual,
    useEnvironmentQuery: ((...args: Parameters<typeof actual.useEnvironmentQuery>) => {
      const result = actual.useEnvironmentQuery(...args);
      if (args[0] === null) return result;
      if (args[0] === serverEnvironment.scheduledTasksLive({ environmentId, input: {} })) {
        return { ...result, data: { tasks: [] }, error: null, isSuccess: true };
      }
      if (
        args[0] ===
        serverEnvironment.captainContinuityLive({ environmentId, input: { captainId: duet.id } })
      ) {
        return {
          ...result,
          isSuccess: true,
          data: {
            summary: { captainId: duet.id, documents: [], memoryCount: 2, essentialMemoryCount: 0 },
          },
        };
      }
      return result;
    }) as never,
  };
});
// Lineage has its own suite; here it only has to be scoped to the viewed conversation.
vi.mock(import("../chat/ThreadRelationshipsControl"), async (importOriginal) => {
  const { createElement } = await import("react");
  return {
    ...(await importOriginal()),
    ThreadRelationshipsPanel: (({ threadId }: { threadId: string }) => {
      state.lineageThreadIds.push(threadId);
      return createElement("section", { "aria-label": "Lineage" }, threadId);
    }) as never,
  };
});
vi.mock(import("./CaptainTasksDrawer"), async () => {
  const { createElement } = await import("react");
  return {
    CaptainTasksDrawer: (({ onBack }: { onBack?: () => void }) =>
      createElement(
        "section",
        { "aria-label": "Tasks drawer" },
        createElement("button", { type: "button", onClick: onBack }, "Back to profile"),
      )) as never,
  };
});

import { render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { duetSidebarModelHostAtom, duetSidebarViewAtom } from "./captainBriefTab";
import { DuetSidebar } from "./DuetSidebar";

const environmentId = EnvironmentId.make("environment");
const duet = {
  id: CaptainId.make("maria"),
  primaryThreadId: ThreadId.make("captain:maria:2"),
  earlierThreadIds: [ThreadId.make("captain:maria:1")],
  name: "Maria",
  role: "Coordinator",
  instructions: "",
  avatar: { preset: "compass", color: "violet" },
  scopedProjectIds: [],
  reportPolicy: "context",
  coordinatorOnly: false,
  kind: "duet",
  createdAt: "2026-11-24T00:00:00.000Z",
  updatedAt: "2026-11-24T00:00:00.000Z",
  archivedAt: null,
} satisfies Captain;
const chorus = {
  ...duet,
  id: CaptainId.make("fleet"),
  primaryThreadId: ThreadId.make("captain:fleet:0"),
  earlierThreadIds: [],
  name: "Fleet",
  kind: "chorus",
} satisfies Captain;

function snapshot(...captains: Captain[]) {
  return { captains, documents: [], memories: [] } as unknown as CaptainSnapshot;
}

function setup(threadId: ThreadId, captains: Captain[] = [duet, chorus]) {
  const threadRef: ScopedThreadRef = { environmentId, threadId };
  state.captains = snapshot(...captains);
  state.lineageThreadIds = [];
  appAtomRegistry.set(duetSidebarViewAtom(threadRef), "profile");
  return {
    threadRef,
    [Symbol.dispose]: () => {
      state.captains = null;
      state.connection = "connected";
    },
  };
}

it("opens on the current Duet's profile with documents, schedules and its lineage", async () => {
  using fixture = setup(duet.primaryThreadId);
  await using _screen = await render(
    <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />,
  );
  const profile = page.getByRole("region", { name: "Duet profile" });
  await expect.element(profile.getByRole("heading", { name: "Maria" })).toBeVisible();
  await expect.element(profile.getByText("Coordinator")).toBeVisible();
  await expect.element(profile.getByText("2 memories")).toBeVisible();
  for (const name of ["Tasks", "Instructions", "Notes", "Memories", "Digest"]) {
    await expect
      .element(profile.getByRole("button", { name: new RegExp(`^${name}`) }))
      .toBeVisible();
  }
  await expect
    .element(profile.getByText("Nothing scheduled for this conversation.", { exact: false }))
    .toBeVisible();
  await expect.element(profile.getByRole("region", { name: "Lineage" })).toBeVisible();
  expect(new Set(state.lineageThreadIds)).toEqual(new Set([duet.primaryThreadId]));
  // The composer's controls portal into the profile only for the current conversation.
  await vi.waitFor(() =>
    expect(appAtomRegistry.get(duetSidebarModelHostAtom(fixture.threadRef))).toBeInstanceOf(
      HTMLDivElement,
    ),
  );

  await profile.getByRole("button", { name: /^Notes/ }).click();
  await expect.element(page.getByRole("dialog", { name: "Edit Duet" })).toBeVisible();
});

it("navigates to Tasks inside the sidebar and back to the profile", async () => {
  using fixture = setup(duet.primaryThreadId);
  await using _screen = await render(
    <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />,
  );
  await page
    .getByRole("region", { name: "Duet profile" })
    .getByRole("button", { name: /^Tasks/ })
    .click();
  await expect.element(page.getByRole("region", { name: "Tasks drawer" })).toBeVisible();
  await expect.element(page.getByRole("region", { name: "Duet profile" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Back to profile" }).click();
  await expect.element(page.getByRole("region", { name: "Duet profile" })).toBeVisible();
});

it("names a Chorus as a Chorus", async () => {
  using fixture = setup(chorus.primaryThreadId);
  await using _screen = await render(
    <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />,
  );
  const profile = page.getByRole("region", { name: "Chorus profile" });
  await expect.element(profile.getByRole("heading", { name: "Fleet" })).toBeVisible();
  await expect.element(profile.getByRole("button", { name: "Customize Chorus" })).toBeVisible();
  await expect.element(page.getByRole("region", { name: "Duet profile" })).not.toBeInTheDocument();
});

it("shows an earlier conversation's Duet, its own lineage and no live composer controls", async () => {
  const earlier = duet.earlierThreadIds[0]!;
  using fixture = setup(earlier);
  await using _screen = await render(
    <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />,
  );
  const profile = page.getByRole("region", { name: "Duet profile" });
  await expect.element(profile.getByRole("heading", { name: "Maria" })).toBeVisible();
  await expect.element(profile.getByText("Earlier conversation", { exact: true })).toBeVisible();
  expect(new Set(state.lineageThreadIds)).toEqual(new Set([earlier]));
  expect(document.querySelector("[data-duet-model-host]")).toBeNull();
  expect(appAtomRegistry.get(duetSidebarModelHostAtom(fixture.threadRef))).toBeNull();
});

it("keeps the last known profile offline without writes or live counts", async () => {
  using fixture = setup(duet.primaryThreadId);
  state.connection = "offline";
  await using _screen = await render(
    <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />,
  );
  const profile = page.getByRole("region", { name: "Duet profile" });
  await expect.element(profile.getByRole("heading", { name: "Maria" })).toBeVisible();
  await expect.element(profile.getByText("Offline", { exact: true })).toBeVisible();
  await expect.element(profile.getByRole("button", { name: "Customize Duet" })).toBeDisabled();
  await expect.element(profile.getByRole("button", { name: /^Notes/ })).toBeDisabled();
  await expect.element(profile.getByText("Scheduled tasks are unavailable.")).toBeVisible();
  await expect.element(profile.getByText("2 memories")).not.toBeInTheDocument();
});

it("explains a conversation that has no Duet", async () => {
  using fixture = setup(ThreadId.make("captain:gone:0"));
  await using _screen = await render(
    <DuetSidebar threadRef={fixture.threadRef} onClose={() => {}} />,
  );
  await expect.element(page.getByText("This conversation has no Duet profile.")).toBeVisible();
});
