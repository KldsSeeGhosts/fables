import {
  CommandId,
  SoloDecisionInput,
  type SoloDecisionResult,
  OrchestrationV2GetTurnItemResult,
  OrchestrationV2RpcSchemas,
  PEER_LINK_THREAD_PENDING_REQUESTS_ROUTE,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadStreamItem,
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
  PEER_LINK_THREAD_STREAM_ROUTE,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import {
  CanApproveSourceControl,
  SOURCE_CONTROL_APPROVAL_DENIED,
} from "../orchestration-v2/Orchestrator.ts";
import * as Result from "effect/Result";
import { eventStreamResponse } from "../eventStreamResponse.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { subscribeOrchestrationV2Thread } from "../ws.ts";

/** How soon an open stream ends after its link is revoked here. */
const ACCESS_RECHECK_INTERVAL = Duration.seconds(30);
const NO_STORE = { "cache-control": "no-store" };

// The owner's thread types hold DateTime values; the JSON codec writes them as strings.
const encodeStreamItem = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(OrchestrationV2ThreadStreamItem)),
);
const encodePendingRequests = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.toCodecJson(OrchestrationV2RpcSchemas.subscribePendingRequests.output),
  ),
);
const encodeHistoryPage = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage));
const encodeItem = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2GetTurnItemResult));

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/**
 * Admits a peer link's session, as `/mcp` does: no browser origin, the link's own bearer, and no
 * managed policy turning links off here. Every access level may read, as each reads through `/mcp`.
 */
const admitLink = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  // Verifying renews the link's session, as each `/mcp` call does.
  const verify = auth.authenticateMcpClient(request).pipe(Effect.option);
  const client = yield* verify;
  if (client._tag === "None") return refusal(401, "unauthorized");
  if (!client.value.peerLink) return refusal(403, "not_a_link_session");
  if (settings.managedPolicy?.limits?.linkedEnvironments === false) {
    return refusal(403, "linked_environments_off");
  }
  const params = new URLSearchParams(request.url.split("?", 2)[1] ?? "");
  const threadId = params.get("thread");
  if (!threadId) return refusal(400, "invalid_request");
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads.getThreadShell(ThreadId.make(threadId)).pipe(Effect.option);
  if (shell._tag === "None") return refusal(500, "thread_read_failed");
  if (shell.value === null || shell.value.deletedAt !== null) {
    return refusal(404, "thread_not_found");
  }
  return {
    threadId: shell.value.id,
    canApproveSourceControl: client.value.canApproveSourceControl === true,
    mayAnswer:
      client.value.access === "full-access" &&
      client.value.peerEnvironmentId !== undefined &&
      shell.value.delegatedFrom?.environmentId === client.value.peerEnvironmentId &&
      shell.value.linkOrigin?.sessionId === client.value.sessionId &&
      shell.value.linkOrigin.access === "full-access" &&
      !shell.value.linkOrigin.adopted,
    params,
    linkExpiresAt: client.value.linkExpiresAt,
    /** Completes once the link's session no longer admits it. */
    revoked: verify.pipe(
      Effect.repeat({
        schedule: Schedule.spaced(ACCESS_RECHECK_INTERVAL),
        until: (current) => current._tag === "None",
      }),
    ),
  };
});

const withLinkExpiry = (
  response: HttpServerResponse.HttpServerResponse,
  linkExpiresAt: DateTime.Utc | undefined,
) =>
  linkExpiresAt === undefined
    ? response
    : HttpServerResponse.setHeader(
        response,
        McpInvocationContext.LINK_EXPIRES_AT_HEADER,
        DateTime.formatIso(linkExpiresAt),
      );

// The owner's thread subscription with a bounded snapshot: the same items, in the same order.
const streamRoute = HttpRouter.add(
  "GET",
  PEER_LINK_THREAD_STREAM_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const items = yield* subscribeOrchestrationV2Thread({
      threadId: admitted.threadId,
      acceptBoundedSnapshot: true,
      ...(admitted.params.get("compactTurnItems") === "1" ? { acceptCompactTurnItems: true } : {}),
      ...(admitted.params.get("dedupeBodies") === "1" ? { acceptDedupedBodies: true } : {}),
      ...(admitted.params.get("compactIds") === "1" ? { acceptCompactIds: true } : {}),
    }).pipe(Effect.option);
    if (items._tag === "None") return refusal(500, "thread_read_failed");
    return withLinkExpiry(
      eventStreamResponse(
        items.value.pipe(
          // A failed read closes the response; the linking environment reports it and reconnects.
          Stream.catchCause(() => Stream.empty),
          Stream.interruptWhen(admitted.revoked),
        ),
        encodeStreamItem,
      ),
      admitted.linkExpiresAt,
    );
  }),
);

const pendingRequestsRoute = HttpRouter.add(
  "GET",
  PEER_LINK_THREAD_PENDING_REQUESTS_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
    return withLinkExpiry(
      eventStreamResponse(
        threads.watchPendingRequests(admitted.threadId, environmentId).pipe(
          Stream.map((snapshot) =>
            admitted.mayAnswer ? snapshot : { ...snapshot, decisions: [] },
          ),
          Stream.catchCause(() => Stream.empty),
          Stream.interruptWhen(admitted.revoked),
        ),
        encodePendingRequests,
      ),
      admitted.linkExpiresAt,
    );
  }),
);

const decodeAnswer = Schema.decodeUnknownEffect(
  Schema.Struct({
    input: SoloDecisionInput,
    sourceControlWrite: Schema.Boolean,
  }),
);
const decisionResponse = (result: SoloDecisionResult) =>
  HttpServerResponse.jsonUnsafe(result, { headers: NO_STORE });

const answerRoute = HttpRouter.add(
  "POST",
  PEER_LINK_THREAD_PENDING_REQUESTS_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    if (!admitted.mayAnswer) return refusal(403, "not_delegating_link");
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.json.pipe(Effect.flatMap(decodeAnswer), Effect.option);
    if (body._tag === "None") return refusal(400, "invalid_request");
    const { input, sourceControlWrite } = body.value;
    const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
    if (input.environmentId !== environmentId || input.threadId !== admitted.threadId)
      return refusal(403, "wrong_target");
    const threads = yield* ThreadManagement.ThreadManagementService;
    const inspect = threads.watchPendingRequests(input.threadId, environmentId).pipe(
      Stream.runHead,
      Effect.map((snapshot): SoloDecisionResult | null => {
        if (snapshot._tag === "None") return { status: "unavailable", current: null };
        const current = snapshot.value.decisions?.find(
          (target) => target.requestId === input.requestId,
        );
        if (!current)
          return {
            status: snapshot.value.recentAnswers?.some(
              ({ request, runId }) => request.id === input.requestId && runId === input.runId,
            )
              ? "resolved"
              : "unavailable",
            current: null,
          };
        return current.revision === input.revision && current.runId === input.runId
          ? null
          : { status: "changed", current };
      }),
      Effect.orElseSucceed(() => ({ status: "unavailable", current: null }) as const),
    );
    const stale = yield* inspect;
    if (stale) return decisionResponse(stale);
    const sent = yield* threads
      .dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make(`solo:${SecureRandom.uuidV4Unsafe()}`),
        threadId: input.threadId,
        requestId: input.requestId,
        expectedRevision: input.revision,
        createdBy: "user",
        creationSource: "server",
        decision: input.decision,
        answers: input.answers,
        feedback: input.feedback,
      })
      .pipe(
        Effect.provideService(
          CanApproveSourceControl,
          admitted.canApproveSourceControl && sourceControlWrite,
        ),
        Effect.result,
      );
    if (Result.isFailure(sent)) {
      const latest = yield* inspect;
      if (latest) return decisionResponse(latest);
      if (
        sent.failure._tag === "OrchestratorDispatchError" &&
        sent.failure.cause === SOURCE_CONTROL_APPROVAL_DENIED
      )
        return refusal(403, "source_control_write_required");
      return refusal(422, "answer_refused");
    }
    return withLinkExpiry(
      decisionResponse({ status: "accepted", current: null }),
      admitted.linkExpiresAt,
    );
  }),
);

const historyRoute = HttpRouter.add(
  "GET",
  PEER_LINK_THREAD_HISTORY_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const cursor = admitted.params.get("cursor");
    if (!cursor) return refusal(400, "invalid_request");
    const threads = yield* ThreadManagement.ThreadManagementService;
    const compactIds = admitted.params.get("compactIds") === "1";
    const body = yield* threads.getThreadHistoryPage(admitted.threadId, cursor).pipe(
      Effect.map((page) => (compactIds ? { ...page, idTable: true as const } : page)),
      Effect.flatMap(encodeHistoryPage),
      Effect.option,
    );
    if (body._tag === "None") return refusal(500, "thread_read_failed");
    return withLinkExpiry(
      HttpServerResponse.jsonUnsafe(body.value, { headers: NO_STORE }),
      admitted.linkExpiresAt,
    );
  }),
);

const itemRoute = HttpRouter.add(
  "GET",
  PEER_LINK_THREAD_ITEM_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const itemId = admitted.params.get("item");
    if (!itemId) return refusal(400, "invalid_request");
    const threads = yield* ThreadManagement.ThreadManagementService;
    const body = yield* threads
      .getTurnItem({ threadId: admitted.threadId, itemId: TurnItemId.make(itemId) })
      .pipe(Effect.flatMap(encodeItem), Effect.option);
    if (body._tag === "None") return refusal(500, "thread_read_failed");
    return withLinkExpiry(
      HttpServerResponse.jsonUnsafe(body.value, { headers: NO_STORE }),
      admitted.linkExpiresAt,
    );
  }),
);

/** What an environment serves of its threads to the environments linked to it. */
export const layer = Layer.mergeAll(
  streamRoute,
  pendingRequestsRoute,
  answerRoute,
  historyRoute,
  itemRoute,
);
