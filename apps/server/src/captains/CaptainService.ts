import {
  CaptainError,
  captainPrimaryThreadId,
  CommandId,
  EventId,
  type ThreadId,
  type CaptainCreateInput,
  type Captain,
  CaptainId,
  type EnvironmentId,
  type CaptainResetInput,
  type CaptainResolveHandoffInput,
  type CaptainUpdateInput,
  type CaptainUpdateDocumentInput,
  type OrchestrationV2CreationSource,
  type OrchestrationV2Run,
  type OrchestrationV2DomainEvent,
  type CaptainDelegatedTasksInput,
  type CaptainHandoffFacts,
  OrchestrationV2SubagentJson,
  type ProjectId,
  type FleetProjectOwnershipInput,
  fleetProjectIdForProject,
  type FleetProjectRecord,
  type FleetExecutionCapabilities,
  type CaptainSnapshot,
  repositoryGroupingKeyOf,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import * as RcMap from "effect/RcMap";
import * as SqlClient from "effect/sql/SqlClient";
import * as KeyedLock from "@t3tools/shared/KeyedLock";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import {
  queuedRunCancellationEvents,
  queuedRunsInDeliveryOrder,
} from "../orchestration-v2/QueuedRunOrder.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { OrchestrationEventStore } from "../persistence/OrchestrationEventStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as AssignmentChanges from "./CaptainAssignmentChanges.ts";
import * as CaptainHandoff from "./captainHandoff.ts";
import * as CaptainStore from "./CaptainStore.ts";
import { makeCaptainAssignments } from "./captainAssignments.ts";
import { readPeerFleetProject } from "./fleetProjectProbe.ts";
import {
  hasUnsettledCaptainCrew,
  isRolloverCompactionMessage,
  rolloverSendInput,
  type CaptainImmediateRollover,
} from "./captainRollover.ts";

const decodeSubagentPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2SubagentJson),
);
const encodeConversationIds = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

const invalid = (message: string) => new CaptainError({ code: "invalid_request", message });
const timestamp = Effect.map(DateTime.now, DateTime.formatIso);

const RESET_BLOCKING_RUN_STATUSES = [
  "preparing",
  "queued",
  "starting",
  "running",
] as const satisfies ReadonlyArray<OrchestrationV2Run["status"]>;

const affectsAssignments = (event: OrchestrationV2DomainEvent) =>
  event.type === "thread.created" ||
  event.type === "thread.deleted" ||
  event.type === "thread.metadata-updated" ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "subagent.updated" ||
  (event.type === "runtime-request.updated" &&
    event.payload.kind !== "auth_refresh" &&
    event.payload.kind !== "dynamic_tool_call") ||
  (event.type === "message.updated" && event.payload.role === "user");

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const eventSink = yield* EventSink.EventSinkV2;
  const store = yield* CaptainStore.CaptainStore;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const launch = yield* ThreadLaunch.ThreadLaunchService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const projects = yield* ProjectService.ProjectService;
  const schedules = yield* ScheduledTaskService.ScheduledTaskService;
  const handoffLocks = yield* KeyedLock.make<ThreadId>();
  const serverEnvironmentOption = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const providersOption = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const peer = yield* Effect.serviceOption(PeerMcpClient.PeerMcpClient);
  const applicationEvents = yield* Effect.serviceOption(OrchestrationEventStore);
  const assignments = yield* makeCaptainAssignments;
  const subscribeAssignmentChanges = yield* AssignmentChanges.makeSubscription;
  const reconcileLocalFleetProjects = Effect.fnUntraced(function* () {
    if (Option.isNone(serverEnvironmentOption)) return;
    yield* store.reconcileFleetProjects(yield* serverEnvironmentOption.value.getEnvironmentId);
  });
  if (Option.isSome(serverEnvironmentOption)) {
    const reconcile = reconcileLocalFleetProjects().pipe(
      Effect.catch((error) => Effect.logWarning("Could not reconcile fleet projects.", { error })),
    );
    if (Option.isSome(applicationEvents)) {
      const events = applicationEvents.value;
      const afterSequence = yield* events.latestApplicationSequence.pipe(Effect.option);
      if (Option.isSome(afterSequence)) {
        yield* events.streamApplicationEvents({ afterSequence: afterSequence.value }).pipe(
          Stream.filter((event) => "aggregateKind" in event),
          Stream.runForEach((event) =>
            (event.type === "project.created" ? reconcile : Effect.void).pipe(
              Effect.andThen(store.notifyFleet),
            ),
          ),
          Effect.catch((error) => Effect.logWarning("Could not watch fleet projects.", { error })),
          Effect.forkScoped,
        );
      }
    }
    yield* reconcile;
  }
  const saveProfile = (profile: Captain, changesScope = true) =>
    changesScope && Option.isSome(serverEnvironmentOption)
      ? sql
          .withTransaction(
            store.save(profile).pipe(Effect.tap(() => reconcileLocalFleetProjects())),
          )
          .pipe(Effect.catchTags({ SqlError: CaptainStore.captainUnavailable }))
      : store.save(profile);

  const assignmentStreams = yield* RcMap.make({
    lookup: (environmentId: EnvironmentId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const profileChanges = yield* store.subscribeProfileChanges;
          const assignmentChanges = yield* subscribeAssignmentChanges;
          const sequence = yield* eventSink.latestSequence().pipe(Effect.option);
          const orchestrationChanges = Option.isSome(sequence)
            ? eventSink.stream({ afterSequence: sequence.value }).pipe(
                Stream.filter(({ event }) => affectsAssignments(event)),
                Stream.as(undefined),
                Stream.catch(() => Stream.empty),
              )
            : Stream.empty;
          const changes = Stream.mergeAll(
            [profileChanges.pipe(Stream.as(undefined)), assignmentChanges, orchestrationChanges],
            { concurrency: "unbounded" },
          ).pipe(
            Stream.buffer({ capacity: 1, strategy: "sliding" }),
            Stream.debounce("250 millis"),
          );
          return Stream.concat(
            Stream.make(undefined),
            Stream.merge(changes, Stream.tick("30 seconds").pipe(Stream.drop(1))),
          );
        }),
      ).pipe(
        Stream.mapEffect(() => assignments.livePage(environmentId)),
        Stream.changesWith((before, after) => JSON.stringify(before) === JSON.stringify(after)),
        Stream.share({ capacity: 1, strategy: "sliding", replay: 1 }),
      ),
  });

  const validateScope = Effect.fn("CaptainService.validateScope")(function* (
    ids: ReadonlyArray<ProjectId>,
  ) {
    const distinctIds = [...new Set(ids)];
    for (const id of distinctIds) {
      const project = yield* projects
        .getById(id)
        .pipe(Effect.catch(CaptainStore.captainUnavailable));
      if (Option.isNone(project)) return yield* invalid(`Project ${id} was not found.`);
    }
    return distinctIds;
  });

  const posix = (value: string) => value.replaceAll("\\", "/");
  const repositoryEvidence = (project: {
    readonly workspaceRoot: string;
    readonly repositoryIdentity?: Parameters<typeof repositoryGroupingKeyOf>[0] | null | undefined;
  }) => {
    const identity = project.repositoryIdentity;
    if (identity == null) return { repositoryKey: null, scopePath: null };
    const repositoryKey = repositoryGroupingKeyOf(identity);
    if (identity.rootPath === undefined) return { repositoryKey, scopePath: null };
    const root = posix(identity.rootPath).replace(/\/+$/, "");
    const workspace = posix(project.workspaceRoot).replace(/\/+$/, "");
    const scopePath =
      workspace === root
        ? null
        : workspace.startsWith(`${root}/`)
          ? workspace.slice(root.length + 1)
          : null;
    return { repositoryKey, scopePath };
  };

  const localFleetCapabilities = Effect.fn("CaptainService.localFleetCapabilities")(
    function* (): Effect.fn.Return<FleetExecutionCapabilities | null> {
      if (Option.isNone(serverEnvironmentOption)) return null;
      const [descriptor, installed] = yield* Effect.all(
        [
          serverEnvironmentOption.value.getDescriptor,
          Option.isSome(providersOption) ? providersOption.value.getProviders : Effect.succeed([]),
        ],
        { concurrency: 2 },
      );
      return {
        platform: descriptor.platform,
        access: "local",
        providers: installed
          .filter((provider) => provider.enabled && provider.installed)
          .map((provider) => ({
            providerInstanceId: provider.instanceId,
            driverKind: provider.driver,
            models: provider.models.map((model) => ({ id: model.slug, label: model.name })),
            canRunChildTask:
              provider.status !== "disabled" &&
              provider.status !== "error" &&
              provider.auth.status !== "unauthenticated" &&
              (provider.availability ?? "available") === "available" &&
              provider.unavailableReason === undefined,
            constraints: [
              ...(provider.supportedRuntimeModes === undefined
                ? []
                : [`runtimeModes:${provider.supportedRuntimeModes.join(",")}`]),
              ...(provider.showInteractionModeToggle === false
                ? ["interactionMode:default-only"]
                : []),
            ],
          })),
        concurrencyBudget: null,
        observedAt: DateTime.formatIso(yield* DateTime.now),
      };
    },
  );

  const fleetSnapshot = Effect.fn("CaptainService.fleetSnapshot")(function* (
    snapshot: CaptainSnapshot,
  ): Effect.fn.Return<CaptainSnapshot, CaptainError> {
    if (Option.isNone(serverEnvironmentOption))
      return { ...snapshot, fleetProjects: [], fleetEnvironments: [] };
    const descriptor = yield* serverEnvironmentOption.value.getDescriptor;
    const [owned, shells, capabilities] = yield* Effect.all(
      [
        store.listFleetProjects(descriptor.environmentId),
        projects.listShells({}).pipe(Effect.catch(CaptainStore.captainUnavailable)),
        localFleetCapabilities(),
      ],
      { concurrency: 3 },
    );
    const evidence = new Map(shells.map((project) => [project.id, repositoryEvidence(project)]));
    const fleetProjects = owned.map((project): FleetProjectRecord => ({
      ...project,
      ...evidence.get(project.projectId),
    }));
    const local =
      capabilities === null
        ? []
        : [
            {
              environmentId: descriptor.environmentId,
              label: descriptor.label,
              capabilities,
            },
          ];
    const remote = yield* store.listFleetEnvironmentCapabilities();
    return {
      ...snapshot,
      fleetProjects,
      fleetEnvironments: [
        ...local,
        ...remote.filter((report) => report.environmentId !== descriptor.environmentId),
      ],
    };
  });

  const changeFleetProjectOwnership = Effect.fn("CaptainService.changeFleetProjectOwnership")(
    function* (input: FleetProjectOwnershipInput) {
      if (Option.isNone(serverEnvironmentOption)) {
        return yield* invalid("Fleet project ownership requires an environment descriptor.");
      }
      const environmentId = yield* serverEnvironmentOption.value.getEnvironmentId;
      if (
        input._tag === "replica" &&
        input.replicaOf !== null &&
        input.replicaOf.environmentId !== environmentId
      ) {
        if (Option.isNone(peer))
          return yield* invalid("Link the fleet project's authority environment first.");
        const { project } = yield* readPeerFleetProject(peer.value, input.replicaOf.environmentId, {
          projectId: input.replicaOf.projectId,
        }).pipe(Effect.mapError((error) => invalid(error.message)));
        if (project === null || project.replicaOf !== null) {
          return yield* invalid(
            "Select the fleet project's authority project, not another replica.",
          );
        }
      }
      if (
        input._tag === "assign" &&
        input.owner !== null &&
        input.owner.environmentId !== environmentId
      ) {
        if (Option.isNone(peer))
          return yield* invalid("Link the proposed owner's environment first.");
        const { activeDuet, project } = yield* readPeerFleetProject(
          peer.value,
          input.owner.environmentId,
          {
            captainId: CaptainId.make(input.owner.captainId),
            fleetProjectId: fleetProjectIdForProject(environmentId, input.projectId),
          },
        ).pipe(Effect.mapError((error) => invalid(error.message)));
        if (!activeDuet || project === null || project.replicaOf === null) {
          return yield* invalid(
            "Select an active Duet on an environment with exactly one registered replica of this project.",
          );
        }
      }
      return yield* store.withProfileLock(
        Effect.gen(function* () {
          yield* store.reconcileFleetProjects(environmentId);
          return yield* store.changeFleetProjectOwnership(environmentId, input);
        }),
      );
    },
  );

  const createPrimaryThread = Effect.fn("CaptainService.createPrimaryThread")(function* (
    threadId: ThreadId,
    projectId: ProjectId,
    title: string,
    settings: Pick<CaptainCreateInput, "modelSelection" | "runtimeMode" | "interactionMode"> & {
      readonly creationSource: OrchestrationV2CreationSource;
    },
  ) {
    yield* launch
      .launch({
        commandId: CommandId.make(`captain-primary:${threadId}`),
        threadId,
        projectId,
        title,
        titleRenamed: true,
        modelSelection: settings.modelSelection,
        runtimeMode: settings.runtimeMode,
        interactionMode: settings.interactionMode,
        workspaceStrategy: { type: "root" },
        createdBy: "user",
        creationSource: settings.creationSource,
      })
      .pipe(Effect.catch(CaptainStore.captainUnavailable));
  });

  const create = Effect.fn("CaptainService.create")(
    function* (input: CaptainCreateInput, fleet = false) {
      const kind = input.kind ?? "duet";
      if (kind === "chorus" && !fleet) {
        return yield* invalid("Chorus is created automatically on its home machine.");
      }
      const existing = yield* store.find(input.captainId);
      if (existing !== undefined) return existing;
      const scopedProjectIds =
        kind === "chorus" ? [] : yield* validateScope(input.scopedProjectIds);
      const projectId =
        scopedProjectIds[0] ??
        (yield* folders.ensureScratchProject.pipe(
          Effect.catchTags({
            ScratchUnavailableError: () =>
              invalid(
                kind === "chorus"
                  ? "A Chorus requires a scratch folder, which is unavailable in this environment."
                  : "This environment has no scratch folder. Add a project to the Duet's workspace scope.",
              ),
            ScratchFolderError: CaptainStore.captainUnavailable,
            ScratchProjectError: CaptainStore.captainUnavailable,
          }),
        )).projectId;
      const { name, role, instructions, avatar } = input;
      const reportPolicy = kind === "chorus" ? "react" : input.reportPolicy;
      const coordinatorOnly = kind === "chorus" ? true : (input.coordinatorOnly ?? false);
      const now = yield* timestamp;
      const primaryThreadId = captainPrimaryThreadId(input.captainId, 0);
      yield* createPrimaryThread(primaryThreadId, projectId, name, {
        ...input,
        creationSource: input.creationSource ?? "web",
      });
      const captain = yield* saveProfile({
        id: input.captainId,
        name,
        role,
        instructions,
        avatar,
        reportPolicy,
        coordinatorOnly,
        inlineEditsEnabled: kind === "duet" && input.inlineEditsEnabled === true,
        kind,
        scopedProjectIds,
        primaryThreadId,
        earlierThreadIds: [],
        earlierThreadEndReasons: [],
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      });
      yield* store.notify(captain.id);
      return captain;
    },
    Effect.uninterruptible,
    store.withProfileLock,
  );

  const update = Effect.fn("CaptainService.update")(
    function* (input: CaptainUpdateInput) {
      const { captainId, scopedProjectIds } = input;
      const current = yield* store.requireCaptain(captainId);
      if (current.kind === "chorus") {
        if (scopedProjectIds !== undefined && scopedProjectIds.length > 0) {
          return yield* invalid("A Chorus cannot have a workspace scope.");
        }
        if (input.reportPolicy !== undefined && input.reportPolicy !== "react") {
          return yield* invalid("A Chorus must use the react report policy.");
        }
        if (input.coordinatorOnly === false) {
          return yield* invalid("A Chorus must be coordinator-only.");
        }
      }
      let avatar = input.avatar ?? current.avatar;
      // Older clients omit palette. A different fallback color means they picked a new color.
      if (
        avatar.palette === undefined &&
        avatar.color === current.avatar.color &&
        current.avatar.palette !== undefined
      ) {
        avatar = { ...avatar, palette: current.avatar.palette };
      }
      // Older clients also drop the emblem name; keeping its stored shape means it was kept.
      if (
        avatar.emblem === undefined &&
        avatar.preset === current.avatar.preset &&
        current.avatar.emblem !== undefined
      ) {
        avatar = { ...avatar, emblem: current.avatar.emblem };
      }
      const captain = yield* saveProfile(
        {
          ...current,
          name: input.name ?? current.name,
          role: input.role ?? current.role,
          instructions: input.instructions ?? current.instructions,
          avatar,
          reportPolicy: input.reportPolicy ?? current.reportPolicy,
          coordinatorOnly: input.coordinatorOnly ?? current.coordinatorOnly,
          inlineEditsEnabled:
            current.kind === "duet" &&
            (input.inlineEditsEnabled ?? current.inlineEditsEnabled) === true,
          scopedProjectIds:
            scopedProjectIds === undefined
              ? current.scopedProjectIds
              : yield* validateScope(scopedProjectIds),
          updatedAt: yield* timestamp,
        },
        scopedProjectIds !== undefined,
      );
      yield* store.notify(captain.id);
      return captain;
    },
    Effect.uninterruptible,
    store.withProfileLock,
  );

  const setArchived = Effect.fn("CaptainService.setArchived")(
    function* ({ captainId }: { readonly captainId: CaptainId }, archived: boolean, fleet = false) {
      const current = yield* store.requireCaptain(captainId);
      if (current.kind === "chorus" && !fleet) {
        return yield* invalid("Change the Chorus home in Settings.");
      }
      if ((current.archivedAt !== null) === archived) return current;
      const now = yield* timestamp;
      const captain = yield* saveProfile({
        ...current,
        archivedAt: archived ? now : null,
        updatedAt: now,
      });
      yield* store.notify(captain.id);
      return captain;
    },
    Effect.uninterruptible,
    store.withProfileLock,
  );

  const recoverHandoff = Effect.fn("CaptainService.recoverHandoff")(function* (
    job: CaptainStore.CaptainHandoffJob,
  ) {
    let facts: CaptainHandoffFacts | undefined;
    if (job.factsJson !== null) {
      const decoded = yield* Effect.result(store.decodeCaptainHandoffFacts(job.factsJson));
      if (decoded._tag === "Success") facts = decoded.success;
    }
    if (facts === undefined) {
      const captain = yield* store.requireCaptain(job.captainId);
      const prepared = yield* Effect.result(
        CaptainHandoff.prepare({
          captain,
          previousThreadId: job.previousThreadId,
          scheduledTaskThreadId: job.primaryThreadId,
          resetReason: job.reason,
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
      );
      if (prepared._tag === "Failure") {
        return yield* store.failCaptainHandoff({ job, failureCode: "preparation_failed" });
      }
      facts = prepared.success;
    }

    yield* store
      .writeCaptainHandoffPresentation({ job, facts })
      .pipe(
        Effect.catch(() => store.failCaptainHandoff({ job, facts, failureCode: "write_failed" })),
      );
  });

  const recoverCaptainHandoff = Effect.fn("CaptainService.recoverCaptainHandoff")(
    function* (threadId: ThreadId) {
      const job = yield* store.readCaptainHandoff(threadId);
      if (job !== undefined && CaptainStore.isUnresolvedCaptainHandoff(job)) {
        yield* recoverHandoff(job);
      }
    },
    (effect, threadId) =>
      handoffLocks
        .withLock(threadId, effect)
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not recover a Duet handoff.", { threadId, cause }),
          ),
        ),
  );

  const resolveHandoff = Effect.fn("CaptainService.resolveHandoff")(
    function* (input: CaptainResolveHandoffInput) {
      const captain = yield* store.requireCaptain(input.captainId);
      if (input.primaryThreadId !== captain.primaryThreadId) {
        return yield* new CaptainError({
          code: "conflict",
          message: "The Duet's primary conversation has already changed.",
        });
      }
      const job = yield* store.readCaptainHandoff(input.primaryThreadId);
      if (job === undefined) return yield* invalid("This conversation has no reset handoff.");
      if (!CaptainStore.isUnresolvedCaptainHandoff(job)) {
        return CaptainStore.captainHandoffRecovery(job);
      }
      if (input.action === "retry") {
        yield* recoverHandoff(job);
      } else {
        yield* store.abandonCaptainHandoff(job);
      }
      const updated = yield* store.readCaptainHandoff(input.primaryThreadId);
      if (updated === undefined) return yield* invalid("This conversation has no reset handoff.");
      return CaptainStore.captainHandoffRecovery(updated);
    },
    Effect.uninterruptible,
    (effect, input) => handoffLocks.withLock(input.primaryThreadId, effect),
    store.withProfileLock,
  );

  const requireQuietConversation = Effect.fn("CaptainService.requireQuietConversation")(function* (
    threadId: ThreadId,
    waitForCrew: boolean,
    moveQueue: boolean,
  ) {
    const shell = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.catch(CaptainStore.captainUnavailable));
    if (shell === null) return yield* invalid("The Duet's previous thread could not be found.");
    const records = yield* threads
      .getThreadRecords(threadId, ["runs", "subagents"], {
        runStatuses: RESET_BLOCKING_RUN_STATUSES,
        ...(waitForCrew ? { omitSettledSubagents: true } : { subagentIds: [] }),
      })
      .pipe(Effect.catch(CaptainStore.captainUnavailable));
    if (
      records.runs.some(
        (run) =>
          (RESET_BLOCKING_RUN_STATUSES as ReadonlyArray<OrchestrationV2Run["status"]>).includes(
            run.status,
          ) && !(moveQueue && run.status === "queued"),
      )
    )
      return yield* invalid(
        "The Duet is still working. Stop or wait for the current turn before resetting.",
      );
    if (waitForCrew && hasUnsettledCaptainCrew(records.subagents)) {
      return yield* invalid("The Duet still has active delegated tasks.");
    }
    return records;
  });

  const resetConversation = Effect.fn("CaptainService.resetConversation")(
    function* (input: CaptainResetInput, immediate?: CaptainImmediateRollover) {
      const current = yield* store.requireCaptain(input.captainId);
      const { primaryThreadId: previousId } = current;
      if (input.expectedThreadId !== previousId) {
        if (current.earlierThreadIds[0] === input.expectedThreadId) {
          yield* recoverCaptainHandoff(previousId);
          return current;
        }
        return yield* new CaptainError({
          code: "conflict",
          message: "The Duet's primary conversation has already changed.",
        });
      }
      if (current.archivedAt !== null)
        return yield* invalid("Restore the Duet before resetting it.");
      if (yield* store.hasUnresolvedCaptainHandoff(previousId)) {
        return yield* invalid("Retry or abandon the pending handoff before resetting again.");
      }
      const primaryThreadId = captainPrimaryThreadId(
        current.id,
        current.earlierThreadIds.length + 1,
      );
      const captain = yield* threadCommands.withLock(
        previousId,
        Effect.gen(function* () {
          const { thread: previous, runs } = yield* requireQuietConversation(
            previousId,
            input.reason === "threshold",
            immediate !== undefined,
          );
          const queuedRuns =
            immediate === undefined ? [] : runs.filter((run) => run.status === "queued");
          const queue =
            queuedRuns.length === 0
              ? undefined
              : yield* threads
                  .getThreadRecords(previousId, ["messages", "attempts", "nodes"], {
                    messageIds: queuedRuns.map((run) => run.userMessageId),
                    attemptIds: queuedRuns.flatMap((run) =>
                      run.activeAttemptId === null ? [] : [run.activeAttemptId],
                    ),
                    nodeIds: queuedRuns.flatMap((run) =>
                      run.rootNodeId === null ? [] : [run.rootNodeId],
                    ),
                  })
                  .pipe(Effect.catch(CaptainStore.captainUnavailable));
          const queuedMessages = new Map(queue?.messages.map((message) => [message.id, message]));
          const followUps = queuedRunsInDeliveryOrder({
            runs: queuedRuns,
            messages: queue?.messages ?? [],
          }).flatMap((run) => {
            const message = queuedMessages.get(run.userMessageId);
            return message?.role === "user" &&
              message.delegatedCompletion === undefined &&
              message.notification === undefined
              ? [{ run, message }]
              : [];
          });
          // Read before the reset moves scheduled tasks; NOTES.md changes only once the reset commits.
          const handoff = yield* CaptainHandoff.prepare({
            captain: current,
            previousThreadId: previousId,
            resetReason: input.reason ?? "manual",
          }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.asSome,
            Effect.catch((cause) =>
              Effect.logWarning("Could not read the Duet handoff before resetting.", {
                cause,
              }).pipe(Effect.as(Option.none<CaptainHandoffFacts>())),
            ),
          );
          yield* createPrimaryThread(primaryThreadId, previous.projectId, current.name, previous);

          const commitReset = Effect.gen(function* () {
            yield* schedules
              .rebindThreadTasks(previousId, primaryThreadId)
              .pipe(Effect.catch(CaptainStore.captainUnavailable));
            if (immediate?.failedMessage !== undefined) {
              yield* store.saveRolloverResend(
                immediate.run.id,
                immediate.failedMessage.id,
                rolloverSendInput(
                  primaryThreadId,
                  previous.projectId,
                  immediate.failedMessage,
                  immediate.run,
                  true,
                ),
              );
            }
            for (const { run, message } of followUps) {
              if (isRolloverCompactionMessage(message)) continue;
              yield* store.saveRolloverResend(
                run.id,
                message.id,
                rolloverSendInput(primaryThreadId, previous.projectId, message, run, false),
              );
            }
            const now = yield* DateTime.now;
            if (queue !== undefined && followUps.length > 0) {
              // Cancel queued compactions too. The new thread has no history to compact.
              yield* eventSink
                .write({
                  events: followUps.flatMap(({ run }) =>
                    queuedRunCancellationEvents(queue, run, now).map((event, index) => ({
                      ...event,
                      id: EventId.make(`captain-rollover-cancel:${run.id}:${index}`),
                    })),
                  ),
                })
                .pipe(Effect.catch(CaptainStore.captainUnavailable));
            }
            const saved = yield* store.save({
              ...current,
              primaryThreadId,
              earlierThreadIds: [previousId, ...current.earlierThreadIds],
              earlierThreadEndReasons: [
                input.reason ?? "manual",
                ...(current.earlierThreadEndReasons ?? []),
              ],
              updatedAt: DateTime.formatIso(now),
            });
            yield* store.saveHandoffIntent({
              captainId: current.id,
              previousThreadId: previousId,
              primaryThreadId,
              reason: input.reason ?? "manual",
              facts: Option.getOrNull(handoff),
            });
            return saved;
          });
          const captain = yield* followUps.length === 0
            ? sql
                .withTransaction(commitReset)
                .pipe(Effect.catchTags({ SqlError: CaptainStore.captainUnavailable }))
            : eventSink.withProviderBatch(commitReset).pipe(
                Effect.catchTags({
                  EventSinkWriteError: CaptainStore.captainUnavailable,
                  EventSinkStreamError: CaptainStore.captainUnavailable,
                }),
              );
          return captain;
        }),
      );
      yield* schedules.invalidateList;
      yield* store.notify(captain.id);
      yield* recoverCaptainHandoff(captain.primaryThreadId);
      return captain;
    },
    Effect.uninterruptible,
    store.withProfileLock,
  );

  const delegatedTasksPage = Effect.fn("CaptainService.delegatedTasksPage")(function* (
    input: CaptainDelegatedTasksInput,
  ) {
    const captain = yield* store.requireCaptain(input.captainId);
    const conversationIds = yield* encodeConversationIds([
      captain.primaryThreadId,
      ...captain.earlierThreadIds,
    ]).pipe(Effect.catch(CaptainStore.captainUnavailable));
    const [cursorStartedAt = "", cursorSubagentId = ""] = (input.cursor ?? "").split("|");
    const rows = yield* sql<{
      readonly payloadJson: string;
      readonly startedAt: string | null;
      readonly subagentId: string;
    }>`
      SELECT payload_json AS payloadJson, started_at AS startedAt, subagent_id AS subagentId
      FROM orchestration_v2_projection_subagents
      WHERE origin = 'app_owned'
        AND thread_id IN (SELECT value FROM json_each(${conversationIds}))
        AND ${
          input.cursor === null
            ? sql`1 = 1`
            : sql`(
              COALESCE(started_at, '') < ${cursorStartedAt}
              OR (COALESCE(started_at, '') = ${cursorStartedAt} AND subagent_id > ${cursorSubagentId})
            )`
        }
      ORDER BY COALESCE(started_at, '') DESC, subagent_id ASC
      LIMIT ${input.limit + 1}
    `.pipe(Effect.catch(CaptainStore.captainUnavailable));
    const pageRows = rows.slice(0, input.limit);
    const subagents = yield* Effect.forEach(pageRows, (row) =>
      decodeSubagentPayload(row.payloadJson),
    ).pipe(Effect.catch(CaptainStore.captainUnavailable));
    const last = pageRows.at(-1);
    const hasMore = rows.length > input.limit;
    return {
      subagents,
      hasMore,
      nextCursor:
        hasMore && last !== undefined ? `${last.startedAt ?? ""}|${last.subagentId}` : null,
    };
  });

  const deleteCaptain = Effect.fn("CaptainService.delete")(
    function* ({ captainId }: { readonly captainId: CaptainId }) {
      const current = yield* store.find(captainId);
      if (current?.kind === "chorus") {
        return yield* invalid("Change the Chorus home in Settings.");
      }
      if (current !== undefined) {
        const remove = store.remove(captainId);
        yield* handoffLocks.withLock(
          current.primaryThreadId,
          Option.isSome(serverEnvironmentOption)
            ? sql
                .withTransaction(remove.pipe(Effect.andThen(reconcileLocalFleetProjects())))
                .pipe(Effect.catchTags({ SqlError: CaptainStore.captainUnavailable }))
            : remove,
        );
      }
    },
    Effect.uninterruptible,
    store.withProfileLock,
  );

  const updateNotesWithRecovery = Effect.fn("CaptainService.updateNotesWithRecovery")(function* (
    input: CaptainUpdateDocumentInput,
  ) {
    const captain = yield* store.requireCaptain(input.captainId);
    return yield* handoffLocks.withLock(
      captain.primaryThreadId,
      Effect.gen(function* () {
        const job = yield* store.readCaptainHandoff(captain.primaryThreadId);
        const updated = yield* store.updateDocument(input);
        if (job === undefined || !CaptainStore.isUnresolvedCaptainHandoff(job)) return updated;
        return yield* recoverHandoff(job).pipe(
          Effect.andThen(store.document(captain, "NOTES.md")),
          Effect.catch((cause) =>
            Effect.logWarning("Could not recover a Duet handoff after editing notes.", {
              threadId: captain.primaryThreadId,
              cause,
            }).pipe(Effect.as(updated)),
          ),
        );
      }),
    );
  }, store.withProfileLock);

  return {
    create,
    update,
    archive: (input: { readonly captainId: CaptainId }, fleet = false) =>
      setArchived(input, true, fleet),
    unarchive: (input: { readonly captainId: CaptainId }, fleet = false) =>
      setArchived(input, false, fleet),
    delete: deleteCaptain,
    resetConversation,
    resolveHandoff,
    recoverCaptainHandoff,
    delegatedTasksPage,
    assignmentsPage: assignments.page,
    assignmentExecution: assignments.execution,
    ownsLocalAssignment: assignments.ownsLocalAssignment,
    recordAssignmentResult: assignments.record,
    subscribeAssignments: (environmentId: EnvironmentId) =>
      Stream.unwrap(RcMap.get(assignmentStreams, environmentId)),
    changeFleetProjectOwnership,
    subscribe: (
      input: Parameters<typeof store.subscribe>[0],
    ): Stream.Stream<CaptainSnapshot, CaptainError> =>
      input.captainId === undefined
        ? store.subscribe(input).pipe(
            Stream.mapEffect(fleetSnapshot),
            Stream.map((snapshot) => ({ ...snapshot, assignmentTracking: true as const })),
          )
        : store.subscribe(input),
    subscribeContinuity: store.subscribeContinuity,
    updateDocument: (input: CaptainUpdateDocumentInput, ownerThreadId?: ThreadId) =>
      input.name === "NOTES.md" && ownerThreadId === undefined
        ? updateNotesWithRecovery(input)
        : store.updateDocument(input, ownerThreadId),
    upsertMemory: store.upsertMemory,
    deleteMemory: store.deleteMemory,
  };
});

export class CaptainService extends Context.Service<CaptainService, Effect.Success<typeof make>>()(
  "t3/captains/CaptainService",
) {}

export const layer = Layer.effect(CaptainService, make);
