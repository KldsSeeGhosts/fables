import type {
  OrchestrationV2AppThread,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- synchronous fingerprint inside the dispatch transaction
import * as NodeCrypto from "node:crypto";

export function soloRevision(
  thread: Pick<OrchestrationV2AppThread, "id" | "linkOrigin" | "delegatedFrom">,
  request: OrchestrationV2RuntimeRequest,
  item: OrchestrationV2TurnItem,
) {
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify([thread.id, thread.linkOrigin, thread.delegatedFrom, request, item]))
    .digest("hex");
}
