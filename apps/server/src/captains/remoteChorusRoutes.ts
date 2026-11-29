import { OrchestratorMcpFailure, type Captain, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type { OrchestratorMcpDuetSendInput } from "../mcp/OrchestratorMcpService.ts";
import { CaptainToolkit } from "../mcp/toolkits/captain/tools.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as CaptainStore from "./CaptainStore.ts";
import {
  hashRouteIdentity,
  RouteStatusResult,
  routeDeliveryTool,
  routeReceiptTool,
  routeStatusTool,
} from "./chorusRouteProtocol.ts";

const timeout = "5 seconds";
const isMcpFailure = Schema.is(OrchestratorMcpFailure);
const readLimits = { runtimeMode: "approval-required", interactionMode: "default" } as const;

const storeFailure = (error: { readonly code: string; readonly message: string }) =>
  new OrchestratorMcpFailure({
    code: error.code === "conflict" ? "invalid_request" : "orchestration_error",
    message: error.message,
  });

export const send = Effect.fn("RemoteChorusRoutes.send")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  captain: Pick<Captain, "id" | "primaryThreadId">,
  environmentId: EnvironmentId,
  input: OrchestratorMcpDuetSendInput,
) {
  const store = yield* CaptainStore.CaptainStore;
  const peer = yield* PeerForwarding.PeerForwarding;
  const random = yield* SecureRandom.SecureRandom;
  const crypto = yield* Digest.Digest;
  const mode = input.mode ?? "auto";
  const fingerprint = yield* hashRouteIdentity(crypto, [
    environmentId,
    input.duetId,
    mode,
    input.message,
  ]);
  const retryKey =
    input.clientRequestId === undefined
      ? `implicit:${fingerprint}`
      : `explicit:${yield* hashRouteIdentity(crypto, [input.clientRequestId])}`;
  const intent = yield* store
    .prepareChorusDelivery({
      sourceCaptainId: captain.id,
      sourceThreadId: captain.primaryThreadId,
      sourceEnvironmentId: scope.environmentId,
      environmentId,
      duetId: input.duetId,
      requestId: yield* random.uuidV4(),
      clientRequestId: input.clientRequestId,
      retryKey,
      fingerprint,
    })
    .pipe(Effect.mapError(storeFailure));

  const { latest, upgradeRequired } = yield* intent.messageId !== null
    ? Effect.succeed({ latest: intent, upgradeRequired: false })
    : Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* store.markChorusDeliveryAttempted(intent.requestId);
          const delivery = yield* restore(
            peer
              .call(scope, CaptainToolkit.tools.chorus_route_deliver, environmentId, {
                requestId: intent.requestId,
                duetId: input.duetId,
                message: input.message,
                mode,
              })
              .pipe(Effect.timeout(timeout), Effect.result),
          );
          if (
            delivery._tag === "Success" &&
            delivery.success.environmentId === environmentId &&
            delivery.success.duetId === input.duetId
          ) {
            const receipt = delivery.success;
            yield* store.checkChorusDelivery(
              intent.requestId,
              { ...receipt, terminal: false, result: null },
              receipt,
            );
          }
          return {
            latest: yield* store.readChorusDeliveryIntent(intent.requestId),
            upgradeRequired:
              delivery._tag === "Failure" &&
              isMcpFailure(delivery.failure) &&
              delivery.failure.message === `Tool '${routeDeliveryTool}' not found`,
          };
        }).pipe(Effect.mapError(storeFailure)),
      );

  const fields = {
    requestId: latest.requestId,
    duetId: latest.duetId,
    environmentId: latest.environmentId,
    sentAt: latest.sentAt,
    lastConfirmedAt: latest.lastConfirmedAt,
  };
  if (latest.messageId === null || latest.threadId === null || latest.runId === null) {
    return {
      ...fields,
      deliveryState:
        latest.attempted === 1 ? ("confirmation_pending" as const) : ("pending" as const),
      note: upgradeRequired
        ? "This peer version cannot confirm durable delivery. Upgrade the linked machine and retry with the same arguments."
        : "The linked machine has not confirmed delivery. To retry, use the same arguments.",
    };
  }
  return {
    ...fields,
    deliveryState: latest.terminal === 1 ? ("terminal" as const) : ("accepted" as const),
    threadId: latest.threadId,
    messageId: latest.messageId,
    runId: latest.runId,
    link: McpInvocationContext.threadLinkFor({ ...scope, environmentId }, latest.threadId),
    status: latest.status ?? ("unknown" as const),
    ...(latest.delivery === null ? {} : { delivery: latest.delivery }),
    statusUnavailable: latest.statusUnavailable === 1,
  };
});

export const refresh = Effect.fn("RemoteChorusRoutes.refresh")(function* () {
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const store = yield* CaptainStore.CaptainStore;
  if (!(yield* links.enabled)) return;
  const legacy = yield* store.pendingRemoteChorusRoutes(32);
  const intents = yield* store.listChorusDeliveriesToCheck(32);
  const check = Effect.fn("RemoteChorusRoutes.check")(function* (
    route: (typeof legacy)[number] | (typeof intents)[number],
  ) {
    const durable = "requestId" in route;
    const update = yield* peers
      .call({
        environmentId: route.environmentId,
        tool: durable ? routeReceiptTool : routeStatusTool,
        arguments: durable ? { requestId: route.requestId } : { messageId: route.messageId },
        limits: readLimits,
        ...(durable
          ? {
              sender: {
                environmentId: route.sourceEnvironmentId,
                threadId: route.sourceThreadId,
                title: route.sourceName,
              },
              senderCaptainKind: "chorus" as const,
            }
          : {}),
        success: RouteStatusResult,
      })
      .pipe(
        Effect.map(({ route }) => route),
        Effect.timeout(timeout),
        Effect.orElseSucceed(() => null),
      );
    if (durable) {
      yield* store.checkChorusDelivery(route.requestId, update);
    } else {
      yield* store.updateRemoteChorusRoute(route, update);
    }
  });
  yield* Effect.forEach([...legacy, ...intents], check, { concurrency: 8, discard: true });
});

export const layer = Layer.effectDiscard(
  refresh().pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not refresh remote Chorus routes.", { error }),
    ),
    Effect.repeat(Schedule.spaced(timeout)),
    Effect.forkScoped,
  ),
);
