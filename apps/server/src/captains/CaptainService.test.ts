import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import {
  CaptainId,
  CaptainMemoryId,
  CaptainSnapshot,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ScheduledTaskError,
  ThreadId,
  type CaptainCreateInput,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import {
  type ThreadLaunchInput,
  ThreadLaunchService,
} from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as CaptainHandoff from "./captainHandoff.ts";
import * as AssignmentChanges from "./CaptainAssignmentChanges.ts";
import * as CaptainService from "./CaptainService.ts";
import * as CaptainStore from "./CaptainStore.ts";
import { captainDelegationProject, makeCaptainCanWake } from "./captainDelegation.ts";
import { DUET_CONTEXT_MAX_BYTES, makeReadCaptainTurnContext } from "./captainTurnContext.ts";

const scratch = ProjectId.make("scratch");
const project = ProjectId.make("project");
const secondProject = ProjectId.make("project-2");
const localEnvironment = EnvironmentId.make("local");
const encodeSnapshot = Schema.encodeEffect(CaptainSnapshot);
const decodeSnapshot = Schema.decodeEffect(CaptainSnapshot);
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
const input = {
  captainId: CaptainId.make("maria"),
  name: "Maria",
  role: "Coordinator",
  instructions: "Keep the change focused.",
  avatar: { preset: "compass", color: "violet" },
  reportPolicy: "context",
  scopedProjectIds: [],
  modelSelection,
  runtimeMode: "approval-required",
  interactionMode: "default",
} satisfies CaptainCreateInput;

const insertRoutine = (
  sql: SqlClient.SqlClient,
  row: { readonly id: string; readonly threadId: ThreadId | null; readonly enabled: boolean },
) => {
  const now = "2026-11-01T07:00:00.000Z";
  return sql`INSERT INTO scheduled_tasks (
    task_id, title, prompt, enabled, schedule_json, project_id, thread_id, thread_mode,
    workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
    created_by, creation_source, created_at, updated_at, last_run_status, run_count
  ) VALUES (
    ${row.id}, 'Routine', 'Check work', ${row.enabled ? 1 : 0},
    '{"type":"interval","everyMs":60000}', 'project', ${row.threadId}, 'continue',
    '{"type":"root"}', '{"instanceId":"codex","model":"gpt-5"}', 'approval-required', 'default',
    'user', 'web', ${now}, ${now}, 'never', 0
  )`;
};

type TestDatabase = Layer.Layer<
  SqlClient.SqlClient,
  Layer.Error<ReturnType<typeof Sqlite.layerFromPath>>
>;

const fixture = ({
  scratchUnavailable = false,
  database = Sqlite.layerMemory,
  fleet = false,
  assignmentEvents = Stream.never,
}: {
  readonly scratchUnavailable?: boolean;
  readonly database?: TestDatabase;
  readonly fleet?: boolean;
  readonly assignmentEvents?: ReturnType<EventSink.EventSinkV2Shape["stream"]>;
} = {}) => {
  const launches = new Map<ThreadId, ThreadLaunchInput>();
  const shellOverrides = new Map<ThreadId, Partial<OrchestrationV2ThreadShell>>();
  const runOverrides = new Map<
    ThreadId,
    ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status">>
  >();
  let failRebind = false;
  let listInvalidations = 0;
  const dependencies = Layer.mergeAll(
    CaptainStore.layer,
    ThreadCommandExecutor.layer,
    OrchestrationEventStore.layer,
    ProjectStore.layer,
    fleet
      ? Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(localEnvironment),
          getDescriptor: Effect.succeed({
            environmentId: localEnvironment,
            label: "Local",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        })
      : Layer.empty,
    Layer.mock(EventSink.EventSinkV2)({
      latestSequence: () => Effect.succeed(0),
      stream: () => assignmentEvents,
    }),
    Layer.mock(ThreadLaunchService)({
      launch: (input) =>
        Effect.sync(() => {
          if (input.threadId !== undefined) launches.set(input.threadId, input);
          return { threadId: input.threadId } as never;
        }),
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed(
          launches.has(id)
            ? ({
                ...launches.get(id),
                ...shellOverrides.get(id),
              } as OrchestrationV2ThreadShell)
            : null,
        ),
      getThreadRecords: ((id: ThreadId) =>
        Effect.succeed({
          thread: {
            ...launches.get(id),
            id,
          },
          runs: runOverrides.get(id) ?? [],
          subagents: [],
        })) as never,
    }),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: "/unused",
      ensureScratchProject: scratchUnavailable
        ? Effect.fail(new ManagedProjectFolders.ScratchUnavailableError({ baseDir: "/home" }))
        : Effect.succeed({ projectId: scratch }),
    }),
    Layer.mock(ProjectService.ProjectService)({
      listShells: () => Effect.succeed([]),
      getById: (id) =>
        Effect.succeed(
          id === project || id === secondProject
            ? Option.some({ id, title: "Workspace" } as never)
            : Option.none(),
        ),
    }),
    Layer.unwrap(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return Layer.mock(ScheduledTasks.ScheduledTaskService)({
          rebindThreadTasks: (from, to) =>
            Effect.gen(function* () {
              yield* sql`UPDATE scheduled_tasks SET thread_id = ${to} WHERE thread_id = ${from}`.pipe(
                Effect.orDie,
              );
              if (failRebind)
                return yield* new ScheduledTaskError({ message: "Failed after updating binding" });
            }),
          invalidateList: Effect.sync(() => {
            listInvalidations++;
          }),
        });
      }),
    ),
  );
  const layer = CaptainService.layer.pipe(
    Layer.provideMerge(dependencies),
    Layer.provideMerge(database),
    Layer.provideMerge(AssignmentChanges.layer),
  );
  return {
    layer,
    launches,
    failReset: () => {
      failRebind = true;
    },
    allowReset: () => {
      failRebind = false;
    },
    invalidations: () => listInvalidations,
    overrideShell: (threadId: ThreadId, shell: Partial<OrchestrationV2ThreadShell>) => {
      shellOverrides.set(threadId, shell);
    },
    setRunStatuses: (threadId: ThreadId, statuses: ReadonlyArray<OrchestrationV2Run["status"]>) => {
      runOverrides.set(
        threadId,
        statuses.map((status, index) => ({ id: `run:${index}` as never, status })),
      );
    },
  };
};

it.effect("blocks deletion while enabled routines target any Duet conversation", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* service.create(input);
      const earlierThreadId = ThreadId.make("captain:maria:7");
      yield* store.save({ ...captain, earlierThreadIds: [earlierThreadId] });
      yield* insertRoutine(sql, {
        id: "routine-unrelated",
        threadId: ThreadId.make("thread:unrelated"),
        enabled: true,
      });
      yield* insertRoutine(sql, {
        id: "routine-primary",
        threadId: captain.primaryThreadId,
        enabled: true,
      });
      const blockedMessage = "Pause or rebind this Duet's routines before deleting it.";
      const primaryBlocked = yield* Effect.flip(service.delete({ captainId: captain.id }));
      assert.equal(primaryBlocked.code, "invalid_request");
      assert.equal(primaryBlocked.message, blockedMessage);
      assert.isDefined(yield* store.find(captain.id));

      yield* sql`UPDATE scheduled_tasks SET enabled = 0 WHERE task_id = 'routine-primary'`;
      yield* insertRoutine(sql, {
        id: "routine-earlier",
        threadId: earlierThreadId,
        enabled: true,
      });
      const earlierBlocked = yield* Effect.flip(service.delete({ captainId: captain.id }));
      assert.equal(earlierBlocked.code, "invalid_request");
      assert.equal(earlierBlocked.message, blockedMessage);
      assert.isDefined(yield* store.find(captain.id));

      yield* sql`UPDATE scheduled_tasks SET enabled = 0 WHERE task_id = 'routine-earlier'`;
      yield* insertRoutine(sql, { id: "routine-unbound", threadId: null, enabled: true });
      yield* service.delete({ captainId: captain.id });
      assert.isUndefined(yield* store.find(captain.id));
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("blocks deletion when a routine is enabled before the delete transaction starts", () =>
  Effect.gen(function* () {
    let enableBeforeTransaction = false;
    const database = Layer.effect(
      SqlClient.SqlClient,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const withTransaction = sql.withTransaction;
        return Object.assign(sql, {
          withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
            Effect.suspend(() => {
              if (!enableBeforeTransaction) return withTransaction(effect);
              enableBeforeTransaction = false;
              return sql`UPDATE scheduled_tasks SET enabled = 1 WHERE task_id = 'routine'`.pipe(
                Effect.andThen(withTransaction(effect)),
              );
            }),
        });
      }),
    ).pipe(Layer.provide(Sqlite.layerMemory));
    const { layer } = fixture({ database });
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const sql = yield* SqlClient.SqlClient;
      const store = yield* CaptainStore.CaptainStore;
      const captain = yield* service.create(input);
      yield* insertRoutine(sql, {
        id: "routine",
        threadId: captain.primaryThreadId,
        enabled: false,
      });

      enableBeforeTransaction = true;
      const result = yield* Effect.result(service.delete({ captainId: captain.id }));
      assert.equal(result._tag === "Failure" && result.failure.code, "invalid_request");
      assert.isDefined(yield* store.find(captain.id));
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("creates one primary thread, validates scope, and falls back to Scratch", () =>
  Effect.gen(function* () {
    const { layer, launches } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const bad = yield* Effect.flip(
        service.create({ ...input, scopedProjectIds: [ProjectId.make("missing")] }),
      );
      assert.equal(bad.code, "invalid_request");
      assert.equal(launches.size, 0);
      const [created, repeated] = yield* Effect.all(
        [service.create(input), service.create(input)],
        { concurrency: 2 },
      );
      assert.deepStrictEqual(repeated, created);
      assert.equal(launches.size, 1);
      assert.equal(launches.get(created.primaryThreadId)?.projectId, scratch);
      assert.equal(launches.get(created.primaryThreadId)?.creationSource, "web");
      const scoped = yield* service.create({
        ...input,
        captainId: CaptainId.make("scoped"),
        scopedProjectIds: [project, project, secondProject],
      });
      assert.deepStrictEqual(scoped.scopedProjectIds, [project, secondProject]);
      assert.equal(launches.get(scoped.primaryThreadId)?.projectId, project);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("includes a bounded plain-text assistant excerpt in Captain snapshots", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* service.create(input);
      for (const subscription of [{}, { captainId: captain.id }]) {
        const empty = yield* store.snapshot(subscription);
        const encoded = yield* encodeSnapshot(empty);
        const decoded = yield* decodeSnapshot(encoded);
        assert.notProperty(decoded.captains[0], "lastAssistantExcerpt");
      }
      const at = "2026-11-24T10:00:00.000Z";
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES ('assistant-earlier', ${captain.primaryThreadId}, 'assistant', 0, ${at}, ${at},
          ${JSON.stringify({ text: "Earlier reply" })})
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES ('assistant-latest', ${captain.primaryThreadId}, 'assistant', 0, '2026-11-24T10:01:00.000Z',
          '2026-11-24T10:01:00.000Z',
          ${JSON.stringify({ text: "**Latest reply** with [the migration](https://example.test/migration)" })})
      `;
      const snapshot = yield* store.snapshot({ captainId: captain.id });
      assert.equal(snapshot.captains[0]?.lastAssistantExcerpt, "Latest reply with the migration");

      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES ('assistant-long', ${captain.primaryThreadId}, 'assistant', 0, '2026-11-24T10:02:00.000Z',
          '2026-11-24T10:02:00.000Z', ${JSON.stringify({ text: "x".repeat(500) })})
      `;
      const bounded = (yield* store.snapshot({ captainId: captain.id })).captains[0]
        ?.lastAssistantExcerpt;
      assert.isAtMost(bounded?.length ?? 0, 180);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("round-trips coordinatorOnly and decodes rows that omit it as false", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const captain = yield* service.create({ ...input, coordinatorOnly: true });
      assert.isTrue(captain.coordinatorOnly);
      assert.isFalse(
        (yield* service.update({ captainId: captain.id, coordinatorOnly: false })).coordinatorOnly,
      );
      assert.isFalse(
        (yield* service.update({ captainId: captain.id, role: "Updated" })).coordinatorOnly,
      );

      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO captains (
          id, name, role, instructions, avatar, primary_thread_id, report_policy, created_at, updated_at
        ) VALUES (
          'legacy', 'Legacy', 'Coordinator', '', '{"preset":"compass","color":"violet"}',
          'captain:legacy:0', 'context', '2026-11-24T12:00:00.000Z', '2026-11-24T12:00:00.000Z'
        )
      `;
      assert.isFalse((yield* store.find(CaptainId.make("legacy")))?.coordinatorOnly);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "preserves a palette on legacy saves until the color changes or a palette is explicit",
  () =>
    Effect.gen(function* () {
      const { layer } = fixture();
      yield* Effect.gen(function* () {
        const service = yield* CaptainService.CaptainService;
        const captain = yield* service.create({
          ...input,
          avatar: { preset: "circle", color: "green", palette: "teal" },
        });
        const legacySave = yield* service.update({
          captainId: captain.id,
          name: "Renamed",
          avatar: { preset: "flower", color: "green" },
        });
        assert.deepStrictEqual(legacySave.avatar, {
          preset: "flower",
          color: "green",
          palette: "teal",
        });

        const explicit = yield* service.update({
          captainId: captain.id,
          avatar: { preset: "flower", color: "green", palette: "sage" },
        });
        assert.deepStrictEqual(explicit.avatar, {
          preset: "flower",
          color: "green",
          palette: "sage",
        });

        const legacyRecolor = yield* service.update({
          captainId: captain.id,
          avatar: { preset: "flower", color: "blue" },
        });
        assert.deepStrictEqual(legacyRecolor.avatar, { preset: "flower", color: "blue" });
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("keeps a named emblem on legacy saves until the stored shape changes", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const captain = yield* service.create({
        ...input,
        avatar: { preset: "pebble", color: "purple", emblem: "potion" },
      });
      const legacySave = yield* service.update({
        captainId: captain.id,
        name: "Renamed",
        avatar: { preset: "pebble", color: "purple" },
      });
      assert.deepStrictEqual(legacySave.avatar, {
        preset: "pebble",
        color: "purple",
        emblem: "potion",
      });

      const legacyPick = yield* service.update({
        captainId: captain.id,
        avatar: { preset: "circle", color: "purple" },
      });
      assert.deepStrictEqual(legacyPick.avatar, { preset: "circle", color: "purple" });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("forces Chorus fields for automatic creation and rejects client creation", () =>
  Effect.gen(function* () {
    const { layer, launches } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const chorus = yield* service.create(
        {
          ...input,
          captainId: CaptainId.make("chorus"),
          kind: "chorus",
          creationSource: "server" as const,
          scopedProjectIds: [ProjectId.make("missing")],
          coordinatorOnly: false,
          reportPolicy: "context",
        },
        true,
      );
      assert.equal(chorus.kind, "chorus");
      assert.deepStrictEqual(chorus.scopedProjectIds, []);
      assert.isTrue(chorus.coordinatorOnly);
      assert.equal(chorus.reportPolicy, "react");
      assert.equal(launches.get(chorus.primaryThreadId)?.projectId, scratch);

      const manual = yield* Effect.flip(
        service.create({
          ...input,
          captainId: CaptainId.make("manual-chorus"),
          kind: "chorus",
          creationSource: "server",
        }),
      );
      assert.equal(manual.code, "invalid_request");
      assert.include(manual.message, "created automatically");
      assert.equal(launches.size, 1);
      const oldId = CaptainId.make("older-chorus");
      yield* store.save({
        ...chorus,
        id: oldId,
        primaryThreadId: ThreadId.make("captain:older-chorus:0"),
        createdAt: "2026-11-20T12:00:00.000Z",
        archivedAt: "2026-11-21T12:00:00.000Z",
      });
      assert.equal((yield* store.findChorus())?.id, chorus.id);
      assert.equal(
        (yield* Effect.flip(service.archive({ captainId: chorus.id }))).code,
        "invalid_request",
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("keeps a Chorus unscoped, coordinator-only, and on the react report policy", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const chorus = yield* service.create(
        {
          ...input,
          captainId: CaptainId.make("chorus"),
          kind: "chorus",
          creationSource: "server" as const,
        },
        true,
      );

      const unchanged = yield* service.update({
        captainId: chorus.id,
        name: "Fleet",
        scopedProjectIds: [],
        coordinatorOnly: true,
        reportPolicy: "react",
      });
      assert.equal(unchanged.name, "Fleet");
      assert.deepStrictEqual(unchanged.scopedProjectIds, []);
      assert.isTrue(unchanged.coordinatorOnly);
      assert.equal(unchanged.reportPolicy, "react");

      const scoped = yield* Effect.flip(
        service.update({ captainId: chorus.id, scopedProjectIds: [project] }),
      );
      assert.equal(scoped.code, "invalid_request");
      for (const reportPolicy of ["context", "ignore"] as const) {
        const failure = yield* Effect.flip(service.update({ captainId: chorus.id, reportPolicy }));
        assert.equal(failure.code, "invalid_request");
      }
      const coordination = yield* Effect.flip(
        service.update({ captainId: chorus.id, coordinatorOnly: false }),
      );
      assert.equal(coordination.code, "invalid_request");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("explains the project requirements for each kind when Scratch is unavailable", () =>
  Effect.gen(function* () {
    const { layer, launches } = fixture({ scratchUnavailable: true });
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const error = yield* Effect.flip(service.create(input));
      assert.equal(error.code, "invalid_request");
      assert.include(error.message, "workspace scope");
      const chorusError = yield* Effect.flip(
        service.create(
          {
            ...input,
            kind: "chorus",
            creationSource: "server" as const,
            scopedProjectIds: [project],
          },
          true,
        ),
      );
      assert.equal(chorusError.code, "invalid_request");
      assert.include(chorusError.message, "Chorus requires a scratch folder");
      assert.equal(launches.size, 0);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "resets the primary thread, rolls back a failed rebinding, and keeps docs and memories",
  () =>
    Effect.gen(function* () {
      const f = fixture();
      yield* Effect.gen(function* () {
        const service = yield* CaptainService.CaptainService;
        const store = yield* CaptainStore.CaptainStore;
        const sql = yield* SqlClient.SqlClient;
        const captain = yield* service.create({
          ...input,
          scopedProjectIds: [project],
          creationSource: "mcp",
        });
        assert.equal(f.launches.get(captain.primaryThreadId)?.creationSource, "mcp");
        const date = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
        INSERT INTO scheduled_tasks (
          task_id, title, prompt, enabled, schedule_json, project_id, thread_id, thread_mode,
          workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
          created_by, creation_source, created_at, updated_at, last_run_status, run_count
        ) VALUES ('scheduled', 'Reminder', 'Check work', 0, '{}', ${project}, ${captain.primaryThreadId},
          'continue', '{}', '{}', 'approval-required', 'default', 'user', 'web', ${date}, ${date}, 'idle', 0)
      `;
        const document = yield* service.updateDocument({
          captainId: captain.id,
          name: "NOTES.md",
          content: "Carry this across resets.",
          expectedRevision: 0,
        });
        const memory = yield* service.upsertMemory({
          captainId: captain.id,
          id: CaptainMemoryId.make("memory"),
          text: "Keep it",
          essential: true,
        });
        const canWake = yield* makeCaptainCanWake;
        assert.isFalse(yield* canWake(captain.primaryThreadId));
        yield* service.update({ captainId: captain.id, reportPolicy: "react" });
        const beforeReset = yield* store.find(captain.id);
        assert.isTrue(yield* canWake(captain.primaryThreadId));
        const reset = {
          captainId: captain.id,
          expectedThreadId: captain.primaryThreadId,
          reason: "context_overflow" as const,
        };
        f.failReset();
        assert.equal((yield* Effect.flip(service.resetConversation(reset))).code, "unavailable");
        assert.deepStrictEqual(yield* store.find(captain.id), beforeReset);
        assert.notInclude(
          (yield* store.document(captain, "NOTES.md")).content,
          "## Handoff from the previous conversation",
        );
        const binding = sql<{
          thread_id: string;
        }>`SELECT thread_id FROM scheduled_tasks WHERE task_id = 'scheduled'`;
        assert.equal((yield* binding)[0]?.thread_id, captain.primaryThreadId);
        assert.deepEqual(yield* sql`SELECT * FROM captain_handoffs`, []);
        f.allowReset();
        const next = yield* service.resetConversation(reset);
        assert.notEqual(next.primaryThreadId, captain.primaryThreadId);
        assert.isFalse(yield* canWake(captain.primaryThreadId));
        assert.isTrue(yield* canWake(next.primaryThreadId));
        assert.deepStrictEqual(next.earlierThreadIds, [captain.primaryThreadId]);
        assert.deepStrictEqual((yield* store.requireCaptain(captain.id)).earlierThreadEndReasons, [
          "context_overflow",
        ]);
        assert.equal(f.launches.get(next.primaryThreadId)?.projectId, project);
        assert.equal(f.launches.get(next.primaryThreadId)?.creationSource, "mcp");
        assert.deepStrictEqual(
          f.launches.get(next.primaryThreadId)?.modelSelection,
          modelSelection,
        );
        assert.equal((yield* binding)[0]?.thread_id, next.primaryThreadId);
        assert.lengthOf(yield* sql`SELECT * FROM captain_handoffs`, 1);
        assert.deepStrictEqual(yield* service.resetConversation(reset), next);
        assert.lengthOf(yield* sql`SELECT * FROM captain_handoffs`, 1);
        assert.equal(f.invalidations(), 1);
        const notes = yield* store.document(next, "NOTES.md");
        assert.isAbove(notes.revision, document.revision);
        assert.include(notes.content, "## Handoff from the previous conversation");
        assert.include(notes.content, "Carry this across resets.");
        assert.include(notes.content, "1 scheduled task moved to the new conversation.");
        assert.equal(
          notes.content.match(/^## Handoff from the previous conversation/gm)?.length,
          1,
        );
        assert.deepStrictEqual(yield* store.listMemories(next.id, { limit: 2 }), [memory]);
      }).pipe(Effect.provide(f.layer));
    }),
);

it.effect("refuses reset while a run executes or waits in the queue", () =>
  Effect.gen(function* () {
    const f = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const captain = yield* service.create(input);
      const reset = {
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
      };
      for (const status of ["running", "queued"] as const) {
        f.setRunStatuses(captain.primaryThreadId, [status]);
        const failure = yield* Effect.flip(service.resetConversation(reset));
        assert.equal(failure.code, "invalid_request");
        assert.include(failure.message, "Stop or wait for the current turn");
      }
      for (const status of ["preparing", "starting", "running"] as const) {
        f.setRunStatuses(captain.primaryThreadId, ["failed", "queued", status]);
        const failure = yield* Effect.flip(
          service.resetConversation(
            { ...reset, reason: "context_overflow" },
            { run: { status: "failed" } as OrchestrationV2Run },
          ),
        );
        assert.equal(failure.code, "invalid_request");
        assert.include(failure.message, "Stop or wait for the current turn");
      }
    }).pipe(Effect.provide(f.layer));
  }),
);

it.effect("resets with a stale waiting run that has no active run", () =>
  Effect.gen(function* () {
    const f = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const captain = yield* service.create(input);
      f.overrideShell(captain.primaryThreadId, {
        activeRunId: null,
        activityRunStatus: "waiting",
      });
      f.setRunStatuses(captain.primaryThreadId, ["waiting"]);

      const next = yield* service.resetConversation({
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
      });
      assert.notEqual(next.primaryThreadId, captain.primaryThreadId);
    }).pipe(Effect.provide(f.layer));
  }),
);

it.effect("checks and commits reset under the primary thread command lock", () =>
  Effect.gen(function* () {
    const f = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const captain = yield* service.create(input);
      const events: string[] = [];
      const withLock = executor.withLock;
      const observeLock: ThreadCommandExecutor.ThreadCommandExecutor["Service"]["withLock"] = (
        key,
        effect,
      ) =>
        key === captain.primaryThreadId
          ? withLock(
              key,
              Effect.gen(function* () {
                events.push("lock");
                const result = yield* effect;
                events.push("unlock");
                return result;
              }),
            )
          : withLock(key, effect);
      vi.spyOn(executor, "withLock").mockImplementation(observeLock);
      const save = store.save;
      vi.spyOn(store, "save").mockImplementation((next) =>
        Effect.gen(function* () {
          if (next.id === captain.id && next.primaryThreadId !== captain.primaryThreadId) {
            events.push("commit");
          }
          return yield* save(next);
        }),
      );

      yield* service.resetConversation({
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
      });

      assert.deepEqual(events, ["lock", "commit", "unlock"]);
    }).pipe(Effect.provide(f.layer));
  }),
);

it.effect("writes a reset handoff and still resets when the handoff write fails", () =>
  Effect.gen(function* () {
    const f = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* service.create({ ...input, scopedProjectIds: [project] });
      const childThreadId = ThreadId.make("thread:child");
      const at = "2026-11-24T10:00:00.000Z";
      yield* sql`
        INSERT INTO orchestration_v2_projection_subagents (
          subagent_id, thread_id, parent_node_id, provider, origin, status,
          child_thread_id, started_at, updated_at, payload_json
        ) VALUES ('task-1', ${captain.primaryThreadId}, 'node', 'codex', 'app_owned', 'running',
          ${childThreadId}, ${at}, ${at}, ${JSON.stringify({
            title: "Review the migration",
            progress: "Checking projection rows\nMore detail",
          })})
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_runtime_requests (
          runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json
        ) VALUES ('request-1', ${childThreadId}, 'node', 'command', 'pending', ${at}, '{}')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        ) VALUES ('item-1', ${childThreadId}, 1, 'approval_request', 'pending', ${at},
          ${JSON.stringify({ requestId: "request-1", prompt: "Run the migration test" })})
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_runtime_requests (
          runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json
        ) VALUES ('request-primary', ${captain.primaryThreadId}, 'node', 'command', 'pending', ${at}, '{}')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        ) VALUES ('item-primary', ${captain.primaryThreadId}, 2, 'approval_request', 'pending', ${at},
          ${JSON.stringify({ requestId: "request-primary", prompt: "Approve the release migration" })})
      `;
      f.overrideShell(captain.primaryThreadId, {
        pendingRuntimeRequest: {
          id: "request-primary" as never,
          kind: "command",
          createdAt: DateTime.makeUnsafe(at),
        },
      });
      const message = (
        id: string,
        role: "user" | "assistant",
        text: string,
        createdAt: string,
      ) => sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (${id}, ${captain.primaryThreadId}, ${role}, 0, ${createdAt}, ${createdAt},
          ${JSON.stringify({ text })})
      `;
      yield* message("user-old", "user", "Earlier request", "2026-11-24T09:00:00.000Z");
      yield* message(
        "user-last",
        "user",
        "Please finish the migration",
        "2026-11-24T09:05:00.000Z",
      );
      yield* message(
        "assistant-last",
        "assistant",
        "I am checking the projection rows",
        "2026-11-24T09:06:00.000Z",
      );

      const next = yield* service.resetConversation({
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
      });
      const notes = yield* store.document(next, "NOTES.md");
      assert.include(notes.content, "### Active delegated tasks");
      assert.include(
        notes.content,
        "- Review the migration [task-1] (running, follow: thread:child): Checking projection rows",
      );
      assert.include(notes.content, "### Waiting on the user");
      assert.include(
        notes.content,
        "- command approval on thread:child: Run the migration test [request: request-1]",
      );
      assert.include(
        notes.content,
        `- command approval on ${captain.primaryThreadId}: Approve the release migration [request: request-primary]`,
      );
      assert.include(notes.content, "> Please finish the migration");
      assert.include(notes.content, "> I am checking the projection rows");
      assert.notInclude(notes.content, "Earlier request");

      const again = yield* service.resetConversation({
        captainId: next.id,
        expectedThreadId: next.primaryThreadId,
      });
      const carried = yield* store.document(again, "NOTES.md");
      assert.include(
        carried.content,
        "- Review the migration [task-1] (running, follow: thread:child): Checking projection rows",
      );
      assert.include(carried.content, "- command approval on thread:child");
      assert.equal(
        carried.content.match(/^## Handoff from the previous conversation/gm)?.length,
        1,
      );

      yield* sql`
        CREATE TRIGGER fail_captain_document_insert BEFORE INSERT ON captain_documents
        BEGIN SELECT RAISE(ABORT, 'Cannot write notes.'); END
      `;
      const blocked = yield* service.create({ ...input, captainId: CaptainId.make("blocked") });
      const reset = yield* service.resetConversation({
        captainId: blocked.id,
        expectedThreadId: blocked.primaryThreadId,
      });
      assert.notEqual(reset.primaryThreadId, blocked.primaryThreadId);
      assert.equal((yield* store.document(reset, "NOTES.md")).content, "");
      const pending = (yield* store.snapshot({ captainId: blocked.id })).handoffRecoveries;
      assert.lengthOf(pending, 1);
      assert.include(pending[0], {
        state: "failed",
        failureCode: "write_failed",
        previousThreadId: blocked.primaryThreadId,
        primaryThreadId: reset.primaryThreadId,
        reason: "manual",
      });
      const [typed] = yield* sql<{ readonly factsJson: string | null }>`
        SELECT facts_json AS factsJson FROM captain_handoffs
        WHERE captain_id = ${blocked.id} AND primary_thread_id = ${reset.primaryThreadId}
      `;
      assert.isString(typed?.factsJson);
      assert.include(typed?.factsJson, '"resetReason":"manual"');

      yield* sql`DROP TRIGGER fail_captain_document_insert`;
      const retried = yield* service.resetConversation({
        captainId: blocked.id,
        expectedThreadId: blocked.primaryThreadId,
      });
      assert.equal(retried.primaryThreadId, reset.primaryThreadId);
      assert.deepEqual(retried.earlierThreadIds, reset.earlierThreadIds);
      assert.equal(
        (yield* store.snapshot({ captainId: blocked.id })).handoffRecoveries[0]?.state,
        "recovered",
      );
      assert.include(
        (yield* store.document(reset, "NOTES.md")).content,
        "## Handoff from the previous conversation",
      );
    }).pipe(Effect.provide(f.layer));
  }),
);

it.effect("keeps continuity visible when full NOTES cannot hold a reset handoff", () =>
  Effect.gen(function* () {
    const f = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* service.create(input);
      const full = yield* service.updateDocument({
        captainId: captain.id,
        name: "NOTES.md",
        content: "x".repeat(CaptainHandoff.CAPTAIN_DOCUMENT_MAX_LENGTH),
        expectedRevision: 0,
      });
      const resetInput = {
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
        reason: "threshold" as const,
      };
      const objective = "\u{1F4DD}".repeat(600);
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES ('full-notes-objective', ${captain.primaryThreadId}, 'user', 0,
          '2026-11-24T09:05:00.000Z', '2026-11-24T09:05:00.000Z',
          ${JSON.stringify({ text: objective })})
      `;

      const reset = yield* service.resetConversation(resetInput);

      const notes = yield* store.document(reset, "NOTES.md");
      assert.equal(notes.content, full.content);
      assert.equal(notes.revision, full.revision);
      const [pending] = (yield* store.snapshot({ captainId: captain.id })).handoffRecoveries;
      assert.include(pending, {
        state: "failed",
        failureCode: "notes_full",
        previousThreadId: captain.primaryThreadId,
        primaryThreadId: reset.primaryThreadId,
        reason: "threshold",
        regenerationRequired: false,
      });
      const [typed] = yield* sql<{ readonly factsJson: string | null }>`
        SELECT facts_json AS factsJson FROM captain_handoffs
        WHERE captain_id = ${captain.id} AND primary_thread_id = ${reset.primaryThreadId}
      `;
      assert.isString(typed?.factsJson);
      assert.include(typed?.factsJson, '"resetReason":"threshold"');
      const facts = yield* store.decodeCaptainHandoffFacts(typed?.factsJson ?? "");
      assert.equal(facts.lastUserMessage, objective.slice(0, 500));

      const room = yield* service.updateDocument({
        captainId: captain.id,
        name: "NOTES.md",
        content: "Make room for recovery.",
        expectedRevision: full.revision,
      });
      const retried = yield* service.resetConversation(resetInput);
      assert.equal(retried.primaryThreadId, reset.primaryThreadId);
      assert.equal(
        (yield* store.snapshot({ captainId: captain.id })).handoffRecoveries[0]?.state,
        "recovered",
      );
      const recovered = yield* store.document(reset, "NOTES.md");
      assert.isAbove(room.revision, full.revision);
      assert.deepEqual(recovered, room);
      assert.include(recovered.content, "## Handoff from the previous conversation");
      assert.include(recovered.content, "Make room for recovery.");
    }).pipe(Effect.provide(f.layer));
  }),
);

it.effect("keeps a regeneration job when handoff preparation fails", () =>
  Effect.gen(function* () {
    const f = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* service.create(input);
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES ('preparation-user', ${captain.primaryThreadId}, 'user', 0,
          '2026-11-24T09:05:00.000Z', '2026-11-24T09:05:00.000Z',
          ${JSON.stringify({ text: "Regenerate this continuity" })})
      `;
      yield* sql`
        ALTER TABLE orchestration_v2_projection_subagents
        RENAME TO hidden_orchestration_v2_projection_subagents
      `;
      const resetInput = {
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
      } as const;
      const reset = yield* service.resetConversation(resetInput);
      const [pending] = (yield* store.snapshot({ captainId: captain.id })).handoffRecoveries ?? [];
      assert.include(pending, {
        state: "failed",
        failureCode: "preparation_failed",
        regenerationRequired: true,
        previousThreadId: captain.primaryThreadId,
        primaryThreadId: reset.primaryThreadId,
      });
      const [row] = yield* sql<{ readonly factsJson: string | null }>`
        SELECT facts_json AS factsJson FROM captain_handoffs
        WHERE captain_id = ${captain.id} AND primary_thread_id = ${reset.primaryThreadId}
      `;
      assert.isNull(row?.factsJson);
      assert.equal((yield* store.document(reset, "NOTES.md")).content, "");

      yield* sql`
        ALTER TABLE hidden_orchestration_v2_projection_subagents
        RENAME TO orchestration_v2_projection_subagents
      `;
      yield* sql`
        CREATE TRIGGER fail_regenerated_handoff BEFORE INSERT ON captain_documents
        BEGIN SELECT RAISE(ABORT, 'Cannot write notes yet.'); END
      `;
      const retry = {
        captainId: captain.id,
        primaryThreadId: reset.primaryThreadId,
        action: "retry",
      } as const;
      assert.include(yield* service.resolveHandoff(retry), {
        state: "failed",
        failureCode: "write_failed",
        regenerationRequired: false,
      });
      yield* sql`DROP TRIGGER fail_regenerated_handoff`;
      const retried = yield* service.resolveHandoff(retry);
      assert.include(retried, { primaryThreadId: reset.primaryThreadId, state: "recovered" });
      const notes = yield* store.document(reset, "NOTES.md");
      assert.include(notes.content, "## Handoff from the previous conversation");
      assert.include(notes.content, "Regenerate this continuity");
    }).pipe(Effect.provide(f.layer));
  }),
);

it.effect("reconciles the same reset handoff after a restart before its presentation receipt", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "captain-handoff-restart-" });
    const database = () =>
      Sqlite.layerFromPath(path.join(directory, "statev2.sqlite")).pipe(
        Layer.provide(NodeServices.layer),
      );
    const first = fixture({ database: database() });
    const resetInput = yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* service.create(input);
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES ('restart-user', ${captain.primaryThreadId}, 'user', 0,
          '2026-11-24T09:05:00.000Z', '2026-11-24T09:05:00.000Z',
          ${JSON.stringify({ text: "Remember this reset objective" })})
      `;
      yield* sql`
        CREATE TRIGGER fail_restart_handoff_insert BEFORE INSERT ON captain_documents
        BEGIN SELECT RAISE(ABORT, 'Cannot write notes yet.'); END
      `;
      yield* sql`
        CREATE TRIGGER fail_restart_handoff_update BEFORE UPDATE ON captain_handoffs
        BEGIN SELECT RAISE(ABORT, 'Cannot record handoff recovery yet.'); END
      `;
      const reset = yield* service.resetConversation({
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
      });
      assert.notEqual(reset.primaryThreadId, captain.primaryThreadId);
      assert.equal((yield* store.document(reset, "NOTES.md")).content, "");
      const [pending] = (yield* store.snapshot({ captainId: captain.id })).handoffRecoveries;
      assert.include(pending, {
        state: "pending",
        failureCode: null,
        regenerationRequired: false,
        previousThreadId: captain.primaryThreadId,
        primaryThreadId: reset.primaryThreadId,
      });
      return {
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
        primaryThreadId: reset.primaryThreadId,
      } as const;
    }).pipe(Effect.provide(first.layer));

    const second = fixture({ database: database() });
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DROP TRIGGER fail_restart_handoff_insert`;
      yield* sql`DROP TRIGGER fail_restart_handoff_update`;
      const [pending] = (yield* store.snapshot({})).handoffRecoveries;
      assert.include(pending, { state: "pending", primaryThreadId: resetInput.primaryThreadId });
      const retried = yield* service.resetConversation({
        captainId: resetInput.captainId,
        expectedThreadId: resetInput.expectedThreadId,
      });
      assert.equal(retried.primaryThreadId, resetInput.primaryThreadId);
      assert.deepEqual(retried.earlierThreadIds, [resetInput.expectedThreadId]);
      const [recovered] = (yield* store.snapshot({ captainId: resetInput.captainId }))
        .handoffRecoveries;
      assert.include(recovered, {
        state: "recovered",
        previousThreadId: resetInput.expectedThreadId,
      });
      const notes = yield* store.document(retried, "NOTES.md");
      assert.include(notes.content, "## Handoff from the previous conversation");
      assert.include(notes.content, "Remember this reset objective");
      const transcript = yield* sql`
        SELECT message_id FROM orchestration_v2_projection_messages
        WHERE thread_id = ${resetInput.expectedThreadId}
      `;
      assert.deepEqual(transcript, [{ message_id: "restart-user" }]);
    }).pipe(Effect.provide(second.layer));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "streams durable edits and rejects stale document revisions and locked agent writes",
  () =>
    Effect.gen(function* () {
      const { layer } = fixture();
      yield* Effect.gen(function* () {
        const service = yield* CaptainService.CaptainService;
        const store = yield* CaptainStore.CaptainStore;
        const captain = yield* service.create(input);
        const edit = {
          captainId: captain.id,
          name: "AGENTS.md",
          content: "Respect local instructions.",
          expectedRevision: 0,
        } as const;
        const snapshots = yield* service.subscribe({ captainId: captain.id }).pipe(
          Stream.tap((snapshot) =>
            snapshot.documents.find((doc) => doc.name === edit.name)?.revision === 0
              ? service.updateDocument(edit)
              : Effect.void,
          ),
          Stream.take(2),
          Stream.runCollect,
        );
        assert.equal(
          snapshots[1]?.documents.find((doc) => doc.name === edit.name)?.content,
          edit.content,
        );
        assert.equal((yield* Effect.flip(service.updateDocument(edit))).code, "conflict");
        const memory = {
          captainId: captain.id,
          id: CaptainMemoryId.make("locked"),
          text: "Locked",
          essential: true,
        };
        yield* service.upsertMemory(memory);
        assert.equal(
          (yield* Effect.flip(
            store.upsertMemory({ ...memory, text: "Overwrite" }, captain.primaryThreadId),
          )).code,
          "locked",
        );
        assert.equal(
          (yield* Effect.flip(store.deleteMemory(memory, captain.primaryThreadId))).code,
          "locked",
        );
        yield* service.archive({ captainId: captain.id });
        assert.isUndefined(yield* store.byThread(captain.primaryThreadId));
        yield* service.unarchive({ captainId: captain.id });
        assert.equal((yield* store.byThread(captain.primaryThreadId))?.id, captain.id);
        yield* service.delete({ captainId: captain.id });
        assert.deepStrictEqual(yield* store.listMemories(captain.id, { limit: 10 }), []);
        const sql = yield* SqlClient.SqlClient;
        assert.deepStrictEqual(
          yield* sql`SELECT name FROM captain_documents WHERE captain_id = ${captain.id}`,
          [],
        );
        assert.deepStrictEqual(yield* store.snapshot({}), {
          captains: [],
          documents: [],
          memories: [],
          handoffRecoveries: [],
          fleetProjects: [],
          fleetEnvironments: [],
        });
      }).pipe(Effect.provide(layer));
    }),
);

it.effect(
  "adds bounded context for a primary thread and selects only allowed delegation projects",
  () =>
    Effect.gen(function* () {
      const { layer } = fixture();
      yield* Effect.gen(function* () {
        const service = yield* CaptainService.CaptainService;
        const sql = yield* SqlClient.SqlClient;
        const captain = yield* service.create({
          ...input,
          scopedProjectIds: [project],
          instructions: "a".repeat(16_000),
        });
        yield* service.upsertMemory({
          captainId: captain.id,
          id: CaptainMemoryId.make("essential"),
          text: "Always mention this",
          essential: true,
        });
        yield* service.upsertMemory({
          captainId: captain.id,
          id: CaptainMemoryId.make("optional"),
          text: "Keep this optional",
          essential: false,
        });
        yield* service.updateDocument({
          captainId: captain.id,
          name: "NOTES.md",
          content: "Notes are included",
          expectedRevision: 0,
        });
        yield* service.updateDocument({
          captainId: captain.id,
          name: "CREW.md",
          content: "Run the tests before reporting.",
          expectedRevision: 0,
        });
        const readContext = yield* makeReadCaptainTurnContext;
        const read = (id: ThreadId, parentThreadId: ThreadId | null = null) =>
          readContext({
            id,
            lineage: {
              parentThreadId,
              relationshipToParent: parentThreadId === null ? null : "subagent",
            },
          }).pipe(Effect.map(({ text }) => text));
        const context = yield* read(captain.primaryThreadId);
        assert.include(context, "Duet profile: Maria (Coordinator)");
        assert.include(context, "Workspace [project]");
        assert.include(context, "Always mention this");
        assert.include(context, "Notes are included");
        assert.notInclude(context, "Keep this optional");
        assert.notInclude(context, "Run the tests before reporting.");
        assert.notInclude(context, "Brief: goal");
        assert.include(context, "Do your project work directly");
        assert.notInclude(context, "Never edit main checkout");
        assert.isAtMost(Buffer.byteLength(context), DUET_CONTEXT_MAX_BYTES);
        yield* service.update({ captainId: captain.id, coordinatorOnly: true });
        const coordinated = yield* read(captain.primaryThreadId);
        assert.include(coordinated, "Run allowed focused read-only checks locally.");
        assert.include(coordinated, 'isolation:"worktree"');
        yield* service.update({ captainId: captain.id, coordinatorOnly: false });

        // A provider thread that took the briefing gets a pointer until something in it changes.
        const delivery = { providerThreadId: "provider-thread", usedTokens: 1_000 };
        const primaryThread = {
          id: captain.primaryThreadId,
          lineage: { parentThreadId: null, relationshipToParent: null },
        };
        const first = yield* readContext(primaryThread, delivery);
        assert.include(first.text, "Always mention this");
        yield* first.delivered;
        const second = yield* readContext(primaryThread, delivery);
        assert.notInclude(second.text, "Always mention this");
        assert.include(second.text, "unchanged since they were last given");
        const compactingDelivery = { providerThreadId: "compacting-session", usedTokens: 2_000 };
        const uncompacted = yield* readContext(primaryThread, compactingDelivery);
        yield* uncompacted.delivered;
        yield* sql`
          INSERT INTO orchestration_v2_projection_subagents (
            subagent_id, thread_id, parent_node_id, provider, origin, status,
            child_thread_id, started_at, updated_at, payload_json
          ) VALUES ('open-loop-task', ${captain.primaryThreadId}, 'node', 'codex', 'app_owned', 'running',
            'thread:open-loop-child', '2026-11-24T10:00:00.000Z', '2026-11-24T10:00:00.000Z',
            ${JSON.stringify({ title: "Open loop" })})
        `;
        yield* sql`
          UPDATE captains SET earlier_thread_ids = ${JSON.stringify(["captain:maria:legacy"])}
          WHERE id = ${captain.id}
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_subagents (
            subagent_id, thread_id, parent_node_id, provider, origin, status,
            child_thread_id, started_at, updated_at, payload_json
          ) VALUES ('earlier-open-loop-task', 'captain:maria:legacy', 'node', 'codex', 'app_owned', 'waiting',
            'thread:earlier-open-loop-child', '2026-11-24T10:00:00.000Z', '2026-11-24T10:00:00.000Z',
            ${JSON.stringify({ title: "Earlier open loop" })})
        `;
        const compacted = yield* readContext(primaryThread, {
          ...compactingDelivery,
          usedTokens: 900,
        });
        assert.include(compacted.text, "conversation was just compacted: open loops");
        assert.include(compacted.text, "[open-loop-task]");
        assert.include(compacted.text, "follow: thread:open-loop-child");
        assert.include(compacted.text, "[earlier-open-loop-task]");

        yield* service.updateDocument({
          captainId: captain.id,
          name: "NOTES.md",
          content: "Notes changed.",
          expectedRevision: 1,
        });
        const changed = yield* readContext(primaryThread, delivery);
        assert.include(changed.text, "Notes changed.");
        assert.notInclude(changed.text, "Always mention this");
        assert.notInclude(changed.text, "Duet profile:");
        assert.notInclude(changed.text, "Instructions:");
        assert.notInclude(changed.text, "Workspace [project]");
        assert.notInclude(changed.text, "Do your project work directly");
        const retry = yield* readContext(primaryThread, delivery);
        assert.equal(retry.text, changed.text);
        const pressured = yield* readContext(primaryThread, { ...delivery, maxTokens: 1_200 });
        assert.include(pressured.text, "Context check:");
        assert.include(pressured.text, "Notes changed.");
        yield* retry.delivered;
        assert.equal((yield* readContext(primaryThread, delivery)).text, second.text);
        yield* service.updateDocument({
          captainId: captain.id,
          name: "NOTES.md",
          content: "",
          expectedRevision: 2,
        });
        const removed = yield* readContext(primaryThread, delivery);
        assert.include(removed.text, "NOTES.md removed");
        const partial = yield* readContext(primaryThread, { ...delivery, maxBytes: 70 });
        assert.isAtMost(Buffer.byteLength(partial.text), 70);
        yield* partial.delivered;
        const recovered = yield* readContext(primaryThread, delivery);
        assert.include(recovered.text, "NOTES.md removed");
        assert.include(recovered.text, "Always mention this");
        yield* recovered.delivered;
        yield* recovered.revoke;
        const replay = yield* readContext(primaryThread, delivery);
        assert.include(replay.text, "NOTES.md removed");
        yield* replay.delivered;
        assert.equal((yield* readContext(primaryThread, delivery)).text, second.text);
        yield* service.updateDocument({
          captainId: captain.id,
          name: "NOTES.md",
          content: "Notes are included",
          expectedRevision: 3,
        });

        assert.notInclude(yield* read(captain.primaryThreadId), "Context check");
        const fullSession = { providerThreadId: "full-session", usedTokens: 160_000 };
        assert.notInclude((yield* readContext(primaryThread, fullSession)).text, "Context check");
        assert.include(
          (yield* readContext(primaryThread, { ...fullSession, maxTokens: 200_000 })).text,
          "Context check: this conversation is 80% full.",
        );

        assert.equal(yield* read(ThreadId.make("ordinary")), "");
        const crew = yield* read(ThreadId.make("child"), captain.primaryThreadId);
        assert.include(crew, "keep a progress note in your worktree");
        assert.include(crew, "Run the tests before reporting.");
        assert.notInclude(crew, "Always mention this");
        assert.notInclude(crew, "Notes are included");

        const crewThread = {
          id: ThreadId.make("ledger-child"),
          lineage: {
            parentThreadId: captain.primaryThreadId,
            relationshipToParent: "subagent" as const,
          },
        };
        const crewDelivery = { providerThreadId: "crew-provider-thread", usedTokens: 1_000 };
        const firstCrew = yield* readContext(crewThread, crewDelivery);
        assert.include(firstCrew.text, "keep a progress note in your worktree");
        yield* firstCrew.delivered;
        const secondCrew = yield* readContext(crewThread, crewDelivery);
        assert.notInclude(secondCrew.text, "keep a progress note in your worktree");
        assert.include(secondCrew.text, "rules for Solos are unchanged");

        const nativeCrewDelivery = {
          providerThreadId: "crew-provider-thread",
          nativeThreadId: "crew-native-1",
          usedTokens: 1_000,
        };
        const firstNativeCrew = yield* readContext(crewThread, nativeCrewDelivery);
        assert.include(firstNativeCrew.text, "keep a progress note in your worktree");
        yield* firstNativeCrew.delivered;
        const secondNativeCrew = yield* readContext(crewThread, nativeCrewDelivery);
        assert.equal(secondNativeCrew.text, "");
        yield* secondNativeCrew.delivered;
        const compactedCrew = yield* readContext(crewThread, {
          ...nativeCrewDelivery,
          latestCompletedCompactionAt: "2099-01-01T00:00:00.000Z",
        });
        assert.include(compactedCrew.text, "Run the tests before reporting.");
        assert.notInclude(compactedCrew.text, "captain_document_read");
        assert.notInclude(compactedCrew.text, "keep a progress note in your worktree");
        yield* compactedCrew.delivered;
        // Editing CREW.md re-sends updated crew rules immediately on the next native turn.
        yield* service.updateDocument({
          captainId: captain.id,
          name: "CREW.md",
          content: "Run focused tests and report exact counts.",
          expectedRevision: 1,
        });
        const editedCrew = yield* readContext(crewThread, nativeCrewDelivery);
        assert.include(editedCrew.text, "Run focused tests and report exact counts.");
        yield* editedCrew.delivered;
        // Revoking a dropped turn re-sends full crew rules on retry.
        yield* editedCrew.revoke;
        const retriedCrew = yield* readContext(crewThread, nativeCrewDelivery);
        assert.include(retriedCrew.text, "Run focused tests and report exact counts.");
        yield* service.updateDocument({
          captainId: captain.id,
          name: "CREW.md",
          content: "Run the tests before reporting.",
          expectedRevision: 2,
        });

        const noCustomCrew = yield* service.create({
          ...input,
          captainId: CaptainId.make("plain"),
        });
        assert.include(
          yield* read(ThreadId.make("plain-child"), noCustomCrew.primaryThreadId),
          "done-check from your brief passes",
        );
        assert.equal(yield* read(ThreadId.make("grandchild"), ThreadId.make("child")), "");
        const next = yield* service.resetConversation({
          captainId: captain.id,
          expectedThreadId: captain.primaryThreadId,
        });
        assert.include(
          yield* read(ThreadId.make("pre-reset-child"), captain.primaryThreadId),
          "Run the tests before reporting.",
        );
        yield* service.archive({ captainId: next.id });
        assert.equal(yield* read(ThreadId.make("child"), next.primaryThreadId), "");
        assert.equal(
          yield* captainDelegationProject({ captain, currentProjectId: scratch }),
          project,
        );
        assert.equal(
          (yield* Effect.flip(
            captainDelegationProject({
              captain,
              currentProjectId: scratch,
              requestedProjectId: secondProject,
            }),
          )).code,
          "invalid_request",
        );
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("reconstructs visible NOTES edits only against a delivered native briefing", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const captain = yield* service.create(input);
      const thread = {
        id: captain.primaryThreadId,
        lineage: { parentThreadId: null, relationshipToParent: null },
      };
      const delivery = { providerThreadId: "provider", nativeThreadId: "native", usedTokens: 1000 };
      const read = yield* makeReadCaptainTurnContext;
      const lines = Array.from(
        { length: 36 },
        (_, index) =>
          `- Task ${index}: verify migration on the staging database before release. See issue #${100 + index}.`,
      );
      let revision = 0;
      const write = () =>
        service.updateDocument({
          captainId: captain.id,
          name: "NOTES.md",
          content: lines.join("\n"),
          expectedRevision: revision++,
        });
      yield* write();
      const first = yield* read(thread, delivery);
      assert.include(first.text, lines.join("\n"));
      yield* first.delivered;
      const unchanged = yield* read(thread, delivery);
      assert.equal(unchanged.text, "");
      yield* unchanged.delivered;
      const reconstructed = [...lines];
      const applyEdit = (text: string) => {
        const original = reconstructed.join("\n");
        const edits: Array<[string, string, string]> = JSON.parse(text.split("empty = edge: ")[1]!);
        let cursor = 0;
        let result = "";
        for (const [left, right, replacement] of edits) {
          for (const anchor of [left, right].filter(Boolean)) {
            assert.isAtLeast(original.indexOf(anchor), 0);
            assert.equal(original.indexOf(anchor), original.lastIndexOf(anchor));
          }
          const start = original.indexOf(left) + left.length;
          const end = right === "" ? original.length : original.indexOf(right);
          assert.isAtLeast(start, cursor);
          assert.isAtLeast(end, start);
          result += original.slice(cursor, start) + replacement;
          cursor = end;
        }
        reconstructed.splice(
          0,
          reconstructed.length,
          ...(result + original.slice(cursor)).split("\n"),
        );
      };
      for (const change of [
        () => lines.splice(15, 1, '- Task 15: approved "β" for staging.'),
        () => lines.splice(2, 0, "", lines[1]!),
        () => lines.splice(1, 2),
        () => lines.push("- Ready to ship."),
        () => lines.unshift("🧑‍💻 Review edits"),
        () => lines.splice(4, 1, "重复 🔗", "重复 🔗"),
        () => lines.splice(7, 2, lines[8]!, lines[7]!),
      ]) {
        change();
        yield* write();
        const update = yield* read(thread, delivery);
        applyEdit(update.text);
        assert.deepStrictEqual(reconstructed, lines);
        assert.isBelow(Buffer.byteLength(update.text), 500);
        yield* update.delivered;
      }
      lines[5] = "- Revised after review";
      yield* write();
      const partial = yield* read(thread, { ...delivery, maxBytes: 72 });
      assert.notInclude(partial.text, "NOTES.md replace");
      assert.isFalse(partial.diagnostics?.complete);
      yield* partial.delivered;
      const retry = yield* read(thread, delivery);
      assert.include(retry.text, lines.join("\n"));
      yield* retry.delivered;
      lines[5] = "- Reverted";
      yield* write();
      const dropped = yield* read(thread, delivery);
      yield* dropped.delivered;
      yield* dropped.revoke;
      const refreshed = yield* read(thread, delivery);
      assert.include(refreshed.text, lines.join("\n"));
      yield* refreshed.delivered;

      reconstructed.splice(0, reconstructed.length, ...lines);
      lines.push("hidden".repeat(300));
      yield* write();
      const bounded = yield* read(thread, delivery);
      applyEdit(bounded.text);
      assert.notInclude(bounded.text, "hidden");
      assert.include(reconstructed.at(-1)!, "NOTES.md details omitted");
      yield* bounded.delivered;
      lines.push("Also hidden");
      yield* write();
      assert.equal((yield* read(thread, delivery)).text, "");
      lines.splice(-2, 1, "- Now visible");
      yield* write();
      const revealed = yield* read(thread, delivery);
      applyEdit(revealed.text);
      assert.deepStrictEqual(reconstructed, lines);
      yield* revealed.delivered;
      const pressure = yield* read(thread, { ...delivery, maxTokens: 1200, maxBytes: 30 });
      assert.isFalse(pressure.diagnostics?.complete);
      yield* pressure.delivered;
      const afterTruncatedPressure = yield* read(thread, delivery);
      assert.include(afterTruncatedPressure.text, "Session continued.");
      assert.notInclude(afterTruncatedPressure.text, "Duet profile:");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "refreshes briefing and open loops from persisted compaction even when usage regrows or is missing",
  () =>
    Effect.gen(function* () {
      const { layer } = fixture();
      yield* Effect.gen(function* () {
        const service = yield* CaptainService.CaptainService;
        const store = yield* CaptainStore.CaptainStore;
        const sql = yield* SqlClient.SqlClient;
        const captain = yield* service.create(input);
        yield* service.upsertMemory({
          captainId: captain.id,
          id: CaptainMemoryId.make("essential"),
          text: "Always mention this",
          essential: true,
        });
        yield* sql`
          INSERT INTO orchestration_v2_projection_subagents (
            subagent_id, thread_id, parent_node_id, provider, origin, status,
            child_thread_id, started_at, updated_at, payload_json
          ) VALUES ('compaction-open-loop', ${captain.primaryThreadId}, 'node', 'codex', 'app_owned', 'running',
            'thread:compaction-open-loop', '2026-11-24T10:00:00.000Z', '2026-11-24T10:00:00.000Z',
            ${JSON.stringify({ title: "Compaction open loop" })})
        `;
        const thread = {
          id: captain.primaryThreadId,
          lineage: { parentThreadId: null, relationshipToParent: null },
        };
        const delivery = {
          providerThreadId: ProviderThreadId.make("compaction-provider-thread"),
          nativeThreadId: "compaction-native-session",
          usedTokens: 1_000,
        };
        const readContext = yield* makeReadCaptainTurnContext;
        yield* TestClock.setTime(Date.parse("2026-11-24T12:00:00.000Z"));
        const first = yield* readContext(thread, delivery);
        const compaction = (id: string, completedAt: string, providerTurnId: string | null) => sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json
          ) VALUES (${id}, ${captain.primaryThreadId}, 'run-compaction', 'node-compaction',
            ${delivery.providerThreadId}, ${providerTurnId}, NULL, 1, 'compaction', 'completed', ${completedAt},
            ${JSON.stringify({ type: "compaction", completedAt })})
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_run_attempts (
            attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
            provider_thread_id, provider_turn_id, status, payload_json
          ) VALUES ('attempt-compaction', ${thread.id}, 'run-compaction', 1, 'node-compaction',
            'codex', ${delivery.providerThreadId}, 'turn-compaction', 'completed',
            ${JSON.stringify({ nativeThreadId: delivery.nativeThreadId })})
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_provider_turns (
            provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id, ordinal,
            status, payload_json
          ) VALUES ('turn-compaction', ${thread.id}, ${delivery.providerThreadId}, 'node-compaction',
            'attempt-compaction', 1, 'completed', '{}'),
          ('turn-superseded', ${thread.id}, ${delivery.providerThreadId}, 'node-compaction',
            'attempt-compaction', 2, 'completed',
            ${JSON.stringify({ nativeThreadRef: { nativeId: "superseded-session" } })})
        `;
        const compactedAt = "2026-11-24T12:00:01.000Z";
        yield* TestClock.setTime(Date.parse(compactedAt));
        yield* compaction("compaction-1", compactedAt, "turn-compaction");
        yield* TestClock.adjust("1 second");
        yield* first.delivered;

        const regrown = yield* readContext(thread, { ...delivery, usedTokens: 2_000 });
        assert.include(regrown.text, "Context compacted.");
        assert.include(regrown.text, "captain_memory_search");
        assert.notInclude(regrown.text, "Always mention this");
        assert.notInclude(regrown.text, "Duet profile:");
        assert.include(regrown.text, "This conversation was just compacted: open loops");
        assert.include(regrown.text, "Compaction open loop");
        yield* regrown.delivered;

        const delayedUsage = yield* readContext(thread, delivery);
        assert.include(delayedUsage.text, "Context compacted.");
        yield* delayedUsage.delivered;

        const freshCompactionAt = "2026-11-24T12:00:03.000Z";
        yield* TestClock.setTime(Date.parse(freshCompactionAt));
        yield* compaction("compaction-2", freshCompactionAt, "turn-compaction");
        yield* compaction("compaction-orphan", "2026-11-24T12:00:04.000Z", null);
        yield* compaction("compaction-superseded", "2026-11-24T12:00:05.000Z", "turn-superseded");
        assert.strictEqual(
          yield* store.latestCompletedCompactionAt(
            thread.id,
            delivery.providerThreadId,
            delivery.nativeThreadId,
          ),
          freshCompactionAt,
        );
        yield* service.update({ captainId: captain.id, instructions: "i".repeat(3_900) });
        const { revision } = yield* store.document(captain, "NOTES.md");
        yield* service.updateDocument({
          captainId: captain.id,
          name: "NOTES.md",
          content: "n".repeat(3_400),
          expectedRevision: revision,
        });
        yield* TestClock.adjust("1 second");
        const missingUsage = yield* readContext(thread, { ...delivery, usedTokens: null });
        assert.include(missingUsage.text, "This conversation was just compacted: open loops");
        assert.include(missingUsage.text, "Updated: NOTES.md.");
        assert.include(missingUsage.text, "i".repeat(100));
        assert.notInclude(missingUsage.text, "n".repeat(100));
        yield* missingUsage.delivered;
        const settled = yield* readContext(thread, { ...delivery, usedTokens: 3_000 });
        assert.equal(settled.text, "");

        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES ('msg-compaction', ${thread.id}, 'user', 0,
            '2026-11-24T12:00:00.000Z', '2026-11-24T12:00:00.000Z',
            ${JSON.stringify({ text: "Check status" })})
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
          ) VALUES ('run-compaction', ${thread.id}, 1, 'codex', ${delivery.providerThreadId}, 'completed',
            '2026-11-24T12:00:00.000Z', '2026-11-24T12:00:01.000Z',
            ${JSON.stringify({ userMessageId: "msg-compaction" })})
        `;
        const readAfterRestart = yield* makeReadCaptainTurnContext;
        const restarted = yield* readAfterRestart(thread, {
          ...delivery,
          usedTokens: null,
          maxTokens: 64_000,
        });
        // Durable persistence knows compaction-2 was already refreshed by missingUsage, so restart
        // continues with current open loops instead of falsely claiming another compaction.
        assert.include(restarted.text, "Session continued.");
        assert.include(restarted.text, "Current open loops");
        assert.include(restarted.text, "Compaction open loop");
        assert.notInclude(restarted.text, "Duet profile:");
        assert.notInclude(restarted.text, "Always mention this");

        // A new compaction after the last durable delivery triggers a compaction refresh after restart.
        const postRestartCompactionAt = "2026-11-24T12:00:05.000Z";
        yield* TestClock.setTime(Date.parse(postRestartCompactionAt));
        yield* compaction("compaction-3", postRestartCompactionAt, "turn-compaction");
        const readAfterSecondRestart = yield* makeReadCaptainTurnContext;
        const restartedAfterCompaction = yield* readAfterSecondRestart(thread, {
          ...delivery,
          usedTokens: null,
          maxTokens: 64_000,
        });
        assert.include(restartedAfterCompaction.text, "Context compacted.");
        assert.include(
          restartedAfterCompaction.text,
          "This conversation was just compacted: open loops",
        );
        assert.include(restartedAfterCompaction.text, "Compaction open loop");
        assert.notInclude(restartedAfterCompaction.text, "Duet profile:");
        assert.notInclude(restartedAfterCompaction.text, "Always mention this");
        yield* settled.delivered;
        const dropped = yield* readContext(thread, { ...delivery, maxTokens: 64_000 });
        assert.include(dropped.text, "Context compacted.");
        yield* dropped.delivered;
        yield* TestClock.adjust("1 second");
        yield* compaction("late", "2026-11-24T12:00:05.000Z", "turn-compaction");
        const delayedItem = yield* readContext(thread, { ...delivery, maxTokens: 64_000 });
        assert.include(delayedItem.text, "Context compacted.");
        yield* delayedItem.delivered;
        yield* TestClock.adjust("1 second");
        yield* compaction("next", "2026-11-24T12:00:06.000Z", "turn-compaction");
        const next = yield* readContext(thread, { ...delivery, maxTokens: 64_000 });
        assert.include(next.text, "Context compacted.");
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("revokes a dropped turn's briefing ledger and Chorus route delivery", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const sql = yield* SqlClient.SqlClient;
      const chorus = yield* service.create(
        {
          ...input,
          captainId: CaptainId.make("chorus"),
          name: "Chorus",
          kind: "chorus",
          creationSource: "server" as const,
        },
        true,
      );
      const requestId = "route-request-dropped";
      yield* sql`
        INSERT INTO chorus_delivery_intents (
          request_id, source_captain_id, source_environment_id, environment_id, duet_id,
          fingerprint, sent_at, revision, reported_revision
        ) VALUES (${requestId}, ${chorus.id}, 'local', 'local', 'target-duet',
          'fingerprint', '2099-01-01T00:00:00.000Z', 1, 0)
      `;
      const readContext = yield* makeReadCaptainTurnContext;
      const thread = {
        id: chorus.primaryThreadId,
        lineage: { parentThreadId: null, relationshipToParent: null },
      };
      const delivery = { providerThreadId: "chorus-native", usedTokens: null };
      const first = yield* readContext(thread, delivery, { createdBy: "user" });
      assert.include(first.text, requestId);
      yield* first.delivered;
      assert.deepStrictEqual(
        yield* store.listChorusRouteUpdates(chorus.id, 6, chorus.primaryThreadId),
        [],
      );

      yield* first.revoke;

      assert.lengthOf(yield* store.listChorusRouteUpdates(chorus.id, 6, chorus.primaryThreadId), 1);
      const replayed = yield* readContext(thread, delivery, { createdBy: "user" });
      assert.include(replayed.text, requestId);
      assert.notInclude(replayed.text, "unchanged since they were last given");

      yield* sql`
        UPDATE chorus_delivery_intents SET environment_id = ${"語".repeat(2_000)}
        WHERE request_id = ${requestId}
      `;
      const omitted = yield* readContext(thread, delivery, { createdBy: "user" });
      assert.include(omitted.text, "Routed updates omitted.");
      yield* omitted.delivered;
      assert.lengthOf(yield* store.listChorusRouteUpdates(chorus.id, 6, chorus.primaryThreadId), 1);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("preserves a local route settlement when revoking an earlier status delivery", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      const service = yield* CaptainService.CaptainService;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* service.create(input);
      const messageId = MessageId.make("routed-message");
      yield* sql`
        INSERT INTO chorus_routes (
          message_id, run_id, environment_id, source_captain_id, source_thread_id, duet_id,
          thread_id, sent_at, last_seen_status
        ) VALUES (${messageId}, 'run', 'local', ${captain.id}, ${captain.primaryThreadId},
          'destination', 'destination-thread', '2026-11-24T12:00:00.000Z', 'queued')
      `;
      const reversals = yield* store.markChorusRoutesDelivered([
        { messageId, status: "running", terminal: false },
      ]);
      yield* sql`UPDATE chorus_routes SET settled_run_id = 'run' WHERE message_id = ${messageId}`;
      yield* store.revokeChorusRoutesDelivered(reversals);

      const [route] = yield* sql`
        SELECT last_seen_status, settled_run_id FROM chorus_routes WHERE message_id = ${messageId}
      `;
      assert.deepStrictEqual(route, { last_seen_status: "queued", settled_run_id: "run" });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("shares one Duet snapshot stream between concurrent subscribers", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const captain = yield* service.create(input);
      const firstSeen = yield* Deferred.make<unknown>();
      const firstSubscriber = yield* service.subscribe({ captainId: captain.id }).pipe(
        Stream.tap((snapshot) => Deferred.succeed(firstSeen, snapshot)),
        Stream.runDrain,
        Effect.forkChild,
      );
      const first = yield* Deferred.await(firstSeen);
      const second = Option.getOrThrow(
        yield* service.subscribe({ captainId: captain.id }).pipe(Stream.runHead),
      );
      assert.strictEqual(second, first);
      yield* Fiber.interrupt(firstSubscriber);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("keeps a Duet named __all__ separate from the fleet subscription", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const captain = yield* service.create({ ...input, captainId: CaptainId.make("__all__") });
      yield* service.create(input);
      const snapshot = Option.getOrThrow(
        yield* service.subscribe({ captainId: captain.id }).pipe(Stream.runHead),
      );
      assert.deepEqual(
        snapshot.captains.map(({ id }) => id),
        [captain.id],
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("adds a project created after startup to an active fleet subscription", () =>
  Effect.gen(function* () {
    const { layer } = fixture({ fleet: true });
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const events = yield* OrchestrationEventStore.OrchestrationEventStore;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const initial = yield* Deferred.make<void>();
      const snapshots = yield* service.subscribe({}).pipe(
        Stream.tap(() => Deferred.succeed(initial, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(initial);
      const at = "2026-11-24T10:00:00.000Z";
      const event = yield* sql.withTransaction(
        events
          .appendProjectEvent({
            eventId: EventId.make("fleet-created"),
            aggregateKind: "project",
            aggregateId: project,
            occurredAt: at,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.created",
            payload: {
              projectId: project,
              title: "Workspace created after startup",
              workspaceRoot: "/work/fleet",
              defaultModelSelection: null,
              scripts: [],
              createdAt: at,
              updatedAt: at,
            },
          })
          .pipe(Effect.tap(projects.apply)),
      );
      yield* events.publishCommitted([event]);
      const pages = yield* Fiber.join(snapshots);
      assert.deepEqual(pages[0]?.fleetProjects, []);
      assert.deepEqual(
        pages[1]?.fleetProjects?.map(({ projectId }) => projectId),
        [project],
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("reports the final remote route state after an invalidation burst", () =>
  Effect.gen(function* () {
    const listening = yield* Deferred.make<void>();
    const closed = yield* Deferred.make<void>();
    const { layer } = fixture({
      assignmentEvents: Stream.concat(
        Stream.fromEffect(Deferred.succeed(listening, undefined)).pipe(Stream.drain),
        Stream.never,
      ).pipe(Stream.ensuring(Deferred.succeed(closed, undefined))),
    });
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const captain = yield* service.create({ ...input, kind: "chorus" }, true);
      const firstSeen = yield* Deferred.make<unknown>();
      const local = EnvironmentId.make("local");
      const collector = yield* service.subscribeAssignments(local).pipe(
        Stream.tap((page) => Deferred.succeed(firstSeen, page)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(firstSeen);
      yield* Deferred.await(listening);
      const messageId = MessageId.make("live-assignment-message");
      yield* store.prepareChorusDelivery({
        sourceCaptainId: captain.id,
        sourceThreadId: captain.primaryThreadId,
        sourceEnvironmentId: local,
        environmentId: EnvironmentId.make("remote"),
        duetId: CaptainId.make("destination"),
        requestId: "live-route",
        expectedMessageId: messageId,
        retryRequestId: undefined,
        clientRequestId: undefined,
        retryKey: null,
        fingerprint: "live-route",
      });
      yield* TestClock.adjust("150 millis");
      yield* store.checkChorusDelivery("live-route", {
        messageId,
        threadId: ThreadId.make("destination-thread"),
        runId: RunId.make("destination-run"),
        status: "running",
        terminal: false,
        result: null,
      });
      yield* TestClock.adjust("500 millis");
      assert.isDefined(collector.pollUnsafe(), "expected a page before the fallback poll");
      const pages = yield* Fiber.join(collector);
      assert.lengthOf(pages, 2);
      assert.lengthOf(pages[0]?.assignments ?? [], 0);
      assert.include(pages[1]?.assignments[0], { id: "route:live-route", execution: "running" });
      assert.isTrue(
        yield* Deferred.isDone(closed),
        "expected the last subscriber to close the event stream",
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("streams only the changes a subscription shows", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const maria = yield* service.create(input);
      const other = yield* service.create({ ...input, captainId: CaptainId.make("other") });
      const note = (captainId: typeof maria.id, content: string) =>
        service.updateDocument({ captainId, name: "NOTES.md", content, expectedRevision: 0 });

      const list = yield* service.subscribe({}).pipe(
        Stream.tap((snapshot) =>
          snapshot.captains.some((captain) => captain.name === "Renamed")
            ? Effect.void
            : note(maria.id, "Not a list change").pipe(
                Effect.andThen(service.update({ captainId: maria.id, name: "Renamed" })),
              ),
        ),
        Stream.take(2),
        Stream.runCollect,
      );
      assert.equal(list[1]?.captains.find(({ id }) => id === maria.id)?.name, "Renamed");

      const detail = yield* service.subscribe({ captainId: other.id }).pipe(
        Stream.tap((snapshot) =>
          snapshot.documents.find(({ name }) => name === "NOTES.md")?.revision === 0
            ? service
                .updateDocument({
                  captainId: maria.id,
                  name: "NOTES.md",
                  content: "Not mine",
                  expectedRevision: 1,
                })
                .pipe(
                  Effect.andThen(service.update({ captainId: maria.id, role: "Someone else" })),
                  Effect.andThen(note(other.id, "Mine")),
                )
            : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
      );
      assert.equal(detail[1]?.documents.find(({ name }) => name === "NOTES.md")?.content, "Mine");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "streams Duet document availability and memory counts without sending their contents",
  () =>
    Effect.gen(function* () {
      const { layer } = fixture();
      yield* Effect.gen(function* () {
        const service = yield* CaptainService.CaptainService;
        const captain = yield* service.create(input);
        const memory = {
          id: CaptainMemoryId.make("memory"),
          text: "Continuity fact",
          essential: true,
        };
        const other = yield* service.create({ ...input, captainId: CaptainId.make("other") });
        yield* service.upsertMemory({ ...memory, captainId: other.id });
        yield* service.updateDocument({
          captainId: captain.id,
          name: "DIGEST.md",
          content: " \r\n\t",
          expectedRevision: 0,
        });

        const snapshots = yield* service.subscribeContinuity({ captainId: captain.id }).pipe(
          Stream.tap(({ summary }) => {
            if (
              !summary?.documents.some(({ name, hasContent }) => name === "NOTES.md" && hasContent)
            ) {
              return service.updateDocument({
                captainId: captain.id,
                name: "NOTES.md",
                content: "Continuity note",
                expectedRevision: 0,
              });
            }
            return summary.memoryCount === 0
              ? service.upsertMemory({ ...memory, captainId: captain.id })
              : Effect.void;
          }),
          Stream.take(3),
          Stream.runCollect,
        );
        assert.deepStrictEqual(
          snapshots[0]?.summary?.documents.filter(({ hasContent }) => hasContent),
          [],
        );
        assert.deepStrictEqual(
          snapshots.map(({ summary }) => summary?.memoryCount),
          [0, 0, 1],
        );
        assert.deepStrictEqual(snapshots[2], {
          summary: {
            captainId: captain.id,
            documents: [
              { name: "NOTES.md", hasContent: true },
              { name: "AGENTS.md", hasContent: false },
              { name: "CREW.md", hasContent: false },
              { name: "DIGEST.md", hasContent: false },
            ],
            memoryCount: 1,
            essentialMemoryCount: 1,
          },
        });
        assert.deepStrictEqual(
          yield* service
            .subscribeContinuity({ captainId: CaptainId.make("missing") })
            .pipe(Stream.take(1), Stream.runCollect),
          [{ summary: null }],
        );
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("builds a bounded Chorus roster from local state and sends it only when needed", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const store = yield* CaptainStore.CaptainStore;
      const chorus = yield* service.create(
        {
          ...input,
          name: "Chorus",
          kind: "chorus",
          creationSource: "server" as const,
        },
        true,
      );
      const duets = yield* Effect.forEach(
        Array.from({ length: 14 }, (_, index) => index),
        (index) => {
          const id = `duet-${String(index).padStart(2, "0")}`;
          return service.create({
            ...input,
            captainId: CaptainId.make(id),
            name: id,
            role: "Release",
            scopedProjectIds: [project],
          });
        },
      );
      const archived = {
        ...duets[0]!,
        id: CaptainId.make("archived"),
        name: "Archived Duet",
        primaryThreadId: ThreadId.make("captain:archived:0"),
        archivedAt: chorus.createdAt,
      };
      yield* store.save(archived);
      const writeDigest = (captainId: CaptainId, summary: string, expectedRevision = 0) =>
        store.updateDocument({
          captainId,
          name: "DIGEST.md",
          expectedRevision,
          content: `# Digest\n\n## New\n\n- ${summary}\n- Details\n\n## History\n- Old history`,
        });
      yield* writeDigest(duets[0]!.id, "Shipped the API");
      const readContext = yield* makeReadCaptainTurnContext;
      const thread = {
        id: chorus.primaryThreadId,
        lineage: { parentThreadId: null, relationshipToParent: null },
      };
      const delivery = { providerThreadId: "chorus-session", usedTokens: 100 };
      const read = () => readContext(thread, delivery);
      const roster = (text: string) =>
        text.split("\n\n").find((block) => block.startsWith("Duets on this machine:")) ?? "";
      const first = yield* read();
      const initialRoster = roster(first.text);
      assert.include(initialRoster, "duet-00 (Release). Scope: Workspace. Digest: Shipped the API");
      assert.include(initialRoster, "Linked machines: Build Mac. Use `duet_list`");
      assert.include(initialRoster, "2 more active Duets");
      assert.lengthOf(initialRoster.match(/^- duet-/gm) ?? [], 12);
      assert.notInclude(initialRoster, "Archived Duet");
      assert.notInclude(initialRoster, "Chorus");
      assert.notInclude(initialRoster, "Old history");
      assert.notInclude(first.text, "Scoped local projects:");

      assert.equal(roster((yield* read()).text), initialRoster);
      yield* first.delivered;
      assert.equal(roster((yield* read()).text), "");

      for (const [index, duet] of duets.entries()) {
        yield* writeDigest(duet.id, `New summary ${index} ${"x".repeat(200)}`, index === 0 ? 1 : 0);
      }
      const updatedRoster = roster((yield* read()).text);
      assert.include(updatedRoster, "New summary 0");
      assert.include(updatedRoster, "Linked machines: Build Mac. Use `duet_list`");
      assert.isBelow(updatedRoster.match(/^- duet-/gm)?.length ?? 12, 12);
      assert.isAtMost(updatedRoster.length, 2_000);

      // Native Chorus sessions stay silent when unchanged and send only changed sections on updates.
      const nativeDelivery = {
        providerThreadId: "chorus-session",
        nativeThreadId: "chorus-native-1",
        usedTokens: 100,
      };
      const firstNative = yield* readContext(thread, nativeDelivery);
      assert.include(firstNative.text, "Duets on this machine:");
      assert.include(firstNative.text, "Duet profile: Chorus (Coordinator)");
      yield* firstNative.delivered;
      const unchangedNative = yield* readContext(thread, nativeDelivery);
      assert.equal(unchangedNative.text, "");
      yield* unchangedNative.delivered;

      yield* writeDigest(duets[0]!.id, "Shipped v2 router", 2);
      const rosterOnly = yield* readContext(thread, nativeDelivery);
      assert.include(rosterOnly.text, "Replace listed sections only.");
      assert.include(rosterOnly.text, "Shipped v2 router");
      assert.notInclude(rosterOnly.text, "Duet profile: Chorus (Coordinator)");
      yield* rosterOnly.delivered;

      const afterCompaction = yield* readContext(thread, {
        ...nativeDelivery,
        latestCompletedCompactionAt: "2099-01-01T00:00:00.000Z",
      });
      assert.include(
        afterCompaction.text,
        "Route project work, even small edits, to the owning Duet",
      );
      assert.include(afterCompaction.text, "Context compacted.");
      assert.include(afterCompaction.text, "duet_list");
      assert.notInclude(afterCompaction.text, "Duet profile: Chorus (Coordinator)");
    }).pipe(
      Effect.provide(
        Layer.merge(
          layer,
          Layer.mock(PeerLinks.PeerLinks)({
            disabled: undefined,
            names: () =>
              Effect.succeed([
                { environmentId: EnvironmentId.make("build-mac"), label: "Build Mac" },
              ]),
            list: Effect.die("The briefing must not probe linked machines."),
          }),
        ),
      ),
    );
  }),
);

it.effect("surfaces reports from conversations before a reset on the current conversation", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* service.create({ ...input, reportPolicy: "react" });
      const next = yield* service.resetConversation({
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
      });
      const readContext = yield* makeReadCaptainTurnContext;
      const primaryThread = {
        id: next.primaryThreadId,
        lineage: { parentThreadId: null, relationshipToParent: null },
      };
      const read = () => readContext(primaryThread).pipe(Effect.map(({ text }) => text));
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES (${next.primaryThreadId}, ${scratch}, 'Maria', 'codex', 'approval-required',
          'default', '2026-11-24T10:00:00.000Z', '2026-11-24T10:00:00.000Z', '{}')
      `;
      const report = (
        id: string,
        threadId: ThreadId,
        completedAt: string,
        result = `${id} result`,
      ) => sql`
        INSERT INTO orchestration_v2_projection_subagents (
          subagent_id, thread_id, parent_node_id, provider, origin, status,
          completed_at, updated_at, payload_json
        ) VALUES (${id}, ${threadId}, 'node', 'codex', 'app_owned', 'completed',
          ${completedAt}, ${completedAt}, ${JSON.stringify({ title: id, result })})
      `;
      yield* report("before-reset", captain.primaryThreadId, "2026-11-24T09:00:00.000Z");
      yield* report("after-reset", captain.primaryThreadId, "2026-11-24T11:00:00.000Z");
      yield* report("current", next.primaryThreadId, "2026-11-24T11:00:00.000Z");

      const session = { providerThreadId: "react", nativeThreadId: "react", usedTokens: 5000 };
      yield* (yield* readContext(primaryThread, session)).delivered;
      yield* report("late", captain.primaryThreadId, "2026-11-24T11:05:00.000Z");
      const refreshed = yield* readContext(primaryThread, { ...session, usedTokens: 1000 });
      assert.include(refreshed.text, "late result");
      assert.notInclude(refreshed.text, "current result");
      const reacting = yield* read();
      assert.include(reacting, "after-reset result");
      assert.notInclude(reacting, "before-reset result");
      assert.notInclude(reacting, "current result");

      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
        ) VALUES ('run', ${next.primaryThreadId}, 1, 'codex', 'completed',
          '2026-11-24T12:00:00.000Z', '2026-11-24T12:05:00.000Z', '{}')
      `;
      assert.notInclude(yield* read(), "after-reset result");

      yield* service.update({ captainId: captain.id, reportPolicy: "context" });
      const included = yield* read();
      assert.include(included, "before-reset result");
      assert.include(included, "after-reset result");
      assert.include(included, "current result");

      const native = { providerThreadId: "provider", nativeThreadId: "native", usedTokens: 1000 };
      const initial = yield* readContext(primaryThread, native);
      assert.include(initial.text, "current result");
      yield* initial.delivered;
      assert.equal((yield* readContext(primaryThread, native)).text, "");
      yield* report(
        "new",
        next.primaryThreadId,
        "2026-11-24T12:10:00.000Z",
        "new result" + "x".repeat(4000) + "\n\nCannot ship. Revert 123abcd?",
      );
      const updated = yield* readContext(primaryThread, native);
      assert.include(updated.text, "new result");
      assert.include(updated.text, "Cannot ship. Revert 123abcd?");
      assert.notInclude(updated.text, "x".repeat(560));
      assert.notInclude(updated.text, "current result");
      assert.notInclude(updated.text, "after-reset result");
      yield* updated.delivered;
      // Removing a previously delivered report must not re-send already-delivered siblings.
      yield* sql`
        DELETE FROM orchestration_v2_projection_subagents WHERE subagent_id = 'new'
      `;
      assert.equal((yield* readContext(primaryThread, native)).text, "");
      // Re-inserting an amended report delivers only that amended report, keeping middle approvals visible.
      yield* report(
        "new",
        next.primaryThreadId,
        "2026-11-24T12:10:00.000Z",
        "new result " +
          "x".repeat(1500) +
          " Approval needed: drop staging index? " +
          "y".repeat(1500) +
          " Cannot ship. Revert 123abcd?",
      );
      const amended = yield* readContext(primaryThread, native);
      assert.include(amended.text, "Approval needed: drop staging index?");
      assert.include(amended.text, "Cannot ship. Revert 123abcd?");
      assert.notInclude(amended.text, "current result");
      yield* amended.delivered;
      yield* amended.revoke;
      assert.include((yield* readContext(primaryThread, native)).text, "new result");

      yield* service.update({
        captainId: captain.id,
        coordinatorOnly: true,
        instructions: "Read release checks. " + "語".repeat(3000),
      });
      const store = yield* CaptainStore.CaptainStore;
      const notes = yield* store.document(next, "NOTES.md");
      yield* service.updateDocument({
        captainId: captain.id,
        name: "NOTES.md",
        content: "Current release status. " + "語".repeat(3000),
        expectedRevision: notes.revision,
      });
      const delivery = {
        providerThreadId: "provider-under-pressure",
        usedTokens: 54_000,
        maxTokens: 60_000,
      };
      const full = yield* readContext(primaryThread, delivery);
      assert.include(full.text, "Read release checks.");
      assert.include(full.text, "Context check: this conversation is 90% full.");
      assert.include(full.text, "Recent reports omitted.");
      assert.isAtMost(Buffer.byteLength(full.text), DUET_CONTEXT_MAX_BYTES);
      yield* full.delivered;
      // A byte-capped briefing is incomplete, so the ledger stays cold and the next turn retries it.
      const nextTurn = yield* readContext(primaryThread, delivery);
      assert.notInclude(nextTurn.text, "unchanged since they were last given");
      assert.include(nextTurn.text, "Read release checks.");
      assert.include(nextTurn.text, "Recent reports omitted.");
      assert.isAtMost(Buffer.byteLength(nextTurn.text), DUET_CONTEXT_MAX_BYTES);

      const capped = { ...delivery, nativeThreadId: "continuous" };
      const first = yield* readContext(primaryThread, capped);
      assert.include(first.text, "Recent reports omitted.");
      yield* first.delivered;
      const retry = yield* readContext(primaryThread, capped);
      assert.notInclude(retry.text, "Duet profile:");
      assert.include(retry.text, "Current release status.");
      assert.include(retry.text, "new result");
      assert.include(retry.text, "Context check:");
      yield* retry.delivered;
      const settled = yield* readContext(primaryThread, capped);
      assert.include(settled.text, "Context check:");
      assert.notInclude(settled.text, "new result");
      assert.notInclude(settled.text, "Current release status.");
      yield* settled.delivered;
      yield* service.update({ captainId: captain.id, reportPolicy: "ignore" });
      const removed = yield* readContext(primaryThread, capped);
      assert.include(removed.text, "reports removed");
      assert.include(removed.text, "You are not told when a Solo finishes");
      assert.include(removed.text, "Never edit main checkout");
      yield* removed.delivered;
      assert.notInclude((yield* readContext(primaryThread, capped)).text, "reports removed");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "hints only recent uncovered Chorus Solo projects and keeps Chorus CREW out of Solos",
  () =>
    Effect.gen(function* () {
      const { layer } = fixture();
      yield* Effect.gen(function* () {
        const service = yield* CaptainService.CaptainService;
        const sql = yield* SqlClient.SqlClient;
        const store = yield* CaptainStore.CaptainStore;
        const chorus = yield* service.create(
          {
            ...input,
            name: "Chorus",
            kind: "chorus",
            creationSource: "server" as const,
          },
          true,
        );
        const now = yield* DateTime.now;
        const recent = DateTime.formatIso(DateTime.toUtc(DateTime.subtract(now, { days: 2 })));
        const old = DateTime.formatIso(DateTime.toUtc(DateTime.subtract(now, { days: 31 })));
        const childThread = (id: string, projectId: ProjectId) => sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES (${id}, ${projectId}, ${id}, 'codex', 'approval-required',
          'default', ${recent}, ${recent}, '{}')
      `;
        const solo = (
          id: string,
          childThreadId: string,
          completedAt: string,
          status = "completed",
        ) => sql`
        INSERT INTO orchestration_v2_projection_subagents (
          subagent_id, thread_id, parent_node_id, provider, origin, status,
          child_thread_id, completed_at, updated_at, payload_json
        ) VALUES (${id}, ${chorus.primaryThreadId}, 'node', 'codex', 'app_owned', ${status},
          ${childThreadId}, ${completedAt}, ${completedAt}, ${JSON.stringify({ title: id })})
      `;
        yield* childThread("thread:recent-a", project);
        yield* childThread("thread:recent-b", project);
        yield* childThread("thread:old", secondProject);
        yield* solo("recent-a", "thread:recent-a", recent);
        yield* solo("recent-b", "thread:recent-b", recent, "failed");
        yield* solo("old", "thread:old", old);

        const readContext = yield* makeReadCaptainTurnContext;
        const read = () =>
          readContext({
            id: chorus.primaryThreadId,
            lineage: { parentThreadId: null, relationshipToParent: null },
          }).pipe(Effect.map(({ text }) => text));
        const text = yield* read();
        assert.include(text, "Repeat Solo projects:");
        assert.include(text, "Workspace [project]: 2 finished Solos");
        assert.notInclude(text, "[project-2]");

        const covering = yield* service.create({
          ...input,
          captainId: CaptainId.make("covering"),
          scopedProjectIds: [project],
        });
        assert.notInclude(yield* read(), "Repeat Solo projects:");

        const coveredProjects = [project];
        for (let index = 0; index < 4; index++) {
          const id = `covered-${index}`;
          const projectId = ProjectId.make(id);
          coveredProjects.push(projectId);
          yield* childThread(id, projectId);
          yield* solo(id, id, recent);
        }
        yield* store.save({ ...covering, scopedProjectIds: coveredProjects });
        yield* solo(
          "second-project",
          "thread:old",
          DateTime.formatIso(DateTime.toUtc(DateTime.subtract(now, { days: 3 }))),
        );
        const afterCoverage = yield* read();
        assert.include(afterCoverage, "[project-2]: 1 finished Solo");
        assert.notInclude(afterCoverage, "[covered-0]");

        yield* service.updateDocument({
          captainId: chorus.id,
          name: "CREW.md",
          content: "Chorus-only crew rule",
          expectedRevision: 0,
        });
        const crew = yield* readContext({
          id: ThreadId.make("thread:chorus-solo"),
          lineage: {
            parentThreadId: chorus.primaryThreadId,
            relationshipToParent: "subagent",
          },
        }).pipe(Effect.map(({ text }) => text));
        assert.include(crew, "done-check from your brief passes");
        assert.notInclude(crew, "Chorus-only crew rule");
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("pages delegated tasks only across the Duet's own conversations", () =>
  Effect.gen(function* () {
    const { layer } = fixture();
    yield* Effect.gen(function* () {
      const service = yield* CaptainService.CaptainService;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* service.create(input);
      const next = yield* service.resetConversation({
        captainId: captain.id,
        expectedThreadId: captain.primaryThreadId,
      });
      const payload = (id: string, threadId: ThreadId, startedAt: string) =>
        JSON.stringify({
          id,
          threadId,
          runId: null,
          parentNodeId: "parent",
          origin: "app_owned",
          createdBy: "agent",
          driver: "codex",
          providerInstanceId: "codex",
          providerThreadId: null,
          childThreadId: null,
          remoteChild: { environmentId: "remote", threadId: `remote-${id}`, label: "Remote" },
          nativeTaskRef: null,
          prompt: "prompt",
          title: id,
          model: null,
          status: "completed",
          result: null,
          startedAt,
          completedAt: startedAt,
          updatedAt: startedAt,
        });
      const insert = (id: string, threadId: ThreadId, startedAt: string) => sql`
        INSERT INTO orchestration_v2_projection_subagents (
          subagent_id, thread_id, parent_node_id, provider, origin, status,
          started_at, completed_at, updated_at, payload_json
        ) VALUES (${id}, ${threadId}, 'parent', 'codex', 'app_owned', 'completed',
          ${startedAt}, ${startedAt}, ${startedAt}, ${payload(id, threadId, startedAt)})
      `;
      yield* insert("oldest", captain.primaryThreadId, "2026-11-24T09:00:00.000Z");
      yield* insert("middle", next.primaryThreadId, "2026-11-24T10:00:00.000Z");
      yield* insert("newest", captain.primaryThreadId, "2026-11-24T11:00:00.000Z");

      const first = yield* service.delegatedTasksPage({
        captainId: captain.id,
        cursor: null,
        limit: 2,
      });
      assert.deepStrictEqual(
        first.subagents.map((task) => task.title),
        ["newest", "middle"],
      );
      assert.isTrue(first.hasMore);
      assert.isNotNull(first.nextCursor);
      const second = yield* service.delegatedTasksPage({
        captainId: captain.id,
        cursor: first.nextCursor,
        limit: 2,
      });
      assert.deepStrictEqual(
        second.subagents.map((task) => task.title),
        ["oldest"],
      );
      assert.isFalse(second.hasMore);
      assert.isNull(second.nextCursor);
      assert.equal(second.subagents[0]?.remoteChild?.threadId, "remote-oldest");

      const foreign = yield* Effect.flip(
        service.delegatedTasksPage({
          captainId: CaptainId.make("foreign"),
          cursor: null,
          limit: 2,
        }),
      );
      assert.equal(foreign.code, "not_found");

      let centennial = yield* service.create({
        ...input,
        captainId: CaptainId.make("centennial"),
      });
      const firstCentennialThreadId = centennial.primaryThreadId;
      for (let index = 0; index < 100; index++) {
        centennial = yield* service.resetConversation({
          captainId: centennial.id,
          expectedThreadId: centennial.primaryThreadId,
        });
      }
      yield* insert("earliest-linked", firstCentennialThreadId, "2026-11-24T08:00:00.000Z");
      const deep = yield* service.delegatedTasksPage({
        captainId: centennial.id,
        cursor: null,
        limit: 10,
      });
      assert.deepStrictEqual(
        deep.subagents.map((task) => task.title),
        ["earliest-linked"],
      );
      assert.equal(deep.subagents[0]?.remoteChild?.threadId, "remote-earliest-linked");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "keeps Captain briefings untrusted and uses compact refresh across compactions and restarts on fresh and legacy SQLite histories",
  () =>
    Effect.gen(function* () {
      const { layer } = fixture();
      yield* Effect.gen(function* () {
        const service = yield* CaptainService.CaptainService;
        const store = yield* CaptainStore.CaptainStore;
        const sql = yield* SqlClient.SqlClient;
        const captain = yield* service.create({
          ...input,
          coordinatorOnly: true,
          instructions: "Respect workspace permissions and never push unasked.",
        });
        const { revision: notesRev } = yield* store.document(captain, "NOTES.md");
        yield* service.updateDocument({
          captainId: captain.id,
          name: "NOTES.md",
          content: "- Decision: keep Cedar.\n- Blocker: waiting on PR #42 review.",
          expectedRevision: notesRev,
        });
        const { revision: crewRev } = yield* store.document(captain, "CREW.md");
        yield* service.updateDocument({
          captainId: captain.id,
          name: "CREW.md",
          content: "Run focused tests before reporting.",
          expectedRevision: crewRev,
        });
        const thread = {
          id: captain.primaryThreadId,
          lineage: { parentThreadId: null, relationshipToParent: null },
        };
        const delivery = {
          providerThreadId: "provider-compact-refresh",
          nativeThreadId: "native-compact-refresh",
          usedTokens: 120_000,
          maxTokens: 150_000,
          autoCompactThreshold: 150_000,
        };
        const readContext = yield* makeReadCaptainTurnContext;

        yield* TestClock.setTime(Date.parse("2026-11-24T12:00:00.000Z"));
        const turn1 = yield* readContext(thread, delivery);
        assert.isFalse("developerContext" in turn1);
        assert.include(turn1.text, "Duet profile: Maria (Coordinator)");
        assert.include(turn1.text, "Respect workspace permissions");
        assert.include(turn1.text, "Decision: keep Cedar.");
        assert.include(turn1.text, "Context check:");
        yield* turn1.delivered;

        // Persist a completed turn (with captainContextDiagnostics) + compaction + active task + pre-restart report.
        const compactedAt = "2026-11-24T12:00:02.000Z";
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES ('msg-r1', ${thread.id}, 'user', 0,
            '2026-11-24T12:00:00.000Z', '2026-11-24T12:00:00.000Z',
            ${JSON.stringify({ text: "Check Cedar release" })})
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
          ) VALUES ('run-r1', ${thread.id}, 1, 'codex', ${delivery.providerThreadId}, 'completed',
            '2026-11-24T12:00:00.000Z', '2026-11-24T12:00:01.000Z',
            ${JSON.stringify({ userMessageId: "msg-r1" })})
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_run_attempts (
            attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
            provider_thread_id, provider_turn_id, status, payload_json
          ) VALUES ('attempt-r1', ${thread.id}, 'run-r1', 1, 'node-r1', 'codex',
            ${delivery.providerThreadId}, 'turn-r1', 'completed',
            ${JSON.stringify({
              nativeThreadId: delivery.nativeThreadId,
              startedAt: "2026-11-24T12:00:00.000Z",
              completedAt: "2026-11-24T12:00:01.000Z",
              captainContextDiagnostics: { transportOutcome: "delivered", mode: "full" },
            })})
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_provider_turns (
            provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id, ordinal,
            status, payload_json
          ) VALUES ('turn-r1', ${thread.id}, ${delivery.providerThreadId}, 'node-r1',
            'attempt-r1', 1, 'completed', '{}')
        `;
        yield* TestClock.setTime(Date.parse(compactedAt));
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json
          ) VALUES ('compact-r1', ${thread.id}, 'run-r1', 'node-r1',
            ${delivery.providerThreadId}, 'turn-r1', NULL, 1, 'compaction', 'completed', ${compactedAt},
            ${JSON.stringify({ type: "compaction", completedAt: compactedAt })})
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_subagents (
            subagent_id, thread_id, parent_node_id, provider, origin, status,
            child_thread_id, started_at, updated_at, payload_json
          ) VALUES ('task-open-1', ${thread.id}, 'node-r1', 'codex', 'app_owned', 'running',
            'thread-child-1', ${compactedAt}, ${compactedAt}, ${JSON.stringify({ title: "Verify checkout fix" })})
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_subagents (
            subagent_id, thread_id, parent_node_id, provider, origin, status,
            child_thread_id, started_at, completed_at, updated_at, payload_json
          ) VALUES ('task-old-done', ${thread.id}, 'node-r1', 'codex', 'app_owned', 'completed',
            'thread-child-old', '2026-11-24T11:50:00.000Z', '2026-11-24T11:55:00.000Z',
            '2026-11-24T11:55:00.000Z', ${JSON.stringify({ title: "Old review", result: "Old pre-restart report body." })})
        `;

        yield* sql`
          INSERT INTO orchestration_v2_projection_runtime_requests (
            runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json
          ) VALUES ('decision-1', 'thread-child-1', 'node', 'user_input', 'pending', ${compactedAt}, '{}')
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
          ) VALUES ('decision-item', 'thread-child-1', 1, 'user_input_request', 'pending', ${compactedAt},
            ${JSON.stringify({ requestId: "decision-1", questions: [{ question: "Which certificate?" }] })})
        `;

        // First resumed turn after compaction: compact refresh (open loops + permissions + pointers), zero full replay.
        yield* TestClock.adjust("1 second");
        const postCompact1 = yield* readContext(thread, { ...delivery, usedTokens: 25_000 });
        assert.include(postCompact1.text, "Context compacted.");
        assert.include(postCompact1.text, "Read-only:");
        assert.include(postCompact1.text, "This conversation was just compacted: open loops");
        assert.include(postCompact1.text, "Verify checkout fix");
        assert.include(postCompact1.text, "Which certificate?");
        assert.notInclude(postCompact1.text, "Duet profile:");
        assert.include(postCompact1.text, "Respect workspace permissions");
        assert.include(postCompact1.text, "Run allowed focused read-only checks locally.");
        assert.include(postCompact1.text, "Isolate writes/services.");
        assert.include(postCompact1.text, "Never edit main checkout");
        assert.notInclude(postCompact1.text, "Decision: keep Cedar.");
        assert.notInclude(postCompact1.text, "Context check:");
        assert.isBelow(Buffer.byteLength(postCompact1.text, "utf8"), 2_000);
        yield* postCompact1.delivered;

        // Next turn after compact refresh is 0 bytes when unchanged.
        const postCompact2 = yield* readContext(thread, { ...delivery, usedTokens: 28_000 });
        assert.strictEqual(postCompact2.text, "");
        yield* postCompact2.delivered;

        // A Solo that finished during the last turn was absent from its prompt.
        yield* sql`
          INSERT INTO orchestration_v2_projection_subagents (
            subagent_id, thread_id, parent_node_id, provider, origin, status,
            child_thread_id, started_at, completed_at, updated_at, payload_json
          ) VALUES ('task-late', ${thread.id}, 'node-r1', 'codex', 'app_owned', 'completed',
            'thread-child-late', '2026-11-24T11:50:00.000Z', '2026-11-24T12:00:04.000Z',
            '2026-11-24T12:00:04.000Z', ${JSON.stringify({ result: "Signing blocked. Approve?" })})
        `;
        yield* sql`
          UPDATE orchestration_v2_projection_run_attempts
          SET payload_json = ${JSON.stringify({
            nativeThreadId: delivery.nativeThreadId,
            startedAt: "2026-11-24T12:00:03.000Z",
            completedAt: "2026-11-24T12:00:05.000Z",
            captainContextDiagnostics: { transportOutcome: "delivered", mode: "full" },
          })}
          WHERE attempt_id = 'attempt-r1'
        `;
        const readAfterRestart = yield* makeReadCaptainTurnContext;
        const restarted = yield* readAfterRestart(thread, { ...delivery, usedTokens: 30_000 });
        assert.include(restarted.text, "Session continued.");
        assert.include(restarted.text, "Read-only:");
        assert.include(restarted.text, "Verify checkout fix");
        assert.notInclude(restarted.text, "Duet profile:");
        assert.include(restarted.text, "Respect workspace permissions");
        assert.notInclude(restarted.text, "Old pre-restart report body.");
        assert.include(restarted.text, "Verify checkout fix");
        assert.include(restarted.text, "Which certificate?");
        assert.include(restarted.text, "Signing blocked. Approve?");
        assert.notInclude(restarted.text, "just compacted");
        assert.isBelow(Buffer.byteLength(restarted.text, "utf8"), 2_000);
        yield* restarted.revoke;
        const retry = yield* readAfterRestart(thread, delivery);
        assert.include(retry.text, "Which certificate?");
        assert.include(retry.text, "Signing blocked. Approve?");
        assert.notInclude(retry.text, "Old pre-restart report body.");
        assert.include(retry.text, "Read-only:");

        yield* retry.delivered;
        yield* service.update({ captainId: captain.id, coordinatorOnly: false });
        const direct = yield* readAfterRestart(thread, { ...delivery, usedTokens: 20_000 });
        assert.include(direct.text, "Do your project work directly");
        assert.notInclude(direct.text, "Read-only:");
        yield* direct.delivered;
        yield* service.update({ captainId: captain.id, coordinatorOnly: true });
        const restricted = yield* readAfterRestart(thread, { ...delivery, usedTokens: 10_000 });
        assert.include(restricted.text, "Read-only:");
        assert.notInclude(restricted.text, "Do your project work directly");

        // Legacy native history without captainContextDiagnostics is also detected via persisted user turns.
        const legacyNative = "native-legacy-no-diag";
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES ('msg-legacy', ${thread.id}, 'user', 0,
            '2026-11-24T12:01:00.000Z', '2026-11-24T12:01:00.000Z',
            ${JSON.stringify({ text: "Continue legacy session" })})
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
          ) VALUES ('run-legacy', ${thread.id}, 2, 'codex', ${delivery.providerThreadId}, 'completed',
            '2026-11-24T12:01:00.000Z', '2026-11-24T12:01:01.000Z',
            ${JSON.stringify({ userMessageId: "msg-legacy" })})
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_run_attempts (
            attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
            provider_thread_id, provider_turn_id, status, payload_json
          ) VALUES ('attempt-legacy', ${thread.id}, 'run-legacy', 1, 'node-legacy', 'codex',
            ${delivery.providerThreadId}, 'turn-legacy', 'completed',
            ${JSON.stringify({
              nativeThreadId: legacyNative,
              startedAt: "2026-11-24T12:01:00.000Z",
              completedAt: "2026-11-24T12:01:01.000Z",
            })})
        `;
        // A report finishing at the exact legacy offer timestamp is NOT silently suppressed.
        yield* sql`
          INSERT INTO orchestration_v2_projection_subagents (
            subagent_id, thread_id, parent_node_id, provider, origin, status,
            child_thread_id, started_at, completed_at, updated_at, payload_json
          ) VALUES ('task-equal-ts', ${thread.id}, 'node-legacy', 'codex', 'app_owned', 'completed',
            'thread-child-eq', '2026-11-24T12:00:30.000Z', '2026-11-24T12:01:00.000Z',
            '2026-11-24T12:01:00.000Z', ${JSON.stringify({ title: "Equal-ms review", result: "Equal-ms report body." })})
        `;
        const legacyTurn = yield* readAfterRestart(thread, {
          ...delivery,
          nativeThreadId: legacyNative,
          usedTokens: 32_000,
        });
        assert.include(legacyTurn.text, "Session continued.");
        assert.include(legacyTurn.text, "Verify checkout fix");
        assert.include(legacyTurn.text, "Equal-ms report body.");
        assert.notInclude(legacyTurn.text, "Duet profile:");
        assert.include(legacyTurn.text, "Which certificate?");
        assert.isBelow(Buffer.byteLength(legacyTurn.text, "utf8"), 2_000);

        // Delegated Solo crew rules: full once, compact refresh on compaction.
        const soloThread = {
          id: ThreadId.make("solo-child-compact"),
          lineage: {
            parentThreadId: captain.primaryThreadId,
            relationshipToParent: "subagent" as const,
          },
        };
        const crew1 = yield* readContext(soloThread, delivery);
        assert.isFalse("developerContext" in crew1);
        assert.include(crew1.text, "Run focused tests before reporting.");
        yield* crew1.delivered;
        const crew2 = yield* readContext(soloThread, delivery);
        assert.strictEqual(crew2.text, "");
      }).pipe(Effect.provide(layer));
    }),
);
