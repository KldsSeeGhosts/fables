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
  supported: true,
  activeDuet: true,
  approve: vi.fn(),
  dismiss: vi.fn(),
  markRead: vi.fn(),
  refreshStatus: vi.fn(),
  send: vi.fn(),
  alert: vi.fn(),
  navigate: vi.fn(),
  goBack: vi.fn(),
  uuid: vi.fn(),
}));

const mailboxAtom = vi.hoisted(() => ({}));
const contactsAtom = vi.hoisted(() => ({}));
const permissionAtom = vi.hoisted(() => ({}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: (props: {
    children?: ReactNode;
    disabled?: boolean;
    onPress?: () => void;
    accessibilityLabel?: string;
    accessibilityState?: { selected?: boolean };
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      aria-pressed={props.accessibilityState?.selected}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => (atom === contactsAtom ? state.contacts : state.allowed),
}));

vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => state.focused,
  useNavigation: () => ({
    navigate: state.navigate,
    goBack: state.goBack,
    isFocused: () => state.focused,
  }),
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("../../state/server", () => ({
  serverEnvironment: {
    captainPeerMailbox: () => mailboxAtom,
    captainPeerDirectoryAcross: () => contactsAtom,
    captainPeerApprove: Object.assign(state.approve, { permissionAtom: () => permissionAtom }),
    captainPeerDismiss: Object.assign(state.dismiss, { permissionAtom: () => permissionAtom }),
    captainPeerRead: Object.assign(state.markRead, { permissionAtom: () => permissionAtom }),
    captainPeerRefresh: Object.assign(state.refreshStatus, {
      permissionAtom: () => permissionAtom,
    }),
    captainPeerSend: Object.assign(state.send, { permissionAtom: () => permissionAtom }),
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) =>
    atom === null ? { data: null, error: null, isPending: false, refresh: vi.fn() } : state.mailbox,
}));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => new Map() }));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => ({
    environment: { capabilities: { captainPeerMessaging: state.supported } },
  }),
}));
vi.mock("../../lib/appState", () => ({ useAppActive: () => state.appActive }));
vi.mock("./useCaptainsDirectory", () => ({
  useCaptainOfThread: () => (state.activeDuet ? { id: CaptainId.make("release") } : null),
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: state.uuid }));

vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: {
    value: string;
    onChangeText: (value: string) => void;
    accessibilityLabel?: string;
    placeholder?: string;
    editable?: boolean;
  }) => (
    <textarea
      aria-label={props.accessibilityLabel}
      placeholder={props.placeholder}
      value={props.value}
      readOnly={props.editable === false}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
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
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: (props: {
    options: ReadonlyArray<{ value: string; label: string }>;
    selected: string;
    onSelect: (value: string) => void;
  }) => (
    <div>
      {props.options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === props.selected}
          onClick={() => props.onSelect(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => "moments ago" }));
vi.mock("./CaptainOrb", () => ({ CaptainOrb: () => null }));
vi.mock("./DuetProfileChrome", () => ({
  DuetProfileRoundButton: (props: { label: string; onPress: () => void; content?: ReactNode }) => (
    <button type="button" aria-label={props.label} onClick={props.onPress}>
      {props.content}
    </button>
  ),
}));
vi.mock("./useDuetTokens", () => ({
  useDuetTokens: () => ({ foreground: "black", needsInput: "red", badgeForeground: "white" }),
}));

const { CaptainPeerApprovalCards } = await import("./CaptainPeerApprovalCard");
const { CaptainPeerInboxButton } = await import("./CaptainPeerInboxButton");
const { CaptainPeerInboxSheet } = await import("./CaptainPeerInboxSheet");

const host = EnvironmentId.make("host");
const remote = EnvironmentId.make("remote");
const threadRef = {
  environmentId: host,
  threadId: ThreadId.make("captain:release:0"),
};
const scoutThreadId = ThreadId.make("captain:scout:0");
const chorusThreadId = ThreadId.make("captain:chorus:0");
const releaseId = CaptainId.make("release");
const createdAt = "2026-11-30T20:00:00.000Z";
const firstId = "00000000-0000-4000-8000-000000000000";
const nextId = "00000000-0000-4000-8000-000000000001";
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

function setup(messages: ReadonlyArray<CaptainPeerMessage>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.mailbox.data = { messages };
  state.mailbox.error = null;
  state.mailbox.isPending = false;
  state.mailbox.refresh.mockReset();
  state.contacts = [chorus, scout];
  state.allowed = true;
  state.focused = true;
  state.appActive = true;
  state.supported = true;
  state.activeDuet = true;
  state.uuid.mockReset().mockReturnValueOnce(firstId).mockReturnValue(nextId);
  for (const command of [
    state.approve,
    state.dismiss,
    state.markRead,
    state.refreshStatus,
    state.send,
  ]) {
    command.mockReset().mockResolvedValue({ _tag: "Success", value: { status: "delivered" } });
  }
  state.alert.mockReset();
  state.navigate.mockReset();
  state.goBack.mockReset();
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

const route = { params: threadRef } as never;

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

it("keeps incoming mail through rollover and gates read and remote delivery refresh", async () => {
  const deliveredId = "e5b2b897-ebb3-4d65-8542-3717816c5e4f";
  const outgoingId = "17ea71c0-7c40-4c49-9a6b-d9d61ec571ad";
  setup([
    message({
      id: deliveredId,
      status: "delivered",
      sourceEnvironmentId: remote,
      sourceThreadId: scoutThreadId,
      sourceTitle: "Scout",
      sourceEnvironmentLabel: "Linux box",
      recipientEnvironmentId: host,
      recipientThreadId: ThreadId.make("captain:release:earlier"),
      recipientCaptainId: releaseId,
      recipientName: "Release",
      intent: "note",
      text: "The build is green.",
    }),
    message({ id: outgoingId, status: "delivered" }),
  ]);
  const inbox = () => (
    <>
      <CaptainPeerInboxButton captainId={releaseId} threadRef={threadRef} />
      <CaptainPeerInboxSheet route={route} />
    </>
  );
  state.allowed = false;
  await using view = await mount(inbox());

  expect(view.button("Inbox, 1 unread").textContent).not.toBeNull();
  expect(view.text()).toContain("The build is green.");
  expect(view.button("Mark read").disabled).toBe(true);
  expect(view.button("Refresh status").disabled).toBe(true);
  state.allowed = true;
  await view.rerender(inbox());
  await act(() => view.button("Mark read").click());
  expect(state.markRead).toHaveBeenCalledWith({
    environmentId: host,
    input: { threadId: threadRef.threadId, id: deliveredId },
  });
  await act(() => view.button("Refresh status").click());
  expect(state.refreshStatus).toHaveBeenCalledWith({
    environmentId: host,
    input: { threadId: threadRef.threadId, id: outgoingId },
  });
});

it("sends a direct handoff to a non-Chorus Duet", async () => {
  setup([]);
  await using view = await mount(<CaptainPeerInboxSheet route={route} />);

  await act(() => view.button("Scout on Linux box").click());
  await enterMessage(view.container, "Finish the migration in your checkout.");
  await act(() => view.button("Send").click());

  expect(state.send).toHaveBeenCalledTimes(1);
  expect(state.send).toHaveBeenCalledWith({
    environmentId: host,
    input: {
      id: firstId,
      sourceThreadId: threadRef.threadId,
      recipientThreadId: scoutThreadId,
      captainId: scout.id,
      environmentId: remote,
      intent: "handoff",
      text: "Finish the migration in your checkout.",
    },
  });
  expect(state.goBack).toHaveBeenCalledTimes(1);
});

async function enterMessage(container: HTMLElement, text: string) {
  const input = container.querySelector("textarea");
  if (input === null) throw new Error("Missing peer message input");
  await act(() => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setValue?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}

it("keeps a direct note draft on transport and delivery failures", async () => {
  setup([]);
  state.send
    .mockResolvedValueOnce(AsyncResult.fail(new Error("Connection lost")))
    .mockResolvedValueOnce({ _tag: "Success", value: { status: "failed" } });
  await using view = await mount(<CaptainPeerInboxSheet route={route} />);
  await act(() => view.button("Scout on Linux box").click());
  await act(() => view.button("Note").click());
  const draft = "The migration is ready for review.";
  const input = await enterMessage(view.container, draft);

  await act(() => view.button("Send").click());
  expect(input.value).toBe(draft);
  expect(state.alert).toHaveBeenCalledWith("Could not send the message.", expect.any(String));

  await act(() => view.button("Send").click());
  expect(input.value).toBe(draft);
  expect(state.goBack).not.toHaveBeenCalled();
  expect(state.alert).toHaveBeenCalledTimes(2);

  await act(() => view.button("Send").click());
  expect(state.send.mock.calls.map(([request]) => request.input.id)).toEqual([
    firstId,
    firstId,
    nextId,
  ]);
  expect(state.send.mock.calls[2]?.[0].input).toMatchObject({ intent: "note", text: draft });
  expect(state.goBack).toHaveBeenCalledTimes(1);
});

it("polls only a focused inbox for an active Duet on a supported server", async () => {
  setup([]);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const sheet = (tabActive = true) => (
      <NativeWorkspaceTabActivityContext value={{ active: tabActive, isActive: () => tabActive }}>
        <CaptainPeerInboxSheet route={route} />
      </NativeWorkspaceTabActivityContext>
    );
    await using view = await mount(sheet());
    const tick = () => act(() => vi.advanceTimersByTime(5_000));

    await tick();
    expect(state.mailbox.refresh).toHaveBeenCalledTimes(1);
    state.mailbox.isPending = true;
    await view.rerender(sheet());
    await tick();
    expect(state.mailbox.refresh).toHaveBeenCalledTimes(1);
    state.mailbox.isPending = false;

    for (const condition of ["focused", "appActive", "supported", "activeDuet"] as const) {
      state[condition] = false;
      await view.rerender(sheet());
      await tick();
      expect(state.mailbox.refresh).toHaveBeenCalledTimes(1);
      state[condition] = true;
    }
    await view.rerender(sheet(false));
    await tick();
    expect(state.mailbox.refresh).toHaveBeenCalledTimes(1);
    await view.rerender(sheet());
    await tick();
    expect(state.mailbox.refresh).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
