import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import {
  acknowledgeRpcRequest,
  trackRpcRequestSent,
  type SlowRpcAckRequest,
} from "../rpc/requestLatencyState";
import {
  SlowRequestDetailsList,
  startSlowRpcRequestToasts,
} from "./SlowRpcRequestToastCoordinator";
import { ToastProvider } from "./ui/toast";

function track(
  requestId: string,
  method: string,
  tag = method,
  environmentId: string | null = null,
): Disposable {
  trackRpcRequestSent(requestId, method, tag, environmentId);
  return { [Symbol.dispose]: () => acknowledgeRpcRequest(requestId) };
}

function slowRequest(
  requestId: string,
  method: string,
  environmentId: string | null,
  tag = method,
  startedAt = "2026-12-14T17:30:00.000Z",
): SlowRpcAckRequest {
  return {
    requestId,
    method,
    environmentId,
    startedAt,
    startedAtMs: Date.parse(startedAt),
    tag,
    thresholdMs: 15_000,
  };
}

describe("SlowRequestDetailsList", () => {
  it("names known environments and falls back to the tag for unknown ones", async () => {
    await using _screen = await render(
      <SlowRequestDetailsList
        requests={[
          slowRequest("req-1", "server.getConfig", "env-1"),
          slowRequest(
            "req-2",
            "git.status",
            "env-gone",
            "git.status · Retired host",
            "2026-12-14T17:30:01.000Z",
          ),
        ]}
        environmentLabels={new Map([["env-1", "Mac Studio"]])}
        timestampFormat="24-hour"
      />,
    );

    await expect.element(page.getByText("server.getConfig", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Mac Studio", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("git.status · Retired host", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByText("git.status", { exact: true })).not.toBeInTheDocument();
    await expect.element(page.getByText("Retired host", { exact: true })).not.toBeInTheDocument();

    const startedAt = new Date("2026-12-14T17:30:00.000Z").toLocaleTimeString(undefined, {
      hour12: false,
    });
    await expect
      .element(page.getByText(`Started ${startedAt}`, { exact: true }).first())
      .toBeVisible();
  });
});

describe("startSlowRpcRequestToasts", () => {
  it("tracks multiple requests, closes as they finish, and unsubscribes on cleanup", async () => {
    using _timers = fakeTimers();

    await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
    using stack = new DisposableStack();
    stack.defer(startSlowRpcRequestToasts());

    using _req1 = track("req-1", "server.getConfig");
    using _req2 = track("req-2", "git.status");
    await act(() => vi.advanceTimersByTime(15_000));

    await expect.element(page.getByText("Some requests are slow")).toBeVisible();
    await expect.element(page.getByText("2 requests waiting longer than 15s.")).toBeVisible();

    await act(() => acknowledgeRpcRequest("req-1"));
    await expect.element(page.getByText("1 request waiting longer than 15s.")).toBeVisible();

    await act(() => acknowledgeRpcRequest("req-2"));
    await expect.element(page.getByText("Some requests are slow")).not.toBeInTheDocument();

    using _req3 = track("req-3", "server.getConfig");
    await act(() => vi.advanceTimersByTime(15_000));
    await expect.element(page.getByText("Some requests are slow")).toBeVisible();

    await act(() => stack.dispose());
    await expect.element(page.getByText("Some requests are slow")).not.toBeInTheDocument();

    using _req4 = track("req-4", "server.getConfig");
    await act(() => vi.advanceTimersByTime(15_000));
    await expect.element(page.getByText("Some requests are slow")).not.toBeInTheDocument();
  });
});
