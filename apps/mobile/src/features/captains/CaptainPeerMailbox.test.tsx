import {
  CaptainId,
  EnvironmentId,
  ThreadId,
  type CaptainPeerContact,
  type CaptainPeerMessage,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";

const state = vi.hoisted(() => ({
  mailbox: {
    data: null as { readonly messages: ReadonlyArray<CaptainPeerMessage> } | null,
    error: null as string | null,
    isPending: false,
    refresh: vi.fn(),
  },
  contacts: [] as ReadonlyArray<CaptainPeerContact>,
  allowed: true,
  focused: true,
  appActive: true,
  enabled: true,
  approve: vi.fn(),
  dismiss: vi.fn(),
  alert: vi.fn(),
}));

const mailboxAtom = vi.hoisted(() => ({}));
const contactsAtom = vi.hoisted(() => ({}));
const permissionAtom = vi.hoisted(() => ({}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => (atom === contactsAtom ? state.contacts : state.allowed),
}));

vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => state.focused,
}));

vi.mock("../../state/server", () => ({
  serverEnvironment: {
    captainPeerMailbox: () => mailboxAtom,
    captainPeerDirectoryAcross: () => contactsAtom,
    captainPeerApprove: Object.assign(state.approve, { permissionAtom: () => permissionAtom }),
    captainPeerDismiss: Object.assign(state.dismiss, { permissionAtom: () => permissionAtom }),
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) =>
    atom === null ? { data: null, error: null, isPending: false, refresh: vi.fn() } : state.mailbox,
}));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => new Map() }));
vi.mock("../../lib/appState", () => ({ useAppActive: () => state.appActive }));

vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button type="button" disabled={props.disabled || props.loading} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: state.alert }));

const { CaptainPeerApprovalCards } = await import("./CaptainPeerApprovalCard");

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

function setup(messages: ReadonlyArray<CaptainPeerMessage>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.mailbox.data = { messages };
  state.mailbox.error = null;
  state.mailbox.isPending = false;
  state.mailbox.refresh.mockReset();
  state.contacts = [scout];
  state.allowed = true;
  state.focused = true;
  state.appActive = true;
  state.enabled = true;
  for (const command of [state.approve, state.dismiss]) {
    command.mockReset().mockResolvedValue({ _tag: "Success", value: { status: "delivered" } });
  }
  state.alert.mockReset();
}

async function mount(node: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(() => root.render(node));
  return {
    container,
    rerender: (node: ReactNode) => act(() => root.render(node)),
    text: () => container.textContent ?? "",
    button: (label: string) => {
      const button = Array.from(container.querySelectorAll("button")).find(
        (candidate) =>
          candidate.textContent === label || candidate.getAttribute("aria-label") === label,
      );
      if (!button) throw new Error(`Missing button ${label}`);
      return button;
    },
    [Symbol.asyncDispose]: async () => {
      await act(() => root.unmount());
      container.remove();
    },
  };
}

it("prevents dismiss while a staged handoff approval is sending and reports failed delivery", async () => {
  const pendingId = "4f6e01ee-4478-4fc0-8f0e-11e6c614f201";
  setup([message({ id: pendingId, status: "pending_approval" })]);
  const response = Promise.withResolvers<unknown>();
  state.approve.mockReturnValueOnce(response.promise);
  await using view = await mount(<CaptainPeerApprovalCards threadRef={threadRef} enabled />);

  expect(view.text()).toContain("Handoff");
  expect(view.text()).toContain("Send to Scout");
  expect(view.text()).toContain("Linux box");
  expect(view.text()).toContain("Take over the release checklist.");

  await act(() => view.button("Approve & Send").click());
  expect(view.button("Dismiss").disabled).toBe(true);
  expect(state.approve).toHaveBeenCalledWith({
    environmentId: host,
    input: { threadId: threadRef.threadId, id: pendingId },
  });
  await act(() => response.resolve(AsyncResult.success({ status: "failed" })));
  expect(state.alert).toHaveBeenCalledWith("Could not send the message.", undefined);

  await act(() => view.button("Dismiss").click());
  expect(state.dismiss).toHaveBeenCalledWith({
    environmentId: host,
    input: { threadId: threadRef.threadId, id: pendingId },
  });
});

it("polls the mailbox only while the approval surface is enabled and the thread is active", async () => {
  setup([]);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const cards = (enabled = state.enabled, tabActive = true) => (
      <NativeWorkspaceTabActivityContext value={{ active: tabActive, isActive: () => tabActive }}>
        <CaptainPeerApprovalCards threadRef={threadRef} enabled={enabled} />
      </NativeWorkspaceTabActivityContext>
    );
    await using view = await mount(cards());
    const tick = () => act(() => vi.advanceTimersByTime(5_000));

    await tick();
    expect(state.mailbox.refresh).toHaveBeenCalledTimes(1);
    state.mailbox.isPending = true;
    await view.rerender(cards());
    await tick();
    expect(state.mailbox.refresh).toHaveBeenCalledTimes(1);
    state.mailbox.isPending = false;

    for (const condition of ["focused", "appActive", "enabled"] as const) {
      state[condition] = false;
      await view.rerender(cards());
      await tick();
      expect(state.mailbox.refresh).toHaveBeenCalledTimes(1);
      state[condition] = true;
    }
    await view.rerender(cards(state.enabled, false));
    await tick();
    expect(state.mailbox.refresh).toHaveBeenCalledTimes(1);
    await view.rerender(cards());
    await tick();
    expect(state.mailbox.refresh).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
