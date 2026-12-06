import {
  CaptainMemoryId,
  OrchestratorMcpFailure,
  CaptainError,
  type EnvironmentId,
  type ProjectId,
  type CaptainAssignmentExecutionInput,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as CaptainBriefService from "../../../captains/CaptainBriefService.ts";
import * as CaptainService from "../../../captains/CaptainService.ts";
import { captainDigestNewLines } from "../../../captains/captainDigest.ts";
import * as CaptainHonchoMemory from "../../../captains/CaptainHonchoMemory.ts";
import * as CaptainPeerMessages from "../../../captains/CaptainPeerMessages.ts";
import * as CaptainStore from "../../../captains/CaptainStore.ts";
import * as DuetProjectProvisioning from "../../../captains/DuetProjectProvisioning.ts";
import { incomingRouteKey, type FleetRouteBinding } from "../../../captains/chorusRouteProtocol.ts";
import { fleetProjectForRouting } from "../../../captains/fleetProjectProbe.ts";
import * as RemoteChorusRoutes from "../../../captains/remoteChorusRoutes.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { assertLiveCaller, readCaller } from "../../threadAccess.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as PeerMcpClient from "../../../peer/PeerMcpClient.ts";
import { CaptainToolkit } from "./tools.ts";

const isMcpFailure = Schema.is(OrchestratorMcpFailure);
const encodeApprovalInput = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const failed = (error: CaptainError) =>
  new OrchestratorMcpFailure({
    code: error.code === "unavailable" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

const denied = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "This tool belongs to the active primary thread of a Duet.",
  });

const chorusDenied = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "This tool belongs to the active primary thread of the Chorus.",
  });

const duetStateUnavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "Duet state is unavailable.",
  });

const requireChorusReadAccess = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (
    !McpInvocationContext.chorusOnly(scope) &&
    McpInvocationContext.forwardedChorus(scope) === undefined
  ) {
    return yield* chorusDenied();
  }
});

const DUET_READ_CONTENT_LIMIT = 16_000;
const DUET_READ_TRUNCATION_MARKER = "\n\n[truncated: content exceeds 16,000 characters]";
const DUET_MEMORY_SEARCH_TEXT_LIMIT = 16_000;
const HONCHO_RECALL_NOTE = "Honcho recall unavailable; showing local memories only.";
const FLEET_PEER_TIMEOUT = Duration.seconds(5);
const FLEET_MACHINE_RESULT_LIMIT = 50;
const FLEET_PEER_CONCURRENCY = 8;

const fleetReason = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 300);

const normalizeMemoryText = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

const capDuetReadContent = <Document extends { readonly content: string }>(document: Document) => {
  if (document.content.length <= DUET_READ_CONTENT_LIMIT) return { document, truncated: false };
  const bodyLength = DUET_READ_CONTENT_LIMIT - DUET_READ_TRUNCATION_MARKER.length;
  const body = document.content.slice(0, bodyLength).replace(/[\uD800-\uDBFF]$/u, "");
  return {
    document: {
      ...document,
      content: `${body}${DUET_READ_TRUNCATION_MARKER}`,
    },
    truncated: true,
  };
};

const callerCaptain = Effect.fn("CaptainService.callerCaptain")(function* (
  store: Option.Option<CaptainStore.CaptainStore["Service"]>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const threadId = scope.thread?.threadId;
  if (threadId === undefined || Option.isNone(store)) return yield* denied();
  const captain = yield* store.value.byThread(threadId).pipe(Effect.mapError(failed));
  if (captain === undefined) return yield* denied();
  return { captain, threadId, store: store.value };
});

export const layer = McpToolAccess.toLayer(
  CaptainToolkit,
  Effect.gen(function* () {
    const store = yield* Effect.serviceOption(CaptainStore.CaptainStore);
    const provisioning = yield* Effect.serviceOption(
      DuetProjectProvisioning.DuetProjectProvisioning,
    );
    const briefs = yield* Effect.serviceOption(CaptainBriefService.CaptainBriefService);
    const honcho = yield* Effect.serviceOption(CaptainHonchoMemory.CaptainHonchoMemory);
    const peerMessages = yield* Effect.serviceOption(CaptainPeerMessages.CaptainPeerMessages);
    const random = yield* SecureRandom.SecureRandom;
    const crypto = yield* Digest.Digest;
    const projects = yield* ProjectService.ProjectService;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
    const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
    const peer = yield* Effect.serviceOption(PeerMcpClient.PeerMcpClient);
    const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const owner = callerCaptain(store);
    const peerService = Effect.gen(function* () {
      if (Option.isNone(peerMessages)) return yield* duetStateUnavailable();
      return peerMessages.value;
    });
    const peerOwner = Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      if (scope.thread?.subagent === true) return yield* denied();
      const { captain, threadId } = yield* owner;
      return { captain, threadId, service: yield* peerService };
    });
    const linkedPeer = Effect.gen(function* () {
      const { client, thread, linkedEnvironments } =
        yield* McpInvocationContext.McpInvocationContext;
      if (
        thread !== undefined ||
        linkedEnvironments !== true ||
        client?.linked !== true ||
        client.access !== "full-access"
      )
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Captain peer messages require an active full-access peer link.",
        });
      return client;
    });
    const linkedPeerSender = Effect.gen(function* () {
      const client = yield* linkedPeer;
      if (
        client.peerEnvironmentId === undefined ||
        client.senderThread?.environmentId !== client.peerEnvironmentId ||
        client.senderCaptainKind === undefined
      )
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "Captain peer mail requires a verified sending captain on this link. Re-link older environments.",
        });
      return {
        sessionId: client.sessionId,
        environmentId: client.peerEnvironmentId,
        environmentLabel: client.label.startsWith(PeerLinks.LINK_CLIENT_NAME_PREFIX)
          ? client.label.slice(PeerLinks.LINK_CLIENT_NAME_PREFIX.length)
          : client.label,
        sender: client.senderThread,
      };
    });
    const localEnvironment = environment.getDescriptor.pipe(
      Effect.map(({ environmentId, label }) => ({ environmentId, environmentLabel: label })),
    );

    const ownAssignment = Effect.fnUntraced(function* (input: CaptainAssignmentExecutionInput) {
      const { captain } = yield* owner;
      const captains = yield* CaptainService.CaptainService;
      if (!(yield* captains.ownsLocalAssignment(captain.id, input).pipe(Effect.mapError(failed)))) {
        return yield* new OrchestratorMcpFailure({
          code: "thread_not_found",
          message: "No assignment your Duet delegated on this machine uses that execution.",
        });
      }
      return captains;
    });
    const chorusStore = Effect.gen(function* () {
      yield* requireChorusReadAccess;
      if (Option.isNone(store)) return yield* duetStateUnavailable();
      return store.value;
    });
    const projectTitles = Effect.fnUntraced(function* (projectIds: ReadonlyArray<ProjectId>) {
      return yield* Effect.forEach(
        projectIds,
        (projectId) =>
          projects.getById(projectId).pipe(
            Effect.map(
              Option.match({
                onNone: () => "Unavailable project",
                onSome: (project) => project.title,
              }),
            ),
            Effect.orElseSucceed(() => "Unavailable project"),
          ),
        { concurrency: 4 },
      );
    });
    return {
      duet_list: McpToolAccess.reads(
        Effect.fn("CaptainToolkit.duetList")(function* ({ environmentId }) {
          const store = yield* chorusStore;
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const machine = yield* localEnvironment;
          const readLocal = Effect.gen(function* () {
            const { captains } = yield* store.snapshot({}).pipe(Effect.mapError(failed));
            const duets = yield* Effect.forEach(
              captains.slice(0, FLEET_MACHINE_RESULT_LIMIT),
              (captain) =>
                Effect.gen(function* () {
                  const digest = yield* store
                    .document(captain, "DIGEST.md")
                    .pipe(Effect.mapError(failed));
                  return {
                    ...machine,
                    id: captain.id,
                    name: captain.name,
                    role: captain.role,
                    kind: captain.kind,
                    scopedProjectTitles: yield* projectTitles(captain.scopedProjectIds),
                    archived: captain.archivedAt !== null,
                    primaryThreadId: captain.primaryThreadId,
                    digestNew: captainDigestNewLines(digest.content),
                  };
                }),
              { concurrency: 4 },
            );
            return duets;
          });
          if (
            McpInvocationContext.forwardedChorus(scope) !== undefined ||
            environmentId === scope.environmentId
          )
            return { duets: yield* readLocal };
          const names = Option.isSome(links)
            ? yield* links.value.names().pipe(Effect.orElseSucceed(() => []))
            : [];
          const targets =
            environmentId === undefined
              ? names
              : [
                  {
                    environmentId,
                    label:
                      names.find((link) => link.environmentId === environmentId)?.label ??
                      String(environmentId),
                  },
                ];
          const readRemote = Effect.fn("CaptainToolkit.duetList.readRemote")(function* (target: {
            environmentId: EnvironmentId;
            label: string;
          }) {
            if (Option.isNone(forwarding)) {
              return {
                duets: [],
                unreachable: {
                  environmentId: target.environmentId,
                  environmentLabel: target.label,
                  reason: "Linked environments are unavailable on this machine.",
                },
              };
            }
            const result = yield* Effect.result(
              forwarding.value
                .call(scope, CaptainToolkit.tools.duet_list, target.environmentId, {
                  environmentId: target.environmentId,
                })
                .pipe(Effect.timeout(FLEET_PEER_TIMEOUT)),
            );
            return result._tag === "Success"
              ? {
                  duets: result.success.duets.slice(0, FLEET_MACHINE_RESULT_LIMIT),
                  unreachable: undefined,
                }
              : {
                  duets: [],
                  unreachable: {
                    environmentId: target.environmentId,
                    environmentLabel: target.label,
                    reason: fleetReason(result.failure),
                  },
                };
          });
          if (environmentId !== undefined) {
            const remote = yield* readRemote(targets[0]!);
            return {
              duets: remote.duets,
              ...(remote.unreachable === undefined
                ? {}
                : { unreachableMachines: [remote.unreachable] }),
            };
          }
          const [localDuets, remotes] = yield* Effect.all(
            [
              readLocal,
              Effect.forEach(targets, readRemote, { concurrency: FLEET_PEER_CONCURRENCY }),
            ],
            { concurrency: 2 },
          );
          const unreachableMachines = remotes.flatMap((remote) =>
            remote.unreachable === undefined ? [] : [remote.unreachable],
          );
          return {
            duets: [...localDuets, ...remotes.flatMap((remote) => remote.duets)],
            ...(unreachableMachines.length === 0 ? {} : { unreachableMachines }),
          };
        }),
      ),
      duet_read: McpToolAccess.reads(
        Effect.fn("CaptainToolkit.duetRead")(function* ({ duetId, environmentId, document: name }) {
          const store = yield* chorusStore;
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const machine = yield* localEnvironment;
          const readLocal = Effect.gen(function* () {
            const captain = yield* store.requireCaptain(duetId);
            if (name === undefined) return { profile: captain };
            const document = yield* store.document(captain, name);
            return capDuetReadContent(document);
          }).pipe(Effect.mapError(failed));
          if (
            McpInvocationContext.forwardedChorus(scope) !== undefined ||
            environmentId === scope.environmentId
          )
            return yield* readLocal;
          const names = Option.isSome(links)
            ? yield* links.value.names().pipe(Effect.orElseSucceed(() => []))
            : [];
          const targets =
            environmentId === undefined
              ? names
              : [
                  {
                    environmentId,
                    label:
                      names.find((link) => link.environmentId === environmentId)?.label ??
                      String(environmentId),
                  },
                ];
          const readRemote = Effect.fn("CaptainToolkit.duetRead.readRemote")(function* (target: {
            environmentId: EnvironmentId;
            label: string;
          }) {
            if (Option.isNone(forwarding)) {
              return {
                payload: undefined,
                unreachable: {
                  environmentId: target.environmentId,
                  environmentLabel: target.label,
                  reason: "Linked environments are unavailable on this machine.",
                },
              };
            }
            const result = yield* Effect.result(
              forwarding.value
                .call(scope, CaptainToolkit.tools.duet_read, target.environmentId, {
                  duetId,
                  environmentId: target.environmentId,
                  ...(name === undefined ? {} : { document: name }),
                })
                .pipe(Effect.timeout(FLEET_PEER_TIMEOUT)),
            );
            if (result._tag === "Success") {
              return {
                payload: "results" in result.success ? undefined : result.success,
                unreachable: undefined,
              };
            }
            if (
              isMcpFailure(result.failure) &&
              result.failure.code === "invalid_request" &&
              result.failure.message === "Duet not found."
            ) {
              return { payload: undefined, unreachable: undefined };
            }
            return {
              payload: undefined,
              unreachable: {
                environmentId: target.environmentId,
                environmentLabel: target.label,
                reason: fleetReason(result.failure),
              },
            };
          });
          if (environmentId !== undefined) {
            const target = targets[0]!;
            const remote = yield* readRemote(target);
            return {
              results:
                remote.payload === undefined
                  ? []
                  : [
                      {
                        environmentId: target.environmentId,
                        environmentLabel: target.label,
                        result: remote.payload,
                      },
                    ],
              ...(remote.unreachable === undefined
                ? {}
                : { unreachableMachines: [remote.unreachable] }),
            };
          }
          if (targets.length === 0) return yield* readLocal;
          const [local, remotes] = yield* Effect.all(
            [
              Effect.result(readLocal),
              Effect.forEach(targets, readRemote, { concurrency: FLEET_PEER_CONCURRENCY }),
            ],
            { concurrency: 2 },
          );
          const results = [
            ...(local._tag === "Success" ? [{ ...machine, result: local.success }] : []),
            ...remotes.flatMap((remote, index) =>
              remote.payload === undefined
                ? []
                : [
                    {
                      environmentId: targets[index]!.environmentId,
                      environmentLabel: targets[index]!.label,
                      result: remote.payload,
                    },
                  ],
            ),
          ];
          const unreachableMachines = remotes.flatMap((remote) =>
            remote.unreachable === undefined ? [] : [remote.unreachable],
          );
          if (results.length === 0 && unreachableMachines.length === 0) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Duet not found.",
            });
          }
          return {
            results,
            ...(unreachableMachines.length === 0 ? {} : { unreachableMachines }),
          };
        }),
      ),
      duet_memory_search: McpToolAccess.reads(
        Effect.fn("CaptainToolkit.duetMemorySearch")(function* ({ query, duetId, environmentId }) {
          const store = yield* chorusStore;
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const searchLocal = Effect.gen(function* () {
            const captains =
              duetId === undefined
                ? (yield* store.snapshot({}).pipe(Effect.mapError(failed))).captains
                : [yield* store.requireCaptain(duetId).pipe(Effect.mapError(failed))];
            const byId = new Map(captains.map((captain) => [captain.id, captain]));
            const machine = yield* localEnvironment;
            const [memories, recall] = yield* Effect.all(
              [
                store
                  .listMemories(duetId, {
                    ...(query === undefined ? {} : { query }),
                    limit: 20,
                  })
                  .pipe(Effect.mapError(failed)),
                Option.isSome(honcho) && honcho.value.enabled
                  ? honcho.value.searchAcrossDuets(captains, query)
                  : Effect.succeed({ status: "disabled" as const, results: [] }),
              ],
              { concurrency: 2 },
            );
            const seen = new Set<string>();
            const remember = (text: string) => {
              const key = normalizeMemoryText(text);
              if (key === "" || seen.has(key)) return false;
              seen.add(key);
              return true;
            };
            const localMatches = memories.flatMap((memory) => {
              const captain = byId.get(memory.captainId);
              return captain === undefined || !remember(memory.text)
                ? []
                : [
                    {
                      ...machine,
                      source: "local" as const,
                      duet: { id: captain.id, name: captain.name },
                      memory,
                    },
                  ];
            });
            const recalledMatches = recall.results.flatMap((hit) => {
              const captain = byId.get(hit.captainId);
              const text = hit.text.trim();
              return captain === undefined || !remember(text)
                ? []
                : [
                    {
                      ...machine,
                      source: "honcho" as const,
                      duet: { id: captain.id, name: captain.name },
                      memory: {
                        id: CaptainMemoryId.make(`honcho-${hit.id}`),
                        captainId: captain.id,
                        text: `Recalled: ${text}`
                          .slice(0, 4_000)
                          .replace(/[\uD800-\uDBFF]$/u, "")
                          .trimEnd(),
                        essential: false,
                        userControlled: false,
                        createdAt: hit.createdAt,
                        updatedAt: hit.createdAt,
                      },
                    },
                  ];
            });
            let remainingText = DUET_MEMORY_SEARCH_TEXT_LIMIT;
            const matches = [];
            for (const match of [...localMatches, ...recalledMatches]) {
              if (matches.length === 20 || remainingText === 0) break;
              if (match.memory.text.length > remainingText) continue;
              remainingText -= match.memory.text.length;
              matches.push(match);
            }
            return {
              matches,
              ...(recall.status === "failed" ? { note: HONCHO_RECALL_NOTE } : {}),
            };
          });
          if (
            McpInvocationContext.forwardedChorus(scope) !== undefined ||
            environmentId === scope.environmentId
          )
            return yield* searchLocal;
          const names = Option.isSome(links)
            ? yield* links.value.names().pipe(Effect.orElseSucceed(() => []))
            : [];
          const targets =
            environmentId === undefined
              ? names
              : [
                  {
                    environmentId,
                    label:
                      names.find((link) => link.environmentId === environmentId)?.label ??
                      String(environmentId),
                  },
                ];
          const searchRemote = Effect.fn("CaptainToolkit.duetMemorySearch.searchRemote")(
            function* (target: { environmentId: EnvironmentId; label: string }) {
              if (Option.isNone(forwarding)) {
                return {
                  result: undefined,
                  unreachable: {
                    environmentId: target.environmentId,
                    environmentLabel: target.label,
                    reason: "Linked environments are unavailable on this machine.",
                  },
                };
              }
              const remote = yield* Effect.result(
                forwarding.value
                  .call(scope, CaptainToolkit.tools.duet_memory_search, target.environmentId, {
                    ...(query === undefined ? {} : { query }),
                    ...(duetId === undefined ? {} : { duetId }),
                    environmentId: target.environmentId,
                  })
                  .pipe(Effect.timeout(FLEET_PEER_TIMEOUT)),
              );
              return remote._tag === "Success"
                ? { result: remote.success, unreachable: undefined }
                : {
                    result: undefined,
                    unreachable: {
                      environmentId: target.environmentId,
                      environmentLabel: target.label,
                      reason: fleetReason(remote.failure),
                    },
                  };
            },
          );
          if (environmentId === undefined && targets.length === 0) return yield* searchLocal;
          const remotes = yield* Effect.forEach(targets, searchRemote, {
            concurrency: FLEET_PEER_CONCURRENCY,
          });
          const local = environmentId === undefined ? yield* searchLocal : { matches: [] };
          const machine = yield* localEnvironment;
          const unreachableMachines = remotes.flatMap((remote) =>
            remote.unreachable === undefined ? [] : [remote.unreachable],
          );
          const notes = [
            ...("note" in local && local.note !== undefined
              ? [`${machine.environmentLabel}: ${local.note}`]
              : []),
            ...remotes.flatMap((remote, index) =>
              remote.result?.note === undefined
                ? []
                : [`${targets[index]!.label}: ${remote.result.note}`],
            ),
          ];
          const note = notes.join(" ").slice(0, 160);
          return {
            matches: [
              ...local.matches,
              ...remotes.flatMap((remote) => (remote.result?.matches ?? []).slice(0, 20)),
            ],
            ...(unreachableMachines.length === 0 ? {} : { unreachableMachines }),
            ...(note === "" ? {} : { note }),
          };
        }),
      ),
      duet_send: McpToolAccess.writesThreads(
        () => [],
        (input) =>
          Effect.gen(function* () {
            const scope = yield* McpInvocationContext.McpInvocationContext;
            const service = yield* OrchestratorMcpService.OrchestratorMcpService;
            const target = PeerForwarding.remoteTarget(scope, input.environmentId);
            const deliver = Effect.fnUntraced(function* (binding?: FleetRouteBinding) {
              if (target === undefined) {
                if (input.requestId !== undefined) {
                  return yield* new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "Pass the original linked environmentId with this route requestId.",
                  });
                }
                return yield* service.sendToDuet(scope, input);
              }
              const { captain, store } = yield* owner;
              if (captain.kind !== "chorus" || !McpInvocationContext.chorusOnly(scope)) {
                return yield* chorusDenied();
              }
              if (Option.isNone(forwarding)) return yield* duetStateUnavailable();
              return yield* RemoteChorusRoutes.send(scope, captain, target, input, binding).pipe(
                Effect.provideService(CaptainStore.CaptainStore, store),
                Effect.provideService(PeerForwarding.PeerForwarding, forwarding.value),
                Effect.provideService(Digest.Digest, crypto),
                Effect.provideService(SecureRandom.SecureRandom, random),
              );
            });
            const { projectId } = input;
            if (projectId === undefined) return yield* deliver();
            const { captain, store } = yield* owner;
            if (captain.kind !== "chorus" || !McpInvocationContext.chorusOnly(scope)) {
              return yield* chorusDenied();
            }
            return yield* store.withProfileLock(
              Effect.gen(function* () {
                const project = yield* fleetProjectForRouting(
                  store,
                  Option.getOrUndefined(peer),
                  scope.environmentId,
                  projectId,
                );
                if (project.owner === null || project.ownerStatus === "unavailable") {
                  return yield* new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message:
                      project.ownerStatus === "conflict"
                        ? `Choose a fleet owner from the overlapping scopes: ${project.candidateCaptainIds.join(", ")}. No work was sent.`
                        : "This project has no available Duet owner. Restore or assign an owner before routing.",
                  });
                }
                if (
                  project.owner.captainId !== input.duetId ||
                  project.owner.environmentId !== (target ?? scope.environmentId)
                ) {
                  return yield* new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: `This project's owner is ${project.owner.captainId} on ${project.owner.environmentId} at revision ${project.revision}. No work was sent.`,
                  });
                }
                return yield* deliver({
                  fleetProjectId: project.fleetProjectId,
                  revision: project.revision,
                });
              }),
            );
          }),
      ),
      duet_route_status: McpToolAccess.readsAsCaller(({ requestId }) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const { captain, store } = yield* owner;
          if (captain.kind !== "chorus" || !McpInvocationContext.chorusOnly(scope)) {
            return yield* chorusDenied();
          }
          return yield* RemoteChorusRoutes.status(
            scope,
            captain.id,
            requestId,
            Option.getOrUndefined(forwarding),
          ).pipe(Effect.provideService(CaptainStore.CaptainStore, store));
        }),
      ),
      chorus_route_deliver: McpToolAccess.writesThreads(
        () => [],
        (input) =>
          Effect.gen(function* () {
            const scope = yield* McpInvocationContext.McpInvocationContext;
            if (Option.isNone(store)) return yield* duetStateUnavailable();
            return yield* RemoteChorusRoutes.receive(scope, input).pipe(
              Effect.provideService(CaptainStore.CaptainStore, store.value),
              Effect.provideService(Digest.Digest, crypto),
            );
          }),
      ),
      chorus_fleet_route_deliver: McpToolAccess.writesThreads(
        () => [],
        ({ fleetProject, ...input }) =>
          Effect.gen(function* () {
            const scope = yield* McpInvocationContext.McpInvocationContext;
            if (Option.isNone(store)) return yield* duetStateUnavailable();
            return yield* RemoteChorusRoutes.receive(scope, input, fleetProject).pipe(
              Effect.provideService(CaptainStore.CaptainStore, store.value),
              Effect.provideService(Digest.Digest, crypto),
            );
          }),
      ),
      chorus_active: McpToolAccess.reads(() =>
        Effect.gen(function* () {
          const { client } = yield* McpInvocationContext.McpInvocationContext;
          if (client?.linked !== true) return yield* chorusDenied();
          if (Option.isNone(store)) return yield* duetStateUnavailable();
          const active = yield* store.value.findActiveChorus().pipe(Effect.mapError(failed));
          return { active: active !== undefined };
        }),
      ),
      chorus_home: McpToolAccess.reads(() =>
        Effect.gen(function* () {
          const { client } = yield* McpInvocationContext.McpInvocationContext;
          if (client?.linked !== true) return yield* chorusDenied();
          if (Option.isNone(store) || Option.isNone(serverSettings)) {
            return yield* duetStateUnavailable();
          }
          const settings = yield* serverSettings.value.getSettings.pipe(
            Effect.mapError(duetStateUnavailable),
          );
          const home = settings.chorusHome;
          const active = home
            ? yield* store.value.findActiveChorus().pipe(Effect.mapError(failed))
            : undefined;
          return { home, threadId: active?.primaryThreadId ?? null };
        }),
      ),
      chorus_machine_activity: McpToolAccess.reads(() =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          if (McpInvocationContext.forwardedChorus(scope) === undefined)
            return yield* chorusDenied();
          if (Option.isNone(briefs)) return yield* duetStateUnavailable();
          return yield* briefs.value.readLocalChorusMachineActivity().pipe(Effect.mapError(failed));
        }),
      ),
      chorus_route_receipt: McpToolAccess.reads(({ requestId }) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const sender = McpInvocationContext.forwardedChorus(scope);
          if (sender === undefined) return yield* chorusDenied();
          if (Option.isNone(store)) return yield* duetStateUnavailable();
          const route = yield* store.value
            .readIncomingChorusRoute({
              deliveryKey: yield* incomingRouteKey(crypto, sender, requestId),
            })
            .pipe(Effect.mapError(failed));
          return { route };
        }),
      ),
      chorus_route_receipt_batch: McpToolAccess.reads((input) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const sender = McpInvocationContext.forwardedChorus(scope);
          if (sender === undefined) return yield* chorusDenied();
          if (Option.isNone(store)) return yield* duetStateUnavailable();
          return yield* RemoteChorusRoutes.readReceipts(sender, input).pipe(
            Effect.provideService(CaptainStore.CaptainStore, store.value),
            Effect.provideService(Digest.Digest, crypto),
            Effect.mapError(failed),
          );
        }),
      ),
      chorus_route_status: McpToolAccess.reads(({ messageId }) =>
        Effect.gen(function* () {
          const { client } = yield* McpInvocationContext.McpInvocationContext;
          if (client?.linked !== true) return yield* chorusDenied();
          if (Option.isNone(store)) return yield* duetStateUnavailable();
          const route = yield* store.value
            .readIncomingChorusRoute({ senderSessionId: client.sessionId, messageId })
            .pipe(Effect.mapError(failed));
          return { route };
        }),
      ),
      duet_project_provision: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          if (Option.isNone(store) || Option.isNone(provisioning))
            return yield* duetStateUnavailable();
          const captains = store.value;
          const denied = new CaptainError({
            code: "locked",
            message:
              "Project provisioning requires the active Duet's own primary conversation in default mode.",
          });
          const active = Effect.gen(function* () {
            const context = yield* readCaller().pipe(Effect.tap(assertLiveCaller));
            const { scope, caller, limits } = context;
            if (
              scope.thread === undefined ||
              scope.thread.subagent === true ||
              scope.client !== undefined ||
              caller === undefined ||
              caller.linkOrigin != null ||
              caller.activeRunId === null ||
              limits.interactionMode !== "default" ||
              (scope.threadCredentialIsLive !== undefined && !(yield* scope.threadCredentialIsLive))
            )
              return yield* denied;
            const captain = yield* captains.findPrimary(scope.thread.threadId);
            if (captain?.kind !== "duet" || captain.archivedAt !== null) return yield* denied;
            return {
              captain,
              approvalContext: [caller.activeRunId, scope.thread.providerSessionId] as const,
            };
          }).pipe(Effect.mapError(() => denied));
          const caller = yield* active.pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({ code: "capability_denied", message: error.message }),
            ),
          );
          const recheck = active.pipe(
            Effect.flatMap((current) =>
              current.captain.id === caller.captain.id &&
              current.captain.primaryThreadId === caller.captain.primaryThreadId &&
              current.approvalContext.every(
                (value, index) => value === caller.approvalContext[index],
              )
                ? Effect.void
                : Effect.fail(denied),
            ),
          );
          return yield* provisioning.value
            .provision(
              input,
              caller,
              ({ message, state, requiresSourceControlWrite }) =>
                Effect.gen(function* () {
                  if (!(yield* McpClientInput.supportsVerifiedApproval)) {
                    return yield* new CaptainError({
                      code: "locked",
                      message:
                        "This provider cannot show a verified T3 Code approval. Use Customize Duet to manage the scope.",
                    });
                  }
                  const response = yield* McpClientInput.askApproval({
                    key: "duet-project-provision",
                    message,
                    state,
                    verifiedOnly: true,
                    ...(requiresSourceControlWrite ? { requiresSourceControlWrite: true } : {}),
                  });
                  return response === "accepted";
                }),
              recheck,
            )
            .pipe(
              Effect.mapError((error) =>
                error.code === "locked"
                  ? new OrchestratorMcpFailure({
                      code: "capability_denied",
                      message: error.message,
                    })
                  : failed(error),
              ),
            );
        }),
      ),
      captain_peer_directory: McpToolAccess.readsAsCaller(({ environmentId }) =>
        Effect.gen(function* () {
          const { service } = yield* peerOwner;
          return yield* service.directory(environmentId).pipe(Effect.mapError(failed));
        }),
      ),
      captain_peer_send: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const { threadId, service } = yield* peerOwner;
          const { caller, limits, scope } = yield* readCaller();
          if (caller === undefined || caller.linkOrigin != null)
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "This caller cannot send captain peer mail. Use Send to captain in chat.",
            });
          const recipient = yield* service
            .contact(input.captainId, input.environmentId)
            .pipe(Effect.mapError(failed));
          const rejection = CaptainPeerMessages.validateCaptainPeerRoute({
            sourceEnvironmentId: scope.environmentId,
            sourceThreadId: threadId,
            recipient,
          });
          if (rejection !== undefined) return yield* failed(rejection);
          const sendInput = yield* encodeApprovalInput([
            threadId,
            caller.activeRunId,
            recipient.environmentId,
            recipient.threadId,
            input,
          ]).pipe(Effect.orDie);
          const digest = Hex.encode(
            yield* crypto
              .digest(Digest.sha256, new TextEncoder().encode(sendInput))
              .pipe(Effect.orDie),
          );
          if (input.intent === "note") {
            if (!(yield* McpClientInput.supportsVerifiedApproval)) {
              return yield* service
                .stagePendingApproval({
                  ...input,
                  id: yield* random.uuidV4(),
                  sourceThreadId: threadId,
                  recipientThreadId: recipient.threadId,
                })
                .pipe(Effect.mapError(failed));
            }
            const approval = yield* McpClientInput.askApproval({
              key: "captain-peer-send",
              state: `captain-peer-send:${digest}`,
              message: `Send this ${input.intent} to ${recipient.name} on ${recipient.environmentLabel}?\n\n${input.text}`,
              verifiedOnly: true,
            });
            if (approval !== "accepted")
              return yield* new OrchestratorMcpFailure({
                code: "capability_denied",
                message:
                  approval === "asked"
                    ? "Waiting for the person's send approval."
                    : "No verified send approval. No message was sent.",
              });
          }
          // A retried handoff call in the same run reuses its id, so the recipient wakes once.
          const id =
            input.intent === "handoff" && caller.activeRunId !== null
              ? `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`
              : yield* random.uuidV4();
          return yield* service
            .send(
              {
                ...input,
                id,
                sourceThreadId: threadId,
                recipientThreadId: recipient.threadId,
              },
              {
                kind: "captain",
                limits: {
                  ...limits,
                  runtimeMode: McpInvocationContext.runtimeModeWithinCeiling(
                    limits.runtimeMode,
                    scope.runtimeModeCeiling,
                  ),
                },
              },
            )
            .pipe(Effect.mapError(failed));
        }),
      ),
      captain_peer_inbox: McpToolAccess.actsAsCaller(() =>
        Effect.gen(function* () {
          const { captain, threadId, service } = yield* peerOwner;
          const { environmentId } = yield* localEnvironment;
          const { messages } = yield* service.mailbox(threadId).pipe(Effect.mapError(failed));
          return {
            messages: yield* Effect.forEach(messages, (message) =>
              message.recipientEnvironmentId !== environmentId ||
              message.recipientCaptainId !== captain.id ||
              message.status !== "delivered"
                ? Effect.succeed(message)
                : service.read(threadId, message.id).pipe(
                    Effect.map(({ status }) => ({ ...message, status })),
                    Effect.mapError(failed),
                  ),
            ),
          };
        }),
      ),
      captain_peer_status: McpToolAccess.actsAsCaller(({ id }) =>
        Effect.gen(function* () {
          const { threadId, service } = yield* peerOwner;
          return yield* service.refresh(threadId, id).pipe(Effect.mapError(failed));
        }),
      ),
      captain_peer_contacts: McpToolAccess.reads(() =>
        Effect.gen(function* () {
          yield* linkedPeer;
          return yield* (yield* peerService).directory().pipe(Effect.mapError(failed));
        }),
      ),
      captain_peer_deliver: McpToolAccess.writes(
        (input) =>
          Effect.gen(function* () {
            const sender = yield* linkedPeerSender;
            return yield* (yield* peerService).receive(input, sender).pipe(Effect.mapError(failed));
          }),
        { linkedCallers: "allowed" },
      ),
      captain_peer_receipt: McpToolAccess.reads(({ id }) =>
        Effect.gen(function* () {
          const sender = yield* linkedPeerSender;
          const receipt = yield* (yield* peerService)
            .linkedReceipt(id, sender)
            .pipe(Effect.mapError(failed));
          return { receipt };
        }),
      ),
      captain_resolve_handoff: McpToolAccess.writes(({ action }) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          if (scope.thread?.subagent === true) return yield* denied();
          const { captain, threadId } = yield* owner;
          const captains = yield* CaptainService.CaptainService;
          return yield* captains
            .resolveHandoff({ captainId: captain.id, primaryThreadId: threadId, action })
            .pipe(Effect.mapError(failed));
        }),
      ),
      captain_assignment_list: McpToolAccess.readsAsCaller((input) =>
        Effect.gen(function* () {
          const { captain } = yield* owner;
          const { environmentId } = yield* localEnvironment;
          const captains = yield* CaptainService.CaptainService;
          return yield* captains
            .assignmentsPage(environmentId, input, captain.id)
            .pipe(Effect.mapError(failed));
        }),
      ),
      captain_assignment_read: McpToolAccess.readsAsCaller((input) =>
        ownAssignment(input).pipe(
          Effect.flatMap((captains) =>
            captains.assignmentExecution(input).pipe(Effect.mapError(failed)),
          ),
        ),
      ),
      captain_assignment_record: McpToolAccess.actsAsCaller((input) =>
        ownAssignment(input).pipe(
          Effect.flatMap((captains) =>
            captains.recordAssignmentResult(input).pipe(Effect.mapError(failed)),
          ),
        ),
      ),
      captain_read: McpToolAccess.readsAsCaller(() =>
        owner.pipe(Effect.map(({ captain }) => captain)),
      ),
      captain_document_read: McpToolAccess.readsAsCaller(({ name }) =>
        owner.pipe(
          Effect.flatMap(({ captain, store }) =>
            store.document(captain, name).pipe(Effect.mapError(failed)),
          ),
        ),
      ),
      captain_document_write: McpToolAccess.actsAsCaller((input) =>
        owner.pipe(
          Effect.flatMap(({ captain, store, threadId }) =>
            store
              .updateDocument({ ...input, captainId: captain.id }, threadId)
              .pipe(Effect.mapError(failed)),
          ),
        ),
      ),
      captain_memory_remember: McpToolAccess.actsAsCaller(({ id, text, essential }) =>
        owner.pipe(
          Effect.flatMap(
            Effect.fnUntraced(function* ({ captain, store, threadId }) {
              return yield* store
                .upsertMemory(
                  {
                    captainId: captain.id,
                    id: id ?? CaptainMemoryId.make(yield* random.uuidV4()),
                    text,
                    essential: essential ?? false,
                  },
                  threadId,
                )
                .pipe(Effect.mapError(failed));
            }),
          ),
        ),
      ),
      captain_memory_forget: McpToolAccess.actsAsCaller(({ id }) =>
        owner.pipe(
          Effect.flatMap(({ captain, store, threadId }) =>
            store
              .deleteMemory({ id, captainId: captain.id }, threadId)
              .pipe(Effect.mapError(failed), Effect.as({ id })),
          ),
        ),
      ),
      captain_memory_search: McpToolAccess.readsAsCaller(({ query }) =>
        owner.pipe(
          Effect.flatMap(
            Effect.fnUntraced(function* ({ captain, store }) {
              const memories = yield* store
                .listMemories(captain.id, { ...(query === undefined ? {} : { query }), limit: 20 })
                .pipe(Effect.mapError(failed));
              const recall =
                Option.isSome(honcho) && honcho.value.enabled
                  ? yield* honcho.value.search(captain, query)
                  : { status: "disabled" as const, results: [] };
              return {
                memories: [
                  ...memories,
                  ...recall.results.slice(0, Math.max(0, 20 - memories.length)).map((hit) => ({
                    id: CaptainMemoryId.make(`honcho-${hit.id}`),
                    captainId: captain.id,
                    text: `Recalled: ${hit.text}`.slice(0, 4_000),
                    essential: false,
                    userControlled: false,
                    createdAt: hit.createdAt,
                    updatedAt: hit.createdAt,
                  })),
                ],
                ...(recall.status === "failed" ? { note: HONCHO_RECALL_NOTE } : {}),
              };
            }),
          ),
        ),
      ),
    } satisfies McpToolAccess.Handlers<typeof CaptainToolkit.tools>;
  }),
);
