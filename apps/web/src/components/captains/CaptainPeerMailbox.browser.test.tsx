import { RegistryContext } from "@effect/atom-react";
import {
  CaptainId,
  EnvironmentId,
  ThreadId,
  type Captain,
  type CaptainPeerContact,
  type CaptainPeerMessage,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../../test/render";
import { LayoutPaneContext, type LayoutPaneState } from "../../layout/layoutPaneContext";

const state = vi.hoisted(() => ({
  captain: null as Captain | null,
}));

const { approve, dismiss, markRead, refreshStatus, send } = vi.hoisted(() => ({
  approve: vi.fn(),
  dismiss: vi.fn(),
  markRead: vi.fn(),
  refreshStatus: vi.fn(),
  send: vi.fn(),
}));

const permission = Atom.make(true);
const peerMessaging = Atom.make(true);
const mailbox = Atom.make<AsyncResult.AsyncResult<{ messages: CaptainPeerMessage[] }>>(
  AsyncResult.initial(),
);
const contactsAtom = Atom.make<ReadonlyArray<CaptainPeerContact>>([]);

vi.mock("../../state/server", () => ({
  serverEnvironment: {
    captainPeerMailbox: () => mailbox,
    captainPeerDirectoryAcross: () => contactsAtom,
    captainPeerApprove: Object.assign(approve, { permissionAtom: () => permission }),
    captainPeerDismiss: Object.assign(dismiss, { permissionAtom: () => permission }),
    captainPeerRead: Object.assign(markRead, { permissionAtom: () => permission }),
    captainPeerRefresh: Object.assign(refreshStatus, { permissionAtom: () => permission }),
    captainPeerSend: Object.assign(send, { permissionAtom: () => permission }),
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));
vi.mock("../../state/entities", () => ({
  useQuietThreadProjection: () => null,
  useQuietThreadShell: () => null,
}));
vi.mock(import("./useCaptain"), async (importOriginal) => ({
  ...(await importOriginal()),
  useCaptain: (() => state.captain) as never,
}));
vi.mock("../../state/environments", async () => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    useEnvironment: () => ({
      serverConfig: {
        environment: { capabilities: { captainPeerMessaging: useAtomValue(peerMessaging) } },
      },
    }),
  };
});
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => new Map() }));
vi.mock("../../hooks/useSettings", () => ({
  useClientSettings: (select: (settings: { timestampFormat: "locale" }) => unknown) =>
    select({ timestampFormat: "locale" }),
}));

import { ComposerBannerStack } from "../chat/ComposerBannerStack";
import {
  DuetHandoffsView,
  useCaptainPeerApprovalBannerItems,
  useDuetHandoffsUnread,
  useDuetHandoffsUnreadSignal,
} from "./CaptainPeerMailbox";

const host = EnvironmentId.make("host");
const remote = EnvironmentId.make("remote");
const threadRef = {
  environmentId: host,
  threadId: ThreadId.make("captain:release:0"),
};
const scoutThreadId = ThreadId.make("captain:scout:0");
const chorusThreadId = ThreadId.make("captain:chorus:0");
const createdAt = "2026-11-30T20:00:00.000Z";

const avatar = { preset: "terminal" as const, color: "blue" as const };
const chorus: CaptainPeerContact = {
  id: CaptainId.make("chorus"),
  name: "Chorus",
  kind: "chorus",
  avatar,
  threadId: chorusThreadId,
  environmentId: host,
  environmentLabel: "Mac Studio",
};
const scout: CaptainPeerContact = {
  id: CaptainId.make("scout"),
  name: "Scout",
  kind: "duet",
  avatar,
  threadId: scoutThreadId,
  environmentId: remote,
  environmentLabel: "Linux box",
};

function message(input: Partial<CaptainPeerMessage> & Pick<CaptainPeerMessage, "id" | "status">) {
  return {
    sourceEnvironmentId: host,
    sourceThreadId: threadRef.threadId,
    sourceTitle: "Release",
    sourceEnvironmentLabel: "Mac Studio",
    origin: "peer-mail" as const,
    recipientEnvironmentId: remote,
    recipientThreadId: scoutThreadId,
    recipientCaptainId: scout.id,
    recipientName: "Scout",
    intent: "handoff" as const,
    text: "Take over the release checklist.",
    createdAt,
    ...input,
  } satisfies CaptainPeerMessage;
}

/** The Duet profile's Handoffs row: its label carries the unread count. */
function HandoffsRow() {
  const { enabled, count, label } = useDuetHandoffsUnread(threadRef);
  if (!enabled) return <p>No handoffs entry</p>;
  return (
    <button type="button" aria-label={count > 0 ? label : undefined}>
      {count > 0 ? `${count} unread` : "Handoffs"}
    </button>
  );
}

/** The Duet sidebar toggle's signal, which polls on its own. */
function HandoffsSignal() {
  const { enabled, count } = useDuetHandoffsUnreadSignal(threadRef);
  return <p>{enabled ? `${count} unread` : "handoffs off"}</p>;
}

function ApprovalCards() {
  const items = useCaptainPeerApprovalBannerItems({ threadRef, enabled: true });
  return <ComposerBannerStack detached items={items} />;
}

function handoffs() {
  return <DuetHandoffsView threadRef={threadRef} onBack={() => {}} />;
}

function resetCommands() {
  for (const command of [approve, dismiss, markRead, refreshStatus, send]) command.mockReset();
  for (const [command, status] of [
    [approve, "sent"],
    [dismiss, "dismissed"],
    [markRead, "read"],
    [refreshStatus, "delivered"],
    [send, "sent"],
  ] as const) {
    command.mockResolvedValue({ _tag: "Success", value: { status } });
  }
  state.captain = { id: CaptainId.make("release"), archivedAt: null } as Captain;
}

function seed(registry: AtomRegistry.AtomRegistry, messages: CaptainPeerMessage[]) {
  registry.set(mailbox, AsyncResult.success({ messages }));
  registry.set(contactsAtom, [chorus, scout]);
  return vi.spyOn(registry, "refresh").mockImplementation(() => {});
}

it("renders staged outgoing handoff approval and wires approve and dismiss", async () => {
  resetCommands();
  const pendingId = "4f6e01ee-4478-4fc0-8f0e-11e6c614f201";
  const registry = AtomRegistry.make();
  seed(registry, [message({ id: pendingId, status: "pending_approval" })]);

  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <ApprovalCards />
    </RegistryContext.Provider>,
  );

  await expect.element(screen.getByText("Send to Scout")).toBeVisible();
  await expect.element(screen.getByText("Take over the release checklist.")).toBeVisible();
  await screen.getByRole("button", { name: "Approve & Send" }).click();
  expect(approve).toHaveBeenCalledWith({
    environmentId: host,
    input: { threadId: threadRef.threadId, id: pendingId },
  });

  await act(() =>
    registry.set(
      mailbox,
      AsyncResult.success({ messages: [message({ id: pendingId, status: "sent" })] }),
    ),
  );
  await expect.element(screen.getByText("Send to Scout")).not.toBeInTheDocument();

  const secondId = "a7f5b00e-f05d-4f3b-9514-cf3cc780e5d2";
  await act(() =>
    registry.set(
      mailbox,
      AsyncResult.success({ messages: [message({ id: secondId, status: "pending_approval" })] }),
    ),
  );
  await screen.getByRole("button", { name: "Dismiss" }).click();
  expect(dismiss).toHaveBeenCalledWith({
    environmentId: host,
    input: { threadId: threadRef.threadId, id: secondId },
  });
});

it("counts unread incoming handoffs on the profile row and hides the entry when disabled", async () => {
  resetCommands();
  const deliveredId = "e5b2b897-ebb3-4d65-8542-3717816c5e4f";
  const registry = AtomRegistry.make();
  seed(registry, [
    message({
      id: deliveredId,
      status: "delivered",
      sourceEnvironmentId: remote,
      sourceThreadId: scoutThreadId,
      sourceTitle: "Scout",
      sourceEnvironmentLabel: "Linux box",
      recipientEnvironmentId: host,
      recipientThreadId: ThreadId.make("captain:release:earlier"),
      recipientCaptainId: CaptainId.make("release"),
      recipientName: "Release",
      intent: "note",
      text: "The build is green.",
    }),
  ]);

  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <HandoffsRow />
    </RegistryContext.Provider>,
  );

  await expect.element(screen.getByRole("button", { name: "Handoffs, 1 unread" })).toBeVisible();

  await act(() =>
    registry.set(
      mailbox,
      AsyncResult.success({
        messages: [
          message({
            id: deliveredId,
            status: "read",
            sourceEnvironmentId: remote,
            sourceThreadId: scoutThreadId,
            sourceTitle: "Scout",
            recipientEnvironmentId: host,
            recipientThreadId: threadRef.threadId,
            recipientCaptainId: CaptainId.make("release"),
            recipientName: "Release",
            intent: "note",
            text: "The build is green.",
          }),
        ],
      }),
    ),
  );
  await expect.element(screen.getByRole("button", { name: "Handoffs" })).toBeVisible();

  await act(() => registry.set(peerMessaging, false));
  await expect.element(screen.getByText("No handoffs entry")).toBeVisible();
});

it("renders an incoming note in Handoffs and marks it read", async () => {
  resetCommands();
  const deliveredId = "e5b2b897-ebb3-4d65-8542-3717816c5e4f";
  const registry = AtomRegistry.make();
  seed(registry, [
    message({
      id: deliveredId,
      status: "delivered",
      sourceEnvironmentId: remote,
      sourceThreadId: scoutThreadId,
      sourceTitle: "Scout",
      sourceEnvironmentLabel: "Linux box",
      recipientEnvironmentId: host,
      recipientThreadId: threadRef.threadId,
      recipientCaptainId: CaptainId.make("release"),
      recipientName: "Release",
      intent: "note",
      text: "The build is green.",
    }),
  ]);

  await using _screen = await render(
    <RegistryContext.Provider value={registry}>{handoffs()}</RegistryContext.Provider>,
  );

  await expect.element(page.getByText("Handoffs", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Note", { exact: true })).toBeVisible();
  await expect.element(page.getByText("The build is green.")).toBeVisible();
  await page.getByRole("button", { name: "Mark read" }).click();
  expect(markRead).toHaveBeenCalledWith({
    environmentId: host,
    input: { threadId: threadRef.threadId, id: deliveredId },
  });
});

it("sends a handoff to a non-Chorus Duet with no intent picker", async () => {
  resetCommands();
  const registry = AtomRegistry.make();
  seed(registry, []);

  await using _screen = await render(
    <RegistryContext.Provider value={registry}>{handoffs()}</RegistryContext.Provider>,
  );

  await expect.element(page.getByText("No handoffs yet.")).toBeVisible();
  const recipient = page.getByRole("combobox", { name: "Duet recipient" });
  await expect.element(recipient).toHaveTextContent("ChorusMac Studio");
  expect(page.getByRole("combobox", { name: "Message intent" }).elements()).toHaveLength(0);
  await recipient.click();
  await page.getByRole("option", { name: "ScoutLinux box" }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Peer message" }))
    .toHaveAttribute("placeholder", "Write a handoff…");
  await page
    .getByRole("textbox", { name: "Peer message" })
    .fill("Finish the migration in your checkout.");
  send.mockResolvedValueOnce({ _tag: "Success", value: { status: "failed" } });
  const sendButton = page.getByRole("button", { name: "Send handoff" });
  await sendButton.click();
  await expect
    .element(page.getByRole("textbox", { name: "Peer message" }))
    .toHaveValue("Finish the migration in your checkout.");
  send.mockClear();
  await sendButton.click();

  expect(send).toHaveBeenCalledTimes(1);
  const [target] = send.mock.calls[0]!;
  expect(target).toMatchObject({
    environmentId: host,
    input: {
      sourceThreadId: threadRef.threadId,
      recipientThreadId: scoutThreadId,
      captainId: scout.id,
      environmentId: remote,
      intent: "handoff",
      text: "Finish the migration in your checkout.",
    },
  });
  expect(target.input.id).toMatch(/^[0-9a-f-]{36}$/u);
});

it("refreshes the toggle's mailbox on mount, foregrounding, and while visible", async () => {
  resetCommands();
  const registry = AtomRegistry.make();
  const refresh = seed(registry, []);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  using _visibility = visibility;
  const pane = (visible: boolean): LayoutPaneState => ({
    tabId: null,
    paneId: null,
    split: false,
    narrow: false,
    leadingEdge: true,
    trailingEdge: true,
    focused: visible,
    related: false,
    visible,
  });
  const signal = (visible: boolean) => (
    <RegistryContext.Provider value={registry}>
      <LayoutPaneContext.Provider value={pane(visible)}>
        <HandoffsSignal />
      </LayoutPaneContext.Provider>
    </RegistryContext.Provider>
  );
  using _timers = fakeTimers();
  await using screen = await render(signal(true));

  expect(refresh).toHaveBeenCalledTimes(1);
  const mounted = refresh.mock.calls.length;

  await act(() => {
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(5_000);
  });
  expect(refresh).toHaveBeenCalledTimes(mounted);

  await act(() => {
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(refresh).toHaveBeenCalledTimes(mounted + 1);

  await act(() => window.dispatchEvent(new Event("focus")));
  expect(refresh).toHaveBeenCalledTimes(mounted + 2);

  await act(() => vi.advanceTimersByTime(5_000));
  expect(refresh).toHaveBeenCalledTimes(mounted + 3);

  await screen.rerender(signal(false));
  await act(() => window.dispatchEvent(new Event("focus")));
  await act(() => vi.advanceTimersByTime(5_000));
  expect(refresh).toHaveBeenCalledTimes(mounted + 3);

  await act(() => registry.set(peerMessaging, false));
  await act(() => window.dispatchEvent(new Event("focus")));
  expect(refresh).toHaveBeenCalledTimes(mounted + 3);

  await act(() => registry.set(peerMessaging, true));
  await screen.rerender(signal(true));
  await act(() => window.dispatchEvent(new Event("focus")));
  // Re-enabling resubscribes the mailbox, which refreshes on the way in, then answers focus.
  expect(refresh).toHaveBeenCalledTimes(mounted + 5);
});
