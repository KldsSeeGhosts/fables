import { assert, it } from "@effect/vitest";
import {
  CaptainId,
  EnvironmentId,
  FleetProjectId,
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
import * as CaptainStore from "./CaptainStore.ts";

const layer = CaptainStore.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));
const here = EnvironmentId.make("environment-here");
const there = EnvironmentId.make("environment-there");
const project = ProjectId.make("project:one");
const second = ProjectId.make("project:two");

const captain = (id: string, scopedProjectIds: ReadonlyArray<ProjectId>, archivedAt: string | null = null): Captain => ({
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

const seedProject = (id: ProjectId, title = id) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) => sql`
    INSERT INTO projection_projects (
      project_id, title, has_custom_title, workspace_root, default_model_selection_json,
      default_thread_env_mode, auto_pull, favicon_path, project_icon_json, scripts_json,
      tracked_folders_json, pinned_at, archived_at, created_at, updated_at, deleted_at
    ) VALUES (
      ${id}, ${title}, 0, ${`/work/${id}`}, NULL, NULL, 1, NULL, NULL, '[]', '[]', NULL, NULL,
      '2026-11-24T10:00:00.000Z', '2026-11-24T10:00:00.000Z', NULL
    )
  `);

it.effect("infers one scoped owner, leaves overlap and empty scope unowned, and transfers with a receipt", () =>
  Effect.gen(function* () {
    const store = yield* CaptainStore.CaptainStore;
    yield* seedProject(project);
    yield* seedProject(second);
    yield* store.save(captain("owner", [project]));
    yield* store.save(captain("overlap", [second]));
    yield* store.save(captain("overlap-two", [second]));
    yield* store.save(captain("everything", []));
    yield* store.reconcileFleetProjects(here);

    const rows = yield* store.listFleetProjects();
    const owned = rows.find((row) => row.projectId === project);
    const overlapping = rows.find((row) => row.projectId === second);
    assert.equal(owned?.owner?.environmentId, here);
    assert.equal(owned?.owner?.captainId, "owner");
    assert.equal(owned?.revision, 1);
    assert.equal(overlapping?.owner, null);
    assert.equal(overlapping?.revision, 0);
    assert.equal(owned?.fleetProjectId, `project:${project}`);

    const stale = yield* store.assignFleetProjectOwner({
      projectId: project,
      owner: { environmentId: there, captainId: "receiver" },
      expectedRevision: 0,
    }).pipe(Effect.flip);
    assert.equal(stale._tag, "CaptainError");
    if (stale._tag === "CaptainError") assert.equal(stale.code, "conflict");

    const moved = yield* store.assignFleetProjectOwner({
      projectId: project,
      fleetProjectId: FleetProjectId.make("repo:github.com/acme/fables"),
      owner: { environmentId: there, captainId: "receiver" },
      expectedRevision: 1,
    });
    assert.equal(moved.revision, 2);
    assert.equal(moved.fleetProjectId, "repo:github.com/acme/fables");
    assert.deepEqual(moved.transfer, {
      from: { environmentId: here, captainId: "owner" },
      to: { environmentId: there, captainId: "receiver" },
      revision: 2,
      transferredAt: moved.updatedAt,
    });
  }).pipe(Effect.provide(layer)),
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
        providers: [{
          providerInstanceId: ProviderInstanceId.make("claude"),
          driverKind: ProviderDriverKind.make("claude"),
          models: [{ id: "claude-sonnet-4-6", label: "Sonnet" }],
          canRunChildTask: true,
          constraints: ["runtimeModes:auto,full-access"],
        }],
        concurrencyBudget: 20,
        observedAt: "2026-11-24T10:00:00.000Z",
      },
    };
    yield* store.recordFleetEnvironmentCapabilities(report);
    assert.deepEqual(yield* store.listFleetEnvironmentCapabilities(), [report]);
  }).pipe(Effect.provide(layer)),
);
