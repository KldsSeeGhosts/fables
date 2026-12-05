import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

const availableModels = [
  { modelId: "gemini-fixture-neon-high", name: "Gemini Fixture Neon (High)" },
  { modelId: "gemini-fixture-neon-xhigh", name: "Gemini Fixture Neon (Extra High)" },
  { modelId: "gemini-fixture-carbon-low", name: "Gemini Fixture Carbon (Low)" },
  { modelId: "gemini-fixture-carbon-medium", name: "Gemini Fixture Carbon (Medium)" },
  { modelId: "gemini-fixture-fixed", name: "Gemini Fixture Fixed" },
];
const currentModelId = availableModels[0].modelId;
const sessionId = "combined-model-fixture";
const setup = {
  models: { availableModels, currentModelId },
  modes: {
    currentModeId: "default",
    availableModes: [{ id: "default", name: "Default" }],
  },
};

for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  NodeFS.appendFileSync(process.env.T3_ACP_REQUEST_LOG_PATH, `${line}\n`);
  let result;
  switch (request.method) {
    case "initialize":
      result = {
        protocolVersion: 1,
        agentInfo: { name: "agy", version: "1.5.12" },
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      };
      break;
    case "authenticate":
      result = {};
      break;
    case "session/new":
      result = { ...setup, sessionId };
      break;
    case "session/resume":
      result = setup;
      break;
    case "session/set_model":
      if (availableModels.some(({ modelId }) => modelId === request.params.modelId)) result = {};
      break;
  }
  if (request.id === undefined) continue;
  process.stdout.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: request.id,
      ...(result === undefined
        ? { error: { code: -32602, message: "Unexpected fixture request" } }
        : { result }),
    })}\n`,
  );
}
