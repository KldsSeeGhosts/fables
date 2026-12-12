import { assert, it } from "@effect/vitest";
import {
  CAPTAIN_PEER_CONTACTS_TOOL,
  CAPTAIN_PEER_DELIVER_TOOL,
  CAPTAIN_PEER_DISMISS_TOOL,
  CAPTAIN_PEER_RECEIPT_TOOL,
  CaptainId,
  captainPrimaryThreadId,
  CommandId,
  EnvironmentId,
  OrchestratorMcpFailure,
  ThreadId,
  type Captain,
  type CaptainPeerReceive,
  type CaptainPeerSend,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as CaptainPeerMessages from "./CaptainPeerMessages.ts";
import * as CaptainStore from "./CaptainStore.ts";
import { makeCaptainAssignments } from "./captainAssignments.ts";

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
  text: "The staging rollout needs an owner.",
});
const handoffReceive = (recipient: Captain, sequence: number): CaptainPeerReceive => {
  const send = request(recipient, sequence);
  return {
    id: send.id,
    captainId: send.captainId,
    recipientThreadId: send.recipientThreadId,
    intent: "handoff",
    text: send.text,
  };
};
const actor = {
  kind: "captain",
  limits: { runtimeMode: "approval-required", interactionMode: "default" },
} as const;

const makeLayer = (
  peer: Partial<PeerMcpClient.PeerMcpClient["Service"]> = {},
  sentToThreads: Array<unknown> = [],
  sendToThread?: ThreadManagement.ThreadManagementService["Service"]["sendToThread"],
  dispatch?: ThreadManagement.ThreadManagementService["Service"]["dispatch"],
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
        ...(dispatch === undefined ? {} : { dispatch }),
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

const seedHandoffProjection = (
  handoffId: string,
  recipientThreadId: ThreadId,
  runId: string,
  status: string,
  ordinal = 1,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const messageId = `captain-peer-handoff-message:${handoffId}`;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status,
        requested_at, completed_at, payload_json)
      VALUES (${runId}, ${recipientThreadId}, ${ordinal}, 'codex', ${status}, '2026-11-24T10:00:00.000Z',
        NULL, json_object('userMessageId', ${messageId}))
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, run_id, role,
        streaming, created_at, updated_at, payload_json)
      VALUES (${messageId}, ${recipientThreadId}, ${runId}, 'user', 0,
        '2026-11-24T10:00:00.000Z', '2026-11-24T10:00:00.000Z', '{}')
    `;
  });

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
          (yield* Effect.flip(service.send(request(fleet, 2), actor))).code,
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
    const input = handoffReceive(release, 100);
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
      const deliverArguments: Array<{ readonly intent?: unknown }> = [];
      const remoteLayer = makeLayer({
        call: (call) =>
          Effect.gen(function* () {
            assert.equal(call.environmentId, there);
            forwarded.push(call.tool);
            if (call.tool === CAPTAIN_PEER_DELIVER_TOOL) {
              deliverArguments.push(call.arguments as { readonly intent?: unknown });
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
        assert.equal(deliverArguments.length, 1);
        assert.equal(deliverArguments[0]?.intent, "handoff");
        assert.equal((yield* service.mailbox(fleet.primaryThreadId)).messages[0]?.status, "read");
      }).pipe(Effect.provide(remoteLayer));
    }),
);

it.effect("wakes a remote handoff once", () =>
  Effect.gen(function* () {
    const sentToThreads: Array<{
      readonly threadId: ThreadId;
      readonly commandId: string;
      readonly mode: string;
    }> = [];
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
      const incoming = handoffReceive(release, 300);
      const receipts = yield* Effect.all(
        [service.receive(incoming, source), service.receive(incoming, source)],
        { concurrency: 2 },
      );
      assert.deepEqual(
        receipts.map(({ status }) => status),
        ["delivered", "delivered"],
      );
      assert.equal(sentToThreads.length, 1);
      assert.equal(sentToThreads[0]?.mode, "queue");
      assert.equal((yield* service.receive(incoming, source)).status, "delivered");
      assert.equal(sentToThreads.length, 1, "a remote replay must not wake a second turn");
    }).pipe(Effect.provide(wakeLayer));
  }),
);

it.effect("reports a failed remote wake as a terminal receipt without waking on replay", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const service = yield* CaptainPeerMessages.CaptainPeerMessages;
    yield* store.save(release);
    const incoming = handoffReceive(release, 500);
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

it.effect("decodes a stored note row written before notes were retired", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const service = yield* CaptainPeerMessages.CaptainPeerMessages;
    const sql = yield* SqlClient.SqlClient;
    yield* store.save(release);
    const noteId = id(600);
    const createdAt = "2026-11-24T12:00:00.000Z";
    const messageJson = JSON.stringify({
      id: noteId,
      status: "delivered",
      origin: "peer-mail",
      sourceEnvironmentId: there,
      sourceEnvironmentLabel: "Build Mac",
      sourceThreadId: fleet.primaryThreadId,
      sourceTitle: "Fleet",
      recipientEnvironmentId: here,
      recipientThreadId: release.primaryThreadId,
      recipientCaptainId: release.id,
      recipientName: release.name,
      intent: "note",
      text: "The release build is green.",
      createdAt,
    });
    yield* sql`INSERT INTO captain_peer_messages
      (id, source_environment_id, source_thread_id, recipient_environment_id, recipient_thread_id,
       recipient_captain_id, link_session_id, status, created_at, message_json)
      VALUES (${noteId}, ${there}, ${fleet.primaryThreadId}, ${here}, ${release.primaryThreadId},
        ${release.id}, ${null}, 'delivered', ${createdAt}, ${messageJson})`;
    const messages = (yield* service.mailbox(release.primaryThreadId)).messages;
    assert.equal(messages.length, 1);
    assert.deepInclude(messages[0], { id: noteId, intent: "note", status: "delivered" });
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "rejects a received note with the retired-notes error and does not wake the recipient",
  () =>
    Effect.gen(function* () {
      const sentToThreads: Array<unknown> = [];
      const wakeLayer = makeLayer({}, sentToThreads);
      yield* Effect.gen(function* () {
        const store = yield* CaptainStore.CaptainStore;
        const service = yield* CaptainPeerMessages.CaptainPeerMessages;
        yield* store.save(release);
        const source = {
          sessionId: "linked-note",
          environmentId: there,
          environmentLabel: "Build Mac",
          sender: { environmentId: there, threadId: fleet.primaryThreadId, title: "Fleet" },
        };
        const note: CaptainPeerReceive = { ...handoffReceive(release, 700), intent: "note" };
        const error = yield* Effect.flip(service.receive(note, source));
        assert.equal(error.code, "invalid_request");
        assert.include(error.message, "Duet notes were retired; update Fables or send a handoff");
        assert.equal(sentToThreads.length, 0);
        assert.equal((yield* service.mailbox(release.primaryThreadId)).messages.length, 0);
      }).pipe(Effect.provide(wakeLayer));
    }),
);

it.effect("a newly sent handoff creates the sender's peer: task row", () =>
  Effect.gen(function* () {
    const sentToThreads: Array<unknown> = [];
    const wakeLayer = makeLayer({}, sentToThreads);
    yield* Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      const service = yield* CaptainPeerMessages.CaptainPeerMessages;
      const sql = yield* SqlClient.SqlClient;
      yield* store.save(fleet);
      yield* store.save(release);
      const handoff = request(release, 800);
      assert.equal((yield* service.send(handoff, actor)).status, "delivered");
      const [row] = yield* sql<{ readonly message_json: string }>`
        SELECT message_json FROM captain_peer_messages WHERE id = ${handoff.id}`;
      assert.isDefined(row);
      const stored = JSON.parse(row?.message_json ?? "{}") as { intent?: unknown };
      assert.equal(stored.intent, "handoff");
      const assignments = yield* makeCaptainAssignments;
      const page = yield* assignments.page(here, {}, fleet.id);
      assert.lengthOf(page.assignments, 1);
      assert.equal(page.assignments[0]?.id, `peer:${handoff.id}`);
    }).pipe(Effect.provide(wakeLayer));
  }),
);

it.effect("re-delivers a lost remote handoff when a status check finds no receipt", () =>
  Effect.gen(function* () {
    let delivers = 0;
    const remoteLayer = makeLayer({
      call: (call) =>
        Effect.gen(function* () {
          if (call.tool === CAPTAIN_PEER_DELIVER_TOOL) {
            delivers += 1;
            if (delivers === 1) {
              return yield* new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "The response did not arrive.",
              });
            }
            return { id: id(900), status: "delivered" } as typeof call.success.Type;
          }
          if (call.tool === CAPTAIN_PEER_RECEIPT_TOOL) {
            return { receipt: null } as typeof call.success.Type;
          }
          return {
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
          } as typeof call.success.Type;
        }),
    });
    yield* Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      const service = yield* CaptainPeerMessages.CaptainPeerMessages;
      yield* store.save(fleet);
      const input = { ...request(chorus, 900), environmentId: there };
      assert.equal((yield* service.send(input, actor)).status, "sent");
      assert.equal((yield* service.refresh(fleet.primaryThreadId, input.id)).status, "delivered");
      assert.equal(delivers, 2, "a lost delivery is retried on the status check");
      assert.equal(
        (yield* service.mailbox(fleet.primaryThreadId)).messages[0]?.status,
        "delivered",
      );
    }).pipe(Effect.provide(remoteLayer));
  }),
);

it.effect("clears a seven-day-old accepted handoff that has no recipient run", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const service = yield* CaptainPeerMessages.CaptainPeerMessages;
    const sql = yield* SqlClient.SqlClient;
    yield* store.save(fleet);
    yield* store.save(chorus);
    const handoff = request(chorus, 1000);
    assert.equal((yield* service.send(handoff, actor)).status, "delivered");
    yield* sql`UPDATE captain_peer_messages SET created_at = '2026-11-17T10:00:00.000Z'
      WHERE id = ${handoff.id}`;

    const assignments = yield* makeCaptainAssignments;
    const before = yield* assignments.page(here, {}, fleet.id);
    assert.lengthOf(before.assignments, 1);
    assert.deepInclude(before.assignments[0], {
      id: `peer:${handoff.id}`,
      delivery: "destination_accepted",
      execution: "queued",
      runId: null,
    });

    assert.equal((yield* service.dismiss(fleet.primaryThreadId, handoff.id)).status, "dismissed");
    assert.equal((yield* service.dismiss(fleet.primaryThreadId, handoff.id)).status, "dismissed");
    assert.lengthOf((yield* assignments.page(here, {}, fleet.id)).assignments, 0);
    assert.equal(
      (yield* service.mailbox(fleet.primaryThreadId)).messages.find(({ id }) => id === handoff.id)
        ?.status,
      "dismissed",
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("cancels only a still-queued handoff and refuses started or foreign receipts", () =>
  Effect.gen(function* () {
    const commands: Array<unknown> = [];
    const dispatch: ThreadManagement.ThreadManagementService["Service"]["dispatch"] = (command) =>
      command.type === "queued-run.cancel" && command.runId === "race-run"
        ? Effect.fail(
            new Orchestrator.OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: `Run ${command.runId} is not queued.`,
            }),
          )
        : Effect.sync(() => {
            commands.push(command);
            return {} as never;
          });
    const cancellationLayer = makeLayer({}, [], undefined, dispatch);
    yield* Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      const service = yield* CaptainPeerMessages.CaptainPeerMessages;
      yield* store.save(fleet);
      yield* store.save(release);
      const handoff = request(release, 1010);
      assert.equal((yield* service.send(handoff, actor)).status, "delivered");
      yield* seedHandoffProjection(handoff.id, release.primaryThreadId, "queued-run", "queued");

      assert.equal(
        (yield* Effect.flip(service.dismiss(release.primaryThreadId, handoff.id))).code,
        "not_found",
      );
      assert.equal((yield* service.dismiss(fleet.primaryThreadId, handoff.id)).status, "dismissed");
      assert.deepEqual(commands, [
        {
          type: "queued-run.cancel",
          commandId: CommandId.make(`captain-peer-dismiss:${handoff.id}`),
          threadId: release.primaryThreadId,
          runId: "queued-run",
        },
      ]);
      assert.equal((yield* service.dismiss(fleet.primaryThreadId, handoff.id)).status, "dismissed");
      assert.lengthOf(commands, 1);

      const started = request(release, 1011);
      assert.equal((yield* service.send(started, actor)).status, "delivered");
      yield* seedHandoffProjection(
        started.id,
        release.primaryThreadId,
        "started-run",
        "running",
        2,
      );
      const startedError = yield* Effect.flip(service.dismiss(fleet.primaryThreadId, started.id));
      assert.equal(startedError.code, "conflict");
      assert.include(startedError.message, "already started");
      assert.lengthOf(commands, 1);
      const assignments = yield* makeCaptainAssignments;
      const page = yield* assignments.page(here, {}, fleet.id);
      assert.deepInclude(page.assignments[0], {
        id: `peer:${started.id}`,
        execution: "running",
      });

      const race = request(release, 1012);
      assert.equal((yield* service.send(race, actor)).status, "delivered");
      yield* seedHandoffProjection(race.id, release.primaryThreadId, "race-run", "queued", 3);
      const raceError = yield* Effect.flip(service.dismiss(fleet.primaryThreadId, race.id));
      assert.equal(raceError.code, "conflict");
      assert.equal((yield* service.refresh(fleet.primaryThreadId, race.id)).status, "delivered");

      const steered = request(release, 1013);
      assert.equal((yield* service.send(steered, actor)).status, "delivered");
      yield* seedHandoffProjection(
        steered.id,
        release.primaryThreadId,
        "steered-cancelled-run",
        "cancelled",
        4,
      );
      const sql = yield* SqlClient.SqlClient;
      const steeredMessageId = `captain-peer-handoff-message:${steered.id}`;
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status,
          requested_at, completed_at, payload_json)
        VALUES ('steered-active-run', ${release.primaryThreadId}, 5, 'codex', 'running',
          '2026-11-24T10:00:00.000Z', NULL, json_object('userMessageId', ${steeredMessageId}))
      `;
      const steeredError = yield* Effect.flip(service.dismiss(fleet.primaryThreadId, steered.id));
      assert.equal(steeredError.code, "conflict");
      assert.lengthOf(commands, 1);
    }).pipe(Effect.provide(cancellationLayer));
  }),
);

it.effect(
  "clears confirmed remote handoffs through the recipient and keeps offline ones visible",
  () =>
    Effect.gen(function* () {
      const clear = request(chorus, 1020);
      const offline = request(chorus, 1021);
      const lostReply = request(chorus, 1022);
      const unrecorded = request(chorus, 1023);
      const startedRemote = request(chorus, 1024);
      const cancelUnavailableRemote = request(chorus, 1025);
      const dismissCalls: Array<Record<string, unknown>> = [];
      const remoteLayer = makeLayer({
        call: (call) =>
          Effect.gen(function* () {
            if (call.tool === CAPTAIN_PEER_DISMISS_TOOL) {
              dismissCalls.push(call.arguments);
              if (call.arguments.id === offline.id || call.arguments.id === lostReply.id) {
                return yield* new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: "The recipient is offline.",
                });
              }
              if (call.arguments.id === unrecorded.id) {
                return { receipt: null } as typeof call.success.Type;
              }
              if (call.arguments.id === startedRemote.id) {
                return yield* Effect.fail(
                  PeerMcpClient.PeerCallRefusal.fromFailure(
                    {
                      code: "invalid_request",
                      message: "This handoff already started, so it was not cleared.",
                    },
                    "tool_error",
                  ),
                );
              }
              if (call.arguments.id === cancelUnavailableRemote.id) {
                return yield* Effect.fail(
                  PeerMcpClient.PeerCallRefusal.fromFailure(
                    {
                      code: "orchestration_error",
                      message: "The queued handoff could not be cancelled. Try again.",
                    },
                    "tool_error",
                  ),
                );
              }
              return {
                receipt: { id: call.arguments.id, status: "dismissed" },
              } as typeof call.success.Type;
            }
            if (call.tool === CAPTAIN_PEER_DELIVER_TOOL) {
              return { id: call.arguments.id, status: "delivered" } as typeof call.success.Type;
            }
            if (call.tool === CAPTAIN_PEER_RECEIPT_TOOL) {
              return {
                receipt: { id: call.arguments.id, status: "delivered" },
              } as typeof call.success.Type;
            }
            return {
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
            } as typeof call.success.Type;
          }),
      });
      yield* Effect.gen(function* () {
        const store = yield* CaptainStore.CaptainStore;
        const service = yield* CaptainPeerMessages.CaptainPeerMessages;
        yield* store.save(fleet);
        for (const handoff of [
          clear,
          offline,
          lostReply,
          unrecorded,
          startedRemote,
          cancelUnavailableRemote,
        ]) {
          assert.equal(
            (yield* service.send({ ...handoff, environmentId: there }, actor)).status,
            "delivered",
          );
        }
        assert.equal((yield* service.dismiss(fleet.primaryThreadId, clear.id)).status, "dismissed");
        const offlineError = yield* Effect.flip(service.dismiss(fleet.primaryThreadId, offline.id));
        assert.equal(offlineError.code, "unavailable");
        assert.equal(
          (yield* service.refresh(fleet.primaryThreadId, offline.id)).status,
          "delivered",
        );
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE captain_peer_messages SET status = 'sent' WHERE id = ${lostReply.id}`;
        const lostReplyError = yield* Effect.flip(
          service.dismiss(fleet.primaryThreadId, lostReply.id),
        );
        assert.equal(lostReplyError.code, "unavailable");
        assert.equal(
          (yield* service.refresh(fleet.primaryThreadId, lostReply.id)).status,
          "delivered",
        );
        const unrecordedError = yield* Effect.flip(
          service.dismiss(fleet.primaryThreadId, unrecorded.id),
        );
        assert.equal(unrecordedError.code, "unavailable");
        assert.equal(
          (yield* service.refresh(fleet.primaryThreadId, unrecorded.id)).status,
          "delivered",
        );
        const startedRemoteError = yield* Effect.flip(
          service.dismiss(fleet.primaryThreadId, startedRemote.id),
        );
        assert.equal(startedRemoteError.code, "conflict");
        const cancelUnavailableError = yield* Effect.flip(
          service.dismiss(fleet.primaryThreadId, cancelUnavailableRemote.id),
        );
        assert.equal(cancelUnavailableError.code, "unavailable");
        assert.deepEqual(
          dismissCalls.map(({ id, captainId, recipientThreadId }) => ({
            id,
            captainId,
            recipientThreadId,
          })),
          [
            { id: clear.id, captainId: chorus.id, recipientThreadId: chorus.primaryThreadId },
            { id: offline.id, captainId: chorus.id, recipientThreadId: chorus.primaryThreadId },
            { id: lostReply.id, captainId: chorus.id, recipientThreadId: chorus.primaryThreadId },
            { id: unrecorded.id, captainId: chorus.id, recipientThreadId: chorus.primaryThreadId },
            {
              id: startedRemote.id,
              captainId: chorus.id,
              recipientThreadId: chorus.primaryThreadId,
            },
            {
              id: cancelUnavailableRemote.id,
              captainId: chorus.id,
              recipientThreadId: chorus.primaryThreadId,
            },
          ],
        );
      }).pipe(Effect.provide(remoteLayer));
    }),
);

it.effect("binds linked dismissal to the original recipient, sender and link session", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const service = yield* CaptainPeerMessages.CaptainPeerMessages;
    yield* store.save(release);
    const source = {
      sessionId: "linked-dismiss",
      environmentId: there,
      environmentLabel: "Build Mac",
      sender: { environmentId: there, threadId: fleet.primaryThreadId, title: "Fleet" },
    };
    const incoming = handoffReceive(release, 1030);
    assert.equal((yield* service.receive(incoming, source)).status, "delivered");
    const input = {
      id: incoming.id,
      captainId: incoming.captainId,
      recipientThreadId: incoming.recipientThreadId,
    };
    assert.isNull(yield* service.dismissLinked(input, { ...source, sessionId: "another-link" }));
    assert.isNull(
      yield* service.dismissLinked({ ...input, recipientThreadId: chorus.primaryThreadId }, source),
    );
    assert.deepEqual(yield* service.dismissLinked(input, source), {
      id: incoming.id,
      status: "dismissed",
    });
    assert.deepEqual(yield* service.dismissLinked(input, source), {
      id: incoming.id,
      status: "dismissed",
    });
  }).pipe(Effect.provide(layer)),
);
