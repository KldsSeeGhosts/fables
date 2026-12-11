import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, expect, it } from "@effect/vitest";
import {
  CAPTAIN_PEER_CONTACTS_TOOL,
  CAPTAIN_PEER_DELIVER_TOOL,
  CaptainId,
  CaptainMemoryId,
  EnvironmentId,
  fleetProjectIdForProject,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type Captain,
  type CaptainHandoffRecovery,
  type CaptainAssignmentRecordInput,
  type CaptainResolveHandoffInput,
  RunId,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as CaptainHonchoMemory from "../../../captains/CaptainHonchoMemory.ts";
import * as CaptainPeerMessages from "../../../captains/CaptainPeerMessages.ts";
import * as CaptainService from "../../../captains/CaptainService.ts";
import * as CaptainStore from "../../../captains/CaptainStore.ts";
import {
  chorusReceiptBatchLimit,
  incomingRouteKey,
  RouteReceiptBatchInput,
  RouteReceiptBatchResult,
  routeStatusVersion,
  unpackRouteReceipt,
} from "../../../captains/chorusRouteProtocol.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../../../persistence/Sqlite.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OrchestratorMcp from "../../OrchestratorMcpService.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as PeerMcpClient from "../../../peer/PeerMcpClient.ts";
import { PeerCallRefusal } from "../../../peer/PeerMcpClient.ts";
import * as CaptainHandlers from "./handlers.ts";
import { CaptainToolkit } from "./tools.ts";

const decodeMemorySearch = Schema.decodeUnknownEffect(
  CaptainToolkit.tools.captain_memory_search.successSchema,
);
const decodeDuetMemorySearch = Schema.decodeUnknownEffect(
  CaptainToolkit.tools.duet_memory_search.successSchema,
);
const decodeDuetSend = Schema.decodeUnknownOption(CaptainToolkit.tools.duet_send.successSchema);

const captain = {
  id: CaptainId.make("maria"),
  primaryThreadId: ThreadId.make("captain:maria:0"),
  name: "Maria",
  role: "Coordinator",
  instructions: "",
  reportPolicy: "context",
  coordinatorOnly: false,
  kind: "duet",
  avatar: { preset: "compass", color: "violet" },
  earlierThreadIds: [],
  scopedProjectIds: [ProjectId.make("workspace")],
  createdAt: "2026-11-24T12:00:00.000Z",
  updatedAt: "2026-11-24T12:00:00.000Z",
  archivedAt: null,
} satisfies Captain;

const resolvedHandoff = {
  captainId: captain.id,
  previousThreadId: ThreadId.make("captain:maria:previous"),
  primaryThreadId: captain.primaryThreadId,
  reason: "manual",
  state: "recovered",
  regenerationRequired: false,
  failureCode: null,
  failureMessage: null,
  factsGeneratedAt: captain.createdAt,
  attempts: 1,
  createdAt: captain.createdAt,
  updatedAt: captain.createdAt,
} satisfies CaptainHandoffRecovery;
const resolveHandoffInputs: Array<CaptainResolveHandoffInput> = [];
const assignmentRecordInputs: Array<CaptainAssignmentRecordInput> = [];
const ownedChildThreadId = ThreadId.make("solo:maria-child");

const chorus = {
  ...captain,
  id: CaptainId.make("chorus"),
  primaryThreadId: ThreadId.make("captain:chorus:0"),
  name: "Chorus",
  role: "Fleet",
  kind: "chorus",
  coordinatorOnly: true,
  reportPolicy: "react",
  scopedProjectIds: [],
} satisfies Captain;

const environmentId = EnvironmentId.make("environment");
const createCaller = (threadId?: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "mcp:capture",
  thread:
    threadId === undefined
      ? undefined
      : {
          threadId,
          providerSessionId: `session:${threadId}`,
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  captain: threadId === captain.primaryThreadId || threadId === chorus.primaryThreadId,
  chorus: threadId === chorus.primaryThreadId,
});

const clientInfo = { name: "captain-test", version: "1" };
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo,
  initializePayload: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo },
  getClient: Effect.die("unused"),
});

const honchoRecall = Layer.mock(CaptainHonchoMemory.CaptainHonchoMemory)({
  enabled: true,
  search: () =>
    Effect.succeed({
      status: "ok" as const,
      results: [
        {
          captainId: captain.id,
          id: "uses-pnpm",
          text: "Uses pnpm",
          createdAt: "2025-11-24T12:00:00.000Z",
        },
      ],
    }),
  searchAcrossDuets: () => Effect.succeed({ status: "ok" as const, results: [] }),
  drain: Effect.void,
});

const remoteEnvironmentId = EnvironmentId.make("remote-mac");
const fleetState = {
  names: [] as Array<{ environmentId: EnvironmentId; label: string }>,
  call: ((_input: unknown) =>
    Effect.fail(
      new OrchestratorMcpFailure({ code: "orchestration_error", message: "unreachable" }),
    )) as (input: unknown) => Effect.Effect<unknown, OrchestratorMcpFailure>,
};

const fleetLayers = Layer.mergeAll(
  Layer.mock(PeerLinks.PeerLinks)({
    disabled: undefined,
    names: () => Effect.succeed(fleetState.names),
  }),
  Layer.mock(PeerForwarding.PeerForwarding)({
    call: ((...input: Array<unknown>) => fleetState.call(input)) as never,
  }),
);

const peerState = {
  sentToThreads: [] as Array<ThreadManagement.ThreadManagementSendInput>,
  remoteCalls: [] as Array<{ readonly tool: string; readonly arguments: unknown }>,
};
const remotePeer = Layer.mock(PeerMcpClient.PeerMcpClient)({
  call: ((input: { readonly tool: string; readonly arguments: Record<string, unknown> }) =>
    Effect.sync(() => {
      peerState.remoteCalls.push({ tool: input.tool, arguments: input.arguments });
      return input.tool === CAPTAIN_PEER_CONTACTS_TOOL
        ? {
            captains: [
              {
                id: CaptainId.make("remote-lee"),
                name: "Remote Lee",
                kind: "duet",
                avatar: captain.avatar,
                threadId: ThreadId.make("captain:remote-lee:0"),
                environmentId: remoteEnvironmentId,
                environmentLabel: "Build Mac",
              },
            ],
          }
        : input.tool === CAPTAIN_PEER_DELIVER_TOOL
          ? { id: input.arguments.id, status: "delivered" }
          : undefined;
    })) as never,
});
/** A provider that shows T3 Code's approval requests in the app; any other request dies. */
const elicitingSessions = Layer.mock(McpProviderSessions.McpProviderSessions)({
  areApprovalRequestsShown: () => Effect.succeed(true),
  toolResultEpoch: () => Effect.succeed(0),
  areToolResultImagesRecovered: () => Effect.succeed(false),
  recordToolResult: () => Effect.void,
});

const layers = (
  honcho: Layer.Layer<CaptainHonchoMemory.CaptainHonchoMemory> = honchoRecall,
  fleet = fleetLayers,
  sessions: Layer.Layer<never> = Layer.empty,
) =>
  McpHttpServer.toolkitRegistration(CaptainToolkit, CaptainHandlers.layer).pipe(
    Layer.provide(sessions),
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(Layer.mock(OrchestratorMcp.OrchestratorMcpService)({})),
    Layer.provideMerge(CaptainPeerMessages.layer),
    Layer.provide(remotePeer),
    Layer.provideMerge(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        sendToThread: (input) =>
          Effect.sync(() => {
            peerState.sentToThreads.push(input);
            return {} as never;
          }),
        getThreadShell: (threadId) =>
          Effect.succeed(
            threadId === ownedChildThreadId
              ? {
                  ...liveThreadShell(threadId),
                  lineage: {
                    rootThreadId: captain.primaryThreadId,
                    parentThreadId: captain.primaryThreadId,
                    relationshipToParent: "subagent" as const,
                  },
                }
              : liveThreadShell(threadId),
          ),
      }),
    ),
    Layer.provideMerge(CaptainStore.layer),
    Layer.provideMerge(
      Layer.mock(CaptainService.CaptainService)({
        ownsLocalAssignment: (captainId, { threadId, runId }) =>
          Effect.succeed(
            captainId === captain.id && threadId === ownedChildThreadId && runId === "run:child",
          ),
        resolveHandoff: (input) =>
          Effect.sync(() => {
            resolveHandoffInputs.push(input);
            return resolvedHandoff;
          }),
        recordAssignmentResult: (input) =>
          Effect.sync(() => {
            assignmentRecordInputs.push(input);
            return {
              result: {
                evidence: [{ kind: "commit" as const, id: "a".repeat(40) }],
                tests: [],
                limitations: [],
                push: "succeeded" as const,
              },
              review: "approved" as const,
              reviewer: null,
              integration: null,
              revision: input.expectedRevision + 1,
              updatedAt: captain.updatedAt,
            };
          }),
      }),
    ),
    Layer.provideMerge(
      Layer.mock(ProjectService.ProjectService)({
        getById: (id) =>
          Effect.succeedSome({
            id,
            title: "Workspace",
            workspaceRoot: "/home/user/workspace",
            defaultModelSelection: null,
            scripts: [],
            createdAt: captain.createdAt,
            updatedAt: captain.updatedAt,
            deletedAt: null,
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(environmentId),
        getDescriptor: Effect.succeed({
          environmentId,
          label: "Local Mac",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.0.0",
          capabilities: { repositoryIdentity: false },
        }),
      }),
    ),
    Layer.provideMerge(honcho),
    Layer.provideMerge(fleet),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provide(NodeCrypto.layer),
  );

const callAs =
  (mcp: McpServer.McpServer["Service"], scope: McpInvocationContext.McpInvocationScope) =>
  (name: string, args: Record<string, unknown> = {}) =>
    mcp
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );

it.effect(
  "refuses direct calls to the peer delivery endpoint without a full active peer grant",
  () =>
    Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const request = {
        id: "a61096c7-e114-4c49-8354-30d684739c38",
        captainId: captain.id,
        recipientThreadId: captain.primaryThreadId,
        intent: "handoff",
        text: "A status update.",
      };
      const senderThread = {
        environmentId: remoteEnvironmentId,
        threadId: chorus.primaryThreadId,
        title: "Remote Chorus",
      };
      const peer = {
        sessionId: "peer",
        label: "Peer",
        access: "full-access",
        linked: true,
        senderThread,
      } as const;
      for (const scope of [
        createCaller(captain.primaryThreadId),
        {
          ...createCaller(),
          linkedEnvironments: true,
          client: {
            sessionId: "outside",
            label: "Outside",
            access: "full-access" as const,
            senderThread,
          },
        },
        {
          ...createCaller(),
          linkedEnvironments: true,
          client: {
            sessionId: "peer",
            label: "Peer",
            access: "auto" as const,
            linked: true,
            senderThread,
          },
        },
        {
          ...createCaller(),
          linkedEnvironments: false,
          client: peer,
        },
        {
          ...createCaller(),
          linkedEnvironments: true,
          client: { ...peer, senderCaptainKind: "chorus" as const },
        },
        {
          ...createCaller(),
          linkedEnvironments: true,
          client: { ...peer, peerEnvironmentId: remoteEnvironmentId },
        },
        {
          ...createCaller(),
          linkedEnvironments: true,
          client: {
            ...peer,
            peerEnvironmentId: environmentId,
            senderCaptainKind: "chorus" as const,
          },
        },
      ]) {
        const result = yield* callAs(mcp, scope)("captain_peer_deliver", request);
        expect(result.isError).toBe(true);
        expect(result.content).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ text: expect.stringContaining("capability_denied") }),
          ]),
        );
      }
    }).pipe(Effect.provide(layers())),
);

const lee = {
  ...captain,
  id: CaptainId.make("lee"),
  primaryThreadId: ThreadId.make("captain:lee:0"),
  name: "Lee",
} satisfies Captain;

const sendsHandoffsDirectly = () =>
  Effect.gen(function* () {
    peerState.sentToThreads.length = 0;
    peerState.remoteCalls.length = 0;
    const store = yield* CaptainStore.CaptainStore;
    const peer = yield* CaptainPeerMessages.CaptainPeerMessages;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(captain);
    yield* store.save(lee);
    const call = callAs(mcp, createCaller(captain.primaryThreadId));
    const handoff = { captainId: lee.id, text: "Review the release notes." };

    const first = yield* call("captain_peer_send", handoff);
    expect(first.isError).not.toBe(true);
    expect(first.structuredContent).toEqual({ id: expect.any(String), status: "delivered" });
    // A transport retry of the same call in the same run must not wake the recipient again.
    const retry = yield* call("captain_peer_send", handoff);
    expect(retry.structuredContent).toEqual(first.structuredContent);
    expect(peerState.sentToThreads).toHaveLength(1);
    expect(peerState.sentToThreads[0]).toMatchObject({
      threadId: lee.primaryThreadId,
      senderThreadId: captain.primaryThreadId,
      mode: "queue",
      createdBy: "system",
      creationSource: "server",
    });
    expect(peerState.sentToThreads[0]?.text).not.toContain("approved");
    expect(peerState.sentToThreads[0]?.text).toContain("Review the release notes.");
    expect((yield* peer.mailbox(lee.primaryThreadId)).messages).toMatchObject([
      { status: "delivered", intent: "handoff" },
    ]);

    const linked = yield* call("captain_peer_send", {
      ...handoff,
      captainId: "remote-lee",
      environmentId: remoteEnvironmentId,
    });
    expect(linked.isError).not.toBe(true);
    expect(linked.structuredContent).toEqual({ id: expect.any(String), status: "delivered" });
    yield* call("captain_peer_send", {
      ...handoff,
      captainId: "remote-lee",
      environmentId: remoteEnvironmentId,
    });
    expect(peerState.remoteCalls.filter(({ tool }) => tool === CAPTAIN_PEER_DELIVER_TOOL)).toEqual([
      {
        tool: CAPTAIN_PEER_DELIVER_TOOL,
        arguments: expect.objectContaining({
          captainId: "remote-lee",
          recipientThreadId: "captain:remote-lee:0",
          intent: "handoff",
        }),
      },
    ]);
    expect(peerState.sentToThreads).toHaveLength(1);
  });

it.effect("delivers authorized handoffs without approval from providers without elicitation", () =>
  sendsHandoffsDirectly().pipe(Effect.provide(layers())),
);

it.effect("delivers authorized handoffs without asking providers that show approvals", () =>
  sendsHandoffsDirectly().pipe(
    Effect.provide(layers(honchoRecall, fleetLayers, elicitingSessions)),
  ),
);

it.effect("still refuses handoffs from denied callers and routes", () =>
  Effect.gen(function* () {
    peerState.sentToThreads.length = 0;
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(captain);
    yield* store.save(lee);
    const handoff = { captainId: lee.id, text: "Review the release notes." };
    const primary = createCaller(captain.primaryThreadId);
    for (const [scope, args] of [
      [createCaller(ThreadId.make("ordinary")), handoff],
      [{ ...primary, thread: { ...primary.thread!, subagent: true } }, handoff],
      [primary, { ...handoff, captainId: captain.id }],
      [primary, { ...handoff, captainId: "missing" }],
    ] as const) {
      const result = yield* Effect.result(callAs(mcp, scope)("captain_peer_send", args));
      expect(result._tag === "Failure" || result.success.isError === true).toBe(true);
    }
    expect(peerState.sentToThreads).toEqual([]);
  }).pipe(Effect.provide(layers())),
);

it.effect("never stages peer mail for approval", () =>
  Effect.gen(function* () {
    peerState.sentToThreads.length = 0;
    const store = yield* CaptainStore.CaptainStore;
    const peer = yield* CaptainPeerMessages.CaptainPeerMessages;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(captain);
    yield* store.save(lee);

    const call = callAs(mcp, createCaller(captain.primaryThreadId));
    // The retired note intent is not part of the tool schema. Whether the
    // transport rejects the extra field or ignores it, nothing is staged.
    yield* Effect.result(
      call("captain_peer_send", {
        captainId: lee.id,
        intent: "note",
        text: "The release notes are ready.",
      }),
    );
    const sent = (yield* peer.mailbox(captain.primaryThreadId)).messages;
    expect(sent.some(({ status }) => status === "pending_approval")).toBe(false);
    expect(
      (yield* peer.mailbox(lee.primaryThreadId)).messages.some(
        ({ status }) => status === "pending_approval",
      ),
    ).toBe(false);
  }).pipe(Effect.provide(layers())),
);

it.effect("lets only the Chorus use the local cross-Duet read tools", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    const archived = {
      ...captain,
      id: CaptainId.make("lee"),
      primaryThreadId: ThreadId.make("captain:lee:0"),
      name: "Lee",
      archivedAt: captain.createdAt,
    } satisfies Captain;
    for (const profile of [captain, chorus, archived]) yield* store.save(profile);
    const marker = "\n\n[truncated: content exceeds 16,000 characters]";
    const content = "a".repeat(16_000 - marker.length - 1) + "🎵" + "z".repeat(100);
    yield* store.updateDocument({
      captainId: captain.id,
      name: "NOTES.md",
      content,
      expectedRevision: 0,
    });
    const digest = yield* store.updateDocument({
      captainId: archived.id,
      name: "DIGEST.md",
      content: "# Digest\n\n## New\n\n- Recently shipped\n\n## History\n- Older entry",
      expectedRevision: 0,
    });
    const memoryFor = (captainId: CaptainId, text: string) =>
      store.upsertMemory({ captainId, id: CaptainMemoryId.make("deploy"), text, essential: true });
    const mariaMemory = yield* memoryFor(captain.id, "Deploy via staging");
    const leeMemory = yield* memoryFor(archived.id, "Deploy from main");
    yield* memoryFor(chorus.id, "Prefer short summaries");
    const call = callAs(mcp, createCaller(chorus.primaryThreadId));
    const machine = { environmentId, environmentLabel: "Local Mac" };

    expect((yield* call("duet_list")).structuredContent).toMatchObject({
      duets: [
        { ...machine, id: chorus.id, kind: "chorus", archived: false },
        { ...machine, id: archived.id, archived: true, digestNew: ["- Recently shipped"] },
        {
          ...machine,
          id: captain.id,
          name: captain.name,
          role: captain.role,
          kind: "duet",
          scopedProjectTitles: ["Workspace"],
          archived: false,
          primaryThreadId: captain.primaryThreadId,
        },
      ],
    });
    expect((yield* call("duet_read", { duetId: archived.id })).structuredContent).toMatchObject({
      profile: { id: archived.id, primaryThreadId: archived.primaryThreadId },
    });
    expect(
      (yield* call("duet_read", { duetId: archived.id, document: "DIGEST.md" })).structuredContent,
    ).toEqual({ document: digest, truncated: false });
    expect(
      (yield* call("duet_read", { duetId: captain.id, document: "NOTES.md" })).structuredContent,
    ).toEqual({
      document: {
        ...(yield* store.document(captain, "NOTES.md")),
        content: "a".repeat(16_000 - marker.length - 1) + marker,
      },
      truncated: true,
    });
    expect((yield* call("duet_memory_search", { query: "deploy" })).structuredContent).toEqual({
      matches: expect.arrayContaining([
        {
          ...machine,
          source: "local",
          duet: { id: captain.id, name: captain.name },
          memory: mariaMemory,
        },
        {
          ...machine,
          source: "local",
          duet: { id: archived.id, name: archived.name },
          memory: leeMemory,
        },
      ]),
    });
    expect((yield* call("duet_memory_search", { duetId: archived.id })).structuredContent).toEqual({
      matches: [
        {
          ...machine,
          source: "local",
          duet: { id: archived.id, name: archived.name },
          memory: leeMemory,
        },
      ],
    });
    for (let index = 0; index < 20; index++) {
      yield* store.upsertMemory({
        captainId: archived.id,
        id: CaptainMemoryId.make(`extra-${index}`),
        text: `Deploy after CI ${index}`,
        essential: false,
      });
    }
    const search = yield* decodeDuetMemorySearch(
      (yield* call("duet_memory_search")).structuredContent,
    );
    expect(search.matches).toHaveLength(20);

    for (const scope of [
      createCaller(captain.primaryThreadId),
      createCaller(ThreadId.make("ordinary")),
      createCaller(),
      {
        ...createCaller(),
        client: { sessionId: "peer", label: "Peer", access: "read-only", linked: true },
      } as const,
    ]) {
      const denied = callAs(mcp, scope);
      for (const [tool, args] of [
        ["duet_list", {}],
        ["duet_read", { duetId: captain.id }],
        ["duet_memory_search", {}],
      ] as const) {
        const result = yield* denied(tool, args);
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain("capability_denied");
      }
    }
  }).pipe(Effect.provide(layers())),
);

it.effect(
  "fans Chorus reads out in parallel, merges machine labels, and reports unreachable peers",
  () =>
    Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      const mcp = yield* McpServer.McpServer;
      yield* store.save(chorus);
      yield* store.save(captain);
      const reachable = remoteEnvironmentId;
      const oldCall = fleetState.call;
      const unreachable = EnvironmentId.make("away-mac");
      fleetState.names = [
        { environmentId: reachable, label: "Remote Mac" },
        { environmentId: unreachable, label: "Away Mac" },
      ];
      const remoteDuet = {
        ...captain,
        id: CaptainId.make("remote-duet"),
        primaryThreadId: ThreadId.make("captain:remote-duet:0"),
        name: "Remote Duet",
      } satisfies Captain;
      const remoteMemory = {
        id: CaptainMemoryId.make("remote-memory"),
        captainId: remoteDuet.id,
        text: "Remote deploy fact",
        essential: false,
        userControlled: false,
        createdAt: captain.createdAt,
        updatedAt: captain.updatedAt,
      };
      fleetState.call = (input) => {
        const [, tool, target, params] = input as Array<never>;
        if (target === unreachable) {
          return Effect.fail(
            new OrchestratorMcpFailure({ code: "orchestration_error", message: "did not answer" }),
          );
        }
        if (tool === CaptainToolkit.tools.duet_list) {
          return Effect.succeed({
            duets: [
              {
                environmentId: reachable,
                environmentLabel: "Remote Mac",
                id: remoteDuet.id,
                name: remoteDuet.name,
                role: remoteDuet.role,
                kind: remoteDuet.kind,
                scopedProjectTitles: [],
                archived: false,
                primaryThreadId: remoteDuet.primaryThreadId,
                digestNew: [],
              },
            ],
          });
        }
        if (tool === CaptainToolkit.tools.duet_read) {
          return Effect.succeed({ profile: remoteDuet });
        }
        if (tool === CaptainToolkit.tools.duet_memory_search) {
          return Effect.succeed({
            matches: [
              {
                environmentId: reachable,
                environmentLabel: "Remote Mac",
                source: "local",
                duet: { id: remoteDuet.id, name: remoteDuet.name },
                memory: remoteMemory,
              },
            ],
          });
        }
        return Effect.fail(
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `unexpected ${String(params)}`,
          }),
        );
      };
      const call = callAs(mcp, createCaller(chorus.primaryThreadId));

      const listed = (yield* call("duet_list")).structuredContent as {
        duets: Array<{ environmentLabel: string; id: CaptainId }>;
        unreachableMachines: Array<{ environmentId: EnvironmentId; environmentLabel: string }>;
      };
      expect(
        listed.duets.some(
          (duet) => duet.environmentLabel === "Local Mac" && duet.id === captain.id,
        ),
      ).toBe(true);
      expect(
        listed.duets.some(
          (duet) => duet.environmentLabel === "Remote Mac" && duet.id === remoteDuet.id,
        ),
      ).toBe(true);
      expect(listed.unreachableMachines).toEqual([
        { environmentId: unreachable, environmentLabel: "Away Mac", reason: "did not answer" },
      ]);

      const read = (yield* call("duet_read", { duetId: remoteDuet.id })).structuredContent;
      expect(read).toMatchObject({
        results: [
          {
            environmentId: reachable,
            environmentLabel: "Remote Mac",
            result: { profile: { id: remoteDuet.id } },
          },
        ],
        unreachableMachines: [{ environmentId: unreachable }],
      });

      const memories = (yield* call("duet_memory_search", { query: "deploy" }))
        .structuredContent as {
        matches: Array<{ environmentLabel: string; memory: { text: string } }>;
        unreachableMachines?: Array<{ environmentId: EnvironmentId }>;
      };
      expect(
        memories.matches.some(
          (match) =>
            match.environmentLabel === "Remote Mac" && match.memory.text === "Remote deploy fact",
        ),
      ).toBe(true);
      expect(
        memories.unreachableMachines?.some((machine) => machine.environmentId === unreachable),
      ).toBe(true);
      fleetState.names = [];
      fleetState.call = oldCall;
    }).pipe(Effect.provide(layers())),
);

it.effect("allows cross-Duet reads on a read-only linked Chorus session", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(chorus);
    yield* store.save(captain);
    const forwarded = {
      ...createCaller(),
      client: {
        sessionId: "peer",
        label: "Peer",
        access: "read-only",
        linked: true,
        senderThread: {
          environmentId: EnvironmentId.make("origin"),
          threadId: chorus.primaryThreadId,
          title: "Chorus",
        },
        senderCaptainKind: "chorus",
      },
    } as const;
    const result = yield* callAs(mcp, forwarded)("duet_list");
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ duets: expect.any(Array) });

    const write = yield* callAs(mcp, forwarded)("duet_send", {
      duetId: captain.id,
      message: "write",
    });
    expect(write.isError).toBe(true);
    expect(JSON.stringify(write.content)).toContain("approved for read-only access");
    const hiddenWrite = yield* callAs(mcp, forwarded)("chorus_route_deliver", {
      duetId: captain.id,
      message: "write",
      requestId: "a8b81a49-13d5-43a2-8f98-174b449aa3c7",
    });
    expect(hiddenWrite.isError).toBe(true);
    expect(JSON.stringify(hiddenWrite.content)).toContain("approved for read-only access");
    const ownDocument = yield* Effect.result(
      callAs(mcp, forwarded)("captain_document_write", {
        name: "NOTES.md",
        content: "write",
        expectedRevision: 0,
      }),
    );
    expect(ownDocument._tag).toBe("Failure");
  }).pipe(Effect.provide(layers())),
);

it.effect("returns bounded receipt deltas only to the original Chorus identity", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const crypto = yield* Digest.Digest;
    const mcp = yield* McpServer.McpServer;
    const sender = {
      environmentId: EnvironmentId.make("original-environment"),
      threadId: chorus.primaryThreadId,
      title: "Chorus",
    };
    const forwarded = {
      ...createCaller(),
      client: {
        sessionId: "replacement-link",
        label: "Peer",
        access: "read-only",
        linked: true,
        senderThread: { ...sender, threadId: ThreadId.make("captain:chorus:1") },
        senderCaptainKind: "chorus",
      },
    } as const;
    const requestId = "a8b81a49-13d5-43a2-8f98-174b449aa3c7";
    const missingId = "b8b81a49-13d5-43a2-8f98-174b449aa3c7";
    const deliveryKey = yield* incomingRouteKey(crypto, sender, requestId);
    yield* sql`
      INSERT INTO chorus_incoming_routes (
        receipt_message_id, sender_session_id, message_id, run_id, thread_id, delivery_key
      ) VALUES (
        'receipt', 'original-link', 'message', 'run', ${captain.primaryThreadId}, ${deliveryKey}
      )
    `;
    const tool = "chorus_route_receipt_batch";
    const decode = Schema.decodeUnknownEffect(RouteReceiptBatchResult);
    const call = callAs(mcp, forwarded);
    const full = yield* decode(
      (yield* call(tool, { routes: [[requestId, null]] })).structuredContent,
    );
    const [entry] = full.routes;
    assert(entry != null && entry !== false);
    const route = unpackRouteReceipt(entry);
    expect(route).toMatchObject({ messageId: "receipt", status: "queued", terminal: false });
    const version = yield* routeStatusVersion(crypto, route);
    expect(yield* routeStatusVersion(crypto, { ...route, result: "" })).not.toBe(version);
    expect(
      (yield* call(tool, {
        routes: [
          [missingId, null],
          [requestId, version],
        ],
      })).structuredContent,
    ).toEqual({ routes: [false, null] });

    const differentSender = callAs(mcp, {
      ...forwarded,
      client: {
        ...forwarded.client,
        senderThread: { ...sender, environmentId: EnvironmentId.make("different-environment") },
      },
    });
    expect(
      (yield* differentSender(tool, { routes: [[requestId, version]] })).structuredContent,
    ).toEqual({ routes: [false] });
    expect(
      (yield* callAs(mcp, createCaller())(tool, { routes: [[requestId, null]] })).isError,
    ).toBe(true);
    const valid = Schema.is(RouteReceiptBatchInput);
    expect(
      valid({ routes: Array.from({ length: chorusReceiptBatchLimit }, () => [requestId, null]) }),
    ).toBe(true);
    expect(
      valid({
        routes: Array.from({ length: chorusReceiptBatchLimit + 1 }, () => [requestId, null]),
      }),
    ).toBe(false);
    expect(valid({ routes: [[requestId, "x".repeat(10_000)]] })).toBe(false);
  }).pipe(Effect.provide(Layer.mergeAll(layers(), NodeCrypto.layer))),
);

it.effect("lets only the owning Duet resolve its reset handoff with orchestration access", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    yield* store.save(captain);
    resolveHandoffInputs.length = 0;
    const mcp = yield* McpServer.McpServer;
    const call = callAs(mcp, createCaller(captain.primaryThreadId));
    expect((yield* call("captain_read", {})).isError).toBe(false);
    const resolved = yield* call("captain_resolve_handoff", { action: "retry" });
    expect(resolved.isError).toBe(false);
    expect(resolved.structuredContent).toEqual(resolvedHandoff);
    expect(resolveHandoffInputs).toEqual([
      { captainId: captain.id, primaryThreadId: captain.primaryThreadId, action: "retry" },
    ]);

    const otherThread = yield* callAs(mcp, createCaller(ThreadId.make("thread:other")))(
      "captain_resolve_handoff",
      { action: "abandon" },
    ).pipe(Effect.flip);
    expect(otherThread.message).toContain("not found");
    const ownerCaller = createCaller(captain.primaryThreadId);
    const solo = yield* callAs(mcp, {
      ...ownerCaller,
      thread: { ...ownerCaller.thread!, subagent: true },
    })("captain_resolve_handoff", { action: "abandon" });
    expect(solo.isError).toBe(true);
    expect(JSON.stringify(solo.content)).toContain("active primary thread of a Duet");
    const withoutOrchestration = yield* callAs(mcp, {
      ...createCaller(captain.primaryThreadId),
      capabilities: new Set(["preview"] as const),
    })("captain_resolve_handoff", { action: "abandon" });
    expect(withoutOrchestration.isError).toBe(true);
    expect(JSON.stringify(withoutOrchestration.content)).toContain("cannot control threads");
    expect(resolveHandoffInputs).toHaveLength(1);
  }).pipe(Effect.provide(layers())),
);

it.effect("repeats a remote send under the same identity after losing the acceptance reply", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    yield* store.save(chorus);
    const mcp = yield* McpServer.McpServer;
    const requests = new Set<string>();
    let attempt = 0;
    const oldCall = fleetState.call;
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        fleetState.call = (call) => {
          const [, , , params] = call as [
            unknown,
            unknown,
            unknown,
            { requestId?: string; clientRequestId?: string },
          ];
          requests.add(params.requestId ?? params.clientRequestId ?? `anonymous-${attempt}`);
          if (++attempt === 1) {
            return Effect.fail(
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Destination accepted, but the reply was lost.",
              }),
            );
          }
          return Effect.succeed({
            duetId: captain.id,
            environmentId: remoteEnvironmentId,
            threadId: captain.primaryThreadId,
            messageId: "message:accepted",
            runId: "run:accepted",
            link: "t3-thread://v2/remote-mac/captain:maria:0",
            status: "queued",
            delivery: "queued",
          });
        };
      }),
      () =>
        Effect.sync(() => {
          fleetState.call = oldCall;
        }),
    );
    const call = callAs(mcp, createCaller(chorus.primaryThreadId));
    const input = {
      duetId: captain.id,
      environmentId: remoteEnvironmentId,
      message: "Fix the checkout test.",
    };
    const first = yield* call("duet_send", input);
    const repeated = yield* call("duet_send", input);
    expect(requests.size).toBe(1);
    const { requestId } = first.structuredContent as { requestId: string };
    expect(first.structuredContent).toMatchObject({
      deliveryState: "confirmation_pending",
      requestId: expect.any(String),
    });
    expect(repeated.structuredContent).toMatchObject({
      deliveryState: "accepted",
      requestId,
      messageId: "message:accepted",
    });
    const aliased = yield* call("duet_send", { ...input, clientRequestId: requestId });
    expect(aliased.structuredContent).toEqual(repeated.structuredContent);
    const conflict = yield* call("duet_send", {
      ...input,
      message: "Different assignment",
      clientRequestId: requestId,
    });
    expect(conflict.isError).toBe(true);
    expect(JSON.stringify(conflict.content)).toContain("different arguments");
    expect(attempt).toBe(2);
    const accepted = yield* store.readChorusDeliveryIntent(requestId);
    yield* store.checkChorusDelivery(requestId, {
      messageId: accepted.messageId!,
      threadId: accepted.threadId!,
      runId: accepted.runId!,
      status: "completed",
      terminal: true,
      result: null,
    });
    const fresh = yield* call("duet_send", input);
    expect(fresh.structuredContent).toMatchObject({
      deliveryState: "accepted",
      requestId: expect.not.stringMatching(requestId),
    });
    expect(attempt).toBe(3);
  }).pipe(Effect.scoped, Effect.provide(layers())),
);

it.effect("reports an older Chorus peer without falling back to a legacy send", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(chorus);
    const oldCall = fleetState.call;
    const tools: Array<string> = [];
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        fleetState.call = (call) => {
          const [, tool] = call as [unknown, { name: string }];
          tools.push(tool.name);
          return Effect.fail(
            PeerCallRefusal.fromFailure(
              {
                code: "invalid_request",
                message: `Tool '${tool.name}' not found`,
              },
              "unsupported_tool",
            ),
          );
        };
      }),
      () =>
        Effect.sync(() => {
          fleetState.call = oldCall;
        }),
    );
    const result = yield* callAs(mcp, createCaller(chorus.primaryThreadId))("duet_send", {
      duetId: captain.id,
      environmentId: remoteEnvironmentId,
      message: "Fix the checkout test.",
    });
    expect(tools).toEqual(["chorus_route_deliver"]);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Upgrade the linked machine");
    expect(yield* store.listChorusDeliveriesToCheck(32)).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layers())),
);

it.effect("keeps reconciling unconfirmed request IDs after fifteen minutes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(chorus);
    const oldCall = fleetState.call;
    const tools: Array<string> = [];
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        fleetState.call = (call) => {
          const [, { name }] = call as [unknown, { name: string }];
          tools.push(name);
          if (name === "chorus_route_receipt") return Effect.succeed({ route: null });
          if (tools.length === 1) {
            return Effect.fail(
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Acceptance reply lost.",
              }),
            );
          }
          return Effect.fail(
            PeerCallRefusal.fromFailure(
              {
                code: "invalid_request",
                message: "Tool 'chorus_route_deliver' not found",
              },
              "unsupported_tool",
            ),
          );
        };
      }),
      () =>
        Effect.sync(() => {
          fleetState.call = oldCall;
        }),
    );
    const call = callAs(mcp, createCaller(chorus.primaryThreadId));
    const input = {
      environmentId: remoteEnvironmentId,
      duetId: captain.id,
      message: "Fix checkout.",
    };
    const first = yield* call("duet_send", { ...input, clientRequestId: "checkout-key" });
    const { requestId } = first.structuredContent as { requestId: string };
    const afterDowngrade = yield* call("duet_send", { ...input, clientRequestId: "checkout-key" });
    expect(afterDowngrade.structuredContent).toMatchObject({
      requestId,
      deliveryState: "confirmation_pending",
    });
    expect(yield* store.listChorusDeliveriesToCheck(32)).toHaveLength(1);

    yield* TestClock.adjust("15 minutes");
    yield* sql`UPDATE chorus_delivery_intents SET tracking_expired = 1 WHERE request_id = ${requestId}`;
    yield* store.maintainChorusDeliveries();
    expect(yield* store.listChorusDeliveriesToCheck(32)).toHaveLength(1);
    const unkeyed = yield* call("duet_send", input);
    const byId = yield* call("duet_send", { ...input, requestId });
    const byKey = yield* call("duet_send", { ...input, clientRequestId: "checkout-key" });
    for (const retry of [unkeyed, byId, byKey]) {
      expect(retry.structuredContent).toMatchObject({
        requestId,
        deliveryState: "confirmation_pending",
      });
    }
    const freshKey = yield* call("duet_send", { ...input, clientRequestId: "fresh-key" });
    expect(freshKey.isError).toBe(true);
    expect(JSON.stringify(freshKey.content)).toContain(requestId);
    const list = yield* call("duet_route_status", {});
    expect(list.structuredContent).toMatchObject({
      routes: [{ requestId, deliveryState: "confirmation_pending" }],
    });
    expect(tools).toEqual(Array(4).fill("chorus_route_deliver"));
    const status = yield* call("duet_route_status", { requestId });
    expect(status.structuredContent).toEqual(list.structuredContent);
    expect(tools).toEqual([...Array(4).fill("chorus_route_deliver"), "chorus_route_receipt"]);
    expect(
      (yield* callAs(mcp, createCaller(captain.primaryThreadId))("duet_route_status", {
        requestId,
      })).isError,
    ).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(layers())),
);

it.effect("retains explicit keys and terminal receipts for 30 days", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(chorus);
    const oldCall = fleetState.call;
    let sends = 0;
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        fleetState.call = () =>
          Effect.succeed({
            duetId: captain.id,
            environmentId: remoteEnvironmentId,
            threadId: captain.primaryThreadId,
            messageId: `message:assigned-${++sends}`,
            runId: `run:assigned-${sends}`,
            link: "t3-thread://v2/remote-mac/captain:maria:0",
            status: "queued",
            delivery: "queued",
          });
      }),
      () =>
        Effect.sync(() => {
          fleetState.call = oldCall;
        }),
    );
    const call = callAs(mcp, createCaller(chorus.primaryThreadId));
    const input = {
      environmentId: remoteEnvironmentId,
      duetId: captain.id,
      message: "Fix checkout.",
      clientRequestId: "checkout-key",
    };
    const first = yield* call("duet_send", input);
    const { requestId } = first.structuredContent as { requestId: string };
    const accepted = yield* store.readChorusDeliveryIntent(requestId);
    yield* TestClock.adjust("25 hours");
    expect(yield* store.listChorusDeliveriesToCheck(32)).toMatchObject([{ requestId }]);
    yield* store.checkChorusDelivery(requestId, {
      messageId: accepted.messageId!,
      threadId: accepted.threadId!,
      runId: accepted.runId!,
      status: "unknown",
      terminal: true,
      result: null,
    });
    expect(yield* store.readChorusDeliveryIntent(requestId)).toMatchObject({
      status: "queued",
      terminal: 0,
      statusUnavailable: 1,
      lastConfirmedAt: accepted.lastConfirmedAt,
    });
    yield* store.checkChorusDelivery(requestId, {
      messageId: MessageId.make("message:wrong-receipt"),
      threadId: accepted.threadId!,
      runId: accepted.runId!,
      status: "completed",
      terminal: true,
      result: null,
    });
    expect(yield* store.listChorusDeliveriesToCheck(32)).toEqual([]);
    expect(yield* store.readChorusDeliveryIntent(requestId)).toMatchObject({
      messageId: accepted.messageId,
      status: "queued",
      terminal: 0,
      statusUnavailable: 1,
    });
    yield* TestClock.adjust("1 minute");
    expect(yield* store.listChorusDeliveriesToCheck(32)).toMatchObject([{ requestId }]);
    yield* store.checkChorusDelivery(requestId, {
      messageId: accepted.messageId!,
      threadId: accepted.threadId!,
      runId: accepted.runId!,
      status: "completed",
      terminal: true,
      result: null,
    });
    yield* TestClock.adjust("29 days");
    expect((yield* call("duet_send", input)).structuredContent).toMatchObject({
      requestId,
      deliveryState: "terminal",
    });
    expect((yield* call("duet_route_status", { requestId })).structuredContent).toMatchObject({
      routes: [{ requestId, deliveryState: "terminal" }],
    });
    const conflict = yield* call("duet_send", { ...input, message: "A different assignment" });
    expect(conflict.isError).toBe(true);
    expect(sends).toBe(1);

    yield* TestClock.adjust("1 day");
    expect((yield* call("duet_route_status", { requestId })).isError).toBe(true);
    const { clientRequestId: _, ...retry } = input;
    expect((yield* call("duet_send", { ...retry, requestId })).isError).toBe(true);
    expect(sends).toBe(1);
    expect((yield* call("duet_send", input)).structuredContent).toMatchObject({
      deliveryState: "accepted",
      requestId: expect.not.stringMatching(requestId),
    });
    expect(sends).toBe(2);
  }).pipe(Effect.scoped, Effect.provide(layers())),
);

it.effect("reports the original preflight error and stops checks for blocked requests", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(chorus);
    const oldCall = fleetState.call;
    const failure = { code: "invalid_request", message: "Link Acme Mac first." } as const;
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        fleetState.call = () => Effect.fail(PeerCallRefusal.fromFailure(failure, "before_tool"));
      }),
      () =>
        Effect.sync(() => {
          fleetState.call = oldCall;
        }),
    );
    const call = callAs(mcp, createCaller(chorus.primaryThreadId));
    const result = yield* call("duet_send", {
      environmentId: remoteEnvironmentId,
      duetId: captain.id,
      message: "Fix checkout.",
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject(failure);
    expect(yield* store.listChorusDeliveriesToCheck(32)).toEqual([]);
    const [update] = yield* store.listChorusRouteUpdates(chorus.id, 6);
    const status = yield* call("duet_route_status", { requestId: update!.requestId });
    expect(status.structuredContent).toMatchObject({
      routes: [{ deliveryState: "blocked", error: failure }],
    });
  }).pipe(Effect.scoped, Effect.provide(layers())),
);

it.effect("keeps an offline owner's route on its original request and refuses a substitute", () => {
  const transmissions: Array<{ name: string; input: unknown }> = [];
  const remote = Layer.mock(PeerForwarding.PeerForwarding)({
    call: (_scope, tool, _environmentId, input) =>
      Effect.sync(() => transmissions.push({ name: tool.name, input })).pipe(
        Effect.andThen(
          Effect.fail(
            PeerCallRefusal.fromFailure(
              {
                code: "orchestration_error",
                message: "The owner is offline.",
              },
              "before_tool",
            ),
          ),
        ),
      ),
  });
  return Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const sql = yield* SqlClient.SqlClient;
    const mcp = yield* McpServer.McpServer;
    const projectId = ProjectId.make("project:fleet-offline");
    yield* store.save(chorus);
    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, scripts_json, tracked_folders_json, created_at, updated_at
      ) VALUES (${projectId}, 'Fleet project', '/work/fleet', '[]', '[]', ${captain.createdAt}, ${captain.updatedAt})
    `;
    yield* store.reconcileFleetProjects(environmentId);
    const ownership = yield* store.changeFleetProjectOwnership(environmentId, {
      _tag: "assign",
      projectId,
      expectedRevision: 0,
      owner: { environmentId: remoteEnvironmentId, captainId: captain.id },
    });
    const call = callAs(mcp, createCaller(chorus.primaryThreadId));
    const input = {
      projectId,
      duetId: captain.id,
      environmentId: remoteEnvironmentId,
      message: "Fix the fleet checkout.",
    };
    const wrong = yield* call("duet_send", { ...input, duetId: "another-owner" });
    expect(wrong.isError).toBe(true);
    expect(wrong.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: expect.stringContaining(`owner is ${captain.id} on ${remoteEnvironmentId}`),
        }),
      ]),
    );
    expect(transmissions).toEqual([]);
    const first = yield* call("duet_send", input);
    expect(first.structuredContent).toMatchObject({
      environmentId: remoteEnvironmentId,
      duetId: captain.id,
      deliveryState: "confirmation_pending",
    });
    const decoded = decodeDuetSend(first.structuredContent);
    const requestId = Option.getOrUndefined(decoded)?.requestId;
    assert.isDefined(requestId);
    const pending = yield* store.readChorusDeliveryIntent(requestId);
    expect(pending.messageId).toBeNull();
    yield* call("duet_send", { ...input, requestId });
    expect(transmissions).toEqual(
      Array.from({ length: 2 }, () => ({
        name: "chorus_fleet_route_deliver",
        input: {
          requestId,
          duetId: captain.id,
          message: input.message,
          mode: "auto",
          fleetProject: {
            fleetProjectId: fleetProjectIdForProject(environmentId, projectId),
            revision: ownership.revision,
          },
        },
      })),
    );
    yield* store.changeFleetProjectOwnership(environmentId, {
      _tag: "assign",
      projectId,
      expectedRevision: ownership.revision,
      owner: null,
    });
    expect((yield* call("duet_send", { ...input, requestId })).isError).toBe(true);
    expect(transmissions).toHaveLength(2);
  }).pipe(Effect.provide(layers(honchoRecall, Layer.merge(fleetLayers, remote))));
});

it.effect("merges Chorus local and Honcho memories with labels, dedupe, and the result cap", () => {
  const jordan = {
    ...captain,
    id: CaptainId.make("jordan"),
    primaryThreadId: ThreadId.make("captain:jordan:0"),
    name: "Jordan",
  } satisfies Captain;
  const calls: Array<{
    readonly captainIds: ReadonlyArray<CaptainId>;
    readonly query: string | undefined;
  }> = [];
  const honcho = Layer.mock(CaptainHonchoMemory.CaptainHonchoMemory)({
    enabled: true,
    search: () => Effect.succeed({ status: "ok" as const, results: [] }),
    searchAcrossDuets: (captains, query) =>
      Effect.sync(() => {
        calls.push({ captainIds: captains.map(({ id }) => id), query });
        return {
          status: "ok" as const,
          results: [
            { captainId: captain.id, text: " shared DEPLOYMENT  fact " },
            { captainId: captain.id, text: "Recall beyond local" },
            { captainId: jordan.id, text: "Jordan recall" },
            ...Array.from({ length: 7 }, (_, index) => ({
              captainId: jordan.id,
              text: `Extra recall ${index}`,
            })),
          ].map((hit, index) => ({
            ...hit,
            id: `message-${index}`,
            createdAt: "2026-11-24T12:00:00Z",
          })),
        };
      }),
    drain: Effect.void,
  });
  return Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    for (const profile of [captain, chorus, jordan]) yield* store.save(profile);
    for (let index = 0; index < 18; index++) {
      yield* store.upsertMemory({
        captainId: captain.id,
        id: CaptainMemoryId.make(`fact-${index}`),
        text: index === 0 ? "Shared deployment fact" : `Local fact ${index}`,
        essential: false,
      });
    }
    const call = callAs(mcp, createCaller(chorus.primaryThreadId));
    const search = yield* decodeDuetMemorySearch(
      (yield* call("duet_memory_search", { query: "fact" })).structuredContent,
    );

    assert.lengthOf(search.matches, 20);
    assert.isFalse("note" in search);
    const shared = search.matches.filter(({ memory }) => memory.text === "Shared deployment fact");
    assert.lengthOf(shared, 1);
    assert.equal(shared[0]?.source, "local");
    const recalled = search.matches.filter(({ source }) => source === "honcho");
    assert.deepStrictEqual(
      recalled.map(({ memory }) => memory.text),
      ["Recalled: Recall beyond local", "Recalled: Jordan recall"],
    );
    assert.deepStrictEqual(
      recalled.map(({ duet }) => [duet.id, duet.name]),
      [
        [captain.id, captain.name],
        [jordan.id, jordan.name],
      ],
    );
    assert.equal(recalled[0]?.memory.id, "honcho-message-1");
    assert.equal(recalled[0]?.memory.createdAt, "2026-11-24T12:00:00Z");
    assert.deepStrictEqual(calls[0]?.query, "fact");
    assert.deepStrictEqual(calls[0]?.captainIds.slice().sort(), [chorus.id, jordan.id, captain.id]);

    for (let index = 0; index < 5; index++) {
      yield* store.upsertMemory({
        captainId: captain.id,
        id: CaptainMemoryId.make(`long-${index}`),
        text: `Long ${index} ${"😀".repeat(1_996)}`,
        essential: false,
      });
    }
    const long = yield* decodeDuetMemorySearch(
      (yield* call("duet_memory_search", { query: "long", duetId: captain.id })).structuredContent,
    );
    assert.lengthOf(long.matches, 4);
    assert.isAtMost(
      long.matches.reduce((size, { memory }) => size + memory.text.length, 0),
      16_000,
    );
    assert.lengthOf(calls, 2);
    assert.deepStrictEqual(calls[1]?.captainIds, [captain.id]);
  }).pipe(Effect.provide(layers(honcho)));
});

it.effect("returns local Chorus memories with a note when Honcho fails or is unconfigured", () => {
  const failingHoncho = Layer.mock(CaptainHonchoMemory.CaptainHonchoMemory)({
    enabled: true,
    search: () => Effect.succeed({ status: "ok" as const, results: [] }),
    searchAcrossDuets: () => Effect.succeed({ status: "failed" as const, results: [] }),
    drain: Effect.void,
  });
  let disabledCrossCalls = 0;
  const disabledHoncho = Layer.mock(CaptainHonchoMemory.CaptainHonchoMemory)({
    enabled: false,
    search: () => Effect.die("Honcho is disabled"),
    searchAcrossDuets: () =>
      Effect.sync(() => {
        disabledCrossCalls++;
        return { status: "disabled" as const, results: [] };
      }),
    drain: Effect.void,
  });
  return Effect.forEach(
    [
      { honcho: failingHoncho, note: "Honcho recall unavailable; showing local memories only." },
      { honcho: disabledHoncho, note: undefined },
    ],
    ({ honcho, note }) =>
      Effect.gen(function* () {
        const store = yield* CaptainStore.CaptainStore;
        const mcp = yield* McpServer.McpServer;
        yield* store.save(chorus);
        yield* store.upsertMemory({
          captainId: chorus.id,
          id: CaptainMemoryId.make("local-only"),
          text: "Local only fact",
          essential: false,
        });
        const result = yield* callAs(mcp, createCaller(chorus.primaryThreadId))(
          "duet_memory_search",
          { query: "local" },
        );
        assert.isFalse(result.isError);
        const search = yield* decodeDuetMemorySearch(result.structuredContent);
        assert.lengthOf(search.matches, 1);
        assert.equal(search.matches[0]?.source, "local");
        assert.equal(search.matches[0]?.memory.text, "Local only fact");
        if (note === undefined) assert.isFalse("note" in search);
        else assert.equal(search.note, note);
      }).pipe(Effect.provide(layers(honcho))),
    { discard: true },
  ).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        assert.equal(disabledCrossCalls, 0);
      }),
    ),
  );
});

it.effect("keeps a normal Duet on its scoped Honcho search", () => {
  let crossCalls = 0;
  let scopedCalls = 0;
  const honcho = Layer.mock(CaptainHonchoMemory.CaptainHonchoMemory)({
    enabled: true,
    search: (duet, query) =>
      Effect.sync(() => {
        scopedCalls++;
        assert.equal(duet.id, captain.id);
        assert.equal(query, "fact");
        return {
          status: "ok" as const,
          results: [
            {
              captainId: captain.id,
              id: "uses-pnpm",
              text: "Uses pnpm",
              createdAt: "2025-11-24T12:00:00.000Z",
            },
          ],
        };
      }),
    searchAcrossDuets: () =>
      Effect.sync(() => {
        crossCalls++;
        return { status: "ok" as const, results: [] };
      }),
    drain: Effect.void,
  });
  return Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(captain);
    const search = yield* callAs(mcp, createCaller(captain.primaryThreadId))(
      "captain_memory_search",
      { query: "fact" },
    );
    assert.isFalse(search.isError);
    assert.include(JSON.stringify(search.structuredContent), "Recalled: Uses pnpm");
    const decoded = yield* decodeMemorySearch(search.structuredContent);
    const recalled = decoded.memories.at(-1);
    assert.equal(recalled?.id, "honcho-uses-pnpm");
    assert.equal(recalled?.createdAt, "2025-11-24T12:00:00.000Z");
    assert.equal(recalled?.updatedAt, "2025-11-24T12:00:00.000Z");
    assert.isFalse("note" in decoded);
    assert.equal(scopedCalls, 1);
    assert.equal(crossCalls, 0);
  }).pipe(Effect.provide(layers(honcho)));
});

it.effect(
  "labels recalled hits by speaker in Duet and Chorus search and keeps unmatched hits neutral",
  () => {
    const jordan = {
      ...captain,
      id: CaptainId.make("jordan"),
      primaryThreadId: ThreadId.make("captain:jordan:0"),
      name: "Jordan",
    } satisfies Captain;
    const honcho = Layer.mock(CaptainHonchoMemory.CaptainHonchoMemory)({
      enabled: true,
      search: () =>
        Effect.succeed({
          status: "ok" as const,
          results: [
            {
              captainId: captain.id,
              id: "user-fact",
              text: "Prefer dark mode",
              createdAt: "2025-11-24T12:00:00.000Z",
              speaker: "user" as const,
            },
            {
              captainId: captain.id,
              id: "duet-answer",
              text: "Uses pnpm",
              createdAt: "2025-11-24T12:00:00.000Z",
              speaker: "duet" as const,
            },
            {
              captainId: captain.id,
              id: "neutral-fact",
              text: "Unattributed fact",
              createdAt: "2025-11-24T12:00:00.000Z",
            },
            {
              captainId: captain.id,
              id: "long-fact",
              text: `${"a".repeat(3_982)}😀😀`,
              createdAt: "2025-11-24T12:00:00.000Z",
              speaker: "user" as const,
            },
          ],
        }),
      searchAcrossDuets: () =>
        Effect.succeed({
          status: "ok" as const,
          results: [
            {
              captainId: captain.id,
              id: "chorus-user",
              text: "User staging rule",
              createdAt: "2025-11-24T12:00:00.000Z",
              speaker: "user" as const,
            },
            {
              captainId: jordan.id,
              id: "chorus-duet",
              text: "Jordan shipped Cedar",
              createdAt: "2025-11-24T12:00:00.000Z",
              speaker: "duet" as const,
            },
            {
              captainId: captain.id,
              id: "chorus-neutral",
              text: "Sets deploys on Tuesdays",
              createdAt: "2025-11-24T12:00:00.000Z",
            },
          ],
        }),
      drain: Effect.void,
    });
    return Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      const mcp = yield* McpServer.McpServer;
      yield* store.save(captain);
      yield* store.save(chorus);
      yield* store.save(jordan);
      const own = yield* decodeMemorySearch(
        (yield* callAs(mcp, createCaller(captain.primaryThreadId))("captain_memory_search", {
          query: "fact",
        })).structuredContent,
      );
      assert.deepStrictEqual(
        own.memories.map(({ text }) => text),
        [
          "Recalled: [User] Prefer dark mode",
          "Recalled: [Duet] Uses pnpm",
          "Recalled: Unattributed fact",
          `Recalled: [User] ${"a".repeat(3_982)}`,
        ],
      );
      const fleet = yield* decodeDuetMemorySearch(
        (yield* callAs(mcp, createCaller(chorus.primaryThreadId))("duet_memory_search", {
          query: "fact",
        })).structuredContent,
      );
      assert.deepStrictEqual(
        fleet.matches.map(({ source, memory }) => [source, memory.text]),
        [
          ["honcho", "Recalled: [User] User staging rule"],
          ["honcho", "Recalled: [Duet] Jordan shipped Cedar"],
          ["honcho", "Recalled: Sets deploys on Tuesdays"],
        ],
      );
    }).pipe(Effect.provide(layers(honcho)));
  },
);

it.effect("forwards the decision-source opt-in only for explicit non-blank queries", () => {
  const searches: Array<{
    readonly duetId: CaptainId;
    readonly query: string | undefined;
    readonly includeDecisionSources: boolean | undefined;
  }> = [];
  const honcho = Layer.mock(CaptainHonchoMemory.CaptainHonchoMemory)({
    enabled: true,
    search: (duet, query, options) =>
      Effect.sync(() => {
        searches.push({
          duetId: duet.id,
          query,
          includeDecisionSources: options?.includeDecisionSources,
        });
        return {
          status: "ok" as const,
          results: [
            {
              captainId: captain.id,
              id: "decision-1",
              text: "Deploy on Fridays",
              createdAt: "2026-11-24T12:00:00.000Z",
              speaker: "user" as const,
            },
            {
              captainId: captain.id,
              id: "ordinary-1",
              text: "Uses pnpm",
              createdAt: "2025-11-24T12:00:00.000Z",
              speaker: "duet" as const,
            },
          ],
        };
      }),
    searchAcrossDuets: () => Effect.succeed({ status: "ok" as const, results: [] }),
    drain: Effect.void,
  });
  return Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(captain);
    yield* store.upsertMemory({
      captainId: captain.id,
      id: CaptainMemoryId.make("local-deploy"),
      text: "Local deployment rule",
      essential: false,
    });
    const call = callAs(mcp, createCaller(captain.primaryThreadId));
    const optedIn = yield* decodeMemorySearch(
      (yield* call("captain_memory_search", { query: "deploy", includeDecisionSources: true }))
        .structuredContent,
    );
    assert.deepStrictEqual(
      optedIn.memories.map(({ text }) => text),
      ["Local deployment rule", "Recalled: [User] Deploy on Fridays", "Recalled: [Duet] Uses pnpm"],
    );
    assert.equal(optedIn.memories[1]?.id, "honcho-decision-1");
    assert.equal(optedIn.memories[1]?.createdAt, "2026-11-24T12:00:00.000Z");
    assert.deepStrictEqual(searches[0], {
      duetId: captain.id,
      query: "deploy",
      includeDecisionSources: true,
    });
    yield* call("captain_memory_search", { query: "deploy" });
    assert.equal(searches[1]?.includeDecisionSources, undefined);
    const blank = yield* call("captain_memory_search", {
      query: "   ",
      includeDecisionSources: true,
    });
    assert.isFalse(blank.isError);
    assert.equal(searches[2]?.includeDecisionSources, undefined);
  }).pipe(Effect.provide(layers(honcho)));
});

it.effect("does not claim local-only memories when recall failed but returned sources", () => {
  const honcho = Layer.mock(CaptainHonchoMemory.CaptainHonchoMemory)({
    enabled: true,
    search: () =>
      Effect.succeed({
        status: "failed" as const,
        results: [
          {
            captainId: captain.id,
            id: "decision-only",
            text: "Deploy on Fridays",
            createdAt: "2026-11-24T12:00:00.000Z",
            speaker: "user" as const,
          },
        ],
      }),
    searchAcrossDuets: () => Effect.succeed({ status: "ok" as const, results: [] }),
    drain: Effect.void,
  });
  return Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(captain);
    const call = callAs(mcp, createCaller(captain.primaryThreadId));
    const search = yield* decodeMemorySearch(
      (yield* call("captain_memory_search", { query: "deploy", includeDecisionSources: true }))
        .structuredContent,
    );
    assert.deepStrictEqual(
      search.memories.map(({ text }) => text),
      ["Recalled: [User] Deploy on Fridays"],
    );
    assert.isFalse("note" in search);
  }).pipe(Effect.provide(layers(honcho)));
});

it.effect("keeps decision sources out of Chorus fleet search", () => {
  let scopedCalls = 0;
  const crossCalls: Array<{ readonly query: string | undefined }> = [];
  const honcho = Layer.mock(CaptainHonchoMemory.CaptainHonchoMemory)({
    enabled: true,
    search: () =>
      Effect.sync(() => {
        scopedCalls++;
        return { status: "ok" as const, results: [] };
      }),
    searchAcrossDuets: (_captains, query) =>
      Effect.sync(() => {
        crossCalls.push({ query });
        return {
          status: "ok" as const,
          results: [
            {
              captainId: captain.id,
              id: "fleet-1",
              text: "Fleet fact",
              createdAt: "2026-11-24T12:00:00.000Z",
              speaker: "user" as const,
            },
          ],
        };
      }),
    drain: Effect.void,
  });
  return Effect.gen(function* () {
    assert.isTrue(
      "includeDecisionSources" in
        CaptainToolkit.tools.captain_memory_search.parametersSchema.fields,
    );
    assert.isFalse(
      "includeDecisionSources" in CaptainToolkit.tools.duet_memory_search.parametersSchema.fields,
    );
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(captain);
    yield* store.save(chorus);
    const call = callAs(mcp, createCaller(chorus.primaryThreadId));
    const attempted = yield* call("duet_memory_search", {
      query: "fact",
      includeDecisionSources: true,
    }).pipe(Effect.flip);
    assert.include(attempted.message, "includeDecisionSources");
    const fleet = yield* decodeDuetMemorySearch(
      (yield* call("duet_memory_search", { query: "fact" })).structuredContent,
    );
    assert.deepStrictEqual(
      fleet.matches.map(({ memory }) => memory.text),
      ["Recalled: [User] Fleet fact"],
    );
    assert.equal(scopedCalls, 0);
    assert.deepStrictEqual(crossCalls, [{ query: "fact" }]);
  }).pipe(Effect.provide(layers(honcho)));
});

it.effect("keeps Chorus document writes and memory operations in its own rows", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(captain);
    yield* store.save(chorus);
    const duetDocument = yield* store.updateDocument({
      captainId: captain.id,
      name: "NOTES.md",
      content: "Duet notes",
      expectedRevision: 0,
    });
    const sharedId = CaptainMemoryId.make("shared");
    const duetMemory = yield* store.upsertMemory({
      captainId: captain.id,
      id: sharedId,
      text: "Duet memory",
      essential: false,
    });
    const call = callAs(mcp, createCaller(chorus.primaryThreadId));
    const attemptedWrite = yield* call("captain_document_write", {
      captainId: captain.id,
      name: "NOTES.md",
      content: "Wrong owner",
      expectedRevision: 1,
    }).pipe(Effect.flip);
    expect(attemptedWrite.message).toContain('Unknown argument "captainId"');
    const write = yield* call("captain_document_write", {
      name: "NOTES.md",
      content: "Chorus notes",
      expectedRevision: 0,
    });
    expect(write.structuredContent).toMatchObject({
      captainId: chorus.id,
      content: "Chorus notes",
    });
    expect(yield* store.document(captain, "NOTES.md")).toEqual(duetDocument);
    expect(yield* store.document(chorus, "NOTES.md")).toMatchObject({
      revision: 1,
      content: "Chorus notes",
    });

    const remember = yield* call("captain_memory_remember", {
      id: sharedId,
      text: "Chorus memory",
    });
    expect(remember.structuredContent).toMatchObject({
      captainId: chorus.id,
      id: sharedId,
      text: "Chorus memory",
    });
    const search = yield* call("captain_memory_search", { query: "memory" });
    expect(JSON.stringify(search.structuredContent)).not.toContain(duetMemory.text);
    expect(JSON.stringify(search.structuredContent)).toContain("Chorus memory");
    const forget = yield* call("captain_memory_forget", { id: sharedId });
    expect(forget.isError).toBe(false);
    expect(yield* store.listMemories(chorus.id, { limit: 10 })).toEqual([]);
    expect(yield* store.listMemories(captain.id, { limit: 10 })).toEqual([duetMemory]);
  }).pipe(Effect.provide(layers())),
);

it.effect(
  "enforces calling-thread ownership and rejects agent changes to user-controlled memory",
  () =>
    Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      const mcp = yield* McpServer.McpServer;
      yield* store.save(captain);
      const locked = yield* store.upsertMemory({
        captainId: captain.id,
        id: CaptainMemoryId.make("locked"),
        text: "Owner note",
        essential: true,
      });
      const owner = createCaller(captain.primaryThreadId);
      const call = (name: string, args: Record<string, unknown>, scope = owner) =>
        mcp
          .callTool({
            name,
            arguments: args,
          })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
      const read = yield* call("captain_read", {});
      assert.notOk(read.isError);
      assert.include(
        read.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
        "Maria",
      );
      const document = yield* call("captain_document_write", {
        name: "NOTES.md",
        content: "Owned",
        expectedRevision: 0,
      });
      assert.notOk(document.isError);
      assert.equal((yield* store.document(captain, "NOTES.md")).content, "Owned");
      const ordinary = createCaller(ThreadId.make("other-thread"));
      for (const scope of [ordinary, createCaller()]) {
        const denied = yield* call(
          "captain_document_read",
          { captainId: captain.id, name: "NOTES.md" },
          scope,
        ).pipe(Effect.result);
        assert.isTrue(denied._tag === "Failure" || denied.success.isError === true);
      }
      const blockedWrite = yield* call("captain_memory_remember", {
        id: locked.id,
        text: "Replacement",
      });
      const blockedDelete = yield* call("captain_memory_forget", { id: locked.id });
      assert.isTrue(blockedWrite.isError);
      assert.isTrue(blockedDelete.isError);
      assert.deepStrictEqual(yield* store.listMemories(captain.id, { limit: 10 }), [locked]);
      const remembered = yield* call("captain_memory_remember", {
        text: "Agent note",
        essential: true,
      });
      assert.notOk(remembered.isError);
      const search = yield* call("captain_memory_search", { query: "agent" });
      assert.include(JSON.stringify(search.content), "Agent note");
      assert.include(JSON.stringify(search.content), "Recalled: Uses pnpm");
      assert.notInclude(JSON.stringify(search.content), "Owner note");
    }).pipe(Effect.provide(layers())),
);

it.effect(
  "keeps local search results with Honcho off or failing and caps merged results at 20",
  () => {
    let status = 500;
    let requests = 0;
    const recall = Array.from({ length: 5 }, (_, index) => ({
      content: `Recall ${index}`,
      session_id: "conversation_captain_3amaria_3a0",
      id: `recall-${index}`,
      created_at: "2025-11-24T12:00:00.000Z",
    }));
    const configPath = "/captain-toolkit-test/honcho.json";
    const tokenFile = "/captain-toolkit-test/token";
    const token = [
      Buffer.from('{"alg":"HS256"}').toString("base64url"),
      Buffer.from("{}").toString("base64url"),
      Buffer.alloc(32).toString("base64url"),
    ].join(".");
    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        requests++;
        return HttpClientResponse.fromWeb(request, Response.json(recall, { status }));
      }),
    );
    const configuredHoncho = CaptainHonchoMemory.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          FileSystem.layerNoop({
            readFileString: (path) =>
              Effect.succeed(
                path === tokenFile
                  ? token
                  : JSON.stringify({
                      baseUrl: "http://honcho.test",
                      workspaceId: "duets",
                      tokenFile,
                    }),
              ),
          }),
          Path.layer,
          Layer.succeed(HostProcess.Environment, { T3CODE_HONCHO_CONFIG: configPath }),
          Layer.succeed(HttpClient.HttpClient, http),
        ),
      ),
    );
    const offHoncho = Layer.succeed(CaptainHonchoMemory.CaptainHonchoMemory, {
      enabled: false,
      search: () => Effect.die("Honcho is disabled"),
      searchAcrossDuets: () => Effect.die("Honcho is disabled"),
      drain: Effect.void,
    });

    return Effect.forEach(
      [offHoncho, configuredHoncho],
      (honcho) =>
        Effect.gen(function* () {
          const store = yield* CaptainStore.CaptainStore;
          const mcp = yield* McpServer.McpServer;
          yield* store.save(captain);
          for (let index = 0; index < 18; index++) {
            yield* store.upsertMemory({
              captainId: captain.id,
              id: CaptainMemoryId.make(`fact-${index}`),
              text: `Local fact ${index}`,
              essential: false,
            });
          }
          const search = mcp
            .callTool({ name: "captain_memory_search", arguments: { query: "fact" } })
            .pipe(
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                createCaller(captain.primaryThreadId),
              ),
              Effect.provideService(McpSchema.McpServerClient, client),
            );
          const local = yield* store.listMemories(captain.id, { query: "fact", limit: 20 });
          const unavailable = yield* search;
          assert.deepStrictEqual(unavailable.structuredContent, {
            memories: local,
            ...(honcho === offHoncho
              ? {}
              : { note: "Honcho recall unavailable; showing local memories only." }),
          });
          if (honcho === offHoncho) {
            assert.equal(requests, 0);
            return;
          }
          assert.equal(requests, 1);
          status = 200;
          const mergedSearch = yield* decodeMemorySearch((yield* search).structuredContent);
          assert.isFalse("note" in mergedSearch);
          const { memories: merged } = mergedSearch;
          assert.lengthOf(merged, 20);
          assert.deepStrictEqual(merged.slice(0, 18), local);
          assert.deepStrictEqual(
            merged.slice(18).map(({ text }) => text),
            ["Recalled: Recall 0", "Recalled: Recall 1"],
          );
          assert.equal(merged[18]?.id, "honcho-recall-0");
          assert.equal(merged[18]?.createdAt, "2025-11-24T12:00:00.000Z");
          assert.equal(merged[18]?.updatedAt, "2025-11-24T12:00:00.000Z");
        }).pipe(Effect.provide(layers(honcho))),
      { discard: true },
    );
  },
);

it.effect("records a review only for work the calling Duet delegated", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const mcp = yield* McpServer.McpServer;
    yield* store.save(captain);
    const call = callAs(mcp, createCaller(captain.primaryThreadId));
    const review = {
      runId: RunId.make("run:child"),
      expectedRevision: 1,
      change: { kind: "review", decision: "approved" },
    };
    const recorded = yield* call("captain_assignment_record", {
      ...review,
      threadId: ownedChildThreadId,
    });
    assert.isFalse(recorded.isError);
    const foreign = yield* call("captain_assignment_record", {
      ...review,
      threadId: ThreadId.make("solo:someone-else"),
    });
    assert.isTrue(foreign.isError);
    const followUp = { threadId: ownedChildThreadId, runId: RunId.make("run:follow-up") };
    assert.isTrue((yield* call("captain_assignment_read", followUp)).isError);
    assert.isTrue((yield* call("captain_assignment_record", { ...review, ...followUp })).isError);
    const notDuet = yield* callAs(mcp, createCaller(ThreadId.make("other-thread")))(
      "captain_assignment_record",
      { ...review, threadId: ownedChildThreadId },
    ).pipe(Effect.result);
    assert.isTrue(notDuet._tag === "Failure" || notDuet.success.isError === true);
    assert.deepStrictEqual(
      assignmentRecordInputs.map((input) => input.threadId),
      [ownedChildThreadId],
    );
  }).pipe(Effect.provide(layers())),
);
