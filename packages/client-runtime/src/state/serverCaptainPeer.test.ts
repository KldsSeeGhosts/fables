import {
  AuthOrchestrationOperateScope,
  CaptainId,
  EnvironmentId,
  ThreadId,
  WS_METHODS,
  type AuthSessionState,
  type CaptainPeerMessage,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { AVAILABLE_CONNECTION_STATE, PrimaryConnectionTarget } from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import * as Persistence from "../platform/persistence.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { RpcPermissionGuard } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { runAtomCommand } from "./runtime.ts";
import { createServerEnvironmentAtoms } from "./server.ts";

vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: sessions }),
}));
const sessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(AsyncResult.initial()),
);

const environmentId = EnvironmentId.make("peer-host");
const sourceThreadId = ThreadId.make("captain:release:0");
const recipientThreadId = ThreadId.make("captain:scout:0");
const messageId = "bb5986d5-90df-48b1-b0f8-68c54f03c9c7";
const pendingMessage = {
  id: messageId,
  sourceEnvironmentId: environmentId,
  sourceThreadId,
  sourceTitle: "Release",
  recipientEnvironmentId: environmentId,
  recipientThreadId,
  recipientCaptainId: CaptainId.make("scout"),
  recipientName: "Scout",
  origin: "peer-mail",
  intent: "handoff",
  text: "Take over the release checklist.",
  status: "pending_approval",
  createdAt: "2026-11-30T20:00:00.000Z",
} satisfies CaptainPeerMessage;
const target = new PrimaryConnectionTarget({
  environmentId,
  label: "Peer host",
  httpBaseUrl: "https://peer.example.test",
  wsBaseUrl: "wss://peer.example.test",
});
const operateSession: AuthSessionState = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
  scopes: [AuthOrchestrationOperateScope],
  permissions: [AuthOrchestrationOperateScope],
};

it.effect("peer mutations revalidate the affected mailbox queries", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const mailboxReads = yield* Queue.unbounded<{ readonly threadId: ThreadId }>();
      let message: CaptainPeerMessage = pendingMessage;
      const client = {
        [WS_METHODS.captainPeerMailbox]: (input: { readonly threadId: ThreadId }) =>
          Queue.offer(mailboxReads, input).pipe(
            Effect.as({
              messages:
                input.threadId === sourceThreadId || message.status === "delivered"
                  ? [message]
                  : [],
            }),
          ),
        [WS_METHODS.captainPeerApprove]: () =>
          Effect.sync(() => {
            message = { ...message, status: "delivered" };
            return { id: messageId, status: message.status };
          }),
        [WS_METHODS.captainPeerRead]: () => Effect.succeed({ id: messageId, status: "read" }),
        [WS_METHODS.captainPeerSend]: () => Effect.succeed({ id: messageId, status: "sent" }),
      } as unknown as RpcSession["client"];
      const supervisor = EnvironmentSupervisor.of({
        target,
        state: yield* SubscriptionRef.make({
          ...AVAILABLE_CONNECTION_STATE,
          phase: "connected" as const,
        }),
        session: yield* SubscriptionRef.make(Option.some({ client } as RpcSession)),
      } as unknown as EnvironmentSupervisor["Service"]);
      const run: EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor, supervisor);
      const runStream: EnvironmentRegistry["Service"]["runStream"] = (_id, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor, supervisor);
      const environmentRegistry = EnvironmentRegistry.of({
        run,
        runStream,
        followStream: runStream,
      } as unknown as EnvironmentRegistry["Service"]);
      const runtime = Atom.runtime(
        Layer.mergeAll(
          Layer.succeed(EnvironmentRegistry, environmentRegistry),
          Layer.succeed(RpcPermissionGuard, { authorize: () => Effect.void }),
          Layer.succeed(Persistence.EnvironmentCacheStore, {
            loadServerConfig: () => Effect.succeedNone,
          } as unknown as Persistence.EnvironmentCacheStore["Service"]),
        ),
      );
      const atoms = createServerEnvironmentAtoms(runtime, {
        initialConfigValueAtom: () => Atom.make(null),
      });
      const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
        Effect.sync(() => value.dispose()),
      );
      const unmountSession = registry.mount(sessions(environmentId));
      yield* Effect.addFinalizer(() => Effect.sync(unmountSession));
      registry.set(sessions(environmentId), AsyncResult.success(operateSession));

      const sourceMailbox = atoms.captainPeerMailbox({
        environmentId,
        input: { threadId: sourceThreadId },
      });
      const recipientMailbox = atoms.captainPeerMailbox({
        environmentId,
        input: { threadId: recipientThreadId },
      });
      let unmountSource = registry.mount(sourceMailbox);
      const unmountRecipient = registry.mount(recipientMailbox);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unmountSource();
          unmountRecipient();
        }),
      );
      expect(yield* Queue.take(mailboxReads)).toEqual({ threadId: sourceThreadId });
      expect(yield* Queue.take(mailboxReads)).toEqual({ threadId: recipientThreadId });

      const readSourceMailbox = AtomRegistry.getResult(registry, sourceMailbox, {
        suspendOnWaiting: true,
      }).pipe(Effect.tap(() => Effect.yieldNow));
      expect(yield* readSourceMailbox).toEqual({ messages: [message] });
      unmountSource();
      yield* Effect.yieldNow;
      unmountSource = registry.mount(sourceMailbox);
      yield* Effect.yieldNow;
      expect(yield* readSourceMailbox).toEqual({ messages: [message] });
      expect(yield* Queue.poll(mailboxReads)).toEqual(Option.none());

      const approved = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          atoms.captainPeerApprove,
          { environmentId, input: { threadId: sourceThreadId, id: messageId } },
          { reportFailure: false, reportDefect: false },
        ),
      );
      expect(approved._tag).toBe("Success");
      expect(yield* Queue.take(mailboxReads)).toEqual({ threadId: sourceThreadId });
      expect(yield* Queue.take(mailboxReads)).toEqual({ threadId: recipientThreadId });

      const read = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          atoms.captainPeerRead,
          { environmentId, input: { threadId: recipientThreadId, id: messageId } },
          { reportFailure: false, reportDefect: false },
        ),
      );
      expect(read._tag).toBe("Success");
      expect(yield* Queue.take(mailboxReads)).toEqual({ threadId: recipientThreadId });
      expect(yield* Queue.take(mailboxReads)).toEqual({ threadId: sourceThreadId });

      const sent = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          atoms.captainPeerSend,
          {
            environmentId,
            input: {
              id: messageId,
              sourceThreadId,
              recipientThreadId,
              captainId: CaptainId.make("scout"),
              intent: "handoff",
              text: "Take over the release checklist.",
            },
          },
          { reportFailure: false, reportDefect: false },
        ),
      );
      expect(sent._tag).toBe("Success");
      const refreshed = [yield* Queue.take(mailboxReads), yield* Queue.take(mailboxReads)];
      expect(refreshed).toEqual([{ threadId: sourceThreadId }, { threadId: recipientThreadId }]);
    }),
  ),
);
