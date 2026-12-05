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
const linkedEnvironmentId = EnvironmentId.make("linked-peer-host");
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
      let linkedMessage: CaptainPeerMessage | null = null;
      const client = {
        [WS_METHODS.captainPeerMailbox]: (input: { readonly threadId: ThreadId }) =>
          Queue.offer(mailboxReads, input).pipe(
            Effect.as({
              messages:
                input.threadId === sourceThreadId ||
                message.status === "delivered" ||
                message.status === "read"
                  ? [message]
                  : [],
            }),
          ),
        [WS_METHODS.captainPeerApprove]: () =>
          Effect.sync(() => {
            message = { ...message, status: "delivered" };
            return { id: messageId, status: message.status };
          }),
        [WS_METHODS.captainPeerDismiss]: () =>
          Effect.sync(() => {
            message = { ...message, status: "dismissed" };
            return { id: messageId, status: message.status };
          }),
        [WS_METHODS.captainPeerRead]: () =>
          Effect.sync(() => {
            message = { ...message, status: "read" };
            return { id: messageId, status: message.status };
          }),
        [WS_METHODS.captainPeerSend]: (input: { readonly environmentId?: EnvironmentId }) =>
          Effect.sync(() => {
            if (input.environmentId === linkedEnvironmentId) {
              linkedMessage = {
                ...pendingMessage,
                recipientEnvironmentId: linkedEnvironmentId,
                status: "delivered",
              };
            }
            return { id: messageId, status: "sent" };
          }),
      } as unknown as RpcSession["client"];
      const session = yield* SubscriptionRef.make(Option.some({ client } as RpcSession));
      const state = yield* SubscriptionRef.make({
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected" as const,
      });
      const supervisor = EnvironmentSupervisor.of({
        target,
        state,
        session,
      } as unknown as EnvironmentSupervisor["Service"]);
      const linkedMailboxReads = yield* Queue.unbounded<{ readonly threadId: ThreadId }>();
      const linkedClient = {
        [WS_METHODS.captainPeerMailbox]: (input: { readonly threadId: ThreadId }) =>
          Queue.offer(linkedMailboxReads, input).pipe(
            Effect.as({ messages: linkedMessage === null ? [] : [linkedMessage] }),
          ),
      } as unknown as RpcSession["client"];
      const linkedSupervisor = EnvironmentSupervisor.of({
        target: new PrimaryConnectionTarget({
          ...target,
          environmentId: linkedEnvironmentId,
        }),
        state,
        session: yield* SubscriptionRef.make(Option.some({ client: linkedClient } as RpcSession)),
      } as unknown as EnvironmentSupervisor["Service"]);
      const supervisorFor = (id: EnvironmentId) =>
        id === linkedEnvironmentId ? linkedSupervisor : supervisor;
      const run: EnvironmentRegistry["Service"]["run"] = (id, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor, supervisorFor(id));
      const runStream: EnvironmentRegistry["Service"]["runStream"] = (id, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor, supervisorFor(id));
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
      let unmountRecipient = registry.mount(recipientMailbox);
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

      const readRecipientMailbox = AtomRegistry.getResult(registry, recipientMailbox, {
        suspendOnWaiting: true,
      });
      expect(yield* readRecipientMailbox).toEqual({ messages: [message] });
      unmountRecipient();
      yield* Effect.callback<void>((resume) => {
        registry.schedulerAsync.makeDispatcher().scheduleTask(() => resume(Effect.void), 0);
      });
      expect(registry.getNodes().has(recipientMailbox)).toBe(false);

      const read = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          atoms.captainPeerRead,
          { environmentId, input: { threadId: recipientThreadId, id: messageId } },
          { reportFailure: false, reportDefect: false },
        ),
      );
      expect(read._tag).toBe("Success");
      expect(yield* readSourceMailbox).toEqual({ messages: [message] });
      unmountRecipient = registry.mount(recipientMailbox);
      expect(yield* readRecipientMailbox).toEqual({ messages: [message] });
      expect([yield* Queue.take(mailboxReads), yield* Queue.take(mailboxReads)]).toEqual([
        { threadId: sourceThreadId },
        { threadId: recipientThreadId },
      ]);

      const sendMail = (to?: EnvironmentId) =>
        Effect.promise(() =>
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
                ...(to === undefined ? {} : { environmentId: to }),
              },
            },
            { reportFailure: false, reportDefect: false },
          ),
        );
      expect((yield* sendMail())._tag).toBe("Success");
      const refreshed = [yield* Queue.take(mailboxReads), yield* Queue.take(mailboxReads)];
      expect(refreshed).toEqual([{ threadId: sourceThreadId }, { threadId: recipientThreadId }]);

      const linkedMailbox = atoms.captainPeerMailbox({
        environmentId: linkedEnvironmentId,
        input: { threadId: recipientThreadId },
      });
      const readLinkedMailbox = AtomRegistry.getResult(registry, linkedMailbox, {
        suspendOnWaiting: true,
      });
      const unmountLinked = registry.mount(linkedMailbox);
      yield* Effect.addFinalizer(() => Effect.sync(unmountLinked));
      expect(yield* readLinkedMailbox).toEqual({ messages: [] });
      expect(yield* Queue.take(linkedMailboxReads)).toEqual({ threadId: recipientThreadId });
      expect((yield* sendMail(linkedEnvironmentId))._tag).toBe("Success");
      expect(yield* readLinkedMailbox).toEqual({ messages: [linkedMessage] });
      expect(yield* Queue.take(linkedMailboxReads)).toEqual({ threadId: recipientThreadId });
      expect(yield* Queue.take(mailboxReads)).toEqual({ threadId: sourceThreadId });

      message = pendingMessage;
      yield* SubscriptionRef.set(session, Option.some({ client } as RpcSession));
      expect(new Set([yield* Queue.take(mailboxReads), yield* Queue.take(mailboxReads)])).toEqual(
        new Set([{ threadId: sourceThreadId }, { threadId: recipientThreadId }]),
      );
      expect(yield* readSourceMailbox).toEqual({ messages: [pendingMessage] });

      const dismissed = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          atoms.captainPeerDismiss,
          {
            environmentId,
            input: { threadId: sourceThreadId, id: messageId },
          },
          { reportFailure: false, reportDefect: false },
        ),
      );
      expect(dismissed._tag).toBe("Success");
      expect(yield* Queue.take(mailboxReads)).toEqual({ threadId: sourceThreadId });
      expect(yield* readSourceMailbox).toEqual({
        messages: [{ ...pendingMessage, status: "dismissed" }],
      });
    }),
  ),
);
