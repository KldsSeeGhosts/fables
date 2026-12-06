import { expect, it } from "vite-plus/test";

import { assistantBylineMessageRuns } from "./assistantByline.logic";
import type { ThreadFeedRow } from "./pending-thread-feed";

const message = (id: string, role: "user" | "assistant", runId: string | null) =>
  ({ type: "message", id: `row-${id}`, message: { id, role, runId } }) as unknown as ThreadFeedRow;

it("gives each run's first answer the byline and skips answers without a run", () => {
  const rows = [
    message("u1", "user", "run-a"),
    message("a1", "assistant", "run-a"),
    message("a2", "assistant", "run-a"),
    message("u2", "user", "run-b"),
    message("b1", "assistant", "run-b"),
    message("imported", "assistant", null),
  ];
  expect([...assistantBylineMessageRuns(rows)]).toEqual([
    ["a1", "run-a"],
    ["b1", "run-b"],
  ]);
});
