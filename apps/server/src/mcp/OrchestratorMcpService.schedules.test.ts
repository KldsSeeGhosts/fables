import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ProviderAdapters from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Launch from "../orchestration-v2/ThreadLaunchService.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Secrets from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import { layerNoTaskFolders } from "../orchestration-v2/ProviderTurnStartService.testkit.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as Mcp from "./OrchestratorMcpService.ts";

const duetThread = liveThreadShell(ThreadId.make("captain:reviewer:0"));
const duetProject = {
  id: duetThread.projectId,
  title: "Duet project",
  workspaceRoot: "/projects/duet",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
};

const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  NodeServices.layer,
  Sqlite.layerMemory,
  ServerSettings.layerTest(),
  ManagedPolicy.layerTest(),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    isScratchProject: () => Effect.succeed(false),
  }),
  Layer.mock(Projects.ProjectService)({
    getById: (id) => (id === duetProject.id ? Effect.succeedSome(duetProject) : Effect.succeedNone),
  }),
  Layer.mock(Providers.ProviderRegistry)({}),
  Layer.mock(ProviderAdapters.ProviderAdapterRegistryV2)({}),
  Layer.mock(Threads.ThreadManagementService)({
    getThreadShell: (id) => Effect.succeed(id === duetThread.id ? duetThread : null),
    getThreadRecords: () => Effect.succeed(idleThreadProjection(duetThread)),
  }),
  Layer.mock(Launch.ThreadLaunchService)({}),
  layerNoTaskFolders,
  Layer.mock(Git.GitVcsDriver)({}),
  Layer.mock(Secrets.SecretRequests)({}),
  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
  Layer.mock(Scheduler.Scheduler)({ register: () => Effect.void }),
);

const client: McpInvocationScope = {
  environmentId: EnvironmentId.make("schedule-test"),
  requestNamespace: "client",
  thread: undefined,
  client: { sessionId: "client", label: "Test", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const fixture = Effect.gen(function* () {
  const schedules = yield* Schedules.ScheduledTaskService;
  const { task } = yield* schedules.upsert({
    title: "Scheduled review",
    prompt: "Review",
    projectId: ProjectId.make("project"),
    schedule: { type: "interval", everyMs: 60_000 },
    enabled: true,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  return { schedules, id: task.id };
});

const layer = Schedules.layer.pipe(Layer.provideMerge(dependencies));

it.effect("confirms Duet schedule saves and streams the same task for follow-through", () =>
  Effect.gen(function* () {
    const schedules = yield* Schedules.ScheduledTaskService;
    const mcp = yield* Mcp.OrchestratorMcpService.pipe(Effect.provide(Mcp.layer));
    const scope: McpInvocationScope = {
      ...client,
      client: undefined,
      thread: {
        threadId: duetThread.id,
        providerSessionId: "duet-session",
        providerInstanceId: duetThread.modelSelection.instanceId,
      },
    };
    const snapshots = yield* schedules.subscribeList().pipe(
      Stream.tap(({ tasks }) =>
        Effect.gen(function* () {
          const task = tasks[0];
          if (task === undefined) {
            const created = yield* mcp.scheduleTask(scope, {
              title: "Scheduled review",
              prompt: "Review the project",
              schedule: { type: "interval", everyMs: 60_000 },
              freshSession: true,
            });
            expect(created).toMatchObject({
              created: true,
              boundThreadId: duetThread.id,
              projectId: duetThread.projectId,
              threadMode: "fresh_session",
              enabled: true,
            });
            expect(created.nextRunAt).not.toBeNull();
          } else if (task.enabled) {
            const updated = yield* mcp.updateScheduledTask(scope, {
              scheduledTaskId: task.id,
              enabled: false,
            });
            expect(updated).toMatchObject({
              created: false,
              scheduledTaskId: task.id,
              boundThreadId: duetThread.id,
              threadMode: "fresh_session",
              enabled: false,
              nextRunAt: null,
            });
          }
        }),
      ),
      Stream.take(3),
      Stream.runCollect,
    );
    const [enabled] = snapshots[1]!.tasks;
    expect(enabled).toMatchObject({
      title: "Scheduled review",
      threadId: duetThread.id,
      enabled: true,
    });
    expect(snapshots[2]!.tasks).toMatchObject([
      { id: enabled!.id, enabled: false, nextRunAt: null },
    ]);
    const { task } = yield* schedules.setEnabled({ id: enabled!.id, enabled: true });
    expect(task.nextRunAt).not.toBeNull();
  }).pipe(Effect.provide(layer)),
);

it.effect("a replayed schedule_task request reports an update, not a second create", () =>
  Effect.gen(function* () {
    const mcp = yield* Mcp.OrchestratorMcpService.pipe(Effect.provide(Mcp.layer));
    const scope: McpInvocationScope = {
      ...client,
      client: undefined,
      thread: {
        threadId: duetThread.id,
        providerSessionId: "duet-session",
        providerInstanceId: duetThread.modelSelection.instanceId,
      },
    };
    const request = {
      prompt: "Review the project",
      schedule: { type: "interval", everyMs: 60_000 },
      clientRequestId: "replayed-schedule",
    } as const;
    const first = yield* mcp.scheduleTask(scope, request);
    const replay = yield* mcp.scheduleTask(scope, request);
    expect(first.created).toBe(true);
    expect(replay).toMatchObject({ created: false, scheduledTaskId: first.scheduledTaskId });
  }).pipe(Effect.provide(layer)),
);

it.effect("an MCP edit cannot recreate a concurrently deleted schedule", () =>
  Effect.gen(function* () {
    const { schedules, id } = yield* fixture;
    const editing = {
      ...schedules,
      list: () => schedules.list().pipe(Effect.tap(() => schedules.delete({ id }))),
    };
    const result = yield* Mcp.OrchestratorMcpService.pipe(
      Effect.flatMap((mcp) =>
        mcp.updateScheduledTask(client, { scheduledTaskId: id, enabled: false }),
      ),
      Effect.provide(Mcp.layer),
      Effect.provideService(Schedules.ScheduledTaskService, editing),
      Effect.result,
    );
    expect((yield* schedules.list()).tasks).toEqual([]);
    expect(result._tag).toBe("Failure");
  }).pipe(Effect.provide(layer)),
);
