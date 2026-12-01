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
import { liveThreadsLayer } from "../mcp/McpToolAccess.testkit.ts";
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

const makeLayer = (peer: Partial<PeerMcpClient.PeerMcpClient["Service"]> = {}) =>
  CaptainPeerMessages.layer.pipe(
    Layer.provideMerge(CaptainStore.layer),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provide(liveThreadsLayer),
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
  "keeps handoffs Chorus-only, rejects self-sends and shares the recipient's read receipt",
  () =>
    Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      const service = yield* CaptainPeerMessages.CaptainPeerMessages;
      for (const profile of [fleet, release, chorus]) yield* store.save(profile);
      assert.equal(
        (yield* Effect.flip(service.send(request(release, 1), actor))).code,
        "invalid_request",
      );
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
      assert.deepEqual((yield* service.mailbox(release.primaryThreadId)).messages, []);

      const handoff = request(chorus, 4);
      assert.equal((yield* service.send(handoff, actor)).status, "delivered");
      assert.equal((yield* service.send(handoff, actor)).status, "delivered");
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
    }).pipe(Effect.provide(layer)),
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
