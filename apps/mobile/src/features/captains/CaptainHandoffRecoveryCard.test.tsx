import { CaptainId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));

const state = vi.hoisted(() => ({
  handoff: undefined as unknown,
  allowed: true,
  resolve: vi.fn(),
  confirm: vi.fn(),
  alert: vi.fn(),
  selectDetail: vi.fn(),
}));

vi.mock("@effect/atom-react", () => ({ useAtomValue: () => state.allowed }));
vi.mock("../../state/server", () => ({
  serverEnvironment: { resolveCaptainHandoff: { permissionAtom: () => "permission" } },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.resolve }));
vi.mock("../../components/ui/Dialog", () => ({ confirm: state.confirm, alert: state.alert }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => state.selectDetail,
}));
vi.mock("./useCaptainsDirectory", () => ({ useCaptainHandoffOfThread: () => state.handoff }));

const { CaptainHandoffRecoveryCard } = await import("./CaptainHandoffRecoveryCard");

const environmentId = EnvironmentId.make("environment");
const captainId = CaptainId.make("duet");
const primaryThreadId = ThreadId.make("captain:duet:1");
const previousThreadId = ThreadId.make("captain:duet:0");
const failed = {
  captainId,
  previousThreadId,
  primaryThreadId,
  reason: "manual",
  state: "failed",
  regenerationRequired: false,
  failureCode: "notes_full",
  failureMessage: null,
  factsGeneratedAt: null,
  attempts: 1,
  createdAt: "2026-11-29T10:00:00.000Z",
  updatedAt: "2026-11-29T10:01:00.000Z",
} as const;

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(() =>
    root.render(
      <CaptainHandoffRecoveryCard environmentId={environmentId} threadId={primaryThreadId} />,
    ),
  );
  return {
    text: () => container.textContent ?? "",
    rerender: async () =>
      act(() =>
        root.render(
          <CaptainHandoffRecoveryCard environmentId={environmentId} threadId={primaryThreadId} />,
        ),
      ),
    button: (label: string) =>
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === label,
      )!,
    [Symbol.asyncDispose]: async () => {
      await act(() => root.unmount());
      container.remove();
    },
  };
}

function setup(handoff: unknown) {
  state.handoff = handoff;
  state.allowed = true;
  state.resolve.mockReset().mockResolvedValue({ _tag: "Success", value: { state: "abandoned" } });
  state.confirm.mockReset();
  state.alert.mockReset();
  state.selectDetail.mockReset();
}

it("renders nothing without an unresolved handoff", async () => {
  setup(undefined);
  await using view = await mount();
  expect(view.text()).toBe("");
});

it("explains a full NOTES.md and abandons only after confirmation", async () => {
  setup(failed);
  await using view = await mount();
  expect(view.text()).toContain("NOTES.md is full; edit it or retry.");

  await act(() => view.button("Abandon").click());
  expect(state.resolve).not.toHaveBeenCalled();
  const request = state.confirm.mock.calls[0]![0];
  expect(request.destructive).toBe(true);
  expect(request.message).toContain("Queued messages");

  await act(async () => {
    request.onConfirm();
    request.onConfirm();
  });
  expect(state.resolve).toHaveBeenCalledTimes(1);
  expect(state.resolve).toHaveBeenCalledWith({
    environmentId,
    input: { captainId, primaryThreadId, action: "abandon" },
  });
});

it("ignores a native confirmation after the recovery disappears", async () => {
  setup(failed);
  await using view = await mount();
  await act(() => view.button("Abandon").click());
  const request = state.confirm.mock.calls[0]![0];

  state.handoff = undefined;
  await view.rerender();
  await act(() => request.onConfirm());
  expect(state.resolve).not.toHaveBeenCalled();
});

it("retries, reports a repeated failure and opens the previous conversation", async () => {
  setup(failed);
  state.resolve.mockResolvedValue({ _tag: "Success", value: failed });
  await using view = await mount();

  await act(() => view.button("Retry").click());
  expect(state.resolve).toHaveBeenCalledWith({
    environmentId,
    input: { captainId, primaryThreadId, action: "retry" },
  });
  expect(state.alert).toHaveBeenCalledWith(
    "Retry did not finish the handoff.",
    "NOTES.md is full; edit it or retry.",
  );

  await act(() => view.button("Previous conversation").click());
  expect(state.selectDetail).toHaveBeenCalledWith({
    name: "Thread",
    params: { environmentId: "environment", threadId: previousThreadId },
  });
});

it("disables the actions without permission", async () => {
  setup({ ...failed, state: "pending" });
  state.allowed = false;
  await using view = await mount();
  expect(view.text()).toContain("Handoff pending");
  expect(view.button("Retry").disabled).toBe(true);
  expect(view.button("Abandon").disabled).toBe(true);
  expect(view.button("Previous conversation").disabled).toBe(false);
});
