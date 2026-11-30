import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import "~/index.css";

import {
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  CaptainId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type Captain,
  type AuthSessionState,
  type ScopedThreadRef,
  type ThreadPullRequestLink,
  type VcsRef,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const SCRATCH_ROOT = "/home/user/.t3/scratch";

const state = vi.hoisted(() => ({
  workspaceRoot: "",
  folder: "",
  pullRequests: [] as unknown[],
  configLoaded: true,
  hasServerThread: true,
  statusAtom: null as unknown,
  refsAtom: null as unknown,
  captain: undefined as unknown,
  captainConnection: "connected" as "connected" | "offline",
}));

vi.mock(import("../../state/environments"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useEnvironment: ((environmentId: Parameters<typeof actual.useEnvironment>[0]) => {
      const environment = actual.useEnvironment(environmentId);
      return state.captain
        ? { ...environment, connection: { phase: state.captainConnection } }
        : environment;
    }) as never,
  };
});
vi.mock(import("../../state/query"), async (importOriginal) => {
  const actual = await importOriginal();
  const { serverEnvironment } = await import("../../state/server");
  return {
    ...actual,
    useEnvironmentQuery: ((...args: Parameters<typeof actual.useEnvironmentQuery>) => {
      const result = actual.useEnvironmentQuery(...args);
      if (!state.captain) return result;
      if (
        args[0] ===
        serverEnvironment.scheduledTasksLive({ environmentId: threadRef.environmentId, input: {} })
      ) {
        return { ...result, data: { tasks: [] }, error: null, isSuccess: true };
      }
      if (
        args[0] ===
        serverEnvironment.captainContinuityLive({
          environmentId: threadRef.environmentId,
          input: { captainId: captain.id },
        })
      ) {
        return {
          ...result,
          isSuccess: true,
          data: {
            summary: {
              captainId: captain.id,
              documents: [],
              memoryCount: 2,
              essentialMemoryCount: 0,
            },
          },
        };
      }
      return result;
    }) as never,
  };
});
vi.mock(import("../captains/useCaptain"), async (importOriginal) => ({
  ...(await importOriginal()),
  useCaptain: (() => state.captain) as never,
}));

// The read of t3.json is a cache: a re-read is the only way to see what is on disk now.
const t3File = vi.hoisted(() => ({
  disk: "",
  cached: "",
  listeners: new Set<() => void>(),
}));

vi.mock(import("~/components/files/projectFilesQueryState"), async (importOriginal) => {
  const actual = await importOriginal();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    useProjectFileQuery: ((_environmentId: unknown, _cwd: string, relativePath: string | null) => {
      const contents = useSyncExternalStore(
        (listener) => {
          t3File.listeners.add(listener);
          return () => t3File.listeners.delete(listener);
        },
        () => t3File.cached,
      );
      const refresh = () => {
        t3File.cached = t3File.disk;
        for (const listener of t3File.listeners) listener();
      };
      const data =
        relativePath === "t3.json" && contents !== ""
          ? { relativePath, contents, byteLength: contents.length, truncated: false }
          : null;
      return {
        data,
        error: null,
        isPending: false,
        readError: null,
        isNotFile: false,
        isFile: data !== null,
        refresh,
      };
    }) as never,
  };
});

vi.mock(import("~/state/entities"), async (importOriginal) => {
  const threadShell = (ref: unknown) =>
    ref === null || !state.hasServerThread
      ? null
      : {
          id: "thread",
          environmentId: "environment",
          projectId: "project",
          worktreePath: state.folder,
          branch: null,
          runtime: null,
          pullRequests: state.pullRequests,
        };
  return {
    ...(await importOriginal()),
    useProject: ((ref: unknown) =>
      ref === null
        ? null
        : {
            id: "project",
            environmentId: "environment",
            title: state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain",
            workspaceRoot: state.workspaceRoot,
            scripts: [],
          }) as never,
    useProjects: (() => []) as never,
    useQuietThreadShell: threadShell as never,
    readThreadShell: threadShell as never,
    useServerConfigs: (() =>
      new Map(
        state.configLoaded
          ? [
              [
                EnvironmentId.make("environment"),
                {
                  scratchWorkspaceRoot: SCRATCH_ROOT,
                  environment: { capabilities: { pullRequests: true } },
                },
              ],
            ]
          : [],
      )) as never,
  };
});
vi.mock(import("~/state/session"), async (importOriginal) => {
  const actual = await importOriginal();
  const session = Atom.make(
    AsyncResult.success({
      authenticated: true,
      scopes: [AuthSourceControlWriteScope, AuthOrchestrationReadScope],
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["bearer-access-token"],
        sessionCookieName: "t3_session",
      },
    } as const satisfies AuthSessionState),
  );
  return {
    ...actual,
    useEnvironmentScope: (id, scope) => {
      const allowed = actual.useEnvironmentScope(id, scope);
      return allowed || (Boolean(state.captain) && scope === AuthOrchestrationReadScope);
    },
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: (() => session) as never,
    },
  };
});
// Neither folder is a repository by default, which is what the server reports for both.
vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  const notARepo = Atom.make(
    AsyncResult.success({
      isRepo: false,
      hasPrimaryRemote: false,
      isDefaultRef: false,
      refName: null,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: false,
      aheadCount: 0,
      behindCount: 0,
      aheadOfDefaultCount: 0,
      pr: null,
    }),
  );
  return {
    ...actual,
    vcsEnvironment: {
      ...actual.vcsEnvironment,
      status: (() => state.statusAtom ?? notARepo) as never,
      listRefs: (() => state.refsAtom) as never,
      refreshLocalStatusForPicker: {
        ...actual.vcsEnvironment.refreshLocalStatusForPicker,
        run: () => Effect.void,
      } as never,
      switchRef: {
        ...actual.vcsEnvironment.switchRef,
        run: (_registry: unknown, target: { input: { refName: string } }) =>
          Effect.succeed({ refName: target.input.refName }),
      } as never,
    },
  };
});

import { render } from "../../../test/render";
import { setAppearanceMode, setTheme } from "../../hooks/useTheme";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { CaptainHeaderTitleMenu } from "./CaptainHeaderHero";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsPanel } from "./ThreadDetailsPanel";
import { THREAD_DETAILS_CARD_GAP } from "./threadDetailsCardLayout";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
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
  createdAt: "2026-11-24T00:00:00.000Z",
  updatedAt: "2026-11-24T00:00:00.000Z",
  archivedAt: null,
} satisfies Captain;
const container = { width: 1200, height: 800 };
const placement = {
  x: 928 - THREAD_DETAILS_CARD_GAP,
  y: 0,
  right: THREAD_DETAILS_CARD_GAP,
  width: 272,
  height: 400,
} as const;
const linkedPullRequest: ThreadPullRequestLink = {
  host: "github.com",
  repository: "pingdotgg/t3code",
  number: 27513,
  url: "https://github.com/pingdotgg/t3code/pull/27513",
  source: "manual",
  linkedAt: "2026-10-30T00:00:00.000Z",
  snapshot: null,
  stack: null,
};

function setup(input: {
  workspaceRoot: string;
  folder: string;
  pullRequests?: ThreadPullRequestLink[];
  configLoaded?: boolean;
  hasServerThread?: boolean;
  repo?: { currentBranch: string; refs: readonly VcsRef[] };
  draftId?: DraftId;
}) {
  state.configLoaded = input.configLoaded ?? true;
  state.workspaceRoot = input.workspaceRoot;
  state.folder = input.folder;
  state.pullRequests = input.pullRequests ?? [];
  state.hasServerThread = input.hasServerThread ?? true;
  state.statusAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          isRepo: true,
          hasPrimaryRemote: true,
          isDefaultRef: false,
          refName: input.repo.currentBranch,
          hasWorkingTreeChanges: false,
          workingTree: { rootPath: input.workspaceRoot, files: [], insertions: 0, deletions: 0 },
          hasUpstream: false,
          aheadCount: 0,
          behindCount: 0,
          aheadOfDefaultCount: 0,
          pr: null,
        }),
      )
    : null;
  state.refsAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          refs: input.repo.refs,
          isRepo: true,
          hasPrimaryRemote: true,
          nextCursor: null,
          totalCount: input.repo.refs.length,
        }),
      )
    : null;
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => {
      if (input.draftId) useComposerDraftStore.getState().clearDraftThread(input.draftId);
      anchor.remove();
    },
  };
}

const longHostName = "persistent-builder-with-a-very-long-hostname.internal.example.com";
const machines = (["This Mac", longHostName] as const).map((label, index) => ({
  environmentId: EnvironmentId.make(index === 0 ? "environment" : "other"),
  projectId: ProjectId.make("project"),
  label,
  isPrimary: index === 0,
  machine: "server" as const,
  ...(index === 0
    ? {}
    : {
        lifetimeDescriptor: {
          executionLifetime: "boot-service" as const,
          platform: { os: "linux" as const, arch: "arm64" as const },
        },
      }),
}));

function Panel({
  fixture,
  draftId,
  draftEnvMode,
  worktreePath,
  isGitRepo = false,
  offersWorkspaceModes = false,
  forceNewWorktree = false,
  onMachines = false,
  inline = true,
  withScripts = false,
}: {
  fixture: ReturnType<typeof setup>;
  draftId?: DraftId;
  /** Renders an unsent draft in this mode instead of a started thread. */
  draftEnvMode?: "local" | "worktree";
  worktreePath?: string | null;
  isGitRepo?: boolean;
  offersWorkspaceModes?: boolean;
  forceNewWorktree?: boolean;
  onMachines?: boolean;
  inline?: boolean;
  withScripts?: boolean;
}) {
  const noop = () => {};
  const scriptResult = async () => ({ ok: true }) as never;
  return (
    <ChatCanvasContext
      value={{
        container,
        lane: { padding: 48, minChatWidth: 640 },
        layout: resolveChatCanvasLayout({ container, preview: null }),
        previewKey: null,
        measureDetailsCard: noop,
        detailsCardTopInset: 0,
        preferredDetailsCard: placement,
        detailsCardPlacement: inline ? placement : null,
      }}
    >
      <ThreadDetailsPanel
        anchor={fixture.anchor}
        handle={fixture.handle}
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        projectId={ProjectId.make("project")}
        {...(draftId ? { draftId } : {})}
        composerDraftTarget={draftId ?? threadRef}
        worktreePath={
          worktreePath !== undefined
            ? worktreePath
            : draftEnvMode === undefined
              ? state.folder
              : null
        }
        isServerThread={draftEnvMode === undefined}
        activeProjectName={state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain"}
        activeProjectScripts={withScripts ? [] : undefined}
        preferredScriptId={null}
        keybindings={[]}
        availableEditors={[]}
        showOpenInPicker={false}
        openInShortcutEnabled={false}
        gitCwd={state.folder}
        workspaceMutationId={null}
        isGitRepo={isGitRepo}
        offersWorkspaceModes={offersWorkspaceModes}
        forceNewWorktree={forceNewWorktree}
        envLocked={draftEnvMode === undefined}
        availableEnvironments={onMachines ? machines : []}
        {...(onMachines ? { onEnvironmentChange: noop } : {})}
        onEnvModeChange={noop}
        envMode={draftEnvMode ?? "local"}
        startFromOrigin={false}
        onStartFromOriginChange={noop}
        onComposerFocusRequest={noop}
        onRunProjectScript={noop}
        onAddProjectScript={scriptResult}
        onUpdateProjectScript={scriptResult}
        onDeleteProjectScript={scriptResult}
        usage={{
          providerInstanceId: null,
          model: null,
          providers: [],
          sources: [],
          contextWindow: null,
        }}
        taskList={null}
      />
    </ChatCanvasContext>
  );
}

it.each([
  ["light", "inline"],
  ["light", "popover"],
  ["dark", "inline"],
  ["dark", "popover"],
] as const)(
  "matches the Duet menu and paints a workspace tray in %s %s",
  async (mode, placement) => {
    setTheme("ksg-salon");
    setAppearanceMode(mode);
    try {
      using fixture = setup({ workspaceRoot: "/work/plain", folder: "/work/plain" });
      useRightPanelStore.getState().setThreadPanelOpen(threadRef, placement, true);
      await using screen = await render(
        <>
          <CaptainHeaderTitleMenu
            captain={captain}
            threadRef={{
              environmentId: threadRef.environmentId,
              threadId: captain.primaryThreadId,
            }}
            layoutTabId={null}
            onOpenThread={() => {}}
            onContextMenu={() => {}}
          />
          <Panel fixture={fixture} inline={placement === "inline"} />
        </>,
      );
      const panel = page.getByRole(placement === "inline" ? "region" : "dialog", {
        name: "Thread details",
      });
      await expect.element(panel).toBeVisible();
      const surface =
        placement === "inline"
          ? panel.element()
          : panel.element().querySelector('[data-thread-details-panel="popover"]')!;
      const { background, border, boxShadow } = getComputedStyle(surface);
      const workspace = panel.getByRole("region", { name: "Workspace" });
      const trayBackground = getComputedStyle(workspace.element()).backgroundColor;

      await screen.getByRole("button", { name: "Duet menu for Maria" }).click();
      const menu = page.getByRole("menu");
      await expect.element(menu).toBeVisible();
      const menuStyle = getComputedStyle(menu.element());
      expect(background).toBe(menuStyle.background);
      expect(border).toBe(menuStyle.border);
      expect(boxShadow).toBe(menuStyle.boxShadow);
      expect(trayBackground).not.toBe("rgba(0, 0, 0, 0)");
      expect(background).not.toContain(trayBackground);
    } finally {
      setTheme("system");
      setAppearanceMode("system");
    }
  },
);

it("offers no git controls in a No project thread, but shows its linked pull request", async () => {
  using fixture = setup({
    workspaceRoot: SCRATCH_ROOT,
    folder: `${SCRATCH_ROOT}/thread`,
    pullRequests: [linkedPullRequest],
  });
  await using _screen = await render(<Panel fixture={fixture} />);
  await expect.element(page.getByText("#27513")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Initialize Git" }))
    .not.toBeInTheDocument();
});

it("shows Current checkout where no worktree can come from, even when New worktree is the default", async () => {
  using fixture = setup({ workspaceRoot: SCRATCH_ROOT, folder: SCRATCH_ROOT });
  await using _screen = await render(<Panel fixture={fixture} draftEnvMode="worktree" />);
  await expect.element(page.getByRole("region", { name: "Workspace" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /New worktree/ })).not.toBeInTheDocument();
});

it("offers only machines where no worktree can come from and several machines exist", async () => {
  using fixture = setup({ workspaceRoot: SCRATCH_ROOT, folder: SCRATCH_ROOT });
  await using _screen = await render(
    <Panel fixture={fixture} draftEnvMode="worktree" onMachines />,
  );
  const trigger = page.getByRole("button", { name: /^Run on:/ });
  (trigger.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  await expect.element(page.getByText("Run on")).toBeVisible();
  const host = page.getByRole("menuitemradio", {
    name: /persistent-builder.*Runs as a service on Linux arm64/,
  });
  await expect.element(host).toHaveFocus();
  const label = host.getByText(longHostName, { exact: true }).element();
  expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
  await expect.element(page.getByText("New worktree")).not.toBeInTheDocument();
});

it("shows a linked pull request in a folder that is not a git repository", async () => {
  using fixture = setup({
    workspaceRoot: "/work/plain",
    folder: "/work/plain",
    pullRequests: [linkedPullRequest],
  });
  await using _screen = await render(<Panel fixture={fixture} />);
  await expect.element(page.getByRole("region", { name: "Workspace" })).toBeVisible();
  await expect.element(page.getByText("#27513")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Initialize Git" })).toBeVisible();
});

it("offers no Initialize Git before the server config says where No project lives", async () => {
  using fixture = setup({
    workspaceRoot: SCRATCH_ROOT,
    folder: `${SCRATCH_ROOT}/thread`,
    configLoaded: false,
  });
  await using _screen = await render(<Panel fixture={fixture} />);
  await expect.element(page.getByRole("region", { name: "Workspace" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Initialize Git" }))
    .not.toBeInTheDocument();
});

it("lists the t3.json actions on disk when the actions menu opens again after the file changed", async () => {
  using fixture = setup({ workspaceRoot: "/work/plain", folder: "/work/plain" });
  const t3Json = (name: string) =>
    JSON.stringify({ scripts: [{ name, command: `npm run dev -- --port ${name.slice(-4)}` }] });
  t3File.disk = t3Json("Dev 4100");
  t3File.cached = t3File.disk;
  await using _screen = await render(<Panel fixture={fixture} withScripts />);

  const chooser = page.getByRole("button", { name: "Project actions" });
  await chooser.click();
  await expect.element(page.getByRole("menuitem", { name: /Dev 4100/ })).toBeVisible();
  await chooser.click();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();

  // A setup hook rewrites this checkout's t3.json outside Fables.
  t3File.disk = t3Json("Dev 4200");

  await chooser.click();
  await expect.element(page.getByRole("menuitem", { name: /Dev 4200/ })).toBeVisible();
});

it("updates the draft base branch instead of checking out a previous worktree when forceNewWorktree is set", async () => {
  const worktreePath = "/work/repo/.t3/worktrees/prev";
  const draftId = DraftId.make("multi-model-draft");
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: worktreePath,
    hasServerThread: false,
    repo: {
      currentBranch: "t3/previous",
      refs: [
        { name: "t3/previous", current: true, isDefault: false, worktreePath },
        { name: "feature", current: false, isDefault: false, worktreePath: null },
        { name: "main", current: false, isDefault: true, worktreePath: "/work/repo" },
      ],
    },
    draftId,
  });
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(
    scopeProjectRef(threadRef.environmentId, ProjectId.make("project")),
    draftId,
  );
  store.setDraftThreadContext(draftId, {
    branch: "t3/previous",
    worktreePath,
    envMode: "worktree",
  });

  await using _screen = await render(
    <Panel
      fixture={fixture}
      draftId={draftId}
      draftEnvMode="worktree"
      worktreePath={worktreePath}
      isGitRepo
      offersWorkspaceModes
      forceNewWorktree
    />,
  );

  const branchTrigger = page.getByRole("combobox", { name: /^Branch:/ });
  await expect.element(branchTrigger).toHaveAccessibleName("Branch: From t3/previous");
  await branchTrigger.click();
  await page.getByRole("option", { name: "feature", exact: true }).click();

  await expect.element(branchTrigger).toHaveAccessibleName("Branch: From feature");
  expect(useComposerDraftStore.getState().getDraftSession(draftId)).toMatchObject({
    branch: "feature",
    worktreePath: null,
    envMode: "worktree",
  });
});

it("puts the Duet profile above the conversation cards with its documents and automations", async () => {
  using fixture = setup({ workspaceRoot: "/work/plain", folder: "/work/plain" });
  state.captain = captain;
  try {
    await using _screen = await render(<Panel fixture={fixture} />);
    const profile = page.getByRole("region", { name: "Duet profile" });
    await expect.element(profile).toBeVisible();
    await expect.element(profile.getByRole("heading", { name: "Maria" })).toBeVisible();
    await expect.element(profile.getByText("Coordinator")).toBeVisible();
    await expect.element(profile.getByText("2 memories")).toBeVisible();
    for (const name of ["Instructions", "Notes", "Memories", "Digest"]) {
      await expect
        .element(profile.getByRole("button", { name: new RegExp(`^${name}`) }))
        .toBeVisible();
    }
    await expect
      .element(profile.getByText("Nothing scheduled for this conversation.", { exact: false }))
      .toBeVisible();
    // The profile lists the automations, so no separate Automations card repeats them.
    await expect.element(page.getByRole("region", { name: "Automations" })).not.toBeInTheDocument();

    await profile.getByRole("button", { name: /^Notes/ }).click();
    await expect.element(page.getByRole("dialog", { name: "Edit Duet" })).toBeVisible();
  } finally {
    state.captain = undefined;
  }
});

it("keeps the last known profile visible offline without offering writes or live counts", async () => {
  using fixture = setup({ workspaceRoot: "/work/plain", folder: "/work/plain" });
  state.captain = captain;
  state.captainConnection = "offline";
  try {
    await using _screen = await render(<Panel fixture={fixture} />);
    const profile = page.getByRole("region", { name: "Duet profile" });
    await expect.element(profile.getByRole("heading", { name: "Maria" })).toBeVisible();
    await expect.element(profile.getByText("Offline", { exact: true })).toBeVisible();
    await expect.element(profile.getByRole("button", { name: "Customize Duet" })).toBeDisabled();
    await expect.element(profile.getByRole("button", { name: /^Notes/ })).toBeDisabled();
    await expect.element(profile.getByText("Scheduled tasks are unavailable.")).toBeVisible();
    await expect.element(profile.getByText("2 memories")).not.toBeInTheDocument();
  } finally {
    state.captain = undefined;
    state.captainConnection = "connected";
  }
});

it("shows no Duet profile in a regular thread", async () => {
  using fixture = setup({ workspaceRoot: "/work/plain", folder: "/work/plain" });
  await using _screen = await render(<Panel fixture={fixture} />);
  await expect.element(page.getByRole("region", { name: "Thread details" })).toBeVisible();
  await expect.element(page.getByRole("region", { name: "Duet profile" })).not.toBeInTheDocument();
});
