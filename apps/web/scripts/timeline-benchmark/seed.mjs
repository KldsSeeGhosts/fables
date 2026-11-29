import * as NodeURL from "node:url";
import * as NodePath from "node:path";
import * as NodeFSP from "node:fs/promises";
import * as NodeChildProcess from "node:child_process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as EventSink from "../../../server/src/orchestration-v2/EventSink.ts";
import * as EventStore from "../../../server/src/orchestration-v2/EventStore.ts";
import * as ProjectStore from "../../../server/src/orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../../server/src/orchestration-v2/ProjectionStore.ts";
import * as OrchestrationEventStore from "../../../server/src/persistence/OrchestrationEventStore.ts";
import * as Sqlite from "../../../server/src/persistence/Sqlite.ts";
import {
  fleetProjectCreated,
  threadCreated,
} from "../../../server/integration/TransferBudgetV2Fixture.integration.ts";
import { prepareHome } from "../../../../scripts/scenarios/start-app.ts";

process.chdir(NodeURL.fileURLToPath(new URL("../../../..", import.meta.url)));
const root = NodePath.resolve(".t3/audit-24");
const base = NodePath.resolve(root, "template");
const workspaceRoot = NodePath.resolve(root, "project");
if (
  !(await NodeFSP.stat(NodePath.resolve(workspaceRoot, ".git")).then(
    () => true,
    () => false,
  ))
) {
  const git = (...args) => NodeChildProcess.execFileSync("git", args, { cwd: workspaceRoot });
  const commit = (message) =>
    git(
      "-c",
      "user.name=Benchmark",
      "-c",
      "user.email=bench@example.invalid",
      "commit",
      "-qm",
      message,
    );
  await NodeFSP.mkdir(NodePath.resolve(workspaceRoot, "src"), { recursive: true });
  git("init", "-q", "-b", "main");
  await NodeFSP.writeFile(NodePath.resolve(workspaceRoot, "README.md"), "# Timeline benchmark\n");
  git("add", "README.md");
  commit("fixture");
  git("switch", "-qc", "timeline-fixture");
  for (let file = 0; file < 40; file++) {
    const content = Array.from(
      { length: 64 },
      (_, line) => `export const value${line} = ${file + line};\n`,
    ).join("");
    await NodeFSP.writeFile(
      NodePath.resolve(workspaceRoot, "src", `module${String(file).padStart(2, "0")}.ts`),
      content,
    );
  }
  git("add", "src");
  commit("diff");
}

const modelSelection = { instanceId: "devReplay", model: "showcase" };
await Effect.runPromise(prepareHome(base).pipe(Effect.provide(NodeServices.layer)));
const settingsPath = NodePath.resolve(base, "userdata/settings.json");
const settings = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8"));
settings.providerInstances.devReplay = {
  displayName: "Replay (dev)",
  driver: "acpRegistry",
  config: {
    source: "local",
    commandPath: process.execPath,
    commandArgs: [NodePath.resolve("apps/server/scripts/dev-replay-agent.ts")],
  },
};
await NodeFSP.writeFile(settingsPath, JSON.stringify(settings));

function batch(threadId, index) {
  const runId = `run:thread:${threadId}:ordinal:${index + 1}`;
  const nodeId = `node:run:${encodeURIComponent(runId)}:root`;
  const occurredAt = DateTime.makeUnsafe(Date.UTC(2026, 5, 2, 0, 2 * index));
  const userMessageId = `${threadId}-${index}-prompt`;
  const common = {
    threadId,
    runId,
    nodeId,
    occurredAt,
    driver: "acpRegistry",
    providerInstanceId: "devReplay",
  };
  const run = {
    id: runId,
    threadId,
    ordinal: index + 1,
    providerInstanceId: "devReplay",
    modelSelection,
    providerThreadId: null,
    userMessageId,
    rootNodeId: nodeId,
    activeAttemptId: null,
    status: "running",
    requestedAt: occurredAt,
    startedAt: occurredAt,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  const events = [{ ...common, id: `${runId}-created`, type: "run.created", payload: run }];
  const item = (id, ordinal) => ({
    id,
    threadId,
    runId,
    nodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: null,
    startedAt: occurredAt,
    completedAt: occurredAt,
    updatedAt: occurredAt,
  });
  const pushMessage = (id, role, text, ordinal) => {
    const createdBy = role === "user" ? "user" : "agent";
    events.push({
      ...common,
      id: `${id}-message`,
      type: "message.updated",
      payload: {
        id,
        threadId,
        runId,
        nodeId,
        role,
        text,
        attachments: [],
        streaming: false,
        createdAt: occurredAt,
        updatedAt: occurredAt,
        createdBy,
        creationSource: "web",
      },
    });
    events.push({
      ...common,
      id: `${id}-item`,
      type: "turn-item.updated",
      payload: {
        ...item(`${id}-row`, ordinal),
        messageId: id,
        text,
        ...(role === "user"
          ? {
              type: "user_message",
              createdBy,
              creationSource: "web",
              inputIntent: "turn_start",
              attachments: [],
            }
          : { type: "assistant_message", streaming: false }),
      },
    });
  };
  pushMessage(userMessageId, "user", `Timeline fixture turn ${index + 1}, ${threadId}`, 1);
  for (let row = 0; row < 14; row++) {
    const label = index === 3 && row === 3 ? "offscreen-needle" : `fixture-${index}-${row}`;
    const markdown =
      row % 7 === 0
        ? `${label}\n\n\`\`\`typescript\n${Array.from({ length: 20 }, (_, n) => `const value${n} = ${n};`).join("\n")}\n\`\`\``
        : `Inspected ${label} and checked the render output for this step.`;
    pushMessage(`${threadId}-${index}-${row}`, "assistant", markdown, row + 2);
  }
  const commandId = `${threadId}-${index}-command`;
  events.push({
    ...common,
    id: `${commandId}-item`,
    type: "turn-item.updated",
    payload: {
      ...item(commandId, 16),
      type: "command_execution",
      title: "Inspect fixture files",
      input: "git diff --stat main",
      output: " src/module00.ts | 64 ++++++++++\n".repeat(80),
      exitCode: 0,
    },
  });
  events.push({
    ...common,
    id: `${runId}-completed`,
    type: "run.updated",
    payload: { ...run, status: "completed", completedAt: occurredAt },
  });
  return events;
}
const layer = Layer.mergeAll(EventSink.layer, ProjectStore.layer).pipe(
  Layer.provideMerge(EventStore.layerFromOrchestrationEventStore),
  Layer.provideMerge(ProjectionStore.layer),
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provideMerge(Sqlite.layerFromPath(NodePath.resolve(base, "userdata/statev2.sqlite"))),
  Layer.provideMerge(NodeServices.layer),
);
await Effect.runPromise(
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const project = yield* ProjectStore.ProjectStoreV2;
    yield* project.apply({
      ...fleetProjectCreated,
      payload: { ...fleetProjectCreated.payload, workspaceRoot, title: "Timeline benchmark" },
    });
    for (const [id, title] of [
      ["audit-long-a", "Timeline Alpha"],
      ["audit-long-b", "Timeline Beta"],
    ]) {
      yield* sink.write({
        events: [
          threadCreated("acpRegistry", id, {
            title,
            runtimeMode: "approval-required",
            modelSelection,
            providerInstanceId: modelSelection.instanceId,
            branch: "timeline-fixture",
          }),
        ],
      });
      for (let index = 0; index < 140; index++) {
        yield* sink.write({ events: batch(id, index) });
      }
      console.log(`Seeded ${title}: 140 turns, 2,240 projected items`);
    }
  }).pipe(Effect.provide(layer)),
);
