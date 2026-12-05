import { assert, it } from "@effect/vitest";
import {
  CaptainId,
  EnvironmentId,
  fleetProjectIdForProject,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type Captain,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as CaptainStore from "./CaptainStore.ts";
import { assertChorusProjectUncovered } from "./captainDelegation.ts";

const layer = CaptainStore.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));
const here = EnvironmentId.make("environment-here");
const there = EnvironmentId.make("environment-there");
const project = ProjectId.make("project:one");
const second = ProjectId.make("project:two");

const captain = (
  id: string,
  scopedProjectIds: ReadonlyArray<ProjectId>,
  archivedAt: string | null = null,
): Captain => ({
  id: CaptainId.make(id),
  primaryThreadId: ThreadId.make(`captain:${id}:0`),
  earlierThreadIds: [],
  name: id,
  role: "Coordinator",
  instructions: "",
  avatar: { preset: "compass", color: "violet" },
  scopedProjectIds,
  reportPolicy: "react",
  coordinatorOnly: true,
  kind: "duet",
  createdAt: "2026-11-24T10:00:00.000Z",
  updatedAt: "2026-11-24T10:00:00.000Z",
  archivedAt,
});

const seedProject = (id: ProjectId, title: string = id) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
    INSERT INTO projection_projects (
      project_id, title, has_custom_title, workspace_root, default_model_selection_json,
      default_thread_env_mode, auto_pull, favicon_path, project_icon_json, scripts_json,
      tracked_folders_json, pinned_at, archived_at, created_at, updated_at, deleted_at
    ) VALUES (
      ${id}, ${title}, 0, ${`/work/${id}`}, NULL, NULL, 1, NULL, NULL, '[]', '[]', NULL, NULL,
      '2026-11-24T10:00:00.000Z', '2026-11-24T10:00:00.000Z', NULL
    )
  `,
  );

it.effect(
  "infers one scoped owner, leaves overlap and empty scope unowned, and transfers with a receipt",
  () =>
    Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      yield* seedProject(project);
      yield* seedProject(second);
      yield* store.save(captain("owner", [project]));
      yield* store.save(captain("overlap", [second]));
      yield* store.save(captain("overlap-two", [second]));
      yield* store.save(captain("everything", []));
      yield* store.reconcileFleetProjects(here);

      const rows = yield* store.listFleetProjects(here);
      const owned = rows.find((row) => row.projectId === project);
      const overlapping = rows.find((row) => row.projectId === second);
      assert.equal(owned?.owner?.environmentId, here);
      assert.equal(owned?.owner?.captainId, "owner");
      assert.equal(owned?.revision, 1);
      assert.equal(overlapping?.owner, null);
      assert.equal(overlapping?.revision, 0);
      assert.equal(owned?.fleetProjectId, fleetProjectIdForProject(here, project));
      assert.equal(overlapping?.ownerStatus, "conflict");
      assert.deepEqual(overlapping?.candidateCaptainIds, ["overlap", "overlap-two"]);
      assert.include(
        (yield* Effect.flip(assertChorusProjectUncovered(store, project, here))).message,
        `Route this with duet_send to owner on ${here}`,
      );
      assert.include(
        (yield* Effect.flip(assertChorusProjectUncovered(store, second, here))).message,
        "Choose an owner before execution",
      );

      const stale = yield* store
        .changeFleetProjectOwnership(here, {
          _tag: "assign",
          projectId: project,
          owner: { environmentId: there, captainId: "receiver" },
          expectedRevision: 0,
        })
        .pipe(Effect.flip);
      assert.equal(stale._tag, "CaptainError");
      if (stale._tag === "CaptainError") assert.equal(stale.code, "conflict");

      const moved = yield* store.changeFleetProjectOwnership(here, {
        _tag: "assign",
        projectId: project,
        owner: { environmentId: there, captainId: "receiver" },
        expectedRevision: 1,
      });
      assert.equal(moved.revision, 2);
      assert.equal(moved.fleetProjectId, owned?.fleetProjectId);
      assert.deepEqual(moved.transfer, {
        from: { environmentId: here, captainId: "owner" },
        to: { environmentId: there, captainId: "receiver" },
        reviewer: { environmentId: there, captainId: "receiver" },
        revision: 2,
        transferredAt: moved.updatedAt,
      });
      const returned = yield* store.changeFleetProjectOwnership(here, {
        _tag: "assign",
        projectId: project,
        owner: { environmentId: here, captainId: "owner" },
        expectedRevision: moved.revision,
      });
      assert.deepEqual(returned.transfer?.from, moved.owner);
      assert.deepEqual(returned.transfer?.reviewer, owned?.owner);
      yield* store.save(captain("owner", [project], "2026-11-24T11:00:00.000Z"));
      assert.equal((yield* store.listFleetProjects(here, project))[0]?.ownerStatus, "unavailable");
      yield* store.remove(CaptainId.make("owner"));
      assert.equal((yield* store.listFleetProjects(here, project))[0]?.ownerStatus, "unavailable");
      const cleared = yield* store.changeFleetProjectOwnership(here, {
        _tag: "assign",
        projectId: project,
        owner: null,
        expectedRevision: returned.revision,
      });
      assert.deepEqual(cleared.transfer?.reviewer, returned.owner);
      assert.equal(cleared.transfer?.to, null);
      yield* store.reconcileFleetProjects(here);
      yield* assertChorusProjectUncovered(store, project, here);
      const sql = yield* SqlClient.SqlClient;
      const receipts = yield* sql<{ readonly revision: number }>`
      SELECT revision FROM fleet_project_ownership_receipts
      WHERE project_id = ${project} ORDER BY revision
    `;
      assert.deepEqual(
        receipts.map((row) => row.revision),
        [2, 3, 4],
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("infers the owner of a never-assigned project scoped after its first reconcile", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    yield* seedProject(project);
    yield* seedProject(second);
    yield* store.reconcileFleetProjects(here);
    yield* store.save(captain("later", [project]));
    const cleared = yield* store.changeFleetProjectOwnership(here, {
      _tag: "assign",
      projectId: second,
      owner: null,
      expectedRevision: 0,
    });
    yield* store.save(captain("explicitly-unassigned", [second]));
    yield* store.reconcileFleetProjects(here);

    const [scoped] = yield* store.listFleetProjects(here, project);
    assert.equal(scoped?.owner?.captainId, "later");
    assert.equal(scoped?.revision, 1);
    assert.include(
      (yield* Effect.flip(assertChorusProjectUncovered(store, project, here))).message,
      "Route this with duet_send to later",
    );
    const [unassigned] = yield* store.listFleetProjects(here, second);
    assert.equal(unassigned?.owner, null);
    assert.equal(unassigned?.revision, cleared.revision);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps identical local project IDs separate until linking an unassigned replica", () =>
  Effect.gen(function* () {
    const [authoritative] = yield* Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      yield* seedProject(project, "Shared title");
      yield* store.save(captain("owner", [project]));
      yield* store.reconcileFleetProjects(here);
      return yield* store.listFleetProjects(here, project);
    }).pipe(Effect.provide(Layer.fresh(layer)));
    yield* Effect.gen(function* () {
      const store = yield* CaptainStore.CaptainStore;
      yield* seedProject(project, "Shared title");
      yield* store.save(captain("empty-scope", []));
      yield* store.reconcileFleetProjects(there);
      const [independent] = yield* store.listFleetProjects(there, project);
      assert.notEqual(independent?.fleetProjectId, authoritative?.fleetProjectId);
      yield* assertChorusProjectUncovered(store, project, there);
      const linked = yield* store.changeFleetProjectOwnership(there, {
        _tag: "replica",
        projectId: project,
        expectedRevision: 0,
        replicaOf: { environmentId: here, projectId: project },
      });
      assert.equal(linked.fleetProjectId, authoritative?.fleetProjectId);
      assert.equal(linked.owner, null);
      assert.include(
        (yield* Effect.flip(assertChorusProjectUncovered(store, project, there))).message,
        "resolve ownership before starting work",
      );
      const secondOwner = yield* Effect.flip(
        store.changeFleetProjectOwnership(there, {
          _tag: "assign",
          projectId: project,
          expectedRevision: linked.revision,
          owner: { environmentId: there, captainId: "empty-scope" },
        }),
      );
      assert.equal(secondOwner.code, "conflict");
      const detached = yield* store.changeFleetProjectOwnership(there, {
        _tag: "replica",
        projectId: project,
        expectedRevision: linked.revision,
        replicaOf: null,
      });
      assert.equal(detached.fleetProjectId, independent?.fleetProjectId);
      assert.equal(detached.owner, null);
      yield* assertChorusProjectUncovered(store, project, there);
    }).pipe(Effect.provide(Layer.fresh(layer)));
  }),
);

it.effect(
  "migrates existing scope without rewriting its project, Duet, history or queued work",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* CaptainStore.CaptainStore;
      yield* runMigrations({ toMigrationInclusive: 134 });
      const profile = {
        ...captain("migration-owner", [project]),
        earlierThreadIds: [ThreadId.make("captain:migration-owner:old")],
      };
      yield* seedProject(project);
      yield* sql`
        INSERT INTO captains (
          id, name, role, instructions, avatar, primary_thread_id, earlier_thread_ids,
          scoped_project_ids, report_policy, coordinator_only, kind, created_at, updated_at
        ) VALUES (
          ${profile.id}, ${profile.name}, ${profile.role}, ${profile.instructions},
          ${JSON.stringify(profile.avatar)}, ${profile.primaryThreadId},
          ${JSON.stringify(profile.earlierThreadIds)}, ${JSON.stringify(profile.scopedProjectIds)},
          ${profile.reportPolicy}, ${Number(profile.coordinatorOnly)}, ${profile.kind},
          ${profile.createdAt}, ${profile.updatedAt}
        )
      `;
      for (const [id, status, ordinal] of [
        ["old", "completed", 1],
        ["next", "queued", 2],
      ] as const) {
        yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json
        ) VALUES (${id}, ${profile.primaryThreadId}, ${ordinal}, 'codex', ${status}, ${profile.createdAt}, '{}')
      `;
      }
      const projects = sql`SELECT * FROM projection_projects WHERE project_id = ${project}`;
      const captains = sql`SELECT * FROM captains WHERE id = ${profile.id}`;
      const runs = sql`SELECT * FROM orchestration_v2_projection_runs ORDER BY ordinal`;
      const before = yield* Effect.all([projects, captains, runs]);
      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 135 }), [
        [135, "FleetProjectOwnership"],
      ]);
      assert.deepEqual(yield* Effect.all([projects, captains, runs]), before);
      yield* store.reconcileFleetProjects(here);
      assert.deepEqual(yield* Effect.all([projects, captains, runs]), before);
      yield* runMigrations();
      yield* store.reconcileFleetProjects(here);
      assert.deepInclude(yield* store.requireCaptain(profile.id), profile);
      assert.deepInclude((yield* store.listFleetProjects(here, project))[0], {
        projectId: project,
        owner: { environmentId: here, captainId: profile.id },
        revision: 1,
      });
    }).pipe(
      Effect.provide(
        CaptainStore.layer.pipe(
          Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
        ),
      ),
    ),
);

it.effect("persists verified environment capabilities without credentials", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    const report = {
      environmentId: there,
      label: "Mac Studio",
      capabilities: {
        platform: { os: "darwin" as const, arch: "arm64" as const, machine: "mac-studio" as const },
        access: "auto" as const,
        providers: [
          {
            providerInstanceId: ProviderInstanceId.make("claude"),
            driverKind: ProviderDriverKind.make("claude"),
            models: [{ id: "claude-sonnet-4-6", label: "Sonnet" }],
            canRunChildTask: true,
            constraints: ["runtimeModes:auto,full-access"],
          },
        ],
        concurrencyBudget: 20,
        observedAt: "2026-11-24T10:00:00.000Z",
      },
    };
    yield* store.recordFleetEnvironmentCapabilities(report);
    assert.deepEqual(yield* store.listFleetEnvironmentCapabilities(), [report]);
  }).pipe(Effect.provide(layer)),
);
