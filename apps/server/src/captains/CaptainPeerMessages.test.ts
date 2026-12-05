import { assert, it } from "@effect/vitest";
import {
  CAPTAIN_PEER_CONTACTS_TOOL,
  CAPTAIN_PEER_DELIVER_TOOL,
  CAPTAIN_PEER_RECEIPT_TOOL,
  CaptainId,
  captainPrimaryThreadId,
  EnvironmentId,
  OrchestratorMcpFailure,
  ThreadId,
  type Captain,
  type CaptainPeerSend,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as CaptainPeerMessages from "./CaptainPeerMessages.ts";
import * as CaptainStore from "./CaptainStore.ts";

const here = EnvironmentId.make("here");
const there = EnvironmentId.make("there");
const captain = (name: string, kind: Captain["kind"] = "duet"): Captain => ({
  id: CaptainId.make(name),
  primaryThreadId: ThreadId.make(`captain:${name}:0`),
  name,
  kind,
  earlierThreadIds: [],
  role: "",
  instructions: "",
  avatar: { preset: "clover", color: "green" },
  scopedProjectIds: [],
  reportPolicy: "context",
  coordinatorOnly: true,
  createdAt: "2026-11-24T10:00:00.000Z",
  updatedAt: "2026-11-24T10:00:00.000Z",
  archivedAt: null,
});
const fleet = captain("fleet");
const release = captain("release");
const chorus = captain("chorus", "chorus");
const id = (sequence: number) => `a61096c7-e114-4c49-8354-${String(sequence).padStart(12, "0")}`;
const request = (recipient: Captain, sequence: number): CaptainPeerSend => ({
  id: id(sequence),
  sourceThreadId: fleet.primaryThreadId,
  captainId: recipient.id,
  recipientThreadId: recipient.primaryThreadId,
  intent: "handoff",
  text: "The staging rollout needs an owner.",
});
const actor = {
  kind: "captain",
  limits: { runtimeMode: "approval-required", interactionMode: "default" },
} as const;

const makeLayer = (
  peer: Partial<PeerMcpClient.PeerMcpClient["Service"]> = {},
  sentToThreads: Array<unknown> = [],
  sendToThread?: ThreadManagement.ThreadManagementService["Service"]["sendToThread"],
) =>
  CaptainPeerMessages.layer.pipe(
    Layer.provideMerge(CaptainStore.layer),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
        sendToThread:
          sendToThread ??
          ((input) =>
            Effect.sync(() => {
              sentToThreads.push(input);
              return {} as never;
            })),
      }),
    ),
    Layer.provide(Layer.mock(PeerMcpClient.PeerMcpClient)(peer)),
    Layer.provide(
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(here),
        getDescriptor: Effect.succeed({
          environmentId: here,
          label: "Local",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0",
          capabilities: { repositoryIdentity: false },
        }),
      }),
    ),
  );
const layer = makeLayer();

it.effect(
  "allows direct Duet handoffs, rejects self-sends, wakes once, and shares the recipient's read receipt",
  () =>
    Effect.gen(function* () {
      const sentToThreads: Array<{
        readonly threadId: ThreadId;
        readonly commandId: string;
        readonly text: string;
      }> = [];
      const wakeLayer = makeLayer({}, sentToThreads);
      yield* Effect.gen(function* () {
        const store = yield* CaptainStore.CaptainStore;
        const service = yield* CaptainPeerMessages.CaptainPeerMessages;
        for (const profile of [fleet, release, chorus]) yield* store.save(profile);
        const direct = request(release, 1);
        assert.equal((yield* service.send(direct, actor)).status, "delivered");
        assert.equal(sentToThreads.length, 1);
        assert.equal(sentToThreads[0]?.threadId, release.primaryThreadId);
        assert.equal(sentToThreads[0]?.commandId, `captain-peer-handoff:${direct.id}`);
        assert.include(sentToThreads[0]?.text, "Work handoff from captain:fleet:0 on Local");
        assert.notInclude(sentToThreads[0]?.text, "approved");
        assert.equal((yield* service.send(direct, actor)).status, "delivered");
        assert.equal(sentToThreads.length, 1, "a replay must not wake a second turn");
        assert.equal(
          (yield* Effect.flip(service.send({ ...request(fleet, 2), intent: "note" }, actor))).code,
          "invalid_request",
        );

        assert.equal(
          (yield* Effect.flip(
            service.send(
              {
                ...request(chorus, 3),
                sourceThreadId: ThreadId.make("captain:fleet:earlier"),
              },
              actor,
            ),
          )).code,
          "not_found",
        );
        assert.equal(
          (yield* Effect.flip(
            service.send(
              { ...request(chorus, 3), sourceThreadId: ThreadId.make("ordinary") },
              { kind: "user" },
            ),
          )).code,
          "not_found",
        );
        assert.equal((yield* service.mailbox(release.primaryThreadId)).messages.length, 1);

        const handoff = request(chorus, 4);
        assert.equal((yield* service.send(handoff, actor)).status, "delivered");
        assert.equal((yield* service.send(handoff, actor)).status, "delivered");
        assert.equal(sentToThreads.length, 2, "the Chorus handoff wakes once across replay");
        assert.equal(
          (yield* Effect.flip(service.send({ ...handoff, text: "Changed" }, actor))).code,
          "conflict",
        );
        assert.equal(
          (yield* Effect.flip(service.read(fleet.primaryThreadId, handoff.id))).code,
          "not_found",
        );
        assert.equal((yield* service.mailbox(chorus.primaryThreadId)).messages.length, 1);
        const replacement = captainPrimaryThreadId(chorus.id, 1);
        yield* store.save({
          ...chorus,
          primaryThreadId: replacement,
          earlierThreadIds: [chorus.primaryThreadId],
        });
        assert.equal(
          (yield* Effect.flip(service.read(chorus.primaryThreadId, handoff.id))).code,
          "not_found",
        );
        assert.deepInclude((yield* service.mailbox(replacement)).messages[0], {
          id: handoff.id,
          recipientThreadId: chorus.primaryThreadId,
          origin: "peer-mail",
          status: "delivered",
        });
        yield* service.read(replacement, handoff.id);
        assert.equal((yield* service.refresh(fleet.primaryThreadId, handoff.id)).status, "read");
      }).pipe(Effect.provide(wakeLayer));
    }),
);

it.effect("binds linked receipts to their sender and grant and limits repeat delivery", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const service = yield* CaptainPeerMessages.CaptainPeerMessages;
    yield* store.save(release);
    const source = {
      sessionId: "linked-session",
      environmentId: there,
      environmentLabel: "Build Mac",
      sender: { environmentId: there, threadId: fleet.primaryThreadId, title: "Fleet" },
    };
    const input = { ...request(release, 100), intent: "note" } as const;
    assert.equal(
      (yield* Effect.flip(service.receive(input, { ...source, environmentId: here }))).code,
      "not_found",
    );
    assert.equal((yield* service.receive(input, source)).status, "delivered");
    assert.deepInclude((yield* service.mailbox(release.primaryThreadId)).messages[0], {
      sourceEnvironmentLabel: "Build Mac",
      origin: "peer-mail",
    });
    yield* service.read(release.primaryThreadId, input.id);
    assert.equal((yield* service.receive(input, source)).status, "read");
    assert.isNull(yield* service.linkedReceipt(input.id, { ...source, sessionId: "another-link" }));
    assert.isNull(
      yield* service.linkedReceipt(input.id, {
        ...source,
        sender: { ...source.sender, threadId: chorus.primaryThreadId },
      }),
    );
    for (let sequence = 101; sequence <= 105; sequence++) {
      yield* service.receive({ ...input, id: id(sequence) }, source);
    }
    assert.equal(
      (yield* Effect.flip(service.receive({ ...input, id: id(106) }, source))).code,
      "locked",
    );
    assert.equal((yield* service.mailbox(release.primaryThreadId)).messages.length, 6);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "sends to exactly one linked host and checks an uncertain receipt without resending",
  () =>
    Effect.gen(function* () {
      const forwarded: string[] = [];
      const remoteLayer = makeLayer({
        call: (call) =>
          Effect.gen(function* () {
            assert.equal(call.environmentId, there);
            forwarded.push(call.tool);
            if (call.tool === CAPTAIN_PEER_DELIVER_TOOL) {
              assert.equal(call.sender?.threadId, fleet.primaryThreadId);
              assert.equal(call.senderCaptainKind, "duet");
              assert.equal(call.limits.runtimeMode, "approval-required");
              return yield* new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "The response did not arrive.",
              });
            }
            const response =
              call.tool === CAPTAIN_PEER_CONTACTS_TOOL
                ? {
                    captains: [
                      {
                        id: chorus.id,
                        name: chorus.name,
                        kind: chorus.kind,
                        avatar: chorus.avatar,
                        threadId: chorus.primaryThreadId,
                        environmentId: there,
                        environmentLabel: "Linked",
                      },
                    ],
                  }
                : { receipt: { id: id(200), status: "read" } };
            return response as typeof call.success.Type;
          }),
      });
      yield* Effect.gen(function* () {
        const store = yield* CaptainStore.CaptainStore;
        const service = yield* CaptainPeerMessages.CaptainPeerMessages;
        yield* store.save(fleet);
        const input = { ...request(chorus, 200), environmentId: there };
        assert.equal((yield* service.send(input, actor)).status, "sent");
        assert.equal((yield* service.send(input, actor)).status, "sent");
        assert.equal((yield* service.refresh(fleet.primaryThreadId, input.id)).status, "read");
        assert.deepEqual(forwarded, [
          CAPTAIN_PEER_CONTACTS_TOOL,
          CAPTAIN_PEER_DELIVER_TOOL,
          CAPTAIN_PEER_RECEIPT_TOOL,
        ]);
        assert.equal((yield* service.mailbox(fleet.primaryThreadId)).messages[0]?.status, "read");
      }).pipe(Effect.provide(remoteLayer));
    }),
);

it.effect("wakes a remote handoff once and stages, approves, and dismisses local peer mail", () =>
  Effect.gen(function* () {
    const sentToThreads: Array<{ readonly threadId: ThreadId; readonly commandId: string }> = [];
    const wakeLayer = makeLayer({}, sentToThreads);
    yield* Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      const service = yield* CaptainPeerMessages.CaptainPeerMessages;
      yield* store.save(fleet);
      yield* store.save(release);
      const source = {
        sessionId: "linked-wake",
        environmentId: there,
        environmentLabel: "Build Mac",
        sender: { environmentId: there, threadId: fleet.primaryThreadId, title: "Fleet" },
      };
      const incoming = request(release, 300);
      const receipts = yield* Effect.all(
        [service.receive(incoming, source), service.receive(incoming, source)],
        { concurrency: 2 },
      );
      assert.deepEqual(
        receipts.map(({ status }) => status),
        ["delivered", "delivered"],
      );
      assert.equal(sentToThreads.length, 1);
      assert.equal((yield* service.receive(incoming, source)).status, "delivered");
      assert.equal(sentToThreads.length, 1, "a remote replay must not wake a second turn");

      const staged = request(release, 301);
      assert.equal((yield* service.stagePendingApproval(staged)).status, "pending_approval");
      for (const decision of [service.approve, service.dismiss]) {
        assert.equal(
          (yield* Effect.flip(decision(release.primaryThreadId, staged.id))).code,
          "not_found",
        );
      }
      assert.equal((yield* service.mailbox(fleet.primaryThreadId)).messages.length, 1);
      assert.equal((yield* service.mailbox(release.primaryThreadId)).messages.length, 1);
      assert.equal((yield* service.approve(fleet.primaryThreadId, staged.id)).status, "delivered");
      assert.equal(sentToThreads.length, 2);
      assert.equal((yield* service.approve(fleet.primaryThreadId, staged.id)).status, "delivered");
      assert.equal(
        sentToThreads.length,
        2,
        "approving an already delivered handoff does not wake again",
      );

      const note = { ...request(release, 302), intent: "note" } as const;
      assert.equal((yield* service.stagePendingApproval(note)).status, "pending_approval");
      assert.equal((yield* service.dismiss(fleet.primaryThreadId, note.id)).status, "dismissed");
      assert.equal((yield* service.dismiss(fleet.primaryThreadId, note.id)).status, "dismissed");
      assert.equal(
        (yield* Effect.flip(service.approve(fleet.primaryThreadId, note.id))).code,
        "conflict",
      );
      assert.equal(
        (yield* service.mailbox(release.primaryThreadId)).messages.filter(
          (message) => message.id === note.id,
        ).length,
        0,
        "a dismissed note is never delivered",
      );

      const race = { ...note, id: id(303) };
      yield* service.stagePendingApproval(race);
      const decisions = yield* Effect.all(
        [
          Effect.result(service.approve(fleet.primaryThreadId, race.id)),
          Effect.result(service.dismiss(fleet.primaryThreadId, race.id)),
        ],
        { concurrency: 2 },
      );
      const winner = decisions.flatMap((result) =>
        result._tag === "Success" ? [result.success.status] : [],
      );
      assert.equal(winner.length, 1);
      const receipt = yield* service.refresh(fleet.primaryThreadId, race.id);
      assert.equal(receipt.status, winner[0]);
      assert.equal(sentToThreads.length, 2, "a note cannot wake the recipient");
    }).pipe(Effect.provide(wakeLayer));
  }),
);

it.effect("approval of a staged remote handoff delivers it without sending while pending", () =>
  Effect.gen(function* () {
    const forwarded: string[] = [];
    const remoteLayer = makeLayer({
      call: (call) =>
        Effect.sync(() => {
          forwarded.push(call.tool);
          if (call.tool === CAPTAIN_PEER_CONTACTS_TOOL) {
            return {
              captains: [
                {
                  id: release.id,
                  name: release.name,
                  kind: release.kind,
                  avatar: release.avatar,
                  threadId: release.primaryThreadId,
                  environmentId: there,
                  environmentLabel: "Linked",
                },
              ],
            } as typeof call.success.Type;
          }
          return { id: id(400), status: "delivered" } as typeof call.success.Type;
        }),
    });
    yield* Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      const service = yield* CaptainPeerMessages.CaptainPeerMessages;
      yield* store.save(fleet);
      const input = { ...request(release, 400), environmentId: there };
      assert.equal((yield* service.stagePendingApproval(input)).status, "pending_approval");
      assert.deepEqual(forwarded, [CAPTAIN_PEER_CONTACTS_TOOL]);
      const approve = service.approve(fleet.primaryThreadId, input.id);
      const receipts = yield* Effect.all([approve, approve], { concurrency: 2 });
      assert.deepEqual(
        receipts.map(({ status }) => status),
        ["delivered", "delivered"],
      );
      assert.deepEqual(forwarded, [
        CAPTAIN_PEER_CONTACTS_TOOL,
        CAPTAIN_PEER_CONTACTS_TOOL,
        CAPTAIN_PEER_DELIVER_TOOL,
      ]);
      assert.equal(
        (yield* Effect.flip(service.dismiss(fleet.primaryThreadId, input.id))).code,
        "conflict",
      );
    }).pipe(Effect.provide(remoteLayer));
  }),
);

it.effect("reports a failed remote wake as a terminal receipt without waking on replay", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const service = yield* CaptainPeerMessages.CaptainPeerMessages;
    yield* store.save(release);
    const incoming = request(release, 500);
    const source = {
      sessionId: "linked-wake",
      environmentId: there,
      environmentLabel: "Build Mac",
      sender: { environmentId: there, threadId: fleet.primaryThreadId, title: "Fleet" },
    };
    assert.equal((yield* service.receive(incoming, source)).status, "failed");
    assert.equal((yield* service.linkedReceipt(incoming.id, source))?.status, "failed");
    assert.equal((yield* service.receive(incoming, source)).status, "failed");
  }).pipe(
    Effect.provide(
      makeLayer({}, [], ({ threadId }) =>
        Effect.fail(new ThreadManagement.ThreadManagementThreadArchivedError({ threadId })),
      ),
    ),
  ),
);
