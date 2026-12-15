import { setDuetShellForTest } from "../../test/duetShell";
import {
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import { createModelCapabilities } from "@t3tools/shared/model";
import { injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AgentSessionImportProjectChangedError,
  CaptainId,
  type Captain,
  type CaptainPeerMessage,
  EnvironmentId,
  IssueTrackerKind,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2GetThreadProjectionError,
  NodeId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderUploadFeedbackError,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  type AgentSessionImportInput,
  type DeviceOpenInput,
  type DeviceServiceState,
  type IssueDetail,
  type IssueRef,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2ProviderThread,
  type ProviderUploadFeedbackInput,
  type PreviewOpenInput,
  type PreviewSessionSnapshot,
  type TerminalOpenInput,
  type TerminalSessionSnapshot,
  type ThreadIssueLink,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { useClosedViewStore } from "~/closedViewStore";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { openThreadDetails } from "~/components/chat/threadDetailsTab";
import { DraftId, readComposerDraftPrompt, useComposerDraftStore } from "~/composerDraftStore";
import { resetConfirmDialogForTests } from "~/confirmDialog";
import { selectThreadDiffPanelSelection, useDiffPanelStore } from "~/diffPanelStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode, setTheme } from "~/hooks/useTheme";
import stylesheet from "~/index.css?inline";
import { environmentContextRecord } from "~/lib/composerContextRecords";
import { startWorkspaceFocus } from "~/lib/workspaceFocus";
import { usePromptStashStore } from "~/promptStashStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { readableLayoutColumnShare, useLayoutStore } from "~/layout/layoutStore";
import {
  findLayoutChatForThread,
  findLayoutSurfaceTabs,
  selectFocusedTab,
  THREAD_TERMINAL_SURFACE_ID,
} from "~/layout/layoutModel";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "~/terminalUiStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { installChatRouteCommands } from "~/shortcuts/chatRouteCommands";
import { environmentThreadDetails } from "~/state/threads";
import { openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  CODEX_PROVIDER,
  answerAssetUrls,
  answerRpc,
  dispatchedCommands,
  emitThreadEvent,
  hasPendingAssetUrl,
  fakeDriver,
  installFakeEnvironment,
  isThreadSubscribed,
  rejectPendingCommand,
  runningSoloDelegation,
  assistantItem,
  threadWithHistory,
  threadWithQuestion,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, fakeTimers, render, stubGlobal } from "../../test/render";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return { calls, release, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

function discardStashAfterTest(): Disposable {
  return {
    [Symbol.dispose]() {
      for (const entry of usePromptStashStore.getState().entries) {
        usePromptStashStore.getState().takeEntry(entry.id);
      }
    },
  };
}

async function appViewport(width = 1400, height = 900) {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
}

function appContainer() {
  const container = document.createElement("div");
  container.style.cssText = "height: 100dvh; width: 100%;";
  return container;
}

it("opens a linked Linear issue from an inactive thread's sidebar badge", async () => {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const first = threadWithHistory("issue-first", 1);
  const linked = threadWithHistory("issue-linked", 1);
  const issueRef = {
    projectId: PROJECT_ID,
    tracker: IssueTrackerKind.make("linear"),
    host: "linear.app",
    scope: "WEB",
    key: "WEB-123",
  } satisfies IssueRef;
  const issue: ThreadIssueLink = {
    ...issueRef,
    url: "https://linear.app/example/issue/WEB-123/add-keyboard-support",
    source: "manual",
    linkedAt: "2026-01-01T00:00:00.000Z",
    displayKey: "#123",
    title: "Add keyboard support",
  };
  const completed = {
    ...issue,
    key: "WEB-124",
    displayKey: "WEB-124",
    url: "https://linear.app/example/issue/WEB-124/keep-tabs-visible",
    title: "Keep tabs visible",
  };
  const grouped = threadWithHistory("issue-grouped", 1);
  using _environment = installFakeEnvironment([
    first,
    {
      ...linked,
      issues: [issue],
      pullRequests: [
        {
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 124,
          url: "https://github.com/pingdotgg/t3code/pull/124",
          source: "manual",
          linkedAt: "2026-01-01T00:00:00.000Z",
          snapshot: null,
          stack: null,
        },
      ],
    },
    { ...grouped, issues: [completed, issue] },
  ]);
  const liveTitle = "Add keyboard shortcuts to the sidebar";
  using _detail = answerRpc(WS_METHODS.issuesDetail, (input: IssueRef) => {
    const isCompleted = input.key === completed.key;
    expect(input).toEqual({ ...issueRef, key: isCompleted ? completed.key : issue.key });
    return Effect.succeed({
      ...(isCompleted ? completed : issue),
      title: isCompleted ? completed.title : liveTitle,
      author: { login: "sam", name: null, avatarUrl: null },
      state: isCompleted
        ? { category: "closed", closeReason: "completed", name: "Done" }
        : { category: "open", name: "Open" },
      createdAt: issue.linkedAt,
      updatedAt: issue.linkedAt,
      closedAt: null,
      assignees: isCompleted
        ? []
        : ["Alex Chen", "Jules Park", "Maya Ito", "Kit Ross"].map((name) => ({
            login: name.split(" ")[0]!.toLowerCase(),
            name,
            avatarUrl: null,
          })),
      labels: [],
      commentCount: 3,
      projectTitle: "render",
      writable: false,
      capabilities: {
        create: false,
        edit: false,
        comment: false,
        labels: false,
        assignees: false,
        reactions: false,
        templates: false,
        linkedPullRequests: !isCompleted,
        events: false,
        search: false,
      },
      viewerPermissions: {
        setState: false,
        comment: false,
        edit: false,
        labels: false,
        assignees: false,
      },
      states: [],
      viewer: null,
      body: isCompleted
        ? ""
        : Array.from({ length: 40 }, (_, index) => `Reproduction step ${index + 1}`).join("\n\n"),
      comments: [],
      commentsCursor: null,
      events: [],
      linkedPullRequests: isCompleted
        ? []
        : [
            {
              repository: "pingdotgg/t3code",
              number: 124,
              url: "https://github.com/pingdotgg/t3code/pull/124",
              title: "Fix keyboard shortcuts",
              state: "open",
              isDraft: false,
              closesIssue: false,
            },
          ],
    } satisfies IssueDetail);
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  const successProbe = document.createElement("span");
  successProbe.style.color = "var(--success-foreground)";
  document.body.append(successProbe);
  using _successProbe = { [Symbol.dispose]: () => successProbe.remove() };
  const successColor = getComputedStyle(successProbe).color;
  const expectSuccessGlyph = (badgeElement: Element) => {
    const svg = badgeElement.querySelector("svg");
    expect(svg).not.toBeNull();
    const tone = svg!.parentElement!;
    expect(tone).toHaveClass(/text-success-foreground/);
    expect(getComputedStyle(tone).color).toBe(successColor);
    expect(svg!).toHaveAttribute("stroke", "currentColor");
    expect(getComputedStyle(svg!).color).toBe(successColor);
  };
  const badge = page.getByRole("button", {
    name: `Issue ${issue.displayKey}: ${issue.title}, Open`,
  });
  await expect.element(badge).toBeVisible();
  expectSuccessGlyph(badge.element());
  const groupedBadge = page.getByRole("button", { name: "2 linked issues" });
  // A bare count would read as the issue number of a single linked issue.
  await expect.element(groupedBadge).toHaveTextContent("+2");
  await vi.waitFor(() => expectSuccessGlyph(groupedBadge.element()));
  await userEvent.hover(badge);
  const issueName = `Issue ${issue.displayKey}: ${liveTitle}`;
  const previewLink = page.getByRole("link", { name: issueName });
  await userEvent.hover(previewLink);
  await expect.element(previewLink).toBeVisible();
  const contextMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  await act(() => previewLink.element().dispatchEvent(contextMenu));
  expect(contextMenu.defaultPrevented).toBe(false);
  await userEvent.click(badge);
  const issueRow = page
    .getByRole("region", { name: "Linked issues" })
    .getByRole("link", { name: issueName });
  await expect.element(issueRow.getByRole("img", { name: "Open" })).toBeVisible();
  await expect
    .element(
      issueRow.getByRole("img", {
        name: "Assignees: Alex Chen, Jules Park, Maya Ito, and Kit Ross",
      }),
    )
    .toBeVisible();
  await issueRow.getByRole("img", { name: /^Assignees:/ }).hover();
  await expect
    .element(page.getByText("Assignees: Alex Chen, Jules Park, Maya Ito, and Kit Ross"))
    .toBeVisible();
  await expect.element(issueRow.getByRole("img", { name: "3 comments" })).toBeVisible();
  await expect.element(issueRow.getByRole("img", { name: "Linear" })).toBeVisible();
  await expect.element(issueRow.getByText(issue.scope, { exact: true })).toBeVisible();
  await userEvent.click(issueRow);
  expect(router.history.location.pathname).toBe(`/${ENVIRONMENT_ID}/${linked.id}`);
  await expect.element(page.getByRole("heading", { name: liveTitle })).toBeVisible();
  const linkedPr = page.getByRole("button", { name: /Fix keyboard shortcuts/ });
  const issueScroller = () =>
    linkedPr.element().closest<HTMLElement>("[data-pull-request-summary-scroll]")!;
  await page.getByRole("button", { name: "Read more" }).click();
  const prRow = await linkedPr.findElement();
  await expect.element(page.getByText("Reproduction step 40", { exact: true })).toBeVisible();
  prRow.scrollIntoView({ block: "center" });
  const issueScrollTop = issueScroller().scrollTop;
  expect(issueScrollTop).toBeGreaterThan(0);
  await userEvent.click(linkedPr);
  await expect.element(linkedPr).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: issue.key, exact: true }));
  await vi.waitFor(() => expect(issueScroller().scrollTop).toBe(issueScrollTop));
  await act(() => {
    useRightPanelStore.getState().close(scopeThreadRef(ENVIRONMENT_ID, linked.id));
    openThreadDetails(scopeThreadRef(ENVIRONMENT_ID, linked.id));
  });
  await expect
    .element(
      page.getByRole("region", { name: "Thread details" }).getByRole("link", {
        name: issueName,
        exact: true,
      }),
    )
    .toBeVisible();
});

it("a machine chip stashed in one thread restores with its machine in another", async () => {
  using _stash = discardStashAfterTest();
  await using _viewport = await appViewport();
  const other = threadWithHistory("thread-stash-restore", 1);
  const asking = threadWithQuestion("thread-stash-question", "Which file should change?");
  using _environment = installFakeEnvironment([other, asking]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-stash-machine");
  const machine = environmentContextRecord(EnvironmentId.make("environment-build"), "Build box");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-stash-machine"),
  });
  drafts.setPrompt(draftId, "Deploy on ");
  drafts.addEnvironmentContexts(draftId, [machine]);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  const editor = page.getByTestId("composer-editor");
  const pressStashShortcut = async () => {
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  };
  await vi.waitFor(() => expect(editor.element().textContent).toContain("Deploy on"));
  // A draft can't stash until the shell snapshot lists its project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await pressStashShortcut();
  await vi.waitFor(() => expect(usePromptStashStore.getState().entries).toHaveLength(1));

  // An answer carries no machines, so an open question refuses the restore and keeps the entry.
  await router.navigate({ to: `/${ENVIRONMENT_ID}/${asking.id}` });
  await expect.element(page.getByText("Which file should change?")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: /^Stashed prompts/ }));
  await userEvent.click(page.getByRole("button", { name: /^Restore stashed prompt/ }));
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Stashed machines can't go in an answer"),
  );
  expect(usePromptStashStore.getState().entries).toHaveLength(1);

  await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await expect.element(page.getByText("Answer 0 for thread-stash-restore.")).toBeVisible();
  await pressStashShortcut();

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Deploy on"));
  expect(
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, other.id))
      ?.environmentContexts,
  ).toEqual([machine]);
  expect(
    useComposerDraftStore.getState().getComposerDraft(draftId)?.environmentContexts ?? [],
  ).toEqual([]);
});

it("a question that opens while a stashed file is checked keeps a machine stash", async () => {
  using _stash = discardStashAfterTest();
  await using _viewport = await appViewport();
  const thread = threadWithHistory("thread-stash-late-question", 1);
  const asking = threadWithQuestion("thread-stash-late-question", "Which file should change?");
  const [request] = asking.runtimeRequests ?? [];
  const question = asking.items.at(-1);
  if (!request || !question) throw new Error("threadWithQuestion has no question");
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  usePromptStashStore.getState().stashEntry({
    id: "stash-late-question",
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: "Deploy on ",
    attachments: [],
    files: [
      {
        id: "file-notes",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        attachmentId: "attachment-notes",
        environmentId: ENVIRONMENT_ID,
      },
    ],
    droppedImageNames: [],
    records: [environmentContextRecord(EnvironmentId.make("environment-build"), "Build box")],
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for thread-stash-late-question.")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: /^Stashed prompts/ }));
  await userEvent.click(page.getByRole("button", { name: /^Restore stashed prompt/ }));

  // The question opens while the restore still waits on the server's file check.
  await vi.waitFor(() => expect(hasPendingAssetUrl()).toBe(true));
  await emitThreadEvent(thread.id, { type: "turn-item.updated", payload: question });
  await emitThreadEvent(thread.id, { type: "runtime-request.updated", payload: request });
  await expect.element(page.getByText("Which file should change?")).toBeVisible();
  await answerAssetUrls();

  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Stashed machines can't go in an answer"),
  );
  expect(usePromptStashStore.getState().entries).toHaveLength(1);
});

it("imports Pi conversations through the environment RPC and can retry a changed project", async () => {
  await using _viewport = await appViewport();
  useLayoutStore.getState().reset();
  using _layout = { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
  using _environment = installFakeEnvironment([], { acceptCommands: true });
  const scan = vi.fn(() =>
    Effect.succeed({
      candidates: [
        {
          path: "/workspace/render",
          title: "Terminal sessions",
          projectId: PROJECT_ID,
          sources: ["claudeAgent", "codex", "pi"] as const,
          threadCount: 3,
          lastActiveAt: "2026-03-17T19:12:28.000Z",
          alreadyImported: true,
        },
      ],
      scannedAt: "2026-03-18T09:00:30.000Z",
    }),
  );
  let changed = true;
  const importSessions = vi.fn((_input: AgentSessionImportInput) =>
    changed
      ? Effect.fail(new AgentSessionImportProjectChangedError({ projectId: PROJECT_ID }))
      : Effect.succeed({ importedCount: 2, skippedCount: 1 }),
  );
  const connect = fakeDriver.connect;
  using _connection = vi.spyOn(fakeDriver, "connect").mockImplementation((entry) =>
    connect(entry).pipe(
      Effect.map((lease) => ({
        ...lease,
        session: {
          ...lease.session,
          client: new Proxy(lease.session.client, {
            get(target, method, receiver) {
              if (method === WS_METHODS.agentSessionsScan) return scan;
              if (method === WS_METHODS.agentSessionsImport) return importSessions;
              if (method === WS_METHODS.projectsReadFile)
                return ({ relativePath }: { relativePath: string }) =>
                  Effect.succeed({
                    relativePath,
                    contents: "",
                    byteLength: 0,
                    truncated: false,
                    exists: false,
                  });
              return Reflect.get(target, method, receiver);
            },
          }),
        },
      })),
    ),
  );
  // Reconnect with this test's import handlers rather than a previous app's live lease.
  appAtomRegistry.reset();
  using _registry = { [Symbol.dispose]: () => appAtomRegistry.reset() };
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/welcome"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  await page.getByRole("button", { name: "Find my projects" }).click();
  await expect
    .element(page.getByRole("button", { name: "Review all 1", exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "Review all 1", exact: true }).click();
  await expect.element(page.getByRole("img", { name: "Pi", exact: true })).toBeVisible();
  await expect.element(page.getByRole("img", { name: "Claude Code", exact: true })).toBeVisible();
  await expect.element(page.getByRole("img", { name: "Codex", exact: true })).toBeVisible();
  await page.getByText("Import projects and their threads", { exact: true }).click();
  await page.getByRole("button", { name: "Import threads and start", exact: true }).click();
  await expect
    .element(page.getByText("Could not import thread history.", { exact: true }))
    .toBeVisible();
  await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(2));

  expect(importSessions).toHaveBeenCalledTimes(1);
  await expect
    .element(page.getByRole("heading", { name: "Welcome to Fables" }))
    .not.toBeInTheDocument();
  await vi.waitFor(() => expect(router.state.location.pathname).not.toBe("/welcome"));
  changed = false;
  await router.navigate({ to: "/welcome" });
  await expect.element(page.getByRole("heading", { name: "Welcome to Fables" })).toBeVisible();
  const findProjects = page.getByRole("button", { name: "Find my projects" });
  if (findProjects.query()) await findProjects.click();
  await page.getByText("Import projects and their threads", { exact: true }).click();
  await page.getByRole("button", { name: "Import threads and start", exact: true }).click();
  await expect
    .element(page.getByText("Imported 2 threads. 1 thread could not be imported.", { exact: true }))
    .toBeVisible();
  expect(importSessions).toHaveBeenCalledTimes(2);
  expect(importSessions).toHaveBeenLastCalledWith({
    projectId: PROJECT_ID,
    expectedWorkspaceRoot: "/workspace/render",
  });
  await expect
    .element(page.getByRole("heading", { name: "Welcome to Fables" }))
    .not.toBeInTheDocument();
});

it("floats the docked composer over the conversation in the Duet shell", async () => {
  await using _viewport = await appViewport();
  const thread = threadWithHistory("floating-composer", 8);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  setDuetShellForTest(true);
  setTheme("ksg-salon");
  onTestFinished(() => {
    setTheme("system");
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    container: appContainer(),
    router: false,
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();

  const overlay = document.querySelector<HTMLElement>("[data-chat-composer-overlay]")!;
  expect(overlay.dataset.chatComposerLayout).toBe("docked");
  const fade = getComputedStyle(overlay, "::before");
  expect(fade.backgroundImage).toContain("linear-gradient");
  expect(fade.pointerEvents).toBe("none");
  expect(parseFloat(fade.height)).toBeGreaterThan(overlay.getBoundingClientRect().height);

  const host = overlay.querySelector<HTMLElement>('[data-slot="composer-host"]')!;
  const main = overlay.querySelector<HTMLElement>("[data-chat-composer-main-surface]")!;
  const hostStyle = getComputedStyle(host);
  const mainStyle = getComputedStyle(main);
  expect(hostStyle.backgroundColor).toBe("rgba(0, 0, 0, 0)");
  expect(hostStyle.boxShadow).toBe("none");
  expect(parseFloat(mainStyle.borderRadius)).toBeGreaterThanOrEqual(12);
  expect(mainStyle.borderTopWidth).toBe("1px");
  expect(mainStyle.boxShadow).not.toBe("none");

  const composerSpacer = () =>
    [...document.querySelectorAll<HTMLElement>("div[aria-hidden='true']")].filter((element) =>
      element.style.height.endsWith("px"),
    );
  let initialOverlayHeight = 0;
  await vi.waitFor(() => {
    const overlayHeight = overlay.getBoundingClientRect().height;
    initialOverlayHeight = overlayHeight;
    const initialInset = Math.min(
      ...composerSpacer().map((element) =>
        Math.abs(parseFloat(element.style.height) - overlayHeight),
      ),
    );
    expect(initialInset).toBeLessThan(1.5);
  });

  await userEvent.click(editor);
  await insertText("first line\nsecond line\nthird line");
  await vi.waitFor(() => {
    const overlayHeight = overlay.getBoundingClientRect().height;
    const nextInset = Math.min(
      ...composerSpacer().map((element) =>
        Math.abs(parseFloat(element.style.height) - overlayHeight),
      ),
    );
    expect(nextInset).toBeLessThan(1.5);
    expect(overlayHeight).toBeGreaterThan(initialOverlayHeight);
  });
});

it("leaving for a new draft while a stashed file is checked keeps the stash entry", async () => {
  using _stash = discardStashAfterTest();
  const thread = threadWithHistory("thread-stash-leave", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  usePromptStashStore.getState().stashEntry({
    id: "stash-leave",
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: "Review these notes",
    attachments: [],
    files: [
      {
        id: "file-notes",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        attachmentId: "attachment-notes",
        environmentId: ENVIRONMENT_ID,
      },
    ],
    droppedImageNames: [],
  });
  const draftId = DraftId.make("draft-stash-leave");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-stash-leave-draft"),
    });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for thread-stash-leave.")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: /^Stashed prompts/ }));
  await userEvent.click(page.getByRole("button", { name: /^Restore stashed prompt/ }));

  // The user opens a new draft while the restore still waits on the server's file check.
  await vi.waitFor(() => expect(hasPendingAssetUrl()).toBe(true));
  await router.navigate({ to: `/draft/${draftId}` });
  await expect.element(page.getByText("Answer 0 for thread-stash-leave.")).not.toBeInTheDocument();
  await answerAssetUrls();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  // With one entry, the stash shortcut in an empty composer restores it.
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await vi.waitFor(async () => {
    await answerAssetUrls();
    expect(editor.element().textContent).toContain("Review these notes");
  });
  expect(
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, thread.id))
      ?.prompt ?? "",
  ).toBe("");
});

it("a new draft does not load its reserved thread before the server lists it", async () => {
  await using _viewport = await appViewport();
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

it("a first New worktree send reaches launch while Git status is pending", async () => {
  using _environment = installFakeEnvironment([]);
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("Start without waiting for status");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  const projectCheck = page.getByText("Checking project and base branch", { exact: true }).first();
  await expect.element(projectCheck).toBeVisible();
  const setup = page.getByRole("region", { name: "Worktree setup" });
  await expect.element(setup).toBeVisible();
  const projectRow = setup.element().querySelector('[data-worktree-setup-stage="check-project"]');
  expect(projectRow).not.toBeNull();
  expect(projectRow?.getAttribute("data-worktree-setup-status")).toBe("running");
  expect(setup.element().querySelector('[data-worktree-setup-stage="checkout"]')).toBeNull();
  expect(setup.element().querySelector('[data-worktree-setup-stage="agent"]')).toBeNull();
  launch.release();
  await expect.element(projectCheck).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Start without waiting for status");
});

it.each(["image only", "text with an image"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installFakeEnvironment([]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const slug = kind.replaceAll(" ", "-");
    const draftId = DraftId.make(`draft-${slug}-refused`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-${slug}-refused`),
      });
    // A refusal fails at once; an interrupted launch would wait for a reconnect and be resent.
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    );
    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      container: appContainer(),
      router: false,
    });
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    // The send needs the project, which arrives with the shell snapshot.
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    // Each case starts blank, so the pasted image sits beside the text rather than inline.
    expect(editor.element().textContent).toBe("");
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    if (kind === "text with an image") await insertText("Describe this");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
    await userEvent.keyboard("next draft");
    await expect.element(editor).toHaveTextContent("next draft");
    launch.release();

    await expect.element(page.getByText("Message not sent")).toBeVisible();
    await expect.element(editor).toHaveTextContent("next draft");
    if (kind === "image only") {
      // With no text there is nothing to copy.
      expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
      return;
    }

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("image/")) copied.items.add(new File([blob], "shot.png", { type }));
          else copied.setData(type, await blob.text());
        }
      }
    });
    await page.getByRole("button", { name: "Copy message", exact: true }).click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain("Describe this"));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );
    expect(editor.element().textContent).toContain("Describe this");
    await vi.waitFor(() =>
      expect(page.getByRole("img", { name: "shot.png" }).elements()).toHaveLength(1),
    );
  },
);

const PASTED_PICTURE = '<img src="https://example.com/shot.png">';
it.each([
  { kind: "beside the picture", html: "thread-and-picture" },
  { kind: "and only the picture in its HTML", html: "picture" },
] as const)(
  "pasting a chat message with a thread link $kind keeps the text, chip and picture",
  async ({ html }) => {
    const thread = threadWithHistory(`paste-${html}-target`, 1);
    const linked = threadWithHistory(`paste-${html}-source`, 1);
    using _environment = installFakeEnvironment([thread, linked]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    using _uploads = acceptAttachmentUploads();
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

    const editor = page.getByTestId("composer-editor");
    await userEvent.click(editor);
    const url = `https://app.t3.codes/threads/${ENVIRONMENT_ID}/${linked.id}`;
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", `See ${url}`);
    clipboardData.setData(
      "text/html",
      html === "picture"
        ? PASTED_PICTURE
        : `<p>See <a href="${url}">${linked.title}</a></p>${PASTED_PICTURE}`,
    );
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    await vi.waitFor(() => expect(editor.element().textContent).toMatch(/^See \S/));
    await expect
      .element(editor.getByRole("link"))
      .toHaveAttribute("href", `/${ENVIRONMENT_ID}/${linked.id}`);
    const preview = page.getByRole("button", { name: "Preview shot.png", exact: true });
    await vi.waitFor(() => expect(preview.elements()).toHaveLength(1));
    await expect.element(preview).toBeEnabled();
  },
);

it("answers a pending question while an oversized message draft is set aside", async () => {
  await using _viewport = await appViewport();
  const thread = threadWithHistory("oversized-question-draft", 0);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const target = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const oversizedDraft = "x".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot owns the router.
  await using _app = await render(<AppRoot router={router} />, {
    container: appContainer(),
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  const requestId = RuntimeRequestId.make("oversized-draft-question");
  const nodeId = NodeId.make("oversized-draft-node");
  const now = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  await act(async () => {
    await emitThreadEvent(thread.id, {
      type: "runtime-request.updated",
      payload: {
        id: requestId,
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "message" },
        createdAt: now,
        resolvedAt: null,
      },
    });
    await emitThreadEvent(thread.id, {
      type: "turn-item.updated",
      payload: {
        id: TurnItemId.make("oversized-draft-question-card"),
        threadId: thread.id,
        runId: null,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "user_input_request",
        requestId,
        questions: [
          {
            id: "scope",
            header: "Scope",
            question: "Which scope should we use?",
            options: [],
            initialAnswer: "Composer",
          },
        ],
      },
    });
  });
  await expect.element(page.getByText("Which scope should we use?", { exact: true })).toBeVisible();
  await act(() => {
    useComposerDraftStore.getState().setPrompt(target, oversizedDraft);
  });
  await expect.element(page.getByText(/Prompt is 1 character over/)).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await expect.element(page.getByRole("button", { name: /Submitting/ }).first()).toBeVisible();
  expect(useComposerDraftStore.getState().getComposerDraft(target)?.prompt).toBe(oversizedDraft);
});
it.each(["new", "existing"] as const)(
  "Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread",
  async (kind) => {
    await page.viewport(1400, 900);
    const thread = threadWithHistory(`upload-wait-${kind}`, 1);
    const other = threadWithHistory(`upload-wait-other-${kind}`, 1);
    using _environment = installFakeEnvironment(kind === "existing" ? [thread, other] : [other], {
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    const router = getRouter(
      createMemoryHistory({
        initialEntries: [kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`],
      }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    // Enter arms the send and shows the banner plus a disabled spinner button.
    await userEvent.keyboard("check image{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    const waitingButton = page.getByRole("button", { name: "Sending when ready", exact: true });
    await expect.element(waitingButton).toBeDisabled();
    await expect.element(waitingButton).toHaveAttribute("aria-busy", "true");

    // Typing disarms the queued send and keeps the edit.
    await userEvent.keyboard(" now");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");

    // Enter arms again; Esc cancels cleanly.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();

    // Enter arms again; leaving the thread still sends once the image is ready.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText(`Answer 0 for upload-wait-other-${kind}.`)).toBeVisible();

    compressed.resolve();
    await vi.waitFor(() => {
      if (kind === "new") {
        expect(launch.calls).toHaveLength(1);
      } else {
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            threadId: thread.id,
            attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
          }),
        );
      }
    });
    launch.release();
  },
);

it("a file picked after the phone composer collapses still attaches", async () => {
  await using _viewport = await appViewport(390, 844);
  const thread = threadWithHistory("thread-40993", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Expand composer" }));
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  expect(input).not.toBeNull();

  // Opening the native picker blurs the editor, which collapses the phone composer.
  await vi.waitFor(() => {
    const surface = document.querySelector("[data-chat-composer-mobile-collapsed]");
    if (surface?.getAttribute("data-chat-composer-mobile-collapsed") !== "true") {
      const editorEl = editor.element() as HTMLElement;
      editorEl.focus();
      editorEl.blur();
    }
    expect(surface?.getAttribute("data-chat-composer-mobile-collapsed")).toBe("true");
  });
  await expect.element(page.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  const files = new DataTransfer();
  files.items.add(new File([PNG], "picked.png", { type: "image/png" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));

  await expect.element(page.getByRole("button", { name: "Preview picked.png" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Expand composer" }));
  await expect.element(page.getByRole("img", { name: "picked.png" })).toBeVisible();
});

it("opens the thread actions menu for an older settled thread the shell leaves out", async () => {
  await using _viewport = await appViewport();
  const thread = { ...threadWithHistory("older-settled", 1), olderSettled: true as const };
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  await expect.element(page.getByText("older-settled: question 0")).toBeVisible();

  await page.getByRole("button", { name: `Thread actions for ${thread.title}` }).click();
  // Without a bound the poll runs to the test deadline and reports a bare timeout.
  await expect
    .element(page.getByRole("menuitem", { name: "Rename thread" }), { timeout: 5_000 })
    .toBeVisible();
});

it("retains each thread's diff selection when returning from another thread or Settings", async () => {
  await using _viewport = await appViewport();
  const a = threadWithHistory("diff-selection-a", 1);
  const b = threadWithHistory("diff-selection-b", 1);
  using _environment = installFakeEnvironment([a, b]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const aRef = scopeThreadRef(ENVIRONMENT_ID, a.id);
  const bRef = scopeThreadRef(ENVIRONMENT_ID, b.id);
  useRightPanelStore.getState().open(aRef, "diff");
  useRightPanelStore.getState().open(bRef, "diff");
  useDiffPanelStore.getState().selectBranchBaseRef(bRef, "origin/release");
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${a.id}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${a.id}.`)).toBeVisible();
  await act(() => useDiffPanelStore.getState().selectGitScope(aRef, "unstaged"));

  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: b.id },
    }),
  );
  await expect.element(page.getByText(`Answer 0 for ${b.id}.`)).toBeVisible();
  expect(selectThreadDiffPanelSelection(useDiffPanelStore.getState(), bRef)).toEqual({
    kind: "branch",
    baseRef: "origin/release",
  });
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: a.id },
    }),
  );
  await expect.element(page.getByText(`Answer 0 for ${a.id}.`)).toBeVisible();
  expect(selectThreadDiffPanelSelection(useDiffPanelStore.getState(), aRef)).toEqual({
    kind: "unstaged",
  });

  await act(() => useDiffPanelStore.getState().selectTurn(aRef, a.runs[0]!.id));
  await act(() => router.navigate({ to: "/settings/general" }));
  await expect
    .element(page.getByRole("heading", { name: "Time format", exact: true }))
    .toBeVisible();
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: a.id },
    }),
  );
  await expect.element(page.getByText(`Answer 0 for ${a.id}.`)).toBeVisible();
  expect(selectThreadDiffPanelSelection(useDiffPanelStore.getState(), aRef)).toMatchObject({
    kind: "turn",
    turnId: a.runs[0]!.id,
  });
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _stash = discardStashAfterTest();
  await using _viewport = await appViewport();
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await insertText("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  await using _viewport = await appViewport();
  const thread = threadWithHistory("rejected-send", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
});

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  await using _viewport = await appViewport();
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("opening a thread or returning to the window on a touch tablet does not focus the composer", async () => {
  await using _viewport = await appViewport();
  const realMatchMedia = window.matchMedia.bind(window);
  using _touch = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) => realMatchMedia(query === "(pointer: coarse)" ? "all" : query));
  const first = threadWithHistory("thread-29469-a", 1);
  const second = threadWithHistory("thread-29469-b", 1);
  using _environment = installFakeEnvironment([first, second]);
  // iPad Pro 11 in landscape: the desktop layout, above max-sm.
  await page.viewport(1194, 834);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  const composer = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${first.id}.`)).toBeVisible();

  // Fake frames hold the next thread entry's focus frame until the test advances it.
  using _timers = fakeTimers();
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: second.id },
    }),
  );
  await expect.element(page.getByText(`Answer 0 for ${second.id}.`)).toBeVisible();
  vi.advanceTimersToNextFrame();
  // Focusing the editor raises the on-screen keyboard, which shrinks the page on iPadOS.
  expect(document.activeElement).not.toBe(composer.element());

  // ChatView waits two frames after window focus before refocusing the composer.
  window.dispatchEvent(new FocusEvent("focus"));
  vi.advanceTimersToNextFrame();
  vi.advanceTimersToNextFrame();
  expect(document.activeElement).not.toBe(composer.element());
});

it("a mounted thread view lets go of the thread structures it has replaced", async () => {
  await using _viewport = await appViewport();
  // Items are shared with the fixture, so a reopen's snapshot also carries the earlier updates.
  const history = threadWithHistory("updated", 3);
  const items = [...history.items];
  const updated = { ...history, items };
  const other = threadWithHistory("other", 3);
  using _environment = installFakeEnvironment([updated, other]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    container: appContainer(),
    router: false,
  });
  const open = async (threadId: ThreadId, text: string) => {
    await act(() =>
      router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId },
      }),
    );
    await expect.element(page.getByText(text).first()).toBeVisible();
  };
  const structureAtom = environmentThreadDetails.quietThreadAtom(
    scopeThreadRef(ENVIRONMENT_ID, updated.id),
  );

  // Each round, a new answer arrives while the thread is shown, then the user switches away.
  const shown: Array<WeakRef<object>> = [];
  await open(other.id, "Answer 2 for other.");
  for (let round = 0; round < 6; round++) {
    await open(updated.id, round === 0 ? "Answer 2 for updated." : `Update ${round - 1}.`);
    const update = assistantItem(
      updated.id,
      RunId.make("updated-run-2"),
      `updated-update-${round}`,
      6 + round,
      `Update ${round}.`,
    );
    items.push(update);
    await act(() => emitThreadEvent(updated.id, { type: "turn-item.updated", payload: update }));
    await expect.element(page.getByText(`Update ${round}.`)).toBeVisible();
    shown.push(new WeakRef(appAtomRegistry.get(structureAtom)!.projection));
    await open(other.id, "Answer 2 for other.");
  }
  await cdp().send("HeapProfiler.collectGarbage");

  // The thread keeps its latest structure, and the timeline may remember the one before it.
  const kept = shown.slice(0, -2).flatMap((structure, round) => (structure.deref() ? [round] : []));
  expect(kept).toEqual([]);
});

it("a shortcut conditioned on rightPanelOpen sees the thread's open right panel", async () => {
  await page.viewport(1280, 800);
  const thread = threadWithHistory("thread-panel-shortcut", 1);
  using _environment = installFakeEnvironment([thread], {
    keybindings: mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "ctrl+t", command: "threadPanel.toggle", when: "rightPanelOpen && !terminalFocus" },
        { key: "ctrl+t", command: "rightPanel.toggle", when: "!rightPanelOpen" },
      ]),
    ),
  });
  // Reconnect so this test's keybindings replace a previous app's live config.
  appAtomRegistry.reset();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  // Panes retired rightPanel.new; the side pane is the thread's right panel.
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _surfaces = {
    [Symbol.dispose]: () => useRightPanelStore.getState().close(threadRef),
  };
  const sidePaneOpen = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).isOpen;
  const composer = page.getByTestId("composer-editor");
  const details = page.getByRole("button", { name: "Toggle details", exact: true });
  await expect.element(details).toBeVisible();
  // As clicking the panel toggle and its Files tab did.
  await act(() => useRightPanelStore.getState().open(threadRef, "files"));
  await vi.waitFor(() => expect(sidePaneOpen()).toBe(true));
  await expect.element(details).toHaveAttribute("aria-pressed", "false");
  await composer.click();
  await userEvent.keyboard("{Control>}t{/Control}");
  await expect.element(details).toHaveAttribute("aria-pressed", "true");
  expect(sidePaneOpen()).toBe(true);
});

it("the layout close shortcut closes only the focused surface tab", async () => {
  await page.viewport(1280, 800);
  const thread = threadWithHistory("thread-close-selected-tabs", 1);
  using _environment = installFakeEnvironment([thread]);
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _surfaces = {
    [Symbol.dispose]: () => useRightPanelStore.getState().close(threadRef),
  };
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  const tab = (name: string) => page.getByRole("button", { name, exact: true });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await act(() => {
    const panels = useRightPanelStore.getState();
    panels.open(threadRef, "diff");
    panels.openFile(threadRef, "notes.md");
    panels.openFile(threadRef, "routes.ts");
  });
  await userEvent.click(tab("notes.md"));
  await userEvent.keyboard("{Meta>}{Alt>}w{/Alt}{/Meta}");
  await expect.element(tab("notes.md")).not.toBeInTheDocument();
  await expect.element(tab("routes.ts")).toBeVisible();
  await expect.element(tab("Diff")).toBeVisible();
});

it("selecting a side-chat tab focuses that side chat's composer", async () => {
  const parent = threadWithHistory("focus-parent", 1);
  // The shell loaded by the file's first test stays; a family read serves side chats added later.
  const sideChat = (name: string) => ({
    ...threadWithHistory(name, 1),
    sideChatOf: parent.id,
    olderSettled: true as const,
  });
  const side = sideChat("focus-side");
  const otherSide = sideChat("focus-other-side");
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([parent, side, otherSide]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  useRightPanelStore.getState().openThread(parentRef, otherSide.id);
  useRightPanelStore.getState().openThread(parentRef, side.id);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${parent.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _focus = { [Symbol.dispose]: startWorkspaceFocus(router) };
  await act(() => {
    useRightPanelStore.getState().openThread(parentRef, otherSide.id);
    useRightPanelStore.getState().openThread(parentRef, side.id);
  });
  const mainEditor = screen.getByRole("textbox", { name: `Message ${parent.title}`, exact: true });
  const sideEditor = screen.getByRole("textbox", { name: `Message ${side.title}`, exact: true });
  await expect.element(sideEditor).toBeVisible();
  await userEvent.click(mainEditor);
  await userEvent.keyboard("main draft");

  await userEvent.click(screen.getByRole("button", { name: otherSide.title, exact: true }));
  const otherEditor = screen.getByRole("textbox", {
    name: `Message ${otherSide.title}`,
    exact: true,
  });
  await expect.element(otherEditor).toHaveFocus();
  await userEvent.keyboard("other draft");
  await expect.element(otherEditor).toHaveTextContent("other draft");

  await userEvent.click(screen.getByRole("button", { name: side.title, exact: true }));
  await expect.element(sideEditor).toHaveFocus();
  await expect.element(mainEditor).toHaveTextContent("main draft");

  // Shift+F6 goes straight back to the main chat; its tab, already showing, brings the box back.
  await userEvent.keyboard("{Shift>}{F6}{/Shift}");
  await expect.element(mainEditor).toHaveFocus();
  await userEvent.click(screen.getByRole("button", { name: side.title, exact: true }));
  await expect.element(sideEditor).toHaveFocus();
});

it("a subagent tab shows its read-only bar under no header of its own", async () => {
  // Side chats an earlier test left in the pane layout and panel store stay open here.
  const resetStores = () => {
    useLayoutStore.getState().reset();
    useRightPanelStore.setState({ byThreadKey: {} });
  };
  resetStores();
  using _stores = { [Symbol.dispose]: resetStores };
  const parent = threadWithHistory("subagent-parent", 1);
  const subagent = {
    ...threadWithHistory("subagent-child", 1),
    providerSubagentOf: parent.id,
    olderSettled: true as const,
  };
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([parent, subagent]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  useRightPanelStore.getState().openThread(parentRef, subagent.id);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${parent.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await act(() => {
    useRightPanelStore.getState().openThread(parentRef, subagent.id);
  });
  const pane = screen.getByTestId("side-thread-pane");
  // No header of its own: the tab names it, and only a side chat has actions to put in one.
  await expect.element(pane.getByRole("heading", { name: subagent.title })).not.toBeInTheDocument();
  await expect.element(pane.getByText("Runs on its own")).toBeVisible();
  await expect.element(pane.getByRole("button", { name: "Add to chat" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("textbox", { name: `Message ${subagent.title}`, exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("textbox", { name: `Message ${parent.title}`, exact: true }))
    .toBeVisible();
});

it("/feedback with a pending reply runs as feedback and keeps the reply when the upload fails", async () => {
  const history = threadWithHistory("feedback-reply", 1);
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  // Without an active provider thread, `/feedback` asks for a first message instead.
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make("provider-thread-feedback"),
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerSessionId: null,
    appThreadId: history.id,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: null,
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  const thread = { ...history, providerThreads: [providerThread] };
  // The upload queues behind the thread's visit command, which must be answered.
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  const uploads: ProviderUploadFeedbackInput[] = [];
  using _upload = answerRpc(
    WS_METHODS.providerUploadFeedback,
    (input: ProviderUploadFeedbackInput) => {
      uploads.push(input);
      return Effect.fail(new ProviderUploadFeedbackError({ threadId: input.threadId }));
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  const replyBar = page.getByText("Replying to", { exact: true });
  await expect.element(replyBar).toBeVisible();
  const running = { ...thread.runs[0]!, status: "running" as const, completedAt: null };
  await act(() => emitThreadEvent(thread.id, { type: "run.updated", payload: running }));
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("/feedback slow");
  // Pressing it runs feedback, so it does not offer to steer the running turn.
  await expect.element(page.getByRole("button", { name: "Submit message" })).toBeVisible();
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() => expect(uploads).toEqual([{ threadId: thread.id, reason: "slow" }]));
  await expect
    .element(page.getByText("Could not send feedback to OpenAI", { exact: false }).first())
    .toBeVisible();
  await page.getByRole("button", { name: "1 other notice" }).click();
  await expect.element(replyBar).toBeVisible();
  expect(editor.element().textContent).toBe("");
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await page.viewport(1400, 900);
  // Side chats an earlier test left in the pane layout would count as open tabs.
  useLayoutStore.getState().reset();
  using _layout = { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  const image = page.getByRole("img", { name: "shot.png" });
  const sendImageToSideChat = async () => {
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(image).toBeVisible();
    await insertText("/side what is this?");
    await userEvent.keyboard("{Enter}");
    await expect.element(image).not.toBeInTheDocument();
  };
  // The tab opens once the start finished; until then `/side` refuses another side chat.
  const sideChatTabs = page.getByRole("button", { name: "Side chat", exact: true });
  const sentMessage = async (fields: Record<string, unknown>, openTabs: number) => {
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", ...fields }),
      ),
    );
    await expect.element(sideChatTabs).toHaveLength(openTabs);
  };

  await sendImageToSideChat();
  await sentMessage(
    {
      text: "what is this?",
      attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      context: {
        version: 1,
        records: [expect.objectContaining({ kind: "image", attachmentId: "upload-1" })],
      },
    },
    1,
  );

  // A reply alone is enough to send.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  await userEvent.click(editor);
  await insertText("/side ");
  await userEvent.keyboard("{Enter}");
  await sentMessage(
    {
      context: expect.objectContaining({
        records: [expect.objectContaining({ kind: "response" })],
      }),
    },
    2,
  );

  // A failed start puts the message back after the draft typed meanwhile.
  holdFork = true;
  await sendImageToSideChat();
  await insertText("next draft");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toHaveLength(
      3,
    ),
  );
  await rejectPendingCommand("Side chats are paused.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() =>
    expect((editor.element() as HTMLElement).innerText.split("\n").filter(Boolean)).toEqual([
      "next draft",
      "/side what is this?",
    ]),
  );
});

it("/side in a thread pop-out starts nothing and keeps the draft", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const send = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  send.click();

  // The text once went to the thread as an ordinary message.
  await vi.waitFor(() =>
    expect(`${document.body.textContent}${popout.body.textContent}`).toContain(
      "Side chat not started",
    ),
  );
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  expect(readComposerDraftPrompt(threadRef)).toBe(prompt);
});

it("copies the Markdown selected in a thread pop-out", async () => {
  const thread = threadWithHistory("copy-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const answer = `Answer 0 for ${thread.id}.`;
  await expect.element(page.getByText(answer)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const paragraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find((p) => p.textContent === answer);
    expect(match).toBeDefined();
    return match!;
  });
  const range = popout.createRange();
  range.selectNodeContents(paragraph);
  const selection = popout.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));

  // The handler once read the main window's selection and left the copy to the browser.
  expect(clipboardData.getData("text/plain")).toBe(answer);
});

it("follows a live Duet rollover in a tab and opens a past conversation explicitly", async () => {
  useLayoutStore.getState().reset();
  using _layout = { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
  const old = threadWithQuestion("captain:maria:1", "Which option should the earlier Duet use?");
  const primary = threadWithHistory("captain:maria:2", 1);
  const replacement = threadWithHistory("captain:maria:3", 1);
  const captain = {
    id: CaptainId.make("maria"),
    primaryThreadId: primary.id,
    earlierThreadIds: [old.id],
    earlierThreadEndReasons: ["context_overflow"],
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
  } satisfies Captain;
  const nextCaptain = Promise.withResolvers<Captain>();
  using _environment = installFakeEnvironment([old, primary, replacement], {
    supportsCaptains: true,
    acceptCommands: true,
  });
  using _captains = answerRpc(WS_METHODS.captainsSubscribe, () =>
    Stream.succeed({ captains: [captain], documents: [], memories: [] }).pipe(
      Stream.concat(
        Stream.fromEffect(Effect.promise(() => nextCaptain.promise)).pipe(
          Stream.map((next) => ({ captains: [next], documents: [], memories: [] })),
        ),
      ),
      Stream.concat(Stream.never),
    ),
  );
  appAtomRegistry.reset();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${primary.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    container: appContainer(),
    router: false,
  });

  const showEarlier = screen.getByRole("button", { name: "Show earlier conversation" });
  await expect.element(showEarlier).toBeVisible();
  expect(isThreadSubscribed(old.id)).toBe(false);
  {
    using _unavailable = answerRpc(
      ORCHESTRATION_V2_WS_METHODS.subscribeThread,
      ({ threadId }: { threadId: ThreadId }) =>
        Stream.fail(
          new OrchestrationV2GetThreadProjectionError({ threadId, message: "History unavailable" }),
        ),
    );
    await userEvent.click(showEarlier);
    await expect.element(screen.getByText("Could not load earlier conversation.")).toBeVisible();
  }
  await screen.getByRole("button", { name: "Retry", exact: true }).click();

  await expect.element(screen.getByText("Earlier conversation", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("context full", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(`${old.id}: question 0`)).toBeVisible();
  await expect.element(screen.getByText(`Answer 0 for ${old.id}.`, { exact: true })).toBeVisible();
  expect(isThreadSubscribed(old.id)).toBe(true);

  const primaryRef = scopeThreadRef(ENVIRONMENT_ID, primary.id);
  const replacementRef = scopeThreadRef(ENVIRONMENT_ID, replacement.id);
  await act(() => useComposerDraftStore.getState().setPrompt(primaryRef, "Carry over this draft"));
  await act(() =>
    nextCaptain.resolve({
      ...captain,
      primaryThreadId: replacement.id,
      earlierThreadIds: [primary.id, old.id],
      earlierThreadEndReasons: ["threshold", "context_overflow"],
    }),
  );
  await expect.element(screen.getByText(`${replacement.id}: question 0`)).toBeVisible();
  expect(router.state.location.pathname).toBe(
    `/${ENVIRONMENT_ID}/${encodeURIComponent(replacement.id)}`,
  );
  await expect.element(showEarlier).toBeVisible();
  await expect.element(screen.getByText(`${primary.id}: question 0`)).toBeVisible();
  expect(useComposerDraftStore.getState().getComposerDraft(replacementRef)?.prompt).toBe(
    "Carry over this draft",
  );
  expect(useComposerDraftStore.getState().getComposerDraft(primaryRef)?.prompt ?? "").toBe("");
  await vi.waitFor(() => expect(isThreadSubscribed(old.id)).toBe(false));

  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: old.id },
    }),
  );
  await expect.element(screen.getByText("Which option should the earlier Duet use?")).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${encodeURIComponent(old.id)}`);
  await screen.getByRole("radio", { name: /Continue Resume work/ }).click();
  await screen.getByRole("button", { name: "Answer", exact: true }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "runtime-request.respond",
        threadId: old.id,
        requestId: old.runtimeRequests?.[0]?.id,
      }),
    ),
  );
  await screen.unmount();
  expect(isThreadSubscribed(replacement.id)).toBe(true);
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  await vi.waitFor(() => expect(isThreadSubscribed(replacement.id)).toBe(false));
});

function assertComposerFooterBounds(composer: HTMLElement) {
  const row = composer
    .closest('[data-slot="composer-host"]')!
    .querySelector<HTMLElement>('[data-slot="composer-tray-row"]')!;
  const controls = [...row.querySelectorAll<HTMLElement>("button, [data-composer-context-control]")]
    .filter((control) => control.checkVisibility({ checkVisibilityCSS: true }))
    .map((control) => control.getBoundingClientRect());
  const bounds = composer.getBoundingClientRect();
  expect(row.querySelectorAll("[data-chat-composer-resting-controls]")).toHaveLength(1);
  expect(controls.length).toBeGreaterThanOrEqual(2);
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
  const center = (rect: DOMRect) => (rect.top + rect.bottom) / 2;
  for (const control of controls) {
    expect(control.left).toBeGreaterThanOrEqual(bounds.left);
    expect(control.right).toBeLessThanOrEqual(bounds.right);
    expect(Math.abs(center(control) - center(controls[0]!))).toBeLessThanOrEqual(1);
  }
}

it("keeps the Duet composer footer in bounds and usable at narrow widths", async () => {
  await using _viewport = await appViewport(800, 900);
  useLayoutStore.getState().reset();
  using _layout = { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
  const branch = "feature/keep-all-composer-footer-controls-visible-at-narrow-window-widths";
  const thread = { ...threadWithHistory("captain:footer-width:0", 1), branch };
  const captain = {
    id: CaptainId.make("footer-width"),
    primaryThreadId: thread.id,
    earlierThreadIds: [],
    name: "Footer test",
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
  } satisfies Captain;
  using _environment = installFakeEnvironment([thread], { supportsCaptains: true });
  using _captains = answerRpc(WS_METHODS.captainsSubscribe, () =>
    Stream.concat(
      Stream.succeed({ captains: [captain], documents: [], memories: [] }),
      Stream.never,
    ),
  );
  appAtomRegistry.reset();
  using _registry = { [Symbol.dispose]: () => appAtomRegistry.reset() };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  setDuetShellForTest(true);
  setTheme("ksg-salon");
  onTestFinished(() => {
    setAppearanceMode("system");
    setTheme("system");
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    container: appContainer(),
    router: false,
  });
  const editor = screen.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  const composer = screen.container.querySelector<HTMLElement>(
    "[data-chat-composer-main-surface]",
  )!;
  const workspace = page.getByRole("button", { name: `Branch and workspace: ${branch}` });
  const picker = page.getByRole("button", { name: "GPT-5.4", exact: true });
  const access = page.getByRole("button", { name: "Permissions: Full access" });
  await vi.waitFor(() => assertComposerFooterBounds(composer));
  const branchLabel = workspace.element().querySelector<HTMLElement>("[data-composer-label]")!;
  expect(branchLabel.clientWidth).toBeLessThan(200);
  await expect.element(picker).toBeEnabled();
  await expect.element(editor).toHaveFocus();
  picker.element().focus();
  await expect.element(picker).toHaveFocus();
  await userEvent.tab();
  await expect.element(access).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(page.getByRole("menuitemradio", { name: "Full access" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(editor).toHaveFocus();
  await page.viewport(1050, 900);
  setAppearanceMode("dark");
  await screen.getByRole("button", { name: "Toggle details" }).click();
  await expect.element(screen.getByRole("region", { name: "Thread details" })).toBeVisible();
  await vi.waitFor(() => assertComposerFooterBounds(composer));
});

it("ends a long Duet conversation a small gap above the docked composer", async () => {
  await using _viewport = await appViewport(1333, 759);
  useLayoutStore.getState().reset();
  using _layout = { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
  const thread = threadWithHistory("captain:end-gap:0", 12);
  const regular = threadWithHistory("end-gap-regular", 12);
  const at = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make("end-gap-provider"),
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 12,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [0, 1, 2, 3].map((index) => ({
      taskId: `end-gap-solo-${index}`,
      kind: "subagent" as const,
      description: `Solo task ${index + 1}`,
      childThreadId: ThreadId.make(`end-gap-solo-child-${index}`),
    })),
    contextUsage: null,
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  const duet = { ...thread, providerThreads: [providerThread] };
  const captain = {
    id: CaptainId.make("end-gap"),
    primaryThreadId: duet.id,
    earlierThreadIds: [],
    name: "Ye",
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
  } satisfies Captain;
  using _environment = installFakeEnvironment([duet, regular], { supportsCaptains: true });
  using _captains = answerRpc(WS_METHODS.captainsSubscribe, () =>
    Stream.concat(
      Stream.succeed({ captains: [captain], documents: [], memories: [] }),
      Stream.never,
    ),
  );
  appAtomRegistry.reset();
  using _registry = { [Symbol.dispose]: () => appAtomRegistry.reset() };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  setDuetShellForTest(true);
  setTheme("ksg-salon");
  setAppearanceMode("light");
  onTestFinished(() => {
    setAppearanceMode("system");
    setTheme("system");
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${duet.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    container: appContainer(),
    router: false,
  });
  await expect.element(screen.getByTestId("composer-editor")).toBeVisible();
  const waitingBar = screen.getByText(/Waiting on 4 Solos/);
  await expect.element(waitingBar).toBeVisible();
  const lastAnswer = screen.getByText("Answer 11 for captain:end-gap:0.");
  await expect.element(lastAnswer).toBeVisible();
  const overlay = document.querySelector<HTMLElement>("[data-chat-composer-overlay]")!;
  expect(overlay.dataset.chatComposerLayout).toBe("docked");
  const scroller = lastAnswer.element().closest<HTMLElement>(".messages-timeline-scroll")!;
  const latestRow = lastAnswer.element().closest<HTMLElement>("[data-timeline-row-id]")!;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const measureEnd = (
    targetOverlay: HTMLElement,
    targetScroller: HTMLElement,
    targetRow: HTMLElement,
  ) => {
    const overlayRect = targetOverlay.getBoundingClientRect();
    const scrollerRect = targetScroller.getBoundingClientRect();
    const rowRect = targetRow.getBoundingClientRect();
    const rowsBottom = Math.max(
      ...[...targetScroller.querySelectorAll<HTMLElement>("[data-timeline-row-id]")].map(
        (row) => row.getBoundingClientRect().bottom,
      ),
    );
    return {
      overlayHeight: overlayRect.height,
      overlayTop: overlayRect.top,
      inset: parseFloat(getComputedStyle(targetScroller).scrollPaddingBottom),
      fadeHeight: parseFloat(getComputedStyle(targetOverlay, "::before").height),
      gap: overlayRect.top - rowsBottom,
      rowsBottom,
      latestRowTop: rowRect.top,
      latestRowBottom: rowRect.bottom,
      scrollerTop: scrollerRect.top,
      scrollerBottom: scrollerRect.bottom,
      distanceToEnd:
        targetScroller.scrollHeight - targetScroller.clientHeight - targetScroller.scrollTop,
    };
  };
  const assertEnd = (
    targetOverlay: HTMLElement,
    targetScroller: HTMLElement,
    targetRow: HTMLElement,
  ) => {
    const measured = measureEnd(targetOverlay, targetScroller, targetRow);
    expect(measured.distanceToEnd).toBeLessThan(1);
    // The inset is the measured overlay alone, so the fade reaches only into the 1rem end spacer.
    expect(Math.abs(measured.inset - measured.overlayHeight)).toBeLessThan(1.5);
    expect(measured.fadeHeight - measured.overlayHeight).toBeCloseTo(rem, 0);
    expect(measured.rowsBottom).toBeLessThanOrEqual(measured.overlayTop - rem + 0.5);
    expect(measured.gap).toBeGreaterThanOrEqual(rem - 0.5);
    expect(measured.gap).toBeLessThanOrEqual(1.5 * rem);
    // The newest row sits inside the scroller and clears the composer overlay.
    expect(measured.latestRowTop).toBeGreaterThanOrEqual(measured.scrollerTop - 0.5);
    expect(measured.latestRowBottom).toBeLessThanOrEqual(measured.scrollerBottom + 0.5);
    expect(measured.latestRowBottom).toBeLessThanOrEqual(measured.overlayTop + 0.5);
    return measured;
  };

  scroller.scrollTop = scroller.scrollHeight;
  await vi.waitFor(() => assertEnd(overlay, scroller, latestRow));

  setAppearanceMode("dark");
  await vi.waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
  await vi.waitFor(() => assertEnd(overlay, scroller, latestRow));
  const darkWaiting = assertEnd(overlay, scroller, latestRow);

  // Growing and collapsing the composer changes the measured overlay and the end inset.
  const editor = screen.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("first line\nsecond line\nthird line\nfourth line");
  await vi.waitFor(() =>
    expect(overlay.getBoundingClientRect().height).toBeGreaterThan(darkWaiting.overlayHeight + 20),
  );
  await vi.waitFor(() => assertEnd(overlay, scroller, latestRow));
  const grownComposer = assertEnd(overlay, scroller, latestRow);
  await userEvent.clear(editor);
  await vi.waitFor(() =>
    expect(overlay.getBoundingClientRect().height).toBeLessThan(grownComposer.overlayHeight - 20),
  );
  await vi.waitFor(() => assertEnd(overlay, scroller, latestRow));
  const restoredComposer = assertEnd(overlay, scroller, latestRow);

  // A reader scrolled up stays put when the waiting bar leaves and the inset shrinks.
  scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight - 320);
  scroller.dispatchEvent(
    new WheelEvent("wheel", { deltaY: -320, bubbles: true, cancelable: true }),
  );
  scroller.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll<HTMLElement>(".chat-scroll-to-bottom")].some(
        (button) => button.dataset.visible === "true",
      ),
    ).toBe(true),
  );
  const readingTop = scroller.scrollTop;
  await act(() =>
    emitThreadEvent(duet.id, {
      type: "provider-thread.updated",
      payload: { ...providerThread, pendingBackgroundTasks: [] },
    }),
  );
  await expect.element(screen.getByText(/Waiting on 4 Solos/)).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(overlay.getBoundingClientRect().height).toBeLessThan(darkWaiting.overlayHeight - 20),
  );
  expect(Math.abs(scroller.scrollTop - readingTop)).toBeLessThan(1);
  const barRemoved = measureEnd(overlay, scroller, latestRow);
  expect(barRemoved.overlayHeight).toBeLessThan(restoredComposer.overlayHeight);

  scroller.scrollTop = scroller.scrollHeight;
  await vi.waitFor(() => assertEnd(overlay, scroller, latestRow));

  // The regular chat uses the same measured overlay and end spacer.
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: regular.id },
    }),
  );
  const regularAnswer = screen.getByText("Answer 11 for end-gap-regular.");
  await expect.element(regularAnswer).toBeVisible();
  const regularOverlay = document.querySelector<HTMLElement>("[data-chat-composer-overlay]")!;
  expect(regularOverlay.dataset.chatComposerLayout).toBe("docked");
  const regularScroller = regularAnswer
    .element()
    .closest<HTMLElement>(".messages-timeline-scroll")!;
  const regularRow = regularAnswer.element().closest<HTMLElement>("[data-timeline-row-id]")!;
  regularScroller.scrollTop = regularScroller.scrollHeight;
  await vi.waitFor(() => assertEnd(regularOverlay, regularScroller, regularRow));

  setAppearanceMode("light");
  await vi.waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(false));
  await vi.waitFor(() => assertEnd(regularOverlay, regularScroller, regularRow));
});

it("respects live HTML width in Duet, Chorus and regular chats without covering page controls", async () => {
  await using _viewport = await appViewport(2000, 900);
  useLayoutStore.getState().reset();
  using _layout = { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
  const duet = threadWithHistory("captain:chat-width-duet:0", 1);
  const chorus = threadWithHistory("captain:chat-width-chorus:0", 12);
  const solo = { ...threadWithHistory("chat-width-solo", 1), delegatedSoloOf: duet.id };
  const regular = threadWithHistory("chat-width-regular", 1);
  const captains = (["duet", "chorus"] as const).map(
    (kind) =>
      ({
        id: CaptainId.make(`chat-width-${kind}`),
        primaryThreadId: kind === "duet" ? duet.id : chorus.id,
        earlierThreadIds: [],
        name: kind === "duet" ? "Maria" : "Fleet",
        role: "Coordinator",
        instructions: "",
        avatar: { preset: "compass", color: "violet" },
        scopedProjectIds: [],
        reportPolicy: "context",
        coordinatorOnly: kind === "chorus",
        kind,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        archivedAt: null,
      }) satisfies Captain,
  );
  using _environment = installFakeEnvironment(
    [duet, chorus, solo, regular].map((thread) => {
      const reply = thread.items.at(-1);
      if (reply?.type !== "assistant_message") throw new Error("Expected a fixture turn.");
      return {
        ...thread,
        runs:
          thread.id === duet.id || thread.id === chorus.id
            ? thread.runs.map((run) =>
                run.id === reply.runId
                  ? { ...run, status: "running" as const, completedAt: null }
                  : run,
              )
            : thread.runs,
        items: [
          ...thread.items.slice(0, -1),
          {
            ...reply,
            id: TurnItemId.make(`${thread.id}-html`),
            type: "dynamic_tool",
            toolName: "mcp__t3-code__html_render",
            input: {},
            output: {
              htmlRender: { attachmentId: `${thread.id}-html`, title: "Wide report", height: 1200 },
            },
          },
          { ...reply, ordinal: reply.ordinal + 1 },
        ],
      };
    }),
    { supportsCaptains: true },
  );
  const report = injectHtmlRenderBootstrap(`
    <div style="position:relative;height:420px;padding:48px 16px 16px">
      <strong>Mira · RTX 5090</strong>
      <p style="margin:4px 0 16px;color:var(--muted-foreground)">896 × 1152 · Select a seed to compare all seven renders.</p>
      <div style="position:absolute;top:0;right:0;display:flex;gap:6px">
        <button type="button" data-seed="4175151" style="height:28px;width:76px;box-sizing:border-box;border:1px solid var(--border);border-radius:999px;padding:0 10px">4175151</button>
        <button type="button" data-seed="4175152" style="height:28px;width:76px;box-sizing:border-box;border:1px solid var(--border);border-radius:999px;padding:0 10px">4175152</button>
        <button type="button" data-seed="4175153" style="height:28px;width:76px;box-sizing:border-box;border:1px solid var(--border);border-radius:999px;padding:0 10px">4175153</button>
      </div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px">
        <div style="height:210px;border-radius:12px;background:linear-gradient(135deg,#d9e8d4,#24466b)"></div>
        <div style="height:210px;border-radius:12px;background:linear-gradient(135deg,#efe0c8,#6b2446)"></div>
        <div style="height:210px;border-radius:12px;background:linear-gradient(135deg,#d4e0f2,#2c5764)"></div>
        <div style="height:210px;border-radius:12px;background:linear-gradient(135deg,#e8d4d4,#41326b)"></div>
      </div>
      <p id="seed-status">No seed selected</p>
      <script>
        document.querySelectorAll("[data-seed]").forEach((button) => {
          button.addEventListener("click", () => {
            document.getElementById("seed-status").textContent =
              "Seed " + button.dataset.seed + " selected";
            window.parent.postMessage({ type: "seed-click", seed: button.dataset.seed }, "*");
          });
        });
      </script>
    </div>
  `);
  const reportUrl = URL.createObjectURL(new Blob([report], { type: "text/html" }));
  using _reportUrl = { [Symbol.dispose]: () => URL.revokeObjectURL(reportUrl) };
  using _assets = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: reportUrl, expiresAt: 4_102_444_800_000 }),
  );
  using _captains = answerRpc(WS_METHODS.captainsSubscribe, () =>
    Stream.concat(Stream.succeed({ captains, documents: [], memories: [] }), Stream.never),
  );
  appAtomRegistry.reset();
  using _registry = { [Symbol.dispose]: () => appAtomRegistry.reset() };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  setDuetShellForTest(true);
  setTheme("ksg-salon");
  const root = document.documentElement;
  const previousChatWidth = root.getAttribute("data-chat-width");
  const previousPreviewWidth = root.getAttribute("data-html-preview-width");
  onTestFinished(() => {
    setTheme("system");
    if (previousChatWidth === null) root.removeAttribute("data-chat-width");
    else root.setAttribute("data-chat-width", previousChatWidth);
    if (previousPreviewWidth === null) root.removeAttribute("data-html-preview-width");
    else root.setAttribute("data-html-preview-width", previousPreviewWidth);
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${duet.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  const rem = parseFloat(getComputedStyle(root).fontSize);
  const openConversation = async (threadId: ThreadId, duetLayout: boolean) => {
    await act(() =>
      router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId },
      }),
    );
    const turn = threadId === chorus.id ? chorus.runs.length - 1 : 0;
    const answer = screen.getByText(`Answer ${turn} for ${threadId}.`, { exact: true });
    await expect.element(answer).toBeVisible();
    const frame = screen.getByRole("region", { name: "Conversation" }).getByTitle("Wide report");
    await expect.element(frame).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Thread details" }).query()).toBeNull();
    const lane = answer.element().closest<HTMLElement>(".chat-content-lane")!;
    const canvas = lane.closest<HTMLElement>("[data-chat-canvas]")!;
    await vi.waitFor(() =>
      expect(canvas.closest("[data-chat-column]")?.hasAttribute("data-duet-conversation")).toBe(
        duetLayout,
      ),
    );
    const composer = canvas.querySelector<HTMLElement>("[data-chat-composer-main-surface]")!;
    const composerLaneStyle = getComputedStyle(composer.closest(".chat-composer-lane")!);
    const availableWidth = () =>
      canvas.clientWidth -
      parseFloat(composerLaneStyle.paddingLeft) -
      parseFloat(composerLaneStyle.paddingRight);
    const wideDuetHtmlWidth = () => canvas.clientWidth - 2 * Math.max(4.5 * rem, 72) - rem;
    // The composer may run wider than the text column, but shares its axis.
    const assertWidth = (width: number, composerWidth = width) => {
      const bounds = composer.getBoundingClientRect();
      const row = lane.getBoundingClientRect();
      const laneStyle = getComputedStyle(lane);
      const textLeft = row.left + parseFloat(laneStyle.paddingLeft);
      const textRight = row.right - parseFloat(laneStyle.paddingRight);
      expect(textRight - textLeft).toBeCloseTo(width, 0);
      expect(bounds.width).toBeCloseTo(composerWidth, 0);
      expect(bounds.left + bounds.right).toBeCloseTo(textLeft + textRight, 0);
      if (duetLayout) {
        const controls = canvas
          .querySelector('[data-slot="composer-tray-row"]')!
          .getBoundingClientRect();
        expect(controls.left).toBeCloseTo(bounds.left, 0);
        expect(controls.right).toBeCloseTo(bounds.right, 0);
      }
    };
    const assertRenderWidth = (width: number) => {
      const frameElement = frame.element();
      const bounds = frameElement.getBoundingClientRect();
      const renderRow = frameElement.closest("[data-timeline-row-kind]")!;
      const scroller = renderRow.closest(".messages-timeline-scroll")!;
      expect(screen.getByRole("button", { name: "Open full screen" }).query()).toBeNull();
      expect(renderRow.parentElement).toHaveStyle({ overflowX: "visible" });
      expect(bounds.width).toBeCloseTo(width - 8, 0);
      expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth);
    };
    return {
      answer,
      canvas,
      frame,
      availableWidth,
      wideDuetHtmlWidth,
      assertWidth,
      assertRenderWidth,
    };
  };

  root.dataset.chatWidth = "comfortable";
  root.dataset.htmlPreviewWidth = "chat";
  const duetLayout = await openConversation(duet.id, true);
  duetLayout.assertWidth(50 * rem);
  await vi.waitFor(() => duetLayout.assertRenderWidth(50 * rem));
  const scroller = duetLayout.frame.element().closest<HTMLElement>(".messages-timeline-scroll")!;
  const overlay = duetLayout.canvas.querySelector<HTMLElement>("[data-chat-composer-overlay]")!;
  scroller.scrollTop = scroller.scrollHeight;
  await vi.waitFor(() => {
    const fadeHeight = parseFloat(getComputedStyle(overlay, "::before").height);
    const fadeTop = overlay.getBoundingClientRect().bottom - fadeHeight;
    expect(parseFloat(getComputedStyle(scroller).scrollPaddingBottom)).toBeGreaterThanOrEqual(
      overlay.getBoundingClientRect().height,
    );
    expect(duetLayout.frame.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(fadeTop);
    expect(duetLayout.answer.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(fadeTop);
  });
  root.dataset.chatWidth = "wide";
  await page.viewport(2000, 900);
  await vi.waitFor(() => {
    duetLayout.assertWidth(72 * rem);
    duetLayout.assertRenderWidth(72 * rem);
  });
  root.dataset.chatWidth = "full";
  await vi.waitFor(() => {
    expect(duetLayout.availableWidth()).toBeGreaterThan(72 * rem);
    duetLayout.assertWidth(duetLayout.availableWidth());
    duetLayout.assertRenderWidth(duetLayout.wideDuetHtmlWidth());
  });

  root.dataset.chatWidth = "comfortable";
  const profileLayout = await openConversation(chorus.id, true);
  await screen.getByRole("button", { name: "Toggle details" }).click();
  const profile = screen.getByRole("region", { name: "Thread details" });
  await expect.element(profile).toBeVisible();
  const previewRow = profileLayout.frame.element().closest<HTMLElement>(".html-preview-lane")!;
  const profileScroller = previewRow.closest<HTMLElement>(".messages-timeline-scroll")!;
  const minimap = screen
    .getByRole("region", { name: "Conversation" })
    .getByTestId("timeline-minimap");
  const assertProfileBounds = () => {
    const canvas = profileLayout.canvas.getBoundingClientRect();
    const preview = previewRow.getBoundingClientRect();
    const scroll = profileScroller.getBoundingClientRect();
    const scrollbarGutter = (profileScroller.offsetWidth - profileScroller.clientWidth) / 2;
    const marks = [...minimap.element().querySelectorAll<HTMLElement>("[data-minimap-strip]")];
    const hitArea = minimap.getByRole("button", { name: /^Jump to message/ }).element();
    expect(marks.length).toBeGreaterThan(1);
    expect(profileScroller.scrollHeight).toBeGreaterThan(profileScroller.clientHeight);
    expect(scrollbarGutter).toBeGreaterThan(0);
    expect(preview.left).toBeGreaterThan(hitArea.getBoundingClientRect().right);
    for (const mark of marks) {
      expect(preview.left).toBeGreaterThan(mark.getBoundingClientRect().left + mark.offsetWidth);
    }
    expect(preview.right).toBeLessThan(scroll.right - scrollbarGutter);
    expect(preview.right).toBeLessThan(profile.element().getBoundingClientRect().left);
    expect(preview.left - canvas.left).toBeCloseTo(canvas.right - preview.right, 0);
  };
  await vi.waitFor(assertProfileBounds);
  profileLayout.assertWidth(50 * rem);

  await page.viewport(1050, 900);
  await vi.waitFor(() => {
    expect(previewRow.clientWidth).toBeLessThan(600);
    assertProfileBounds();
  });
  const frame = profileLayout.frame;
  const seedClicks: string[] = [];
  const onSeedClick = (event: MessageEvent) => {
    if (event.data?.type === "seed-click") seedClicks.push(event.data.seed);
  };
  const seedClickMessages = new AbortController();
  using _seedClickMessages = { [Symbol.dispose]: () => seedClickMessages.abort() };
  window.addEventListener("message", onSeedClick, { signal: seedClickMessages.signal });
  const reportFrame = page.frameLocator(frame);
  await reportFrame.getByRole("button", { name: "4175153" }).click({ position: { x: 70, y: 14 } });
  await vi.waitFor(() => expect(seedClicks).toEqual(["4175153"]));
  await screen.getByRole("button", { name: "Toggle details" }).click();
  await page.viewport(2000, 900);
  for (const [thread, duetLayout] of [
    [chorus, true],
    [regular, false],
  ] as const) {
    if (!duetLayout) useLayoutStore.getState().reset();
    const conversation = await openConversation(thread.id, duetLayout);
    conversation.assertWidth(50 * rem);
    if (thread.id === chorus.id) {
      await expect.element(screen.getByRole("button", { name: "Stop generation" })).toBeEnabled();
      expect(conversation.canvas.querySelector("[data-duet-task-status]")).toBeNull();
    }
    await vi.waitFor(() => conversation.assertRenderWidth(50 * rem));
  }
  const regularLayout = await openConversation(regular.id, false);
  root.dataset.htmlPreviewWidth = "wide";
  await vi.waitFor(() => regularLayout.assertRenderWidth(72 * rem));
  root.dataset.htmlPreviewWidth = "full";
  await vi.waitFor(() => regularLayout.assertRenderWidth(regularLayout.availableWidth()));
  regularLayout.assertWidth(50 * rem);

  await page.viewport(500, 900);
  await vi.waitFor(() => regularLayout.assertRenderWidth(regularLayout.availableWidth()));
  const narrowReportFrame = page.frameLocator(regularLayout.frame);
  await narrowReportFrame
    .getByRole("button", { name: "4175153" })
    .click({ position: { x: 70, y: 14 } });
  await vi.waitFor(() => expect(seedClicks).toEqual(["4175153", "4175153"]));
  await page.viewport(2000, 900);

  for (const [thread, duetLayout] of [
    [duet, true],
    [chorus, true],
    [solo, false],
    [regular, false],
  ] as const) {
    const { canvas } = await openConversation(thread.id, duetLayout);
    const composer = canvas.querySelector<HTMLElement>("[data-chat-composer-main-surface]")!;
    for (const width of [800, 700, 1600]) {
      await page.viewport(width, 900);
      await vi.waitFor(() => assertComposerFooterBounds(composer));
    }
  }
});

it("shows a Duet history window without user prompts while a Solo is pending", async () => {
  const history = threadWithHistory("captain:assistant-only-window:0", 56);
  const solo = { ...threadWithHistory("pending-solo", 0), delegatedSoloOf: history.id };
  const duet = {
    ...history,
    items: history.items.filter((item) => item.type === "assistant_message").slice(-10),
    subagents: [runningSoloDelegation(history, solo)],
  };
  using _environment = installFakeEnvironment([duet, solo], { supportsCaptains: true });
  appAtomRegistry.reset();
  using _registry = { [Symbol.dispose]: () => appAtomRegistry.reset() };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${duet.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    container: appContainer(),
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(screen.getByText(`Answer 55 for ${duet.id}.`)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Prepare recap" }))
    .not.toBeInTheDocument();
});

it("restores a revisited Duet timeline where the reader left it", async () => {
  await using _viewport = await appViewport(1400, 900);
  useLayoutStore.getState().reset();
  using _layout = { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
  const atlas = threadWithHistory("captain:reading-atlas:0", 35);
  const scout = threadWithHistory("captain:reading-scout:0", 1);
  using _environment = installFakeEnvironment([atlas, scout], { supportsCaptains: true });
  const captains = [atlas, scout].map(
    (thread) =>
      ({
        id: CaptainId.make(thread.id),
        primaryThreadId: thread.id,
        earlierThreadIds: [],
        name: thread.id,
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
      }) satisfies Captain,
  );
  using _captains = answerRpc(WS_METHODS.captainsSubscribe, () =>
    Stream.concat(Stream.succeed({ captains, documents: [], memories: [] }), Stream.never),
  );
  appAtomRegistry.reset();
  using _registry = { [Symbol.dispose]: () => appAtomRegistry.reset() };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  setDuetShellForTest(true);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${atlas.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    container: appContainer(),
    // AppRoot brings its own router.
    router: false,
  });
  const open = (threadId: ThreadId) =>
    act(() =>
      router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId },
      }),
    );
  const scroller = () =>
    screen
      .getByRole("region", { name: "Conversation" })
      .element()
      .querySelector<HTMLElement>(".messages-timeline-scroll")!;
  await vi.waitFor(() => expect(scroller().scrollTop).toBeGreaterThan(500));
  const atlasScroller = scroller();
  await act(() => atlasScroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 })));
  const readingOffset = 250;
  await act(() => {
    atlasScroller.scrollTop = readingOffset;
  });
  const scrollToEnd = screen.getByRole("button", { name: "Scroll to end" });
  await expect.element(scrollToEnd).toBeVisible();
  await vi.waitFor(() => expect(atlasScroller.scrollTop).toBeCloseTo(readingOffset, 0));

  await open(scout.id);
  await expect.element(screen.getByText(`Answer 0 for ${scout.id}.`)).toBeVisible();
  await open(atlas.id);
  await expect.element(scrollToEnd).toBeVisible();
  const revisitedScroller = scroller();
  await vi.waitFor(() => expect(revisitedScroller.scrollTop).toBeCloseTo(readingOffset, 0));
});

it("opens, swaps and closes Duet Solos beside the chat, or opens one in a full tab", async () => {
  await using _viewport = await appViewport(1100, 780);
  useLayoutStore.getState().reset();
  using _layout = { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
  const history = threadWithHistory("captain:lineage-panel:0", 1);
  const duet = {
    ...history,
    runs: history.runs.map((run) => ({ ...run, status: "running" as const, completedAt: null })),
  };
  const first = {
    ...threadWithHistory("lineage-panel-first", 1),
    title: "Review the layout",
    delegatedSoloOf: duet.id,
  };
  const second = {
    ...threadWithHistory("lineage-panel-second", 1),
    title: "Check keyboard navigation",
    delegatedSoloOf: duet.id,
  };
  const finished = {
    ...threadWithHistory("lineage-panel-finished", 1),
    title: "Verify contrast",
    delegatedSoloOf: duet.id,
  };
  const captain = {
    id: CaptainId.make("lineage-panel"),
    primaryThreadId: duet.id,
    earlierThreadIds: [],
    name: "Ye",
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
  } satisfies Captain;
  using _environment = installFakeEnvironment(
    [
      {
        ...duet,
        subagents: [runningSoloDelegation(duet, first), runningSoloDelegation(duet, second)],
      },
      first,
      second,
      finished,
    ],
    { supportsCaptains: true, supportsThreadStop: true, acceptCommands: true },
  );
  using _captains = answerRpc(WS_METHODS.captainsSubscribe, () =>
    Stream.concat(
      Stream.succeed({ captains: [captain], documents: [], memories: [] }),
      Stream.never,
    ),
  );
  appAtomRegistry.reset();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  setDuetShellForTest(true);
  setTheme("ksg-salon");
  onTestFinished(() => {
    setTheme("system");
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, duet.id);
  using _surfaces = {
    [Symbol.dispose]: () => useRightPanelStore.getState().close(threadRef),
  };
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${duet.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    container: appContainer(),
    // AppRoot brings its own router.
    router: false,
  });
  const openPane = screen.getByTestId("side-thread-pane");
  const profile = screen.getByRole("region", { name: "Thread details" });
  const primaryChat = screen.getByRole("button", { name: "Duet menu for Ye" });
  const editor = screen.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  const stop = screen.getByRole("button", { name: "Stop generation" });
  await expect.element(stop).toBeEnabled();
  expect(
    screen.container.querySelector("[data-chat-composer-stack] [data-duet-task-status]"),
  ).toBeNull();
  await userEvent.click(editor);
  await insertText("Follow up on the layout");
  await expect.element(editor).toHaveTextContent("Follow up on the layout");
  await expect.element(stop).toBeEnabled();
  await stop.click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "thread.stop", threadId: duet.id }),
    ),
  );
  await screen.getByRole("button", { name: "Toggle details" }).click();
  const firstRow = profile.getByRole("button", { name: /Review the layout, Working/ });
  const secondRow = profile.getByRole("button", { name: /Check keyboard navigation, Working/ });
  const paneOf = (element: Element) => element.closest<HTMLElement>("[data-layout-pane-id]");
  const chatPane = () => paneOf(primaryChat.element());
  const sidePane = () => paneOf(openPane.element());
  const detailsView = () =>
    document.querySelector("[data-thread-details-pane]")?.getAttribute("data-thread-details-pane");
  const expectBeside = (left: () => Element | null, right: () => Element | null) =>
    vi.waitFor(() => {
      const leftBox = left()?.getBoundingClientRect();
      const rightBox = right()?.getBoundingClientRect();
      if (!leftBox || !rightBox) throw new Error("Expected both panes to be mounted");
      expect(Math.abs(rightBox.left - leftBox.right)).toBeLessThanOrEqual(1);
      return { leftBox, rightBox };
    });

  await firstRow.click();
  await expect.element(openPane).toHaveAttribute("data-side-chat-pane", first.id);
  await expect.element(primaryChat).toBeVisible();
  await expect.element(profile).not.toBeInTheDocument();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${duet.id}`);
  await expectBeside(chatPane, sidePane);
  await vi.waitFor(() => {
    expect(chatPane()?.getBoundingClientRect().width).toBeGreaterThanOrEqual(420);
    expect(sidePane()?.getBoundingClientRect().width).toBeGreaterThanOrEqual(360);
  });
  expect(
    findLayoutChatForThread(useLayoutStore.getState().layout, threadRef)?.workspace.columns,
  ).toHaveLength(2);

  await screen.getByRole("button", { name: "Back to the Duet" }).click();
  await expect.element(openPane).not.toBeInTheDocument();
  await expect.element(profile).toBeVisible();
  expect(detailsView()).toBe("details");

  await page.viewport(1280, 728);
  await profile.getByRole("button", { name: /^History/ }).click();
  await page.getByRole("button", { name: /^Mar \d+/, expanded: false }).click();
  const finishedRow = page.getByRole("button", { name: /^Verify contrast.*Ready for you/ });
  await act(() => (finishedRow.element() as HTMLElement).focus());
  await userEvent.keyboard("{Enter}");
  await expect.element(openPane).toHaveAttribute("data-side-chat-pane", finished.id);
  await expect.element(primaryChat).toBeVisible();
  await expect.element(profile).not.toBeInTheDocument();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${duet.id}`);
  await expectBeside(chatPane, sidePane);
  expect(
    findLayoutChatForThread(useLayoutStore.getState().layout, threadRef)?.workspace.columns,
  ).toHaveLength(2);

  await screen.getByRole("button", { name: "Back to the Duet" }).click();
  await expect.element(openPane).not.toBeInTheDocument();
  await vi.waitFor(() => {
    const pane = document.querySelector("[data-thread-details-pane]");
    expect(pane?.getAttribute("data-thread-details-pane")).toBe("history");
    expect((pane as HTMLElement).getBoundingClientRect().width).toBeGreaterThan(0);
  });

  await page.getByRole("button", { name: "Back to details" }).click();
  await page.viewport(1920, 900);
  await vi.waitFor(() => expect(readableLayoutColumnShare()).toBeLessThan(1 / 3));
  await firstRow.click();
  await expect.element(openPane).toHaveAttribute("data-side-chat-pane", first.id);
  await expect.element(primaryChat).toBeVisible();
  await expect.element(profile).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${duet.id}`);
  expect(
    findLayoutChatForThread(useLayoutStore.getState().layout, threadRef)?.workspace.columns,
  ).toHaveLength(3);
  const profilePane = () => paneOf(profile.element());
  await expectBeside(profilePane, sidePane);
  const wideSidePane = sidePane();
  await vi.waitFor(() => {
    expect(chatPane()?.getBoundingClientRect().width).toBeGreaterThanOrEqual(420);
    expect(sidePane()?.getBoundingClientRect().width).toBeGreaterThanOrEqual(420);
  });

  await secondRow.click();
  await expect.element(openPane).toHaveAttribute("data-side-chat-pane", second.id);
  expect(sidePane()).toBe(wideSidePane);
  expect(screen.container.querySelector(`[data-side-chat-pane="${first.id}"]`)).toBeNull();

  const close = screen.getByRole("button", { name: "Close panel", exact: true });
  await act(() => (close.element() as HTMLElement).focus());
  await userEvent.keyboard("{Enter}");
  await expect.element(openPane).not.toBeInTheDocument();
  await expect.element(primaryChat).toBeVisible();
  await expect.element(profile).toBeVisible();

  await profile.getByRole("button", { name: /^History/ }).click();
  await page.getByRole("button", { name: /^Mar \d+/, expanded: false }).click();
  await finishedRow.click({ button: "middle" });
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${finished.id}`),
  );
  await expect.element(openPane).not.toBeInTheDocument();
  expect(
    findLayoutChatForThread(
      useLayoutStore.getState().layout,
      scopeThreadRef(ENVIRONMENT_ID, finished.id),
    ),
  ).not.toBeNull();
});

it("keeps a Duet's narrow Profile and chat when New tab opens tools by mouse or keyboard", async () => {
  await using _viewport = await appViewport(1600, 900);
  const widthKey = "t3code:duet-profile-width";
  const previousWidth = localStorage.getItem(widthKey);
  localStorage.removeItem(widthKey);
  using _width = {
    [Symbol.dispose]: () => {
      if (previousWidth === null) localStorage.removeItem(widthKey);
      else localStorage.setItem(widthKey, previousWidth);
    },
  };
  useLayoutStore.getState().reset();
  using _layout = { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
  const primary = threadWithHistory("captain:sidebar:0", 1);
  const regular = threadWithHistory("standard-composer", 1);
  const solo = {
    ...threadWithHistory("review-layout", 1),
    title: "Review the layout",
    delegatedSoloOf: primary.id,
  };
  const sideChat = {
    ...threadWithHistory("layout-side-chat", 1),
    title: "Discuss the layout",
    sideChatOf: primary.id,
  };
  const captain = {
    id: CaptainId.make("sidebar"),
    primaryThreadId: primary.id,
    earlierThreadIds: [],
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
  } satisfies Captain;
  const assigned = { ...primary, subagents: [runningSoloDelegation(primary, solo)] };
  using _environment = installFakeEnvironment([assigned, regular, solo, sideChat], {
    supportsCaptains: true,
    supportsCaptainPeerMessaging: true,
    supportsServerBrowser: true,
    acceptCommands: true,
    providers: [
      {
        ...CODEX_PROVIDER,
        models: CODEX_PROVIDER.models.map((model) => ({
          ...model,
          capabilities: createModelCapabilities({
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning effort",
                type: "select",
                options: [
                  { id: "low", label: "Low", isDefault: true },
                  { id: "high", label: "High" },
                ],
                currentValue: "low",
              },
            ],
          }),
        })),
      },
    ],
  });
  using _captains = answerRpc(WS_METHODS.captainsSubscribe, () =>
    Stream.succeed({ captains: [captain], documents: [], memories: [] }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  const note = {
    id: "5bc35318-8211-41b3-8501-a07be85297f7",
    origin: "peer-mail",
    status: "delivered",
    sourceEnvironmentId: EnvironmentId.make("other-environment"),
    sourceEnvironmentLabel: "Build Mac",
    sourceThreadId: ThreadId.make("captain:build:0"),
    sourceTitle: "Build",
    recipientEnvironmentId: ENVIRONMENT_ID,
    recipientThreadId: primary.id,
    recipientCaptainId: captain.id,
    recipientName: captain.name,
    intent: "note",
    text: "The build is ready for review.",
    createdAt: "2026-01-01T00:00:00.000Z",
  } satisfies CaptainPeerMessage;
  const mailbox = vi.fn(() => Effect.succeed({ messages: [note] }));
  using _mailbox = answerRpc(WS_METHODS.captainPeerMailbox, mailbox);
  using _schedules = answerRpc(WS_METHODS.scheduledTasksSubscribe, () =>
    Stream.concat(Stream.succeed({ tasks: [] }), Stream.never),
  );
  const openedBrowser = vi.fn((input: PreviewOpenInput) =>
    Effect.succeed({
      threadId: input.threadId,
      tabId: "tab_duet",
      runtime: "server",
      headless: true,
      navStatus: { _tag: "Idle" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-01-01T00:00:00.000Z",
    } satisfies PreviewSessionSnapshot),
  );
  using _browser = answerRpc(WS_METHODS.previewOpen, openedBrowser);
  const deviceState = {
    hosts: [
      {
        id: "local",
        kind: "local",
        label: "Test Mac",
        platforms: [{ platform: "ios", available: true }],
        hubInstalled: true,
        agentDeviceInstalled: true,
      },
    ],
    hostStatus: "ready",
    hostStatuses: { local: { status: "ready" } },
    devices: [
      {
        hostId: "local",
        id: "phone",
        name: "Test iPhone",
        platform: "ios",
        version: "iOS 26",
        booted: false,
        physical: false,
      },
    ],
    sessions: [],
    onboardingCompleted: true,
    agentAccessEnabled: true,
    hubBasePath: "/api/device-hub",
    revision: 1,
  } satisfies DeviceServiceState;
  using _devices = answerRpc(WS_METHODS.subscribeDeviceState, () =>
    Stream.concat(Stream.succeed(deviceState), Stream.never),
  );
  const openedDevice = vi.fn((input: DeviceOpenInput) =>
    Effect.succeed({
      threadId: input.threadId,
      hostId: input.hostId ?? "local",
      deviceId: input.deviceId,
      platform: "ios",
      openedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  using _device = answerRpc(WS_METHODS.deviceOpen, openedDevice);
  const openedTerminal = vi.fn((input: TerminalOpenInput) =>
    Effect.succeed({
      threadId: input.threadId,
      terminalId: input.terminalId ?? "default",
      cwd: input.cwd,
      worktreePath: input.worktreePath ?? null,
      status: "running",
      pid: 1,
      history: "",
      exitCode: null,
      exitSignal: null,
      label: "Test terminal",
      updatedAt: "2026-01-01T00:00:00.000Z",
    } satisfies TerminalSessionSnapshot),
  );
  using _terminal = answerRpc(WS_METHODS.terminalOpen, openedTerminal);
  appAtomRegistry.reset();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  setDuetShellForTest(true);
  setTheme("ksg-salon");
  onTestFinished(() => {
    setTheme("system");
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, primary.id);
  using _surfaces = {
    [Symbol.dispose]: () => useRightPanelStore.getState().close(threadRef),
  };
  const activeSurface = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef)
      .activeSurfaceId;
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${primary.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    container: appContainer(),
    router: false,
  });
  using _commands = { [Symbol.dispose]: installChatRouteCommands(router) };

  const body = () => document.querySelector<HTMLElement>("[data-chat-composer-body]");
  await vi.waitFor(() => expect(body()).toHaveAttribute("data-composer-duet", "desktop"));
  await expect.element(screen.getByText(note.text, { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Inbox" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Captain messages" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Duet menu for Maria", exact: true }).click();
  await expect.element(page.getByRole("menuitem", { name: "Memory" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Duet notes" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  expect(mailbox).toHaveBeenCalled();
  expect(document.querySelector("[data-composer-placeholder]")?.textContent).toContain("Ask Maria");
  // The attachment and send controls flank the editor inside the shell.
  expect(
    body()!.querySelector('[data-chat-composer-actions="left"] [data-composer-plus-menu]'),
  ).not.toBeNull();
  expect(
    body()!.querySelector('[data-chat-composer-actions="right"] [data-composer-plus-menu]'),
  ).toBeNull();
  const model = screen.getByRole("button", { name: /^GPT-5\.[45], (Low|High)$/ });
  const contextRow = screen.container.querySelector('[data-slot="composer-tray-row"]');
  await expect.element(model).toBeVisible();
  await expect.element(model).toHaveAttribute("aria-label", "GPT-5.4, Low");
  expect(contextRow).not.toBeNull();
  const toolbar = page.elementLocator(contextRow!);
  const writingSurface = () => body()!.closest<HTMLElement>("[data-chat-composer-main-surface]")!;
  const assertAligned = () => {
    const surface = writingSurface().getBoundingClientRect();
    const strip = toolbar.element().getBoundingClientRect();
    expect(strip.left).toBeCloseTo(surface.left, 0);
    expect(strip.right).toBeCloseTo(surface.right, 0);
    expect(strip.top).toBeCloseTo(surface.bottom, 0);
  };
  await vi.waitFor(assertAligned);
  const assertTitleAtStart = () => {
    const title = screen.getByRole("button", { name: "Duet menu for Maria" }).element();
    const header = title.closest("[data-chat-header]")!;
    expect(title.getBoundingClientRect().left - header.getBoundingClientRect().left).toBeCloseTo(
      12,
      0,
    );
  };
  const assertHeroCentered = () => {
    const hero = screen.container.querySelector("[data-captain-header-hero]")!;
    const circle = hero.querySelector("[data-captain-hero-circle]")!.getBoundingClientRect();
    const avatar = hero.querySelector("[data-captain-avatar]")!.getBoundingClientRect();
    const composer = writingSurface().getBoundingClientRect();
    expect(circle.width).toBe(44);
    expect(circle.height).toBe(44);
    expect(avatar.width).toBe(32);
    expect(avatar.height).toBe(32);
    expect(avatar.left + avatar.width / 2).toBeCloseTo(circle.left + circle.width / 2, 0);
    expect(avatar.top + avatar.height / 2).toBeCloseTo(circle.top + circle.height / 2, 0);
    expect(circle.left + circle.width / 2).toBeCloseTo(composer.left + composer.width / 2, 0);
  };
  assertTitleAtStart();
  assertHeroCentered();
  const machine = toolbar.getByLabelText(/^Run on:/);
  const workspace = toolbar.getByRole("button", { name: /^Workspace:|^Branch and workspace:/ });
  const access = toolbar.getByRole("button", { name: /^Permissions:/ });
  await expect.element(machine).toBeVisible();
  expect(machine.element().tagName).toBe("SPAN");
  await expect.element(workspace).toBeVisible();
  await expect.element(access).toBeVisible();
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}m{/Shift}{/ControlOrMeta}");
  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "thread.model-selection.set",
        threadId: primary.id,
        modelSelection: expect.objectContaining({ model: "gpt-5.5" }),
      }),
    ),
  );
  await expect.element(screen.getByRole("button", { name: /^Reasoning:/ })).not.toBeInTheDocument();
  const high = page.getByRole("radio", { name: "High", exact: true });
  await high.click();
  await expect.element(high).toHaveAttribute("aria-checked", "true");
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await expect.element(model).toHaveAttribute("aria-label", "GPT-5.5, High");
  const editor = screen.getByTestId("composer-editor");
  const submit = screen.getByRole("button", { name: "Submit message", exact: true });
  await expect.element(submit).toBeDisabled();
  expect(body()!.querySelector("[data-composer-send-pill]")).toBeNull();
  const emptyHeight = body()!.clientHeight;
  await editor.click();
  await userEvent.keyboard("Keep my draft");
  await expect.element(submit).toBeEnabled();
  assertAligned();
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}Second line");
  await vi.waitFor(() => expect(body()!.clientHeight).toBeGreaterThan(emptyHeight));
  assertAligned();
  expect(editor.element().getBoundingClientRect().right).toBeLessThanOrEqual(
    submit.element().getBoundingClientRect().left,
  );
  using _uploads = acceptAttachmentUploads();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  )!;
  const files = new DataTransfer();
  files.items.add(new File([PNG], "layout.png", { type: "image/png" }));
  input.files = files.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await expect.element(screen.getByRole("img", { name: "layout.png" })).toBeVisible();
  assertAligned();

  // Details stay closed until asked for.
  expect(document.querySelector("[data-thread-details-panel]")).toBeNull();

  await page.viewport(1280, 900);
  await screen.getByRole("button", { name: "Toggle details" }).click();
  const profile = page.getByRole("region", { name: "Thread details" });
  // The pane opens on the Duet's own header: its name and status.
  const paneHeading = page.getByRole("heading", { name: "Maria", exact: true, level: 2 });
  await expect.element(paneHeading).toBeVisible();
  expect(activeSurface()).toBe("captain-brief");
  const lineageRow = profile.getByRole("button", { name: /Review the layout, Working/ });
  await expect.element(lineageRow).toBeVisible();
  await expect.element(profile.getByRole("region", { name: "Side chats" })).not.toBeInTheDocument();
  // A Duet's Solos stand in for Lineage.
  expect(profile.getByRole("region", { name: "Lineage" }).elements()).toHaveLength(0);
  expect(
    document.querySelector("[data-thread-details-panel]")?.closest("[data-thread-details-pane]"),
  ).not.toBeNull();
  const chatPane = () => body()!.closest<HTMLElement>("[data-layout-pane-id]")!;
  const profilePane = () => profile.element().closest<HTMLElement>("[data-layout-pane-id]")!;
  await vi.waitFor(() => {
    const chatBox = chatPane().getBoundingClientRect();
    const profileBox = profilePane().getBoundingClientRect();
    expect(chatBox.width).toBeGreaterThan(600);
    expect(profileBox.width).toBeCloseTo(340, 0);
    expect(profileBox.left).toBeCloseTo(chatBox.right, 0);
    expect(profileBox.right).toBeLessThanOrEqual(window.innerWidth);
    assertHeroCentered();
  });
  expect(profilePane().querySelector("[data-right-panel-tabbar]")).toBeNull();
  const resize = screen.getByRole("separator", { name: "Resize panel" });
  await act(() => (resize.element() as HTMLElement).focus());
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(resize).toHaveAttribute("aria-valuenow", "356");
  expect(JSON.parse(localStorage.getItem(widthKey)!)).toBe(356);
  const composerWidth = () => body()!.getBoundingClientRect().width;
  expect(profile.element().querySelector("[data-chat-composer-resting-controls]")).toBeNull();

  // Drag at a constant window width, and check reflow before pointer release.
  await vi.waitFor(() => {
    expect(profilePane().getBoundingClientRect().right).toBeLessThanOrEqual(1280);
    expect(resize.element()).toHaveAttribute("aria-valuenow", "356");
  });
  const composerAt356 = composerWidth();
  const bounds = resize.element().getBoundingClientRect();
  const x = bounds.left + bounds.width / 2;
  const y = bounds.top + bounds.height / 2;
  const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", offset: number) =>
    cdp().send("Input.dispatchMouseEvent", {
      type,
      x: x + offset,
      y,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });
  await mouse("mousePressed", 0);
  try {
    await mouse("mouseMoved", 116);
    await expect.element(resize).toHaveAttribute("aria-valuenow", "240");
    expect(profile.element().scrollWidth).toBeLessThanOrEqual(profile.element().clientWidth + 1);
    expect(composerWidth()).toBeGreaterThan(composerAt356);
    await expect.element(lineageRow).toBeVisible();
    await expect.element(model).toBeEnabled();

    await mouse("mouseMoved", 0);
    await expect.element(resize).toHaveAttribute("aria-valuenow", "356");
    await vi.waitFor(() => expect(composerWidth()).toBeCloseTo(composerAt356, 0));
  } finally {
    await mouse("mouseReleased", 0);
  }
  await page.viewport(1050, 900);
  await vi.waitFor(() => {
    expect(profilePane().getBoundingClientRect().width).toBeLessThan(356);
    expect(chatPane().getBoundingClientRect().width).toBeGreaterThanOrEqual(420);
    assertAligned();
    assertTitleAtStart();
    expect(screen.container.querySelector("[data-captain-header-hero]")).toBeVisible();
  });
  for (const control of [machine, workspace, model, access]) {
    await expect.element(control).toBeVisible();
  }
  await vi.waitFor(() => {
    const strip = toolbar.element().getBoundingClientRect();
    for (const control of [machine, workspace, model, access]) {
      const bounds = control.element().getBoundingClientRect();
      expect(bounds.left).toBeGreaterThanOrEqual(strip.left);
      expect(bounds.right).toBeLessThanOrEqual(strip.right);
    }
  });
  await page.viewport(1600, 900);
  await expect.element(resize).toHaveAttribute("aria-valuenow", "356");
  await expect.element(model.getByText("High", { exact: true })).toBeVisible();
  await expect.element(access.getByText("Full access", { exact: true })).toBeVisible();
  await model.click();
  const low = page.getByRole("radio", { name: "Low, Default", exact: true });
  await low.click();
  await expect.element(low).toHaveAttribute("aria-checked", "true");
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await expect.element(model).toHaveAttribute("aria-label", "GPT-5.5, Low");
  await expect.element(machine).toBeVisible();

  // Hiding Lineage from the details menu leaves a Duet's Solos available.
  expect(page.getByRole("region", { name: "Thread details" }).elements()).toHaveLength(1);
  await profile.click({ button: "right" });
  await page.getByRole("menuitemcheckbox", { name: "Lineage", exact: true }).click();
  await expect.element(lineageRow).toBeVisible();
  await userEvent.keyboard("{Escape}");

  const layout = () => useLayoutStore.getState().layout;
  const originalChat = findLayoutChatForThread(layout(), threadRef)!;
  const assertSeparatePanes = () => {
    expect(findLayoutChatForThread(layout(), threadRef)?.tab.id).toBe(originalChat.tab.id);
    expect(findLayoutChatForThread(layout(), threadRef)?.pane.activeTabId).toBe(
      originalChat.tab.id,
    );
    expect(
      findLayoutSurfaceTabs(layout(), threadRef).some(
        ({ tab }) => tab.content.kind === "surface" && tab.content.surfaceId === "captain-brief",
      ),
    ).toBe(true);
    const workspace = findLayoutChatForThread(layout(), threadRef)!.workspace;
    expect(
      workspace.columns.flatMap(({ panes }) => panes).every(({ tabs }) => tabs.length === 1),
    ).toBe(true);
  };
  const launcher = screen.getByRole("list", { name: "New tab", exact: true });
  await screen.getByRole("button", { name: "New tab", exact: true }).click();
  await expect.element(launcher).toBeVisible();
  await expect.element(launcher.getByText("Start a thread in")).toBeVisible();
  assertSeparatePanes();
  await launcher.getByRole("button", { name: /^Browser/ }).click();
  await vi.waitFor(() =>
    expect(selectFocusedTab(layout())?.content).toMatchObject({
      kind: "surface",
      threadRef,
      surfaceId: "browser:tab_duet",
    }),
  );
  expect(openedBrowser).toHaveBeenCalledWith(
    expect.objectContaining({ threadId: primary.id, runtime: "server" }),
  );
  assertSeparatePanes();

  await paneHeading.click();
  expect(selectFocusedTab(layout())?.content).toMatchObject({ surfaceId: "captain-brief" });
  await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
  await expect.element(launcher).toBeVisible();
  assertSeparatePanes();
  await launcher.getByRole("button", { name: /^Device/ }).click();
  await screen.getByRole("button", { name: "Start Test iPhone" }).click();
  await vi.waitFor(() =>
    expect(openedDevice).toHaveBeenCalledWith({
      threadId: primary.id,
      hostId: "local",
      deviceId: "phone",
      platform: "ios",
    }),
  );
  assertSeparatePanes();
  await paneHeading.click();
  await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
  await expect.element(launcher).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(launcher).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Keep my draft");
  expect(editor.element().textContent).toContain("Second line");

  await paneHeading.click();
  await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
  await launcher.getByRole("button", { name: /^Terminal/ }).click();
  await expect.element(launcher).not.toBeInTheDocument();
  const terminalPane = () =>
    findLayoutSurfaceTabs(layout(), threadRef).find(
      ({ tab }) =>
        tab.content.kind === "surface" && tab.content.surfaceId === THREAD_TERMINAL_SURFACE_ID,
    );
  const assertTerminalBelow = async () => {
    await vi.waitFor(() => {
      const chat = findLayoutChatForThread(layout(), threadRef)!;
      const terminal = terminalPane()!;
      expect(terminal.column.id).toBe(chat.column.id);
      expect(terminal.column.panes.indexOf(terminal.pane)).toBe(
        chat.column.panes.indexOf(chat.pane) + 1,
      );
      const terminalElement = document.querySelector(`[data-layout-tab-id="${terminal.tab.id}"]`)!;
      expect(terminalElement.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        editor.element().getBoundingClientRect().bottom,
      );
    });
    assertSeparatePanes();
  };
  await assertTerminalBelow();
  await vi.waitFor(() => expect(openedTerminal).toHaveBeenCalledOnce());
  expect(openedTerminal.mock.calls[0]![0].threadId).toBe(primary.id);
  const drawerState = () =>
    selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      threadRef,
    );
  const sessionIds = drawerState().terminalIds;
  await paneHeading.click();
  await userEvent.keyboard("{ControlOrMeta>}j{/ControlOrMeta}");
  await vi.waitFor(() => expect(terminalPane()).toBeUndefined());
  expect(drawerState().terminalIds).toEqual(sessionIds);
  await paneHeading.click();
  await userEvent.keyboard("{ControlOrMeta>}j{/ControlOrMeta}");
  await assertTerminalBelow();
  expect(drawerState().terminalIds).toEqual(sessionIds);
  expect(openedTerminal).toHaveBeenCalledOnce();

  // Details come forward over a surface the user picked, then close the pane; the pick stays.
  await page
    .elementLocator(document.querySelector("[data-thread-details-pane]")!)
    .getByRole("button", { name: "Add panel surface" })
    .click();
  await page.getByRole("menuitem", { name: /^Files/ }).click();
  await vi.waitFor(() => expect(activeSurface()).toBe("files"));
  const panelState = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
  await screen.getByRole("button", { name: "Toggle details" }).click();
  await vi.waitFor(() => expect(activeSurface()).toBe("captain-brief"));
  await screen.getByRole("button", { name: "Toggle details" }).click();
  await vi.waitFor(() => expect(panelState().isOpen).toBe(false));
  expect(panelState().surfaces.map(({ id }) => id)).toContain("files");

  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: regular.id },
    }),
  );
  await vi.waitFor(() => expect(body()?.hasAttribute("data-composer-duet")).toBe(false));
  await vi.waitFor(() => {
    const controls = document.querySelector("[data-chat-composer-resting-controls]");
    expect(controls).not.toBeNull();
    expect(controls!.closest('[data-slot="composer-tray-row"]')).not.toBeNull();
  });
  expect(body()!.querySelector('[data-chat-composer-actions="left"]')).toBeNull();
  expect(body()!.closest("[data-duet-conversation]")).toBeNull();
  expect(body()!.closest("[data-chat-column]")?.querySelector("[data-layout-new-tab]")).toBeNull();
  setTheme("t3-chat");
  await vi.waitFor(() => expect(document.documentElement.dataset.themeId).toBe("t3-chat"));
  expect(useLayoutStore.getState().singleViewPanes).toBe(true);
  expect(body()?.hasAttribute("data-composer-duet")).toBe(false);
});

it("keeps earlier Duet history accessible in a fresh conversation", async () => {
  await using _viewport = await appViewport();
  useLayoutStore.getState().reset();
  using _layout = { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
  const old = threadWithHistory("captain:earlier-render:0", 3);
  const primary = threadWithHistory("captain:earlier-render:1", 0);
  const captain = {
    id: CaptainId.make("earlier-render"),
    primaryThreadId: primary.id,
    earlierThreadIds: [old.id],
    earlierThreadEndReasons: ["manual"],
    name: "Coordinator",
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
  } satisfies Captain;
  using _environment = installFakeEnvironment([old, primary], { supportsCaptains: true });
  using _captains = answerRpc(WS_METHODS.captainsSubscribe, () =>
    Stream.succeed({ captains: [captain], documents: [], memories: [] }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  appAtomRegistry.reset();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${primary.id}`] }),
  );
  await router.load();
  // This test supplies its own router to exercise the whole workspace.
  await using screen = await render(<AppRoot router={router} />, {
    container: appContainer(),
    router: false,
  });

  const showEarlier = screen.getByRole("button", { name: "Show earlier conversation" });
  await expect.element(showEarlier).toBeVisible();
  const tabs = screen.getByRole("region", { name: "Thread tabs" });
  expect(showEarlier.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
    tabs.element().getBoundingClientRect().bottom,
  );
  await userEvent.click(showEarlier);

  await expect.element(screen.getByText("Earlier conversation", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(`${old.id}: question 2`, { exact: true })).toBeVisible();
  await expect.element(screen.getByText(`Answer 2 for ${old.id}.`, { exact: true })).toBeVisible();
  expect(document.querySelector("[data-chat-composer-overlay]")).toHaveAttribute(
    "data-chat-composer-layout",
    "docked",
  );
});

it("a new thread on a branch with changes opens them from thread details", async () => {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  using _environment = installFakeEnvironment([]);
  using _status = answerRpc(WS_METHODS.subscribeVcsStatus, () =>
    Stream.concat(
      Stream.make({
        _tag: "snapshot" as const,
        local: {
          isRepo: true,
          hasPrimaryRemote: false,
          isDefaultRef: false,
          refName: "feature",
          hasWorkingTreeChanges: false,
          workingTree: { files: [], insertions: 0, deletions: 0 },
          branchChanges: { baseRef: "main", insertions: 150, deletions: 97 },
        },
        remote: null,
      }),
      Stream.never,
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-43905");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-43905"),
      // Its own checkout, so the status subscription is this test's and not an earlier one's.
      worktreePath: "/workspace/render-43905",
    });

  await page.viewport(1400, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await page.getByRole("button", { name: "Toggle details" }).click();
  const changesRow = page.getByRole("button", {
    name: /^Changes\s*vs main\s*150 additions, 97 deletions/,
  });
  // The row already shows the branch's totals, so it has to open them.
  await expect.element(changesRow).toBeEnabled();

  await changesRow.click();
  // The panel reads the draft's checkout; without one it asks for a thread instead.
  await expect.element(page.getByText("Loading changes...")).toBeVisible();
});

async function renderRunningThread(name: string) {
  const thread = threadWithHistory(name, 1);
  const environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const running = { ...thread.runs[0]!, status: "running" as const, completedAt: null };
  await act(() => emitThreadEvent(thread.id, { type: "run.updated", payload: running }));
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await expect.element(editor).toBeVisible();
  const composer = page.elementLocator(editor.element().closest("[data-chat-composer-stack]")!);
  await expect.element(composer.getByRole("button", { name: "Stop generation" })).toBeVisible();
  return {
    composer,
    editor,
    [Symbol.asyncDispose]: async () => {
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

it("/clear after an unresolved context reference shows plain send during a running turn", async () => {
  await using _viewport = await appViewport();
  await using view = await renderRunningThread("clear-dangling-reference");
  await userEvent.click(view.editor);
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "[Reply](t3-context://v1/response/response_gone) ");
  view.editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await insertText("/clear ");

  // Enter strips the reference and runs `/clear` locally, so it must not offer to steer.
  await expect.element(view.composer.getByRole("button", { name: "Submit message" })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Your next message starts a fresh session")).toBeVisible();
});

it("/clear with a still-compressing image offers to steer or queue during a running turn", async () => {
  await using _viewport = await appViewport();
  await using view = await renderRunningThread("clear-compressing-image");
  const compressed = Promise.withResolvers<void>();
  compression.gate = compressed.promise;
  using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
  using _uploads = acceptAttachmentUploads();
  await userEvent.click(view.editor);
  await insertText("/clear ");
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  view.editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));

  // Enter waits for the image and sends `/clear` with it to the agent, not as a local command.
  await expect
    .element(view.composer.getByRole("button", { name: /^(Steer|Queue) message$/ }))
    .toBeVisible();
  compressed.resolve();
});

it("the alternate steer shortcut sends the first queued message from an empty composer", async () => {
  const history = threadWithHistory("steer-first-queued", 3);
  const [active, first, second] = history.runs;
  const thread = {
    ...history,
    runs: [
      { ...active!, status: "starting" as const, startedAt: null, completedAt: null },
      ...[first!, second!].map((run) => ({
        ...run,
        status: "queued" as const,
        startedAt: null,
        completedAt: null,
      })),
    ],
    items: history.items.filter((item) => item.type === "user_message"),
  };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    followUpBehavior: "queue",
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect
    .element(page.getByRole("button", { name: "Steer", exact: true }).first())
    .toBeEnabled();
  await page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true }).click();
  await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");

  await vi.waitFor(() => {
    expect(
      dispatchedCommands().filter((command) => command.type === "queued-message.promote-to-steer"),
    ).toEqual([
      expect.objectContaining({
        threadId: thread.id,
        queuedRunId: first!.id,
        targetRunId: active!.id,
      }),
    ]);
  });
});

it("keeps an edited queued message open when moving it to the stash fails", async () => {
  using _stash = discardStashAfterTest();
  const name = "stash-queued-edit-refused";
  const history = threadWithHistory(name, 2);
  const thread = {
    ...history,
    runs: [
      { ...history.runs[0]!, status: "running" as const, completedAt: null },
      { ...history.runs[1]!, status: "queued" as const, startedAt: null, completedAt: null },
    ],
    items: history.items.filter((item) => item.id !== `${name}-assistant-1`),
  };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "queued-run.cancel",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await page.getByRole("button", { name: "Edit queued message" }).click();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}` });
  await editor.click();
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  await insertText("Send this version instead");
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().some((command) => command.type === "queued-run.cancel")).toBe(true),
  );
  await act(() => rejectPendingCommand("The queued message could not be canceled."));

  expect(page.getByRole("button", { name: /^Stashed prompts/ }).elements().length).toBe(0);
  expect(editor.element().textContent).toContain("Send this version instead");
  await expect
    .element(page.getByText("Could not move the queued message to the stash"))
    .toBeInTheDocument();
});

it("picking /clear while editing a queued message does not arm a fresh session", async () => {
  await using _viewport = await appViewport();
  const name = "clear-queued-edit";
  const history = threadWithHistory(name, 2);
  const thread = {
    ...history,
    runs: [
      { ...history.runs[0]!, status: "running" as const, completedAt: null },
      { ...history.runs[1]!, status: "queued" as const, startedAt: null, completedAt: null },
    ],
    items: history.items.filter((item) => item.id !== `${name}-assistant-1`),
  };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  await page.getByRole("button", { name: "Edit queued message" }).click();
  await expect.element(page.getByText("Editing in the composer")).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  await insertText("/");
  await expect.element(page.getByRole("option", { name: /^\/model/ })).toBeVisible();

  // The queued edit owns the composer, as on mobile, so /clear must not arm the next send.
  expect(page.getByRole("option", { name: /^\/clear/ }).query()).toBeNull();
  await expect.element(page.getByText("Editing in the composer")).toBeVisible();
  await expect
    .element(page.getByText("Your next message starts a fresh session"))
    .not.toBeInTheDocument();
});

it("opening the right panel keeps the chat on screen", async () => {
  useLayoutStore.getState().reset();
  using _layout = { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
  const thread = threadWithHistory("thread-panel", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  act(() => useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "diff"));

  // The chat once rendered forever here, and the app's error screen replaced both.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-active-tab='true']")).toHaveTextContent("Diff"),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("highlights the top match when a second @ mention search resolves after kept results", async () => {
  const draftId = DraftId.make("draft-mention-second-query");
  using _environment = installFakeEnvironment([]);
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-mention-second-query"),
      // Its own checkout, so searchEntries does not reuse cached results from an earlier run.
      worktreePath: "/workspace/mention-second-query",
    });
  let releaseSecondSearch = () => {};
  const secondSearchGate = new Promise<void>((resolve) => {
    releaseSecondSearch = resolve;
  });
  const requestedQueries: string[] = [];
  using _searchEntries = answerRpc(
    WS_METHODS.projectsSearchEntries,
    ({ query }: { query: string }) => {
      requestedQueries.push(query);
      if (query === "caf") {
        return Effect.promise(() => secondSearchGate).pipe(
          Effect.as({
            entries: [
              { path: "docs/café-résumé.txt", kind: "file" as const },
              { path: "docs/my notes file.md", kind: "file" as const },
            ],
            truncated: false,
          }),
        );
      }
      return Effect.succeed({
        entries: [
          { path: "docs/my notes file.md", kind: "file" as const },
          { path: "lib/index.ts", kind: "file" as const },
        ],
        truncated: false,
      });
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  const editor = await vi.waitFor(() => {
    const focusedEditor = document.querySelector(
      '[data-layout-pane-focused="true"][data-layout-pane-id] [data-testid="composer-editor"]',
    );
    expect(focusedEditor).not.toBeNull();
    return page.elementLocator(focusedEditor!);
  });
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("@notes");
  await expect
    .element(page.getByRole("option", { name: /my notes file\.md/ }))
    .toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveTextContent("my notes file.md");

  await insertText("@caf");
  await vi.waitFor(() => expect(requestedQueries).toContain("caf"));
  await expect.element(page.getByRole("option", { name: /my notes file\.md/ })).toBeVisible();
  releaseSecondSearch();

  await expect
    .element(page.getByRole("option", { name: /café-résumé\.txt/ }))
    .toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveTextContent("my notes file.md café-résumé.txt");
});

it("a folder dropped with the caret inside the prompt keeps its path", async () => {
  const thread = threadWithHistory("folder-drop", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}` });
  await userEvent.click(editor);
  await userEvent.keyboard("fix this bug{ArrowLeft}{ArrowLeft}{ArrowLeft}");

  const dropTarget = editor.element().closest("[data-chat-workspace-drop-target]");
  const folder = new File([], "reports");
  // A real DataTransfer cannot hold a directory entry, so the drop carries a stand-in.
  const folderDrag = (type: string) => {
    const event = new DragEvent(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: {
        types: ["Files"],
        files: [folder],
        items: [
          {
            kind: "file",
            getAsFile: () => folder,
            webkitGetAsEntry: () => ({ isDirectory: true }),
          },
        ],
        dropEffect: "none",
      },
    });
    return event;
  };
  {
    // Only what a drop reads; a fuller bridge would switch the whole app into desktop mode.
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dropTarget?.dispatchEvent(folderDrag("dragenter"));
    });
    await act(() => {
      dropTarget?.dispatchEvent(folderDrag("drop"));
    });
  }

  await expect.element(page.getByRole("button", { name: "Preview /tmp/reports" })).toBeVisible();
  expect(editor.element().textContent).toContain("fix this");
});

it("choice-only pending question keeps keyboard focus in the composer", async () => {
  await using _viewport = await appViewport();
  const thread = threadWithHistory("thread-choice-question-focus", 1);
  const asking = threadWithQuestion("thread-choice-question-focus", "Pick an option?");
  const [request] = asking.runtimeRequests ?? [];
  const question = asking.items.at(-1);
  if (!request || !question) throw new Error("threadWithQuestion has no question");
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    container: appContainer(),
    router: false,
  });
  using _focus = { [Symbol.dispose]: startWorkspaceFocus(router) };
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await expect.element(editor).toBeVisible();
  const composer = page.elementLocator(editor.element().closest("[data-chat-composer-stack]")!);
  await userEvent.click(editor);
  await expect.element(editor).toHaveFocus();

  await emitThreadEvent(thread.id, { type: "turn-item.updated", payload: question });
  await emitThreadEvent(thread.id, { type: "runtime-request.updated", payload: request });
  await expect.element(page.getByText("Pick an option?")).toBeVisible();
  await expect.element(composer.getByTitle("Hide the question and its options")).toHaveFocus();
});

it("deleting a side chat with its Delete button does not add it to Reopen Closed Tab history", async () => {
  await page.viewport(1400, 900);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const thread = threadWithHistory("side-delete-reopen", 1);
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  // The surface host reads its parent from the shell snapshot, which can outlive the previous app.
  appAtomRegistry.reset();
  resetConfirmDialogForTests();
  using _confirmDialog = { [Symbol.dispose]: resetConfirmDialogForTests };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useRightPanelStore.setState({ byThreadKey: {} });
  useClosedViewStore.setState({ entries: [] });
  using _closedViews = { [Symbol.dispose]: () => useClosedViewStore.setState({ entries: [] }) };
  useClosedViewStore.getState().remember({
    kind: "panel-tab",
    threadRef: parentRef,
    surface: { kind: "diff", id: "diff" },
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await insertText("/side check this");
  await userEvent.keyboard("{Enter}");

  const deleteButton = screen.getByRole("button", { name: "Delete side chat", exact: true });
  await expect.element(deleteButton).toBeEnabled();
  await userEvent.click(deleteButton);
  await userEvent.click(page.getByRole("button", { name: "Confirm", exact: true }));

  await expect.element(screen.getByTestId("side-thread-pane")).not.toBeInTheDocument();
  expect(
    useClosedViewStore
      .getState()
      .entries.map((entry) => (entry.kind === "panel-tab" ? entry.surface.id : entry.kind)),
  ).toEqual(["diff"]);
});

// Keep touch emulation last. Disabling it leaves headless Chromium with pointer:none
// instead of pointer:fine, which hides the narrow timeline minimap for the rest of the page.
it.each([
  { device: "phone", width: 390, height: 844 },
  { device: "iPad", width: 820, height: 1180 },
])(
  "shows and accepts a suggested prompt on a touch-only $device",
  async ({ device, width, height }) => {
    await using _viewport = await appViewport(width, height);
    const thread = threadWithHistory(`thread-touch-suggestion-${device}`, 1);
    const runId = thread.runs[0]!.id;
    using _environment = installFakeEnvironment([thread], {
      settings: { promptSuggestionsEnabled: true },
    });
    using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
      Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
        Stream.concat(Stream.never),
      ),
    );
    const touch = cdp();
    await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await using _touch = {
      async [Symbol.asyncDispose]() {
        await touch.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      },
    };
    const tap = async (button: ReturnType<typeof page.getByRole>) => {
      await expect.element(button).toBeVisible();
      let previous: string | null = null;
      await vi.waitFor(
        () => {
          const bounds = button.element().getBoundingClientRect();
          const box = `${bounds.left}:${bounds.top}:${bounds.width}:${bounds.height}`;
          // The phone composer expands into place; a touch must land on a settled target.
          if (previous === null) {
            previous = box;
            throw new Error("sample the next frame");
          }
          const stable = box === previous;
          previous = box;
          expect(stable).toBe(true);
        },
        { timeout: 5_000, interval: 50 },
      );
      const point = await vi.waitFor(() => {
        const element = button.element();
        const bounds = element.getBoundingClientRect();
        const x = bounds.left + bounds.width / 2;
        const y = bounds.top + bounds.height / 2;
        expect(element.contains(document.elementFromPoint(x, y))).toBe(true);
        const frame = window.frameElement?.getBoundingClientRect();
        return { x: x + (frame?.left ?? 0), y: y + (frame?.top ?? 0) };
      });
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [point],
      });
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    expect(window.matchMedia("(pointer: coarse)").matches).toBe(true);
    expect(window.matchMedia("(any-pointer: fine)").matches).toBe(false);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using screen = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      container: appContainer(),
      router: false,
    });

    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
    if (device === "phone") {
      const expandComposer = page.getByRole("button", { name: "Expand composer" });
      await expect.element(expandComposer).toHaveTextContent("Check the touch composer tests");
      await tap(expandComposer);
    }
    await vi.waitFor(() => {
      const composerBody = screen.container.querySelector<HTMLElement>(
        '[data-chat-composer-body="true"]',
      );
      expect(composerBody?.textContent).toContain("Check the touch composer tests");
      expect(composerBody?.getClientRects().length).toBeGreaterThan(0);
    });
    await tap(page.getByRole("button", { name: "Use suggested prompt" }));
    await expect
      .element(page.getByTestId("composer-editor"))
      .toHaveTextContent("Check the touch composer tests");
  },
);
