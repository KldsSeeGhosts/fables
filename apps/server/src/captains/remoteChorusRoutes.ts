import { OrchestratorMcpFailure, type Captain, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import {
  OrchestratorMcpService,
  type OrchestratorMcpDuetSendInput,
} from "../mcp/OrchestratorMcpService.ts";
import { CaptainToolkit } from "../mcp/toolkits/captain/tools.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as CaptainStore from "./CaptainStore.ts";
import {
  durableRouteMessageId,
  hashRouteIdentity,
  incomingRouteKey,
  type FleetRouteBinding,
  type RouteDeliveryInput,
  RouteStatusResult,
  routeReceiptTool,
  routeStatusTool,
} from "./chorusRouteProtocol.ts";

const timeout = "5 seconds";
const readLimits = { runtimeMode: "approval-required", interactionMode: "default" } as const;

const storeFailure = (error: { readonly code: string; readonly message: string }) =>
  new OrchestratorMcpFailure({
    code: error.code === "conflict" ? "invalid_request" : "orchestration_error",
    message: error.message,
  });

const deliveryResult = (
  scope: McpInvocationContext.McpInvocationScope,
  intent: CaptainStore.ChorusDeliveryIntent,
) => {
  const fields = {
    requestId: intent.requestId,
    duetId: intent.duetId,
    environmentId: intent.environmentId,
    sentAt: intent.sentAt,
    lastConfirmedAt: intent.lastConfirmedAt,
  };
  if (
    intent.failureState !== null &&
    intent.failureCode !== null &&
    intent.failureMessage !== null
  ) {
    return {
      ...fields,
      deliveryState: intent.failureState,
      error: { code: intent.failureCode, message: intent.failureMessage },
    };
  }
  if (intent.messageId === null || intent.threadId === null || intent.runId === null) {
    return intent.trackingExpired === 1
      ? {
          ...fields,
          deliveryState: "unconfirmed" as const,
          note: "Automatic confirmation has ended. This call started no new delivery. Use duet_route_status with requestId to check the original delivery.",
        }
      : {
          ...fields,
          deliveryState:
            intent.attempts === 0 ? ("pending" as const) : ("confirmation_pending" as const),
          note: "The linked machine has not confirmed this route. Keep this requestId. If the user asks to retry, pass it in place of any clientRequestId with the original destination, message and mode.",
        };
  }
  return {
    ...fields,
    deliveryState: intent.terminal === 1 ? ("terminal" as const) : ("accepted" as const),
    threadId: intent.threadId,
    messageId: intent.messageId,
    runId: intent.runId,
    link: McpInvocationContext.threadLinkFor(
      { ...scope, environmentId: intent.environmentId },
      intent.threadId,
    ),
    status: intent.status ?? ("unknown" as const),
    ...(intent.delivery === null ? {} : { delivery: intent.delivery }),
    statusUnavailable:
      intent.statusUnavailable === 1 || (intent.terminal === 0 && intent.trackingExpired === 1),
  };
};

const definitiveRefusal = (
  error: unknown,
):
  | { readonly state: "blocked" | "rejected"; readonly error: OrchestratorMcpFailure }
  | undefined => {
  if (!PeerMcpClient.PeerCallRefusal.is(error)) return undefined;
  if (error.reason === "before_tool") return { state: "blocked", error };
  if (error.reason === "unsupported_tool") {
    return {
      state: "blocked",
      error: new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          "Upgrade the linked machine before sending work to this Duet. Its server does not support durable Chorus delivery. No work was sent.",
      }),
    };
  }
  // Authorization can refuse before the delivery handler runs.
  if (error.code === "capability_denied") return { state: "rejected", error };
  return undefined;
};

export const receive = Effect.fn("RemoteChorusRoutes.receive")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  { requestId, ...input }: typeof RouteDeliveryInput.Type,
  fleetProject?: FleetRouteBinding,
) {
  const service = yield* OrchestratorMcpService;
  const store = yield* CaptainStore.CaptainStore;
  const crypto = yield* Digest.Digest;
  const sender = McpInvocationContext.forwardedChorus(scope);
  if (sender === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This route requires a linked Chorus.",
    });
  }
  const deliveryKey = yield* incomingRouteKey(crypto, sender, requestId);
  const delivery = Effect.gen(function* () {
    if (fleetProject !== undefined) {
      const matches = yield* store.reconcileFleetProjects(scope.environmentId).pipe(
        Effect.andThen(store.listFleetProjects(scope.environmentId)),
        Effect.map((projects) =>
          projects.filter((project) => project.fleetProjectId === fleetProject.fleetProjectId),
        ),
        Effect.mapError(storeFailure),
      );
      const project = matches.length === 1 ? matches[0] : undefined;
      if (
        project === undefined ||
        (project.replicaOf === null &&
          (project.ownerStatus !== "active" ||
            project.owner?.captainId !== input.duetId ||
            project.revision !== fleetProject.revision))
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "The destination no longer matches this fleet ownership revision. No work was sent.",
        });
      }
    }
    return yield* service.sendToDuet(scope, { ...input, remoteRequestId: requestId });
  });
  return yield* (fleetProject === undefined ? delivery : store.withProfileLock(delivery)).pipe(
    Effect.catch((error) =>
      store.readIncomingChorusRoute({ deliveryKey }).pipe(
        // The receipt commits with the message. A later projection failure can still fail the call.
        Effect.match({
          onFailure: () => ({ confirmationPending: true as const }),
          onSuccess: (receipt) =>
            receipt === null
              ? { rejected: { code: error.code, message: error.message } }
              : { confirmationPending: true as const },
        }),
      ),
    ),
  );
});

export const send = Effect.fn("RemoteChorusRoutes.send")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  captain: Pick<Captain, "id" | "primaryThreadId">,
  environmentId: EnvironmentId,
  input: OrchestratorMcpDuetSendInput & { readonly requestId?: string | undefined },
  fleetProject?: FleetRouteBinding,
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
    ...(fleetProject === undefined
      ? []
      : [fleetProject.fleetProjectId, String(fleetProject.revision)]),
  ]);
  const retryKey =
    input.clientRequestId === undefined
      ? null
      : yield* hashRouteIdentity(crypto, [input.clientRequestId]);
  if (input.requestId !== undefined && input.clientRequestId !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "Use requestId to retry a route or clientRequestId to identify a new route. Pass only one.",
    });
  }
  yield* store.maintainChorusDeliveries().pipe(Effect.mapError(storeFailure));
  const requestId = yield* random.uuidV4();
  const expectedMessageId = durableRouteMessageId(
    yield* incomingRouteKey(
      crypto,
      { environmentId: scope.environmentId, threadId: captain.primaryThreadId },
      requestId,
    ),
  );
  const intent = yield* store
    .prepareChorusDelivery({
      sourceCaptainId: captain.id,
      sourceThreadId: captain.primaryThreadId,
      sourceEnvironmentId: scope.environmentId,
      environmentId,
      duetId: input.duetId,
      requestId,
      expectedMessageId,
      retryRequestId: input.requestId,
      clientRequestId: input.clientRequestId,
      retryKey,
      fingerprint,
    })
    .pipe(Effect.mapError(storeFailure));

  const latest = yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const attempts = yield* store.claimChorusDeliveryAttempt(
        intent.requestId,
        input.requestId !== undefined || input.clientRequestId !== undefined,
      );
      if (attempts !== undefined) {
        const params = {
          requestId: intent.requestId,
          duetId: input.duetId,
          message: input.message,
          mode,
        };
        const send =
          fleetProject === undefined
            ? peer.call(scope, CaptainToolkit.tools.chorus_route_deliver, environmentId, params)
            : peer.call(scope, CaptainToolkit.tools.chorus_fleet_route_deliver, environmentId, {
                ...params,
                fleetProject,
              });
        const delivery = yield* restore(send.pipe(Effect.timeout(timeout), Effect.result));
        // A refusal on a retry cannot rule out acceptance of an earlier attempt.
        let refusal =
          attempts === 1 &&
          delivery._tag === "Failure" &&
          !(
            fleetProject !== undefined &&
            PeerMcpClient.PeerCallRefusal.is(delivery.failure) &&
            delivery.failure.code === "orchestration_error"
          )
            ? definitiveRefusal(delivery.failure)
            : undefined;
        if (delivery._tag === "Success") {
          const receipt = delivery.success;
          if (
            "messageId" in receipt &&
            receipt.environmentId === environmentId &&
            receipt.duetId === input.duetId
          ) {
            yield* store.checkChorusDelivery(
              intent.requestId,
              { ...receipt, terminal: false, result: null },
              receipt,
            );
          } else if (attempts === 1 && "rejected" in receipt) {
            refusal = { state: "rejected", error: new OrchestratorMcpFailure(receipt.rejected) };
          }
        }
        yield* store.finishChorusDeliveryAttempt(intent.requestId, attempts, refusal);
      }
      return yield* store.readChorusDeliveryIntent(intent.requestId);
    }).pipe(Effect.mapError(storeFailure)),
  );
  const result = deliveryResult(scope, latest);
  if ("error" in result) return yield* new OrchestratorMcpFailure(result.error);
  return result;
});

export const status = Effect.fn("RemoteChorusRoutes.status")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  captainId: Captain["id"],
  requestId: string | undefined,
  peer: PeerForwarding.PeerForwarding["Service"] | undefined,
) {
  const store = yield* CaptainStore.CaptainStore;
  yield* store.maintainChorusDeliveries().pipe(Effect.mapError(storeFailure));
  const intents = yield* store
    .findChorusDeliveryIntents(captainId, requestId)
    .pipe(Effect.mapError(storeFailure));
  if (requestId === undefined)
    return { routes: intents.map((intent) => deliveryResult(scope, intent)) };
  const [intent] = intents;
  if (intent === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Chorus route request ID not found.",
    });
  }
  if (
    peer === undefined ||
    // The background receipt reader retains the original sender identity after a restore.
    intent.sourceEnvironmentId !== scope.environmentId ||
    intent.terminal === 1 ||
    intent.failureState !== null ||
    intent.attempts === 0
  ) {
    return { routes: [deliveryResult(scope, intent)] };
  }
  const receipt = yield* peer
    .call(scope, CaptainToolkit.tools.chorus_route_receipt, intent.environmentId, { requestId })
    .pipe(
      Effect.map(({ route }) => route),
      Effect.timeout(timeout),
      Effect.orElseSucceed(() => null),
    );
  yield* store.checkChorusDelivery(requestId, receipt).pipe(Effect.mapError(storeFailure));
  const latest = yield* store
    .readChorusDeliveryIntent(requestId)
    .pipe(Effect.mapError(storeFailure));
  return { routes: [deliveryResult(scope, latest)] };
});

export const refresh = Effect.fn("RemoteChorusRoutes.refresh")(function* () {
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const store = yield* CaptainStore.CaptainStore;
  yield* store.maintainChorusDeliveries();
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
