import { WS_METHODS } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  acknowledgeRpcRequest,
  subscribeSlowRpcAckRequests,
  trackRpcRequestSent,
  type SlowRpcAckRequest,
} from "./requestLatencyState";

const SLOW_RPC_ACK_THRESHOLD_MS = 15_000;
const LONG_RUNNING_RPC_ACK_THRESHOLD_MS = 120_000;
const trackedRequestIds: string[] = [];

function track(
  requestId: string,
  method: string,
  tag?: string,
  environmentId?: string | null,
): void {
  trackedRequestIds.push(requestId);
  trackRpcRequestSent(requestId, method, tag, environmentId);
}

afterEach(() => {
  for (const requestId of trackedRequestIds.splice(0)) {
    acknowledgeRpcRequest(requestId);
  }
  vi.useRealTimers();
});

describe("requestLatencyState", () => {
  it("reports multiple outstanding requests with their environment and start time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-14T17:30:00.000Z"));
    const seen: Array<ReadonlyArray<SlowRpcAckRequest>> = [];
    const unsubscribe = subscribeSlowRpcAckRequests((requests) => seen.push(requests));

    track("req-1", "server.getConfig", "server.getConfig", "env-1");
    track("req-2", "git.status", "git.status · Retired host", null);

    vi.advanceTimersByTime(SLOW_RPC_ACK_THRESHOLD_MS - 1);
    expect(seen).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(seen.at(-1)).toMatchObject([
      {
        requestId: "req-1",
        method: "server.getConfig",
        environmentId: "env-1",
        startedAt: "2026-12-14T17:30:00.000Z",
      },
      {
        requestId: "req-2",
        method: "git.status",
        environmentId: null,
        tag: "git.status · Retired host",
      },
    ]);

    unsubscribe();
  });

  it("removes acknowledged requests and stops notifying after unsubscribe", () => {
    vi.useFakeTimers();
    const seen: Array<ReadonlyArray<SlowRpcAckRequest>> = [];
    const unsubscribe = subscribeSlowRpcAckRequests((requests) => seen.push(requests));

    track("req-1", "server.getConfig");
    track("req-2", "git.status");
    vi.advanceTimersByTime(SLOW_RPC_ACK_THRESHOLD_MS);
    expect(seen.at(-1)?.map((request) => request.requestId)).toEqual(["req-1", "req-2"]);

    acknowledgeRpcRequest("req-1");
    expect(seen.at(-1)?.map((request) => request.requestId)).toEqual(["req-2"]);

    acknowledgeRpcRequest("req-2");
    expect(seen.at(-1)).toEqual([]);

    unsubscribe();
    const seenBeforeUnsubscribe = seen.length;
    track("req-3", "server.getConfig");
    vi.advanceTimersByTime(SLOW_RPC_ACK_THRESHOLD_MS);
    expect(seen).toHaveLength(seenBeforeUnsubscribe);
  });

  it("clears a pending timer when the request is acknowledged", () => {
    vi.useFakeTimers();
    track("req-1", "server.getConfig");
    expect(vi.getTimerCount()).toBe(1);

    acknowledgeRpcRequest("req-1");
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(SLOW_RPC_ACK_THRESHOLD_MS);
  });

  it("ignores background and heartbeat requests that a busy host delays", () => {
    vi.useFakeTimers();

    track("req-1", WS_METHODS.serverGetUsageSummary);
    track("req-2", WS_METHODS.serverReportClientActivity);
    track("req-3", WS_METHODS.sourceControlSignInWait);
    vi.advanceTimersByTime(SLOW_RPC_ACK_THRESHOLD_MS * 2);

    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives provider and VCS refreshes the long-running threshold", () => {
    vi.useFakeTimers();
    const seen: Array<ReadonlyArray<SlowRpcAckRequest>> = [];
    const unsubscribe = subscribeSlowRpcAckRequests((requests) => seen.push(requests));

    track("req-1", WS_METHODS.vcsRefreshStatus, WS_METHODS.vcsRefreshStatus, "env-1");
    vi.advanceTimersByTime(LONG_RUNNING_RPC_ACK_THRESHOLD_MS - 1);
    expect(seen).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(seen.at(-1)).toMatchObject([
      {
        requestId: "req-1",
        method: WS_METHODS.vcsRefreshStatus,
        environmentId: "env-1",
        thresholdMs: LONG_RUNNING_RPC_ACK_THRESHOLD_MS,
      },
    ]);

    unsubscribe();
  });
});
