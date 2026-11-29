import { RegistryContext } from "@effect/atom-react";
import {
  CaptainId,
  EnvironmentId,
  ThreadId,
  type Captain,
  type CaptainHandoffRecovery,
  type CaptainSnapshot,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { Profiler } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { ComposerBannerStack } from "../chat/ComposerBannerStack";
import { useCaptainHandoffRecoveryBannerItem } from "./CaptainHandoffRecoveryBanner";
import { useCaptain, useCaptainPrimaryReplacement } from "./useCaptain";

const { resolve, toast } = vi.hoisted(() => ({ resolve: vi.fn(), toast: vi.fn() }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    configValueAtom: () => config,
    captainsLive: () => live,
    resolveCaptainHandoff: { permissionAtom: () => permission },
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => resolve }));
vi.mock("../ui/toast", () => ({ toastManager: { add: toast } }));

const config = Atom.make({ environment: { capabilities: { captains: true } } });
const live = Atom.make<AsyncResult.AsyncResult<CaptainSnapshot>>(AsyncResult.initial());
const permission = Atom.make(false);
const threadRef = {
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("captain:duet:1"),
};
const previousThreadId = ThreadId.make("captain:duet:0");
const captainId = CaptainId.make("duet");
const createdAt = "2026-11-29T10:00:00.000Z";
const captain = {
  id: captainId,
  name: "Duet",
  role: "",
  instructions: "",
  avatar: { preset: "circle", color: "blue" },
  scopedProjectIds: [],
  reportPolicy: "react",
  coordinatorOnly: false,
  kind: "duet",
  primaryThreadId: threadRef.threadId,
  earlierThreadIds: [previousThreadId],
  archivedAt: null,
  createdAt,
  updatedAt: createdAt,
} satisfies Captain;
const recovery = {
  captainId,
  previousThreadId,
  primaryThreadId: threadRef.threadId,
  reason: "manual",
  state: "pending",
  regenerationRequired: false,
  failureCode: null,
  failureMessage: null,
  factsGeneratedAt: null,
  attempts: 0,
  createdAt,
  updatedAt: createdAt,
} satisfies CaptainHandoffRecovery;

function Probe() {
  useCaptain(threadRef);
  useCaptainPrimaryReplacement(threadRef);
  const item = useCaptainHandoffRecoveryBannerItem({ threadRef, onOpenThread: () => {} });
  return <ComposerBannerStack items={item === null ? [] : [item]} />;
}

it("skips unrelated snapshots and keeps recovery visible to readers and after a retry error", async () => {
  resolve.mockReset();
  toast.mockReset();
  const registry = AtomRegistry.make();
  const onRender = vi.fn();
  const updateSnapshot = (value: CaptainSnapshot) => registry.set(live, AsyncResult.success(value));
  const snapshot = {
    captains: [captain],
    documents: [],
    memories: [],
    handoffRecoveries: [recovery],
  };
  updateSnapshot(snapshot);
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <Profiler id="recovery" onRender={onRender}>
        <Probe />
      </Profiler>
    </RegistryContext.Provider>,
  );
  const retry = screen.getByRole("button", { name: "Retry" });
  const abandon = screen.getByRole("button", { name: "Abandon" });
  await expect.element(retry).toBeDisabled();
  await expect.element(abandon).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Previous conversation" })).toBeEnabled();

  onRender.mockClear();
  await act(() =>
    updateSnapshot({
      ...snapshot,
      captains: [{ ...captain }, { ...captain, id: CaptainId.make("other") }],
      handoffRecoveries: [{ ...recovery }],
    }),
  );
  expect(onRender).not.toHaveBeenCalled();

  const request = Promise.withResolvers<{
    readonly _tag: "Failure";
    readonly cause: Cause.Cause<Error>;
  }>();
  resolve.mockReturnValue(request.promise);
  await act(() => registry.set(permission, true));
  const button = retry.element() as HTMLButtonElement;
  await act(() => {
    button.click();
    button.click();
  });
  expect(resolve).toHaveBeenCalledTimes(1);
  await expect.element(abandon).toBeDisabled();
  await act(() =>
    request.resolve({ _tag: "Failure", cause: Cause.fail(new Error("Retry failed")) }),
  );
  expect(toast).toHaveBeenCalledWith({ type: "error", title: "Retry failed" });
  await expect.element(retry).toBeEnabled();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Handoff pending");
});
