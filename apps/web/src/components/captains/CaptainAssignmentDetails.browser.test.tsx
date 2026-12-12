import type { CaptainAssignmentCard } from "@t3tools/client-runtime/state/captains";
import {
  CaptainId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type CaptainAssignmentExecution,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  relay: false,
  conflicted: false,
  record: vi.fn(),
}));

vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  usePreparedConnection: (() =>
    Option.some({
      target: { _tag: state.relay ? "RelayConnectionTarget" : "DirectConnectionTarget" },
    })) as never,
  readPreparedConnection: (() => ({
    target: { _tag: state.relay ? "RelayConnectionTarget" : "DirectConnectionTarget" },
  })) as never,
}));

const environmentId = EnvironmentId.make("environment");
const execution: CaptainAssignmentExecution = {
  projectId: ProjectId.make("project"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  state: "completed",
  requestedAt: "2100-01-01T00:00:00.000Z",
  startedAt: "2100-01-01T00:00:00.000Z",
  completedAt: "2100-01-01T00:10:00.000Z",
  attempt: null,
  record: {
    result: {
      evidence: [{ kind: "commit", id: "4f1c2a9e8b7d6c5f4e3d2c1b0a9f8e7d6c5b4a39" }],
      tests: [{ command: "vp test run src/checkout.test.ts", outcome: "passed" }],
      limitations: [],
      push: "failed",
    },
    review: null,
    reviewer: null,
    integration: null,
    revision: 1,
    updatedAt: "2100-01-01T00:10:00.000Z",
  },
};

vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => ({
    data: state.conflicted
      ? {
          ...execution,
          record: {
            ...execution.record!,
            review: "approved",
            integration: { outcome: "conflicted", commit: null },
          },
        }
      : execution,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    dataUpdatedAt: 0,
    refresh: () => {},
  })) as never,
}));

const permission = Atom.make(true);
vi.mock(import("../../state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      recordCaptainAssignmentResult: {
        run: state.record,
        permissionAtom: () => permission,
        label: "test command",
      },
    } as never,
  };
});

import { CaptainAssignmentDetails } from "./CaptainAssignmentDetails";

const assignment: CaptainAssignmentCard = {
  cardKey: "card",
  id: "task:fix-checkout",
  captainId: CaptainId.make("maria"),
  ownerEnvironmentId: environmentId,
  sourceThreadId: ThreadId.make("captain:maria:0"),
  receiptKey: null,
  destinationProjection: false,
  environmentId,
  threadId: ThreadId.make("solo"),
  runId: RunId.make("run"),
  title: "Fix checkout totals",
  delivery: "destination_accepted",
  execution: "completed",
  settlement: "result_produced",
  statusAvailable: true,
  pendingRequest: null,
  updatedAt: "2100-01-01T00:10:00.000Z",
};

it("shows evidence on a relay connection without review controls", async () => {
  state.relay = true;
  state.conflicted = false;
  await using screen = await render(<CaptainAssignmentDetails assignment={assignment} />);
  await userEvent.click(screen.getByRole("button", { name: "Result for Fix checkout totals" }));
  await expect.element(screen.getByText("Push failed")).toBeVisible();
  await expect.element(screen.getByText("vp test run src/checkout.test.ts")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Mark reviewed");
  expect(screen.container.textContent).not.toContain("Request changes");
});

it("offers review controls on a direct connection that may record", async () => {
  state.relay = false;
  state.conflicted = false;
  await using screen = await render(<CaptainAssignmentDetails assignment={assignment} />);
  await userEvent.click(screen.getByRole("button", { name: "Result for Fix checkout totals" }));
  await expect.element(screen.getByRole("button", { name: "Mark reviewed" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Request changes" })).toBeVisible();
});

it("records a complete landing receipt after a conflicting attempt", async () => {
  state.relay = false;
  state.conflicted = true;
  state.record.mockReset().mockReturnValue(Effect.succeed(execution.record));
  await using screen = await render(<CaptainAssignmentDetails assignment={assignment} />);
  await userEvent.click(screen.getByRole("button", { name: "Result for Fix checkout totals" }));
  await expect.element(screen.getByText("Integration conflicted")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Mark integrated" }));
  const save = screen.getByRole("button", { name: "Save" });
  const baseCommit = "a".repeat(40);
  const commit = "b".repeat(40);
  await userEvent.fill(screen.getByRole("textbox", { name: "Target branch" }), "refs/heads/main");
  await userEvent.fill(screen.getByRole("textbox", { name: "Integration commit" }), commit);
  await expect.element(save).toBeDisabled();
  await userEvent.fill(screen.getByRole("textbox", { name: "Base commit" }), baseCommit);
  await userEvent.click(save);
  expect(state.record).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    environmentId,
    input: {
      threadId: assignment.threadId,
      runId: assignment.runId,
      expectedRevision: 1,
      change: {
        kind: "integrate",
        integration: {
          outcome: "landed",
          targetBranch: "main",
          baseCommit,
          commit,
          receipt: {
            id: `manual:${commit}`,
            outcome: "landed",
            detail: null,
            actor: null,
            createdAt: expect.any(String),
          },
        },
      },
    },
  });
});

it("offers Clear for a peer handoff with no recipient run", async () => {
  state.relay = false;
  state.conflicted = false;
  const staleHandoff: CaptainAssignmentCard = {
    ...assignment,
    cardKey: "stale-peer",
    id: "peer:stale-peer-message",
    receiptKey: "peer:stale-peer-message",
    threadId: null,
    runId: null,
    execution: "queued",
    settlement: "none",
    title: "Audit the release checklist",
  };
  await using screen = await render(<CaptainAssignmentDetails assignment={staleHandoff} />);
  await expect.element(screen.getByRole("button", { name: "Clear", exact: true })).toBeVisible();
  expect(screen.container.querySelector('button[aria-label^="Result for"]')).toBeNull();
});
