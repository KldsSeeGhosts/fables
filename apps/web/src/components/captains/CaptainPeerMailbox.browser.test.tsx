import { RegistryContext } from "@effect/atom-react";
import {
  CaptainId,
  EnvironmentId,
  ThreadId,
  type CaptainPeerContact,
  type CaptainPeerMessage,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { LayoutPaneContext, type LayoutPaneState } from "../../layout/layoutPaneContext";

const { approve, dismiss } = vi.hoisted(() => ({
  approve: vi.fn(),
  dismiss: vi.fn(),
}));

const permission = Atom.make(true);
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
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => new Map() }));

import { ComposerBannerStack } from "../chat/ComposerBannerStack";
import { useCaptainPeerApprovalBannerItems } from "./CaptainPeerMailbox";

const host = EnvironmentId.make("host");
const remote = EnvironmentId.make("remote");
const threadRef = {
  environmentId: host,
  threadId: ThreadId.make("captain:release:0"),
};
const scoutThreadId = ThreadId.make("captain:scout:0");
const createdAt = "2026-11-30T20:00:00.000Z";

const avatar = { preset: "terminal" as const, color: "blue" as const };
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

function ApprovalCards() {
  const items = useCaptainPeerApprovalBannerItems({ threadRef, enabled: true });
  return <ComposerBannerStack detached items={items} />;
}

/** The banner hook's mailbox read, isolated from its rendered items. */
function ApprovalSignal({ enabled }: { enabled: boolean }) {
  const items = useCaptainPeerApprovalBannerItems({ threadRef, enabled });
  return <p>{items.length} pending</p>;
}

function resetCommands() {
  for (const command of [approve, dismiss]) command.mockReset();
  approve.mockResolvedValue({ _tag: "Success", value: { status: "sent" } });
  dismiss.mockResolvedValue({ _tag: "Success", value: { status: "dismissed" } });
}

function seed(registry: AtomRegistry.AtomRegistry, messages: CaptainPeerMessage[]) {
  registry.set(mailbox, AsyncResult.success({ messages }));
  registry.set(contactsAtom, [scout]);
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

it("refreshes the approval banner's mailbox on mount, foregrounding, and while visible", async () => {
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
  const signal = (enabled: boolean, visible: boolean) => (
    <RegistryContext.Provider value={registry}>
      <LayoutPaneContext.Provider value={pane(visible)}>
        <ApprovalSignal enabled={enabled} />
      </LayoutPaneContext.Provider>
    </RegistryContext.Provider>
  );
  using _timers = fakeTimers();
  await using screen = await render(signal(true, true));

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

  await screen.rerender(signal(true, false));
  await act(() => window.dispatchEvent(new Event("focus")));
  await act(() => vi.advanceTimersByTime(5_000));
  expect(refresh).toHaveBeenCalledTimes(mounted + 3);

  await screen.rerender(signal(false, true));
  await act(() => window.dispatchEvent(new Event("focus")));
  expect(refresh).toHaveBeenCalledTimes(mounted + 3);

  await screen.rerender(signal(true, true));
  await act(() => window.dispatchEvent(new Event("focus")));
  // Re-enabling resubscribes the mailbox, which refreshes on the way in, then answers focus.
  expect(refresh).toHaveBeenCalledTimes(mounted + 5);
});
