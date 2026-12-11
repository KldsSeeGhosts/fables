import { OrchestratorMcpFailure, type Captain, type EnvironmentId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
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
  chorusReceiptBatchLimit,
  hashRouteIdentity,
  incomingRouteKey,
  packRouteReceipt,
  type FleetRouteBinding,
  type RouteDeliveryInput,
  type RouteReceiptBatchInput,
  RouteReceiptBatchResult,
  RouteStatusResult,
  routeReceiptBatchTool,
  routeReceiptTool,
  routeSenderScope,
  routeStatusTool,
  routeStatusVersion,
  unpackRouteReceipt,
} from "./chorusRouteProtocol.ts";

const timeout = "5 seconds";
const refreshInterval = "3 seconds";
const maintenanceIntervalMs = 60_000;
const fallbackIntervalMs = 5_000;
const batchRetryMs = 15 * 60_000;
const maxBackoffMs = 30_000;
const peerConcurrency = 8;
const readLimits = { runtimeMode: "approval-required", interactionMode: "default" } as const;

type EnvironmentPollState = {
  readonly failures: number;
  readonly backoffUntil: number;
  readonly batchUnsupportedUntil: number;
  readonly fallbackNextAt: number;
};
const emptyPollState: EnvironmentPollState = {
  failures: 0,
  backoffUntil: 0,
  batchUnsupportedUntil: 0,
  fallbackNextAt: 0,
};
const makePollState = () => ({
  environments: new Map<EnvironmentId, EnvironmentPollState>(),
  inFlight: new Set<EnvironmentId>(),
  fallbackPermits: Semaphore.makeUnsafe(8),
  nextMaintenanceAt: 0,
});

function jitterFor(environmentId: EnvironmentId, failure: number) {
  let hash = 2_166_136_261;
  const text = `${environmentId}:${failure}`;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return 0.8 + ((hash >>> 0) % 400) / 1_000;
}

function offlineBackoffMs(environmentId: EnvironmentId, failures: number) {
  const base = Math.min(maxBackoffMs, 10_000 * 2 ** Math.min(2, failures - 1));
  return Math.min(maxBackoffMs, Math.round(base * jitterFor(environmentId, failures)));
}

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

export const readReceipts = Effect.fn("RemoteChorusRoutes.readReceipts")(function* (
  sender: Parameters<typeof incomingRouteKey>[1],
  { routes }: typeof RouteReceiptBatchInput.Type,
) {
  const store = yield* CaptainStore.CaptainStore;
  const crypto = yield* Digest.Digest;
  const keys = yield* Effect.forEach(routes, ([requestId]) =>
    incomingRouteKey(crypto, sender, requestId),
  );
  const found = yield* store.readIncomingChorusRoutes(keys);
  const byKey = new Map(found.map(({ deliveryKey, route }) => [deliveryKey, route]));
  return {
    routes: yield* Effect.forEach(routes, ([, version], index) =>
      Effect.gen(function* () {
        const route = byKey.get(keys[index]!);
        if (route === undefined) return false as const;
        return version !== null && version === (yield* routeStatusVersion(crypto, route))
          ? null
          : packRouteReceipt(route);
      }),
    ),
  };
});

const refreshLegacy = Effect.fn("RemoteChorusRoutes.refreshLegacy")(function* () {
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const store = yield* CaptainStore.CaptainStore;
  if (links.disabled !== undefined) return;
  const legacy = yield* store.pendingRemoteChorusRoutes(32);
  const check = Effect.fn("RemoteChorusRoutes.checkLegacy")(function* (
    route: (typeof legacy)[number],
  ) {
    const outcome = yield* peers
      .call({
        environmentId: route.environmentId,
        tool: routeStatusTool,
        arguments: { messageId: route.messageId },
        limits: readLimits,
        success: RouteStatusResult,
      })
      .pipe(
        Effect.map(({ route }) => route),
        Effect.timeout(timeout),
        Effect.result,
      );
    yield* store.updateRemoteChorusRoute(
      route,
      outcome._tag === "Success" ? outcome.success : null,
    );
  });
  yield* Effect.forEach(legacy, check, { concurrency: 8, discard: true });
});

export const refresh = Effect.fn("RemoteChorusRoutes.refresh")(function* (
  polls?: ReturnType<typeof makePollState>,
  scope?: Scope.Scope,
) {
  const poller = polls ?? makePollState();
  const { environments, inFlight, fallbackPermits } = poller;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const store = yield* CaptainStore.CaptainStore;
  const crypto = yield* Digest.Digest;
  const now = yield* Clock.currentTimeMillis;
  if (now >= poller.nextMaintenanceAt) {
    yield* store.maintainChorusDeliveries();
    poller.nextMaintenanceAt = now + maintenanceIntervalMs;
  }
  if (links.disabled !== undefined) return;
  const slots = peerConcurrency - inFlight.size;
  if (slots === 0) return;
  const skipped = [...inFlight];
  for (const [id, state] of environments) {
    if (inFlight.has(id)) continue;
    if (
      now < state.backoffUntil ||
      (now < state.batchUnsupportedUntil && now < state.fallbackNextAt)
    ) {
      skipped.push(id);
    } else if (
      now >= state.batchUnsupportedUntil &&
      (state.failures === 0 || now - state.backoffUntil >= batchRetryMs)
    ) {
      environments.delete(id);
    }
  }
  const intents = yield* store.listChorusDeliveriesToCheck(
    peerConcurrency * chorusReceiptBatchLimit,
    skipped,
  );
  type Intent = (typeof intents)[number];

  const matchesReceipt = (
    intent: Intent,
    route: NonNullable<(typeof RouteStatusResult.Type)["route"]>,
  ) => {
    const messageId = intent.messageId ?? intent.expectedMessageId;
    return route.status !== "unknown" && (messageId === null || messageId === route.messageId);
  };

  const checkDurable = Effect.fn("RemoteChorusRoutes.checkDurable")(function* (route: Intent) {
    const outcome = yield* peers
      .call({
        environmentId: route.environmentId,
        tool: routeReceiptTool,
        arguments: { requestId: route.requestId },
        limits: readLimits,
        sender: {
          environmentId: route.sourceEnvironmentId,
          threadId: route.sourceThreadId,
          title: route.sourceName,
        },
        senderCaptainKind: "chorus" as const,
        success: RouteStatusResult,
      })
      .pipe(
        Effect.map(({ route }) => route),
        Effect.timeout(timeout),
        Effect.result,
      );
    const receipt = outcome._tag === "Success" ? outcome.success : null;
    yield* store.checkChorusDelivery(
      route.requestId,
      receipt !== null && matchesReceipt(route, receipt) ? receipt : null,
    );
    return outcome._tag === "Success";
  });

  const grouped = new Map<EnvironmentId, Intent[]>();
  for (const intent of intents) {
    const group = grouped.get(intent.environmentId);
    if (group === undefined) {
      if (grouped.size < slots) grouped.set(intent.environmentId, [intent]);
    } else if (
      group.length < chorusReceiptBatchLimit &&
      intent.sourceEnvironmentId === group[0]!.sourceEnvironmentId &&
      routeSenderScope(intent.sourceThreadId) === routeSenderScope(group[0]!.sourceThreadId)
    ) {
      group.push(intent);
    }
  }

  const checkEnvironment = Effect.fn("RemoteChorusRoutes.checkEnvironment")(function* (
    environmentId: EnvironmentId,
    group: ReadonlyArray<Intent>,
  ) {
    const first = group[0];
    if (first === undefined) return;
    const state = environments.get(environmentId) ?? emptyPollState;
    const failPeer = (at: number) => {
      const failures = Math.min(state.failures + 1, 3);
      return { failures, backoffUntil: at + offlineBackoffMs(environmentId, failures) };
    };

    let batchUnsupportedUntil = state.batchUnsupportedUntil;
    if (now >= batchUnsupportedUntil) {
      const requests = yield* Effect.forEach(group, (route) =>
        Effect.gen(function* () {
          const { requestId, messageId, threadId, runId, status, terminal, result } = route;
          if (
            messageId === null ||
            threadId === null ||
            runId === null ||
            status === null ||
            status === "unknown"
          ) {
            return [requestId, null] as const;
          }
          const version = yield* routeStatusVersion(crypto, {
            messageId,
            threadId,
            runId,
            status,
            terminal: terminal === 1,
            result,
          });
          return [requestId, version] as const;
        }),
      );
      const outcome = yield* peers
        .call({
          environmentId,
          tool: routeReceiptBatchTool,
          arguments: { routes: requests },
          limits: readLimits,
          sender: {
            environmentId: first.sourceEnvironmentId,
            threadId: first.sourceThreadId,
            title: first.sourceName,
          },
          senderCaptainKind: "chorus",
          success: RouteReceiptBatchResult,
        })
        .pipe(Effect.timeout(timeout), Effect.result);
      if (outcome._tag === "Success" && outcome.success.routes.length === group.length) {
        const unchanged: string[] = [];
        const unavailable: string[] = [];
        for (const [index, [requestId, version]] of requests.entries()) {
          const entry = outcome.success.routes[index]!;
          if (entry === null && version !== null) {
            unchanged.push(requestId);
          } else {
            const route = entry === false || entry === null ? null : unpackRouteReceipt(entry);
            if (route === null || !matchesReceipt(group[index]!, route))
              unavailable.push(requestId);
            else yield* store.checkChorusDelivery(requestId, route);
          }
        }
        yield* store.confirmChorusDeliveries(unchanged);
        yield* store.markChorusDeliveriesUnavailable(unavailable);
        environments.delete(environmentId);
        return;
      }
      if (
        outcome._tag === "Failure" &&
        PeerMcpClient.PeerCallRefusal.is(outcome.failure) &&
        outcome.failure.reason === "unsupported_tool"
      ) {
        batchUnsupportedUntil = (yield* Clock.currentTimeMillis) + batchRetryMs;
      } else {
        yield* store.markChorusDeliveriesUnavailable(group.map((route) => route.requestId));
        environments.set(environmentId, {
          ...emptyPollState,
          ...failPeer(yield* Clock.currentTimeMillis),
        });
        return;
      }
    }

    // Probe once before fanning out older single-route reads to a potentially offline peer.
    const answered = yield* fallbackPermits.withPermits(1)(checkDurable(first));
    if (answered) {
      yield* Effect.forEach(
        group.slice(1),
        (route) => fallbackPermits.withPermits(1)(checkDurable(route)),
        {
          concurrency: 8,
          discard: true,
        },
      );
    } else {
      yield* store.markChorusDeliveriesUnavailable(group.slice(1).map((route) => route.requestId));
    }
    const finishedAt = yield* Clock.currentTimeMillis;
    environments.set(environmentId, {
      ...emptyPollState,
      ...(answered ? {} : failPeer(finishedAt)),
      batchUnsupportedUntil,
      fallbackNextAt: finishedAt + fallbackIntervalMs,
    });
  });

  if (scope === undefined) {
    yield* Effect.forEach(grouped, ([id, group]) => checkEnvironment(id, group), {
      concurrency: peerConcurrency,
      discard: true,
    });
  } else {
    for (const [id, group] of grouped) {
      inFlight.add(id);
      yield* checkEnvironment(id, group).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not refresh a remote Chorus peer.", { error }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            inFlight.delete(id);
          }),
        ),
        Effect.forkIn(scope),
      );
    }
  }
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const scope = yield* Scope.Scope;
    const polls = makePollState();
    yield* refresh(polls, scope).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not refresh remote Chorus receipts.", { error }),
      ),
      Effect.repeat(Schedule.spaced(refreshInterval)),
      Effect.forkScoped,
    );
    yield* refreshLegacy().pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not refresh legacy Chorus routes.", { error }),
      ),
      Effect.repeat(Schedule.spaced(timeout)),
      Effect.forkScoped,
    );
  }),
);
