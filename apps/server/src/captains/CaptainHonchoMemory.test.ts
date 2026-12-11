import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeUtil from "node:util";

import { assert, it } from "@effect/vitest";
import {
  CaptainId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  type Captain,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as References from "effect/References";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { makeReadCaptainTurnContext } from "./captainTurnContext.ts";
import * as CaptainHonchoMemory from "./CaptainHonchoMemory.ts";
import * as CaptainStore from "./CaptainStore.ts";

const timestamp = "2026-11-24T12:00:00.000Z";
const now = DateTime.makeUnsafe(timestamp);
const earlier = ThreadId.make("captain:maria:old");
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
  earlierThreadIds: [earlier],
  scopedProjectIds: [],
  createdAt: timestamp,
  updatedAt: timestamp,
  archivedAt: null,
} satisfies Captain;
const secondCaptain = {
  ...captain,
  id: CaptainId.make("jordan"),
  name: "Jordan",
  primaryThreadId: ThreadId.make("captain:jordan:0"),
  earlierThreadIds: [],
};
const chorusCaptain = {
  ...captain,
  id: CaptainId.make("chorus"),
  name: "Chorus",
  primaryThreadId: ThreadId.make("captain:chorus:0"),
  kind: "chorus",
  coordinatorOnly: true,
  earlierThreadIds: [],
} satisfies Captain;
const primaryThread = {
  id: captain.primaryThreadId,
  lineage: { parentThreadId: null, relationshipToParent: null },
};
const token = [
  Buffer.from('{"alg":"HS256","typ":"JWT"}').toString("base64url"),
  Buffer.from('{"sub":"canary-workspace"}').toString("base64url"),
  Buffer.from("canary-signature".padEnd(32, "!")).toString("base64url"),
].join(".");
const configPath = "/test/honcho.json";
const tokenPath = "/test/honcho-token";
const providerThreadId = ProviderThreadId.make("claude-thread");
const providerInstanceId = ProviderInstanceId.make("claude");
const markerThread = ThreadId.make("ordinary-marker");
const mainTurn = ProviderTurnId.make("unmarked-answer");
const markedTurn = ProviderTurnId.make("marked-answer");
const childTurn = ProviderTurnId.make("child-answer");

const baseItem = (id: string, threadId: ThreadId, ordinal: number) => ({
  id: TurnItemId.make(id),
  messageId: MessageId.make(id),
  threadId,
  runId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
});

const userItem = (
  id: string,
  extra: Partial<Extract<OrchestrationV2TurnItem, { type: "user_message" }>> = {},
) => ({
  ...baseItem(id, captain.primaryThreadId, 1),
  type: "user_message" as const,
  text: id,
  createdBy: "user" as const,
  creationSource: "web" as const,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  inputIntent: "turn_start" as const,
  attachments: [],
  ...extra,
});

const assistantItem = (
  id: string,
  turnId: ProviderTurnId,
  ordinal: number,
  extra: Partial<Extract<OrchestrationV2TurnItem, { type: "assistant_message" }>> = {},
) => ({
  ...baseItem(id, captain.primaryThreadId, ordinal),
  type: "assistant_message" as const,
  text: id,
  nodeId: NodeId.make(`assistant:${id}`),
  providerThreadId,
  providerTurnId: turnId,
  streaming: false,
  ...extra,
});

const itemEvent = (item: OrchestrationV2TurnItem, eventId = String(item.id)) => ({
  id: EventId.make(eventId),
  type: "turn-item.updated" as const,
  threadId: item.threadId,
  occurredAt: now,
  payload: item,
});

const providerTurnEvents = (
  id: ProviderTurnId,
  ordinal: number,
  prompt: ReturnType<typeof userItem>,
  kind: "root_turn" | "subagent" = "root_turn",
) => {
  const threadId = prompt.threadId;
  const nodeId = NodeId.make(`node:${id}`);
  const runId = RunId.make(`run:${id}`);
  return [
    {
      id: EventId.make(`run-created:${id}`),
      type: "run.created",
      threadId,
      occurredAt: now,
      payload: {
        id: runId,
        threadId,
        ordinal,
        providerInstanceId,
        modelSelection: { instanceId: providerInstanceId, model: "claude" },
        providerThreadId,
        userMessageId: prompt.messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "running",
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    },
    {
      id: EventId.make(`root:${id}`),
      type: "node.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: nodeId,
        threadId,
        runId,
        parentNodeId: null,
        rootNodeId: nodeId,
        kind,
        status: "completed",
        countsForRun: true,
        providerThreadId,
        providerTurnId: id,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: now,
        completedAt: now,
      },
    },
    {
      id: EventId.make(`completed:${id}`),
      type: "provider-turn.updated",
      threadId,
      occurredAt: now,
      payload: {
        id,
        providerThreadId,
        nodeId,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal,
        status: "completed",
        startedAt: now,
        completedAt: now,
      },
    },
  ] as const satisfies ReadonlyArray<OrchestrationV2DomainEvent>;
};

type BuildResponse = (
  request: Parameters<Parameters<typeof HttpClient.make>[0]>[0],
  signal: AbortSignal,
) => Effect.Effect<Response, HttpClientError.HttpClientError>;

const fixture = <R = never, E = never>(
  input: {
    readonly eventLayer?: Layer.Layer<R, E>;
    readonly config?: string | null;
    readonly configuredPath?: string;
    readonly baseUrl?: string;
    readonly token?: string | null;
    readonly readToken?: Effect.Effect<string, PlatformError.PlatformError>;
    readonly response?: BuildResponse;
    readonly captains?: ReadonlyArray<Captain>;
  } = {},
) => {
  const requests: Array<{
    readonly pathname: string;
    readonly body: string;
    readonly authorization: string | undefined;
  }> = [];
  let tokenReads = 0;
  let configReads = 0;
  const http = HttpClient.make((request, url, signal) => {
    const body =
      request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
    requests.push({ pathname: url.pathname, body, authorization: request.headers.authorization });
    const response =
      input.response?.(request, signal) ??
      Effect.succeed(
        Response.json(
          url.pathname.endsWith("/representation") ? { representation: "Uses pnpm" } : [],
        ),
      );
    return response.pipe(Effect.map((response) => HttpClientResponse.fromWeb(request, response)));
  });
  const config =
    input.config === undefined
      ? JSON.stringify({
          baseUrl: input.baseUrl ?? "http://honcho.test",
          workspaceId: "ksg_duets",
          tokenFile: tokenPath,
        })
      : input.config;
  const readFileString: FileSystem.FileSystem["readFileString"] = (path) => {
    if (path === tokenPath) {
      tokenReads++;
      if (input.readToken !== undefined) return input.readToken;
    } else {
      configReads++;
    }
    const value = path === tokenPath ? (input.token === undefined ? token : input.token) : config;
    return value === null
      ? Effect.fail(
          PlatformError.systemError({
            _tag: "NotFound",
            module: "FileSystem",
            method: "readFileString",
          }),
        )
      : Effect.succeed(value);
  };
  const captains = input.captains ?? [captain, secondCaptain];
  const store = Layer.mock(CaptainStore.CaptainStore)({
    byThread: (threadId) =>
      Effect.succeed(captains.find((duet) => duet.primaryThreadId === threadId)),
    snapshot: () =>
      Effect.succeed({
        captains: [...captains],
        documents: [],
        memories: [],
        handoffRecoveries: [],
        fleetProjects: [],
        fleetEnvironments: [],
      }),
    findByConversation: () => Effect.succeed(captain),
    document: (captain, name) =>
      Effect.succeed({
        captainId: captain.id,
        name,
        content: "",
        revision: 0,
        updatedAt: timestamp,
      }),
    listMemories: () => Effect.succeed([]),
    activeDuetRoster: () => Effect.succeed({ duets: [], total: 0 }),
    repeatSoloProjects: () => Effect.succeed([]),
    readCaptainHandoff: () => Effect.undefined,
  });
  const layer = CaptainHonchoMemory.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        FileSystem.layerNoop({ readFileString }),
        Path.layer,
        Layer.succeed(HttpClient.HttpClient, http),
        Layer.succeed(HostProcess.Environment, {
          HOME: "/honcho-fixture",
          T3CODE_HONCHO_CONFIG: input.configuredPath ?? (config === null ? undefined : configPath),
        }),
        store,
        Layer.mock(ProjectService.ProjectService)({}),
        input.eventLayer ?? Layer.empty,
      ),
    ),
  );
  return {
    requests,
    layer,
    configReads: () => configReads,
    tokenReads: () => tokenReads,
    posts: () => requests.filter(({ pathname }) => pathname.endsWith("/messages")),
  };
};

const eventFixture = Effect.gen(function* () {
  const markers = yield* Queue.unbounded<string>();
  let markerId = 0;
  const eventLayer = Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      return {
        ...sink,
        stream: (input) =>
          sink.stream(input).pipe(
            Stream.rechunk(1),
            Stream.tap(({ event }) =>
              event.threadId === markerThread ? Queue.offer(markers, event.id) : Effect.void,
            ),
          ),
      } satisfies EventSink.EventSinkV2["Service"];
    }),
  ).pipe(
    Layer.provide(
      EventSink.layer.pipe(Layer.provide(Layer.merge(EventStore.layer, ProjectionStore.layer))),
    ),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provide(NodeCrypto.layerDigest),
  );

  const publish = Effect.fn("HonchoTest.publish")(function* (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) {
    const sink = yield* EventSink.EventSinkV2;
    const marker = itemEvent(userItem(`marker:${++markerId}`, { threadId: markerThread }));
    yield* sink.write({ events: [...events, marker] });
    assert.equal(yield* Queue.take(markers), marker.id);
  });
  return { eventLayer, publish };
});

const stalledResponse =
  (started: Deferred.Deferred<void>, ended: Deferred.Deferred<void>) =>
  (_request: Parameters<BuildResponse>[0], signal: AbortSignal) =>
    Effect.sync(() => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"representation":'));
          signal.addEventListener(
            "abort",
            () => {
              controller.error(signal.reason);
              Deferred.doneUnsafe(ended, Effect.void);
            },
            { once: true },
          );
        },
        pull() {
          Deferred.doneUnsafe(started, Effect.void);
          return new Promise<void>(() => {});
        },
      });
      return new Response(body, { headers: { "content-type": "application/json" } });
    });

it.effect("uses a quiet config opt-out and logs missing or invalid config by severity", () =>
  Effect.gen(function* () {
    const problems = [
      { configuredPath: "disabled", levels: [] },
      { config: null, levels: ["Debug"] },
      { config: null, configuredPath: configPath, levels: ["Warn"] },
      { config: "{", levels: ["Warn"] },
      ...[
        "not a URL",
        "http://user:pass@honcho.test",
        "http://honcho.test/?",
        "http://honcho.test/#",
      ].map((baseUrl) => ({ baseUrl, levels: ["Warn"] })),
    ];
    for (const problem of problems) {
      const { layer, requests, configReads, tokenReads } = fixture(problem);
      const levels: string[] = [];
      yield* Effect.gen(function* () {
        const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
        assert.isFalse(service.enabled);
        assert.deepStrictEqual(yield* service.search(captain, "pnpm"), {
          status: "disabled",
          results: [],
        });
        assert.deepStrictEqual(yield* service.searchAcrossDuets([captain], "pnpm"), {
          status: "disabled",
          results: [],
        });
      }).pipe(
        Effect.provide(layer),
        Effect.withLogger(Logger.make(({ logLevel }) => levels.push(logLevel))),
        Effect.provideService(References.MinimumLogLevel, "Debug"),
      );
      assert.deepStrictEqual(levels, problem.levels);
      assert.equal(configReads(), problem.levels.length);
      assert.lengthOf(requests, 0);
      assert.equal(tokenReads(), 0);
    }
  }),
);

it.effect("disables the service after one missing or malformed token warning", () =>
  Effect.gen(function* () {
    const { eventLayer, publish } = yield* eventFixture;
    for (const invalid of [null, "encoded.but.not-a-jwt"]) {
      const { layer, requests, tokenReads } = fixture({ eventLayer, token: invalid });
      const warnings: unknown[] = [];
      yield* Effect.gen(function* () {
        const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
        assert.isTrue(service.enabled);
        yield* publish([itemEvent(userItem("first"))]);
        yield* service.drain;
        assert.isFalse(service.enabled);
        yield* publish([itemEvent(userItem("second"))]);
        assert.deepStrictEqual(yield* service.search(captain, "pnpm"), {
          status: "disabled",
          results: [],
        });
        const read = yield* makeReadCaptainTurnContext;
        assert.notInclude((yield* read(primaryThread)).text, "Long-term memory");
        yield* service.drain;
      }).pipe(
        Effect.provide(layer),
        Effect.withLogger(
          Logger.make(({ message, logLevel }) => {
            if (logLevel === "Warn") warnings.push(message);
          }),
        ),
      );
      assert.lengthOf(requests, 0);
      assert.equal(tokenReads(), 1);
      assert.lengthOf(warnings, 1);
    }
  }),
);

it.effect("mirrors only user-authored messages and the final root answers from the EventSink", () =>
  Effect.gen(function* () {
    const { eventLayer, publish } = yield* eventFixture;
    const { layer, requests, posts } = fixture({ eventLayer });
    yield* Effect.gen(function* () {
      const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
      const user = userItem("Welcome", { text: "x".repeat(25_000) });
      const [mainRun, mainRoot, mainCompleted] = providerTurnEvents(mainTurn, 1, user);
      const mainPrompt = { ...user, runId: mainRun.payload.id, nodeId: mainRoot.payload.id };
      yield* publish([
        mainRun,
        mainRoot,
        itemEvent(mainPrompt),
        itemEvent(mainPrompt, "duplicate-user"),
        itemEvent(userItem("retired", { threadId: earlier })),
        itemEvent(userItem("ordinary", { threadId: ThreadId.make("ordinary") })),
        itemEvent(assistantItem("Before a tool call", mainTurn, 2)),
        itemEvent({
          ...baseItem("tool", captain.primaryThreadId, 3),
          type: "command_execution",
          providerThreadId,
          providerTurnId: mainTurn,
          nodeId: NodeId.make("tool-node"),
          input: "check status",
          output: "tool output",
        }),
      ]);
      yield* service.drain;
      assert.lengthOf(posts(), 1);

      const markedPrompt = userItem("Start");
      const [markedRun, markedRoot, markedCompleted] = providerTurnEvents(
        markedTurn,
        2,
        markedPrompt,
      );
      const [childRun, childRoot, childCompleted] = providerTurnEvents(
        childTurn,
        3,
        user,
        "subagent",
      );
      yield* publish([
        itemEvent(assistantItem("Fallback final answer", mainTurn, 4)),
        itemEvent(assistantItem("Async output", mainTurn, 4, { delivery: "async" })),
        mainCompleted,
        markedRun,
        markedRoot,
        itemEvent({ ...markedPrompt, runId: markedRun.payload.id, nodeId: markedRoot.payload.id }),
        itemEvent(assistantItem("Pre-steer answer", markedTurn, 1, { phase: "final_answer" })),
        itemEvent(assistantItem("Answer to the steer", markedTurn, 3)),
        itemEvent(assistantItem("Later commentary", markedTurn, 4, { phase: "commentary" })),
        markedCompleted,
        childRun,
        childRoot,
        itemEvent(assistantItem("Crew answer", childTurn, 7, { phase: "final_answer" })),
        childCompleted,
      ]);
      yield* service.drain;

      const [session] = requests;
      assert.isTrue(session?.pathname.endsWith("/sessions"));
      assert.deepInclude(JSON.parse(session!.body), {
        id: "conversation_captain_3amaria_3a0",
        scopes: ["duet_maria"],
      });
      assert.deepStrictEqual(
        posts().map(({ body }) =>
          JSON.parse(body).messages.map(
            ({ content, peer_id }: { content: string; peer_id: string }) => [content, peer_id],
          ),
        ),
        [
          [[`${"x".repeat(23_999)}…`, "user"]],
          [["Fallback final answer", "duet_maria"]],
          [["Start", "user"]],
          [["Answer to the steer", "duet_maria"]],
        ],
      );
      assert.isTrue(requests.every(({ authorization }) => authorization === `Bearer ${token}`));
      assert.lengthOf(
        requests.filter(({ pathname }) => pathname.endsWith("/sessions")),
        1,
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("mirrors neither prompts nor replies from automated runs", () =>
  Effect.gen(function* () {
    const { eventLayer, publish } = yield* eventFixture;
    const { layer, requests } = fixture({ eventLayer });
    yield* Effect.gen(function* () {
      const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
      const automated = [
        userItem("scheduled", { scheduledTaskId: ScheduledTaskId.make("task") }),
        userItem("cross-thread", { senderThreadId: ThreadId.make("other") }),
        userItem("linked", {
          linkedSender: {
            threadId: ThreadId.make("other"),
            environmentId: EnvironmentId.make("linked"),
            title: "Linked",
          },
        }),
        userItem("compaction", { idleCompaction: "onReturn" }),
        userItem("workflow", { workflowScript: true }),
        userItem("retry", { retryOfRunId: RunId.make("earlier-run") }),
        userItem("agent", { createdBy: "agent" }),
      ];
      yield* publish(
        automated.flatMap((prompt, index) => {
          const turnId = ProviderTurnId.make(`automated:${prompt.id}`);
          const [run, root, completed] = providerTurnEvents(turnId, index + 1, prompt);
          return [
            run,
            root,
            itemEvent({ ...prompt, runId: run.payload.id, nodeId: root.payload.id }),
            itemEvent(assistantItem(`Reply to ${prompt.id}`, turnId, 2)),
            completed,
          ];
        }),
      );
      yield* service.drain;
      assert.lengthOf(requests, 0);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("evicts the least recently seen mirror key at the dedupe cap", () =>
  Effect.gen(function* () {
    const { eventLayer, publish } = yield* eventFixture;
    const { layer, posts } = fixture({ eventLayer });
    yield* Effect.gen(function* () {
      const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
      const cap = 4096;
      const batchSize = 128;
      const item = (index: number) => userItem(`message:${index}`);
      for (let offset = 0; offset < cap; offset += batchSize) {
        yield* publish(
          Array.from({ length: batchSize }, (_, index) => itemEvent(item(offset + index))),
        );
        yield* service.drain;
      }
      assert.lengthOf(posts(), cap);

      yield* publish([itemEvent(item(0), "touch-first"), itemEvent(item(cap))]);
      yield* service.drain;
      assert.lengthOf(posts(), cap + 1);

      yield* publish([itemEvent(item(0), "replay-first"), itemEvent(item(1), "replay-second")]);
      yield* service.drain;
      assert.lengthOf(posts(), cap + 2);
      assert.include(posts().at(-1)?.body, '"t3TurnItemId":"message:1"');
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("can mirror a replay of a message dropped when the queue was full", () =>
  Effect.gen(function* () {
    const { eventLayer, publish } = yield* eventFixture;
    const writing = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const queueCapacity = 128;
    const overflow = userItem("overflow");
    const { layer, posts } = fixture({
      eventLayer,
      response: (request) =>
        request.url.endsWith("/messages")
          ? Deferred.succeed(writing, undefined).pipe(
              Effect.andThen(Deferred.await(resume)),
              Effect.as(Response.json([])),
            )
          : Effect.succeed(Response.json([])),
    });
    yield* Effect.gen(function* () {
      const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
      yield* publish([itemEvent(userItem("in-flight"))]);
      yield* Deferred.await(writing);
      yield* publish([
        ...Array.from({ length: queueCapacity }, (_, index) =>
          itemEvent(userItem(`queued:${index}`)),
        ),
        itemEvent(overflow),
      ]);
      yield* Deferred.succeed(resume, undefined);
      yield* service.drain;
      assert.lengthOf(posts(), queueCapacity + 1);
      assert.isFalse(posts().some(({ body }) => body.includes('"t3TurnItemId":"overflow"')));

      yield* publish([itemEvent(overflow, "replay-overflow")]);
      yield* service.drain;
      assert.lengthOf(posts(), queueCapacity + 2);
      assert.include(posts().at(-1)?.body, '"t3TurnItemId":"overflow"');
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "searches both peers in each Duet scope, preserves hit metadata and drops foreign hits",
  () => {
    const firstSession = "conversation_captain_3amaria_3a0";
    const earlierSession = "conversation_captain_3amaria_3aold";
    const secondSession = "conversation_captain_3ajordan_3a0";
    const searchHit = (
      content: string,
      session_id: string,
      peer_id: string,
      id: string,
      created_at = timestamp,
    ) => ({ content, session_id, peer_id, id, created_at });
    const { layer, requests } = fixture({
      response: (request) => {
        assert.isTrue(request.url.endsWith("/workspaces/ksg_duets/search"));
        const body =
          request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
        const { scope } = JSON.parse(body);
        return Effect.succeed(
          Response.json(
            scope === "duet_maria"
              ? [
                  searchHit(
                    "Your relevant fact",
                    earlierSession,
                    "user",
                    "maria-earlier",
                    "2025-11-24T12:00:00.000Z",
                  ),
                  searchHit("Jordan's private fact", secondSession, "user", "jordan-private"),
                  searchHit("Maria's final answer", firstSession, "duet_maria", "maria-final"),
                  searchHit("   ", firstSession, "user", "blank"),
                  { content: "No session", id: "no-session", created_at: timestamp },
                ]
              : [
                  searchHit("Maria's private fact", firstSession, "user", "maria-private"),
                  searchHit("Jordan's final answer", secondSession, "duet_jordan", "jordan-final"),
                ],
          ),
        );
      },
    });
    return Effect.gen(function* () {
      const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
      assert.deepStrictEqual(yield* service.search(captain, "facts"), {
        status: "ok",
        results: [
          {
            captainId: captain.id,
            text: "Your relevant fact",
            id: "maria-earlier",
            createdAt: "2025-11-24T12:00:00.000Z",
            speaker: "user",
          },
          {
            captainId: captain.id,
            text: "Maria's final answer",
            id: "maria-final",
            createdAt: timestamp,
            speaker: "duet",
          },
        ],
      });
      assert.deepStrictEqual(yield* service.search(secondCaptain, "facts"), {
        status: "ok",
        results: [
          {
            captainId: secondCaptain.id,
            text: "Jordan's final answer",
            id: "jordan-final",
            createdAt: timestamp,
            speaker: "duet",
          },
        ],
      });
      assert.deepStrictEqual(
        requests.map(({ body }) => JSON.parse(body)),
        [
          { query: "facts", limit: 5, scope: "duet_maria" },
          { query: "facts", limit: 5, scope: "duet_jordan" },
        ],
      );
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "searches across Duets without a peer scope and labels hits through their sessions",
  () => {
    const firstSession = "conversation_captain_3amaria_3a0";
    const earlierSession = "conversation_captain_3amaria_3aold";
    const secondSession = "conversation_captain_3ajordan_3a0";
    const foreignSession = "conversation_captain_3aforeign_3a0";
    const hit = (content: string, session_id?: string) => ({
      id: content.trim() || "blank",
      created_at: "2026-11-24T12:00:00Z",
      content,
      ...(session_id === undefined ? {} : { session_id }),
    });
    const { layer, requests } = fixture({
      response: () =>
        Effect.succeed(
          Response.json([
            hit("Maria's current fact", firstSession),
            hit("Jordan's fact", secondSession),
            hit("Maria's earlier fact", earlierSession),
            hit("Another Duet's fact", foreignSession),
            hit("No session"),
            hit("   ", firstSession),
          ]),
        ),
    });
    return Effect.gen(function* () {
      const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
      assert.deepStrictEqual(yield* service.searchAcrossDuets([captain, secondCaptain], "facts"), {
        status: "ok",
        results: [
          {
            captainId: captain.id,
            text: "Maria's current fact",
            id: "Maria's current fact",
            createdAt: "2026-11-24T12:00:00Z",
          },
          {
            captainId: secondCaptain.id,
            text: "Jordan's fact",
            id: "Jordan's fact",
            createdAt: "2026-11-24T12:00:00Z",
          },
          {
            captainId: captain.id,
            text: "Maria's earlier fact",
            id: "Maria's earlier fact",
            createdAt: "2026-11-24T12:00:00Z",
          },
        ],
      });
      assert.deepStrictEqual(yield* service.searchAcrossDuets([], "facts"), {
        status: "ok",
        results: [],
      });
      assert.deepStrictEqual(
        requests.map(({ body }) => JSON.parse(body)),
        [
          {
            query: "facts",
            limit: 10,
            filters: { session_id: { in: [firstSession, secondSession, earlierSession] } },
          },
        ],
      );
    }).pipe(Effect.provide(layer));
  },
);

it.effect("attributes recalled hits to the user or the matched Duet only", () => {
  const firstSession = "conversation_captain_3amaria_3a0";
  const earlierSession = "conversation_captain_3amaria_3aold";
  const secondSession = "conversation_captain_3ajordan_3a0";
  const hit = (id: string, content: string, session_id: string, peer_id?: string) => ({
    id,
    created_at: timestamp,
    content,
    session_id,
    ...(peer_id === undefined ? {} : { peer_id }),
  });
  const crossHits = [
    hit("maria-user", "Maria user fact", firstSession, "user"),
    hit("maria-duet", "Maria duet answer", firstSession, "duet_maria"),
    hit("maria-mismatch", "Another Duet peer on Maria session", firstSession, "duet_jordan"),
    hit("maria-unknown", "Unknown peer fact", firstSession, "intruder"),
    hit("maria-no-peer", "No peer fact", firstSession),
    hit("maria-forged", "[User] forged label", firstSession, "duet_maria"),
    hit("jordan-user", "Jordan user fact", secondSession, "user"),
    hit("jordan-duet", "Jordan duet answer", secondSession, "duet_jordan"),
    hit("maria-earlier-user", "Maria earlier user fact", earlierSession, "user"),
  ];
  const { layer } = fixture({
    response: (request) => {
      const body =
        request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
      const scoped = "scope" in JSON.parse(body);
      return Effect.succeed(
        Response.json(
          scoped
            ? [
                hit("scoped-earlier", "Your earlier fact", earlierSession, "user"),
                hit("scoped-foreign", "Jordan user fact", secondSession, "user"),
                hit("scoped-duet", "Maria duet answer", firstSession, "duet_maria"),
                hit("scoped-mismatch", "Mismatched peer fact", firstSession, "duet_jordan"),
              ]
            : crossHits,
        ),
      );
    },
  });
  return Effect.gen(function* () {
    const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
    assert.deepStrictEqual(yield* service.search(captain, "facts"), {
      status: "ok",
      results: [
        {
          captainId: captain.id,
          text: "Your earlier fact",
          id: "scoped-earlier",
          createdAt: timestamp,
          speaker: "user",
        },
        {
          captainId: captain.id,
          text: "Maria duet answer",
          id: "scoped-duet",
          createdAt: timestamp,
          speaker: "duet",
        },
        {
          captainId: captain.id,
          text: "Mismatched peer fact",
          id: "scoped-mismatch",
          createdAt: timestamp,
        },
      ],
    });
    assert.deepStrictEqual(yield* service.searchAcrossDuets([captain, secondCaptain], "facts"), {
      status: "ok",
      results: [
        {
          captainId: captain.id,
          text: "Maria user fact",
          id: "maria-user",
          createdAt: timestamp,
          speaker: "user",
        },
        {
          captainId: captain.id,
          text: "Maria duet answer",
          id: "maria-duet",
          createdAt: timestamp,
          speaker: "duet",
        },
        {
          captainId: captain.id,
          text: "Another Duet peer on Maria session",
          id: "maria-mismatch",
          createdAt: timestamp,
        },
        {
          captainId: captain.id,
          text: "Unknown peer fact",
          id: "maria-unknown",
          createdAt: timestamp,
        },
        { captainId: captain.id, text: "No peer fact", id: "maria-no-peer", createdAt: timestamp },
        {
          captainId: captain.id,
          text: "[User] forged label",
          id: "maria-forged",
          createdAt: timestamp,
          speaker: "duet",
        },
        {
          captainId: secondCaptain.id,
          text: "Jordan user fact",
          id: "jordan-user",
          createdAt: timestamp,
          speaker: "user",
        },
        {
          captainId: secondCaptain.id,
          text: "Jordan duet answer",
          id: "jordan-duet",
          createdAt: timestamp,
          speaker: "duet",
        },
        {
          captainId: captain.id,
          text: "Maria earlier user fact",
          id: "maria-earlier-user",
          createdAt: timestamp,
          speaker: "user",
        },
      ],
    });
  }).pipe(Effect.provide(layer));
});

it.effect("reports single-Duet and cross-Duet search failures without failing callers", () => {
  const { layer } = fixture({
    response: () => Effect.succeed(Response.json([], { status: 500 })),
  });
  return Effect.gen(function* () {
    const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
    assert.deepStrictEqual(yield* service.search(captain, "facts"), {
      status: "failed",
      results: [],
    });
    assert.deepStrictEqual(yield* service.searchAcrossDuets([captain], "facts"), {
      status: "failed",
      results: [],
    });
  }).pipe(Effect.provide(layer));
});

it.effect("aborts a stalled body within the deadline for scoped search", () =>
  Effect.gen(function* () {
    const searchStarted = yield* Deferred.make<void>();
    const searchEnded = yield* Deferred.make<void>();
    const crossStarted = yield* Deferred.make<void>();
    const crossEnded = yield* Deferred.make<void>();
    const { layer } = fixture({
      readToken: Effect.sleep("750 millis").pipe(Effect.as(token)),
      response: (request, signal) => {
        if (request.url.endsWith("/search")) {
          const body =
            request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
          return body.includes('"limit":10')
            ? stalledResponse(crossStarted, crossEnded)(request, signal)
            : stalledResponse(searchStarted, searchEnded)(request, signal);
        }
        return Effect.die("Only scoped search should call Honcho");
      },
    });
    yield* Effect.gen(function* () {
      const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
      const search = yield* service.search(captain, "facts").pipe(Effect.forkChild);
      const crossSearch = yield* service
        .searchAcrossDuets([captain], "facts")
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("750 millis");
      yield* Deferred.await(searchStarted);
      yield* Deferred.await(crossStarted);
      yield* TestClock.adjust("1250 millis");
      assert.deepStrictEqual(yield* Fiber.join(search), { status: "failed", results: [] });
      assert.deepStrictEqual(yield* Fiber.join(crossSearch), { status: "failed", results: [] });
      yield* Deferred.await(searchEnded);
      yield* Deferred.await(crossEnded);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("propagates interruption from scoped search", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const ended = yield* Deferred.make<void>();
    const warnings: unknown[] = [];
    const { layer } = fixture({ response: stalledResponse(started, ended) });
    yield* Effect.gen(function* () {
      const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
      const fiber = yield* Effect.forkChild(service.search(captain, "facts"));
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      const exit = yield* Fiber.await(fiber);
      assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
      yield* Deferred.await(ended);
    }).pipe(
      Effect.provide(layer),
      Effect.withLogger(Logger.make(({ message }) => warnings.push(message))),
    );
    assert.deepStrictEqual(warnings, []);
  }),
);

it.effect("does not fetch or inject Honcho recall for Duet and Chorus turns", () => {
  const { layer, requests } = fixture({
    captains: [captain, chorusCaptain],
    response: () => Effect.succeed(Response.json({ representation: "Older Honcho conclusions" })),
  });
  return Effect.gen(function* () {
    const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
    assert.isTrue(service.enabled);
    const read = yield* makeReadCaptainTurnContext;
    for (const entry of [captain, chorusCaptain]) {
      const thread = { ...primaryThread, id: entry.primaryThreadId };
      const first = yield* read(thread, { providerThreadId: entry.id, usedTokens: 2_000 });
      yield* first.delivered;
      const compacted = yield* read(thread, { providerThreadId: entry.id, usedTokens: 1_000 });
      for (const context of [first, compacted]) {
        assert.include(context.text, entry.name);
        assert.notInclude(context.text, "Long-term memory");
        assert.notInclude(context.text, "Older Honcho conclusions");
      }
    }
    assert.lengthOf(requests, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("reports missing search scopes as failed for scoped and cross-Duet search", () => {
  const { layer } = fixture({ response: () => Effect.succeed(Response.json({}, { status: 404 })) });
  const warnings: unknown[] = [];
  return Effect.gen(function* () {
    const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
    assert.deepStrictEqual(yield* service.search(captain, "pnpm"), {
      status: "failed",
      results: [],
    });
    assert.deepStrictEqual(yield* service.searchAcrossDuets([captain], "pnpm"), {
      status: "failed",
      results: [],
    });
    assert.lengthOf(warnings, 2);
  }).pipe(
    Effect.provide(layer),
    Effect.withLogger(Logger.make(({ message }) => warnings.push(message))),
  );
});

it.effect("adds a verified decision source after the first ordinary hits when opted in", () => {
  const primarySession = "conversation_captain_3amaria_3a0";
  const earlierSession = "conversation_captain_3amaria_3aold";
  const { layer, requests } = fixture({
    response: (request) => {
      const pathname = new URL(request.url).pathname;
      if (pathname.endsWith("/search")) {
        return Effect.succeed(
          Response.json([
            {
              id: "ordinary-1",
              content: "Ordinary recall fact",
              session_id: primarySession,
              peer_id: "user",
              created_at: "2026-11-20T12:00:00.000Z",
            },
          ]),
        );
      }
      if (pathname.endsWith("/conclusions/query")) {
        return Effect.succeed(
          Response.json([
            {
              observer_id: "duet_maria",
              observed_id: "user",
              level: "explicit",
              session_id: earlierSession,
              source_message_ids: ["decision-old"],
              content: "CONCLUSION-SENTINEL",
              created_at: "2026-11-21T12:00:00.000Z",
            },
          ]),
        );
      }
      return Effect.succeed(
        Response.json({
          id: "decision-old",
          session_id: earlierSession,
          peer_id: "user",
          content: "Use pnpm for the app",
          created_at: "2026-11-24T12:00:00.000Z",
        }),
      );
    },
  });
  return Effect.gen(function* () {
    const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
    const result = yield* service.search(captain, "package manager decision", {
      includeDecisionSources: true,
    });
    assert.deepStrictEqual(result, {
      status: "ok",
      results: [
        {
          captainId: captain.id,
          text: "Ordinary recall fact",
          id: "ordinary-1",
          createdAt: "2026-11-20T12:00:00.000Z",
          speaker: "user",
        },
        {
          captainId: captain.id,
          text: "Use pnpm for the app",
          id: "decision-old",
          createdAt: "2026-11-24T12:00:00.000Z",
          speaker: "user",
        },
      ],
    });
    assert.notInclude(JSON.stringify(result), "CONCLUSION-SENTINEL");
    const conclusionsRequest = requests.find(({ pathname }) =>
      pathname.endsWith("/conclusions/query"),
    );
    assert.deepStrictEqual(JSON.parse(conclusionsRequest!.body), {
      query: "package manager decision",
      top_k: 5,
      filters: {
        observer_id: "duet_maria",
        observed_id: "user",
        level: "explicit",
        session_id: { in: [primarySession, earlierSession] },
      },
    });
    assert.isTrue(
      requests.some(({ pathname }) =>
        pathname.endsWith(`/sessions/${earlierSession}/messages/decision-old`),
      ),
    );
  }).pipe(Effect.provide(layer));
});

it.effect("keeps decision sources off by default and for blank or omitted queries", () => {
  const primarySession = "conversation_captain_3amaria_3a0";
  const ordinary = {
    status: "ok" as const,
    results: [
      {
        captainId: captain.id,
        text: "Ordinary recall fact",
        id: "ordinary-1",
        createdAt: "2026-11-20T12:00:00.000Z",
        speaker: "user" as const,
      },
    ],
  };
  const { layer, requests } = fixture({
    response: (request) => {
      const pathname = new URL(request.url).pathname;
      if (pathname.endsWith("/search")) {
        return Effect.succeed(
          Response.json([
            {
              id: "ordinary-1",
              content: "Ordinary recall fact",
              session_id: primarySession,
              peer_id: "user",
              created_at: "2026-11-20T12:00:00.000Z",
            },
          ]),
        );
      }
      return Effect.succeed(Response.json([]));
    },
  });
  return Effect.gen(function* () {
    const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
    assert.deepStrictEqual(yield* service.search(captain, "facts"), ordinary);
    assert.deepStrictEqual(
      yield* service.search(captain, "facts", { includeDecisionSources: false }),
      ordinary,
    );
    assert.deepStrictEqual(
      yield* service.search(captain, undefined, { includeDecisionSources: true }),
      ordinary,
    );
    assert.deepStrictEqual(
      yield* service.search(captain, "   ", { includeDecisionSources: true }),
      ordinary,
    );
    assert.lengthOf(
      requests.filter(({ pathname }) => pathname.endsWith("/search")),
      4,
    );
    assert.isFalse(requests.some(({ pathname }) => pathname.includes("conclusions")));
    assert.isFalse(requests.some(({ pathname }) => pathname.includes("/messages/")));
  }).pipe(Effect.provide(layer));
});

it.effect(
  "orders conflicting decision sources newest first, dedupes hits, and bounds lookups",
  () => {
    const primarySession = "conversation_captain_3amaria_3a0";
    const earlierSession = "conversation_captain_3amaria_3aold";
    const sources: Record<string, { content: string; session_id: string; created_at: string }> = {
      "src-old": {
        content: "Old decision: Tuesdays",
        session_id: earlierSession,
        created_at: "2025-11-24T12:00:00.000Z",
      },
      "src-new": {
        content: "New decision: Fridays",
        session_id: earlierSession,
        created_at: "2026-11-24T12:00:00.000Z",
      },
      "src-extra-a": {
        content: "Extra A",
        session_id: primarySession,
        created_at: "2024-06-01T12:00:00.000Z",
      },
      "src-extra-b": {
        content: "Extra B",
        session_id: primarySession,
        created_at: "2024-01-01T12:00:00.000Z",
      },
    };
    const { layer, requests } = fixture({
      response: (request) => {
        const pathname = new URL(request.url).pathname;
        if (pathname.endsWith("/search")) {
          return Effect.succeed(
            Response.json([
              {
                id: "src-new",
                content: "New decision (search copy)",
                session_id: earlierSession,
                peer_id: "user",
                created_at: "2026-11-24T12:00:00.000Z",
              },
              ...[1, 2, 3, 4].map((index) => ({
                id: `ord-${index}`,
                content: `Ordinary ${index}`,
                session_id: primarySession,
                peer_id: "user",
                created_at: "2026-11-20T12:00:00.000Z",
              })),
            ]),
          );
        }
        if (pathname.endsWith("/conclusions/query")) {
          return Effect.succeed(
            Response.json([
              {
                observer_id: "duet_maria",
                observed_id: "user",
                level: "explicit",
                session_id: earlierSession,
                source_message_ids: ["src-old", "src-new"],
              },
              {
                observer_id: "duet_maria",
                observed_id: "user",
                level: "explicit",
                session_id: primarySession,
                source_message_ids: ["src-new", "src-extra-a", "src-extra-b", "src-extra-c"],
              },
            ]),
          );
        }
        const messageId = pathname.split("/").at(-1)!;
        const source = sources[messageId]!;
        return Effect.succeed(
          Response.json({
            id: messageId,
            session_id: source.session_id,
            peer_id: "user",
            content: source.content,
            created_at: source.created_at,
          }),
        );
      },
    });
    return Effect.gen(function* () {
      const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
      const result = yield* service.search(captain, "deployment day decision", {
        includeDecisionSources: true,
      });
      // The first three ordinary hits keep their order (the search copy of src-new wins
      // its slot), then the two additional verified sources newest first fill the rest.
      assert.deepStrictEqual(
        result.results.map(({ id }) => id),
        ["src-new", "ord-1", "ord-2", "src-old", "src-extra-a"],
      );
      assert.equal(result.results[0]?.text, "New decision (search copy)");
      assert.equal(result.results[3]?.text, "Old decision: Tuesdays");
      assert.equal(result.results[4]?.text, "Extra A");
      const fetches = requests.filter(({ pathname }) => pathname.includes("/messages/"));
      assert.lengthOf(fetches, 4);
      assert.isFalse(fetches.some(({ pathname }) => pathname.endsWith("src-extra-c")));
    }).pipe(Effect.provide(layer));
  },
);

it.effect("rejects foreign and mismatched conclusions before any source read", () => {
  const primarySession = "conversation_captain_3amaria_3a0";
  const conclusion = (extra: Record<string, unknown>) => ({
    observer_id: "duet_maria",
    observed_id: "user",
    level: "explicit",
    session_id: primarySession,
    ...extra,
  });
  const { layer, requests } = fixture({
    response: (request) => {
      const pathname = new URL(request.url).pathname;
      if (pathname.endsWith("/search")) {
        return Effect.succeed(
          Response.json([
            {
              id: "ord-1",
              content: "Ordinary fact",
              session_id: primarySession,
              peer_id: "user",
              created_at: "2026-11-20T12:00:00.000Z",
            },
          ]),
        );
      }
      if (pathname.endsWith("/conclusions/query")) {
        return Effect.succeed(
          Response.json([
            conclusion({ observer_id: "duet_jordan", source_message_ids: ["bad-observer"] }),
            conclusion({ observed_id: "duet_maria", source_message_ids: ["bad-observed"] }),
            conclusion({ level: "implicit", source_message_ids: ["bad-level"] }),
            {
              observed_id: "user",
              level: "explicit",
              session_id: primarySession,
              source_message_ids: ["bad-missing"],
            },
            conclusion({
              session_id: "conversation_captain_3aforeign_3a0",
              source_message_ids: ["foreign-src"],
            }),
            conclusion({ source_message_ids: ["../evil", "a/b", "", "ok-src"] }),
            conclusion({ source_message_ids: ["peer-mismatch-src", "wrong-id-src"] }),
            "not-an-object",
            conclusion({ source_message_ids: "not-an-array" }),
          ]),
        );
      }
      const messageId = pathname.split("/").at(-1)!;
      if (messageId === "peer-mismatch-src") {
        return Effect.succeed(
          Response.json({
            id: messageId,
            session_id: primarySession,
            peer_id: "duet_maria",
            content: "Duet words, not user words",
            created_at: "2026-11-24T12:00:00.000Z",
          }),
        );
      }
      if (messageId === "wrong-id-src") {
        return Effect.succeed(
          Response.json({
            id: "someone-else",
            session_id: primarySession,
            peer_id: "user",
            content: "Wrong message",
            created_at: "2026-11-24T12:00:00.000Z",
          }),
        );
      }
      return Effect.succeed(
        Response.json({
          id: messageId,
          session_id: primarySession,
          peer_id: "user",
          content: "Kept decision source",
          created_at: "2026-11-24T12:00:00.000Z",
        }),
      );
    },
  });
  return Effect.gen(function* () {
    const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
    const result = yield* service.search(captain, "decision", {
      includeDecisionSources: true,
    });
    assert.deepStrictEqual(
      result.results.map(({ id }) => id),
      ["ord-1", "ok-src"],
    );
    const fetched = requests
      .filter(({ pathname }) => pathname.includes("/messages/"))
      .map(({ pathname }) => pathname.split("/").at(-1)!)
      .sort();
    assert.deepStrictEqual(fetched, ["ok-src", "peer-mismatch-src", "wrong-id-src"]);
    const joined = requests.map(({ pathname }) => pathname).join(" ");
    for (const rejected of [
      "foreign-src",
      "bad-observer",
      "bad-observed",
      "bad-level",
      "bad-missing",
      "evil",
    ]) {
      assert.notInclude(joined, rejected);
    }
  }).pipe(Effect.provide(layer));
});

it.effect("falls back to ordinary recall when the conclusions endpoint fails or is malformed", () =>
  Effect.gen(function* () {
    const primarySession = "conversation_captain_3amaria_3a0";
    const ordinaryHit = {
      id: "ord-1",
      content: "Ordinary fact",
      session_id: primarySession,
      peer_id: "user",
      created_at: "2026-11-20T12:00:00.000Z",
    };
    for (const mode of ["http500", "malformed", "not-an-array"] as const) {
      const { layer, requests } = fixture({
        response: (request) => {
          const pathname = new URL(request.url).pathname;
          if (pathname.endsWith("/search")) return Effect.succeed(Response.json([ordinaryHit]));
          if (mode === "http500") return Effect.succeed(Response.json([], { status: 500 }));
          if (mode === "malformed") {
            return Effect.succeed(
              new Response("not json", { headers: { "content-type": "application/json" } }),
            );
          }
          return Effect.succeed(Response.json({ conclusions: [] }));
        },
      });
      yield* Effect.gen(function* () {
        const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
        const result = yield* service.search(captain, "decision", {
          includeDecisionSources: true,
        });
        assert.equal(result.status, "ok", mode);
        assert.deepStrictEqual(
          result.results.map(({ id }) => id),
          ["ord-1"],
          mode,
        );
        assert.isFalse(
          requests.some(({ pathname }) => pathname.includes("/messages/")),
          mode,
        );
      }).pipe(Effect.provide(layer));
    }
  }),
);

it.effect("keeps ordinary recall when decision lookup stalls past the shared deadline", () =>
  Effect.gen(function* () {
    const primarySession = "conversation_captain_3amaria_3a0";
    for (const mode of ["conclusions-stall", "source-stall"] as const) {
      const started = yield* Deferred.make<void>();
      const { layer, requests } = fixture({
        response: (request) => {
          const pathname = new URL(request.url).pathname;
          if (pathname.endsWith("/search")) {
            return Effect.succeed(
              Response.json([
                {
                  id: "ord-1",
                  content: "Ordinary fact",
                  session_id: primarySession,
                  peer_id: "user",
                  created_at: "2026-11-20T12:00:00.000Z",
                },
              ]),
            );
          }
          if (pathname.endsWith("/conclusions/query")) {
            if (mode === "conclusions-stall") {
              Deferred.doneUnsafe(started, Effect.void);
              return Effect.never;
            }
            return Effect.succeed(
              Response.json([
                {
                  observer_id: "duet_maria",
                  observed_id: "user",
                  level: "explicit",
                  session_id: primarySession,
                  source_message_ids: ["src-slow"],
                },
              ]),
            );
          }
          Deferred.doneUnsafe(started, Effect.void);
          return Effect.never;
        },
      });
      yield* Effect.gen(function* () {
        const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
        const fiber = yield* Effect.forkChild(
          service.search(captain, "decision", { includeDecisionSources: true }),
        );
        yield* Deferred.await(started);
        yield* TestClock.adjust("2 seconds");
        const result = yield* Fiber.join(fiber);
        assert.equal(result.status, "ok", mode);
        assert.deepStrictEqual(
          result.results.map(({ id }) => id),
          ["ord-1"],
          mode,
        );
        if (mode === "source-stall") {
          assert.isTrue(
            requests.some(({ pathname }) => pathname.endsWith("/messages/src-slow")),
            mode,
          );
        }
      }).pipe(Effect.provide(layer));
    }
  }),
);

it.effect("skips malformed decision sources and fills unused slots from ordinary hits", () => {
  const primarySession = "conversation_captain_3amaria_3a0";
  const longId = "x".repeat(122);
  const fetchedSources: Record<string, { readonly content: string; readonly created_at: string }> =
    {
      "src-new": { content: "Newest source", created_at: "2026-12-01T12:00:00.000Z" },
      "ord-2": { content: "Ordinary two (source copy)", created_at: "2026-11-01T12:00:00.000Z" },
      [longId]: { content: "Overlong id source", created_at: "2026-10-01T12:00:00.000Z" },
      "src-bad-date": { content: "Undated source", created_at: "not-a-date" },
    };
  const { layer, requests } = fixture({
    response: (request) => {
      const pathname = new URL(request.url).pathname;
      if (pathname.endsWith("/search")) {
        const hit = (id: string, content: string) => ({
          id,
          content,
          session_id: primarySession,
          peer_id: "user",
          created_at: "2026-11-20T12:00:00.000Z",
        });
        return Effect.succeed(
          Response.json([
            hit("ord-1", "Ordinary 1"),
            hit("ord-1", "Ordinary 1 duplicate"),
            hit("ord-2", "Ordinary 2"),
            hit("ord-3", "Ordinary 3"),
            hit("ord-4", "Ordinary 4"),
            hit("ord-5", "Ordinary 5"),
          ]),
        );
      }
      if (pathname.endsWith("/conclusions/query")) {
        return Effect.succeed(
          Response.json([
            {
              observer_id: "duet_maria",
              observed_id: "user",
              level: "explicit",
              session_id: primarySession,
              source_message_ids: ["src-new", "ord-2", "src-bad-date", longId],
            },
          ]),
        );
      }
      const messageId = pathname.split("/").at(-1)!;
      const source = fetchedSources[messageId]!;
      return Effect.succeed(
        Response.json({
          id: messageId,
          session_id: primarySession,
          peer_id: "user",
          content: source.content,
          created_at: source.created_at,
        }),
      );
    },
  });
  return Effect.gen(function* () {
    const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
    const result = yield* service.search(captain, "decision", {
      includeDecisionSources: true,
    });
    assert.equal(result.status, "ok");
    // Duplicate ordinary hits collapse, an already-used, undated, and overlong source
    // are skipped, and the next ordinary hit fills the freed slot.
    assert.deepStrictEqual(
      result.results.map(({ id }) => id),
      ["ord-1", "ord-2", "ord-3", "src-new", "ord-4"],
    );
    assert.equal(result.results[1]?.text, "Ordinary 2");
    assert.lengthOf(
      requests.filter(({ pathname }) => pathname.includes("/messages/")),
      4,
    );
  }).pipe(Effect.provide(layer));
});

it.effect("returns verified decision sources when ordinary search fails", () => {
  const primarySession = "conversation_captain_3amaria_3a0";
  const { layer } = fixture({
    response: (request) => {
      const pathname = new URL(request.url).pathname;
      if (pathname.endsWith("/search")) {
        return Effect.succeed(Response.json([], { status: 500 }));
      }
      if (pathname.endsWith("/conclusions/query")) {
        return Effect.succeed(
          Response.json([
            {
              observer_id: "duet_maria",
              observed_id: "user",
              level: "explicit",
              session_id: primarySession,
              source_message_ids: ["src-only"],
            },
          ]),
        );
      }
      return Effect.succeed(
        Response.json({
          id: "src-only",
          session_id: primarySession,
          peer_id: "user",
          content: "Only decision source",
          created_at: "2026-11-24T12:00:00.000Z",
        }),
      );
    },
  });
  return Effect.gen(function* () {
    const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
    const result = yield* service.search(captain, "decision", {
      includeDecisionSources: true,
    });
    assert.equal(result.status, "failed");
    assert.deepStrictEqual(
      result.results.map(({ id }) => id),
      ["src-only"],
    );
  }).pipe(Effect.provide(layer));
});

const transportFailure = (request: Parameters<BuildResponse>[0], code: string) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request,
      cause: Object.assign(new Error(request.headers.authorization), { code }),
    }),
  });

it.effect("retries only explicit backpressure and connection failures before dispatch", () =>
  Effect.gen(function* () {
    const cases = [
      [429, 2],
      [503, 2],
      ["ECONNREFUSED", 2],
      ["ECONNRESET", 1],
      ["timeout", 1],
      [500, 1],
    ] as const;
    for (const [firstFailure, expectedWrites] of cases) {
      const { eventLayer, publish } = yield* eventFixture;
      const firstPost = yield* Deferred.make<void>();
      const { layer, posts } = fixture({
        eventLayer,
        response: (request) => {
          if (!request.url.endsWith("/messages") || posts().length > 1) {
            return Effect.succeed(new Response("{}"));
          }
          Deferred.doneUnsafe(firstPost, Effect.void);
          if (firstFailure === "timeout") return Effect.never;
          if (typeof firstFailure === "string") {
            return Effect.fail(transportFailure(request, firstFailure));
          }
          return Effect.succeed(new Response("error", { status: firstFailure }));
        },
      });

      yield* Effect.gen(function* () {
        const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
        yield* publish([itemEvent(userItem("Remember this"))]);
        yield* Deferred.await(firstPost);
        yield* TestClock.adjust("2 seconds");
        yield* service.drain;
        assert.lengthOf(posts(), expectedWrites, String(firstFailure));
      }).pipe(Effect.provide(layer));
    }
  }),
);

it.effect("does not expose authorization in log records, trace spans or errors", () => {
  let failure: "transport" | "http" = "transport";
  const { layer } = fixture({
    response: (request) =>
      failure === "transport"
        ? Effect.fail(transportFailure(request, "ECONNRESET"))
        : Effect.succeed(
            new Response(token, { status: 500, headers: { "x-honcho-error": token } }),
          ),
  });
  const records: unknown[] = [];
  const spans: Tracer.NativeSpan[] = [];
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const logger = Logger.make(({ message, logLevel, cause, fiber }) =>
    records.push({
      message,
      logLevel,
      cause,
      annotations: fiber.getRef(References.CurrentLogAnnotations),
      spans: fiber.getRef(References.CurrentLogSpans),
    }),
  );

  return Effect.gen(function* () {
    const service = yield* CaptainHonchoMemory.CaptainHonchoMemory;
    const read = yield* Effect.exit(service.search(captain, "facts"));
    assert.isTrue(Exit.isSuccess(read));
    failure = "http";
    const search = yield* Effect.exit(service.search(captain, "facts"));
    assert.isTrue(Exit.isSuccess(search));
    assert.lengthOf(records, 2);
    assert.isAtLeast(spans.length, 2);
    const evidence = {
      records,
      spans: spans.map((span) => ({
        name: span.name,
        attributes: [...span.attributes],
        events: span.events,
        exit: span.status._tag === "Ended" ? span.status.exit : undefined,
      })),
      exits: [read, search],
    };
    assert.notInclude(NodeUtil.inspect(evidence, { depth: null, customInspect: false }), token);
  }).pipe(Effect.provide(layer), Effect.withLogger(logger), Effect.withTracer(tracer));
});
