// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Fixture handles ACP stdio and intercepts the native fetch boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  RouteDeliveryInput,
  RouteReceiptBatchInput,
  RouteReceiptInput,
  routeDeliveryTool,
  routeReceiptBatchTool,
  routeReceiptTool,
} from "../../src/captains/chorusRouteProtocol.ts";

const RouteCall = Schema.Struct({
  method: Schema.Literal("tools/call"),
  params: Schema.Union([
    Schema.Struct({ name: Schema.Literal(routeDeliveryTool), arguments: RouteDeliveryInput }),
    Schema.Struct({ name: Schema.Literal(routeReceiptTool), arguments: RouteReceiptInput }),
    Schema.Struct({
      name: Schema.Literal(routeReceiptBatchTool),
      arguments: RouteReceiptBatchInput,
    }),
  ]),
});
const decodeRouteCall = Schema.decodeOption(Schema.fromJsonString(RouteCall));

export function routeCall(body: string) {
  return Option.getOrUndefined(decodeRouteCall(body))?.params;
}

export const crashMessage = "Crash the Chorus before the delivery fetch.";
export const beforeDelivery = "before-delivery-fetch";

const fixture = new URL(import.meta.url).searchParams;
if (import.meta.main) {
  const credentialFile = process.argv[2];
  const { T3_ACP_MCP_AUTHORIZATION: authorization, T3CODE_THREAD_ID: threadId } = process.env;
  const lineInput = NodeReadline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const model = { modelId: "parked", name: "Parked test turn" };
  lineInput.on("line", (line) => {
    const { id, method } = JSON.parse(line) as { id?: number; method: string };
    if (id === undefined) return;
    const reply = (result: object) =>
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
    switch (method) {
      case "initialize":
        return reply({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
      case "session/new":
        return reply({
          sessionId: NodeCrypto.randomUUID(),
          models: { currentModelId: model.modelId, availableModels: [model] },
        });
      case "session/prompt": {
        if (!credentialFile || !authorization || !threadId?.startsWith("captain:chorus:")) {
          throw new Error("The parked provider needs an isolated Chorus thread credential.");
        }
        const temp = `${credentialFile}.${NodeCrypto.randomUUID()}`;
        NodeFS.writeFileSync(temp, JSON.stringify({ authorization, threadId }), { mode: 0o600 });
        NodeFS.renameSync(temp, credentialFile);
        // Keep the turn active so the source's MCP write checks remain in force throughout the drill.
        return;
      }
      default:
        process.stdout.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          })}\n`,
        );
    }
  });
}

if (fixture.has("crash")) {
  const realFetch = globalThis.fetch;
  // Park only the crash scenario at the fetch boundary, before the native client opens a socket.
  globalThis.fetch = (input, init) => {
    const body = init?.body;
    if (
      input instanceof URL &&
      input.pathname === "/mcp" &&
      (typeof body === "string" || body instanceof Uint8Array)
    ) {
      const call = routeCall(typeof body === "string" ? body : new TextDecoder().decode(body));
      if (call?.name === routeDeliveryTool && call.arguments.message === crashMessage) {
        process.send?.({ kind: beforeDelivery, requestId: call.arguments.requestId });
        return new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        });
      }
    }
    return realFetch(input, init);
  };
}
