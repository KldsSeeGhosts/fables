import { ProviderDriverKind, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as EventSink from "../../src/orchestration-v2/EventSink.ts";
import * as EventStore from "../../src/orchestration-v2/EventStore.ts";
import * as ProjectStore from "../../src/orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../src/orchestration-v2/ProjectionStore.ts";
import * as OrchestrationEventStore from "../../src/persistence/OrchestrationEventStore.ts";
import * as Sqlite from "../../src/persistence/Sqlite.ts";
import {
  fleetProjectCreated,
  shellFleetEvents,
  threadCreated,
  turnEvents,
} from "../TransferBudgetV2Fixture.integration.ts";

export const replay = { instanceId: ProviderInstanceId.make("fleetReplay"), model: "showcase" };
export const activeId = (index: number) => ThreadId.make(`fleet-active-${index}`);
export const activeCount = 32;
export const historyId = ThreadId.make("fleet-history");
const provider = ProviderDriverKind.make("codex");
const archivedCount = 160;
const duetCount = 8;
const routeCount = 24;
const stamp = "2026-06-04T00:00:00.000Z";

export const seedFleet = Effect.fn("FleetBaseline.seed")(function* (input: {
  readonly db: string;
  readonly workspace: string;
  readonly chorus: boolean;
}) {
  return yield* Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const sql = yield* SqlClient.SqlClient;
    yield* projects.apply({
      ...fleetProjectCreated,
      payload: { ...fleetProjectCreated.payload, workspaceRoot: input.workspace },
    });
    const settled = shellFleetEvents(provider);
    const archived = Array.from({ length: archivedCount }, (_, index) =>
      threadCreated(provider, ThreadId.make(`fleet-archived-${index}`), {
        title: `Archived thread ${index}`,
        archivedAt: DateTime.makeUnsafe(stamp),
      }),
    );
    yield* sink.write({
      events: [
        ...settled,
        ...archived,
        threadCreated(provider, historyId),
        ...Array.from({ length: activeCount }, (_, index) =>
          threadCreated(provider, activeId(index), {
            title: `Fleet work ${index}`,
            providerInstanceId: replay.instanceId,
            modelSelection: replay,
          }),
        ),
      ],
    });
    for (let index = 0; index < 24; index++) {
      yield* sink.write({ events: turnEvents(provider, index, false, historyId) });
    }
    for (const thread of archived.slice(0, 24)) {
      for (let index = 0; index < 3; index++) {
        yield* sink.write({ events: turnEvents(provider, index, false, thread.threadId) });
      }
    }
    const environment = input.chorus ? "fleet-peer" : "fleet-main";
    const kind = input.chorus ? "chorus" : "duet";
    const profile = (index: number) => `${environment}-profile-${index}`;
    const captainThread = (index: number) => ThreadId.make(`${environment}-home-${index}`);
    for (let index = 0; index < (input.chorus ? 1 : duetCount); index++) {
      yield* sink.write({ events: [threadCreated(provider, captainThread(index))] });
      yield* sql`
        INSERT INTO captains
          (id, name, role, instructions, avatar, primary_thread_id, scoped_project_ids,
           report_policy, created_at, updated_at, kind)
        VALUES (
          ${profile(index)}, ${`${kind} ${index}`}, '', '', '{"preset":"circle","color":"blue"}',
          ${captainThread(index)}, '[]', 'ignore', ${stamp}, ${stamp}, ${kind}
        )
      `;
    }
    if (input.chorus) {
      for (let index = 0; index < routeCount; index++) {
        yield* sql`
          INSERT INTO chorus_remote_routes
            (environment_id, message_id, source_captain_id, thread_id, duet_name, run_id, status,
             last_seen_status, terminal, delivered, checked_at, sent_at)
          VALUES (
            'fleet-main', ${`fleet-route-${index}`}, ${profile(0)},
            ${ThreadId.make(`fleet-main-home-${index % duetCount}`)}, ${`duet ${index % duetCount}`},
            ${`fleet-route-run-${index}`}, 'completed', 'completed', 1, 1, ${stamp}, ${stamp}
          )
        `;
      }
    }
    const threadRows = yield* sql<{ readonly threads: number; readonly archived: number }>`
      SELECT COUNT(*) AS threads, COUNT(archived_at) AS archived
      FROM orchestration_v2_projection_threads
    `;
    return {
      ...threadRows[0]!,
      duets: input.chorus ? 0 : duetCount,
      chorus: input.chorus ? 1 : 0,
      settledRemoteRoutes: input.chorus ? routeCount : 0,
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(EventSink.layer, ProjectStore.layer).pipe(
        Layer.provideMerge(EventStore.layerFromOrchestrationEventStore),
        Layer.provideMerge(ProjectionStore.layer),
        Layer.provideMerge(OrchestrationEventStore.layer),
        Layer.provideMerge(Sqlite.layerFromPath(input.db)),
      ),
    ),
  );
});
