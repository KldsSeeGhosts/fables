import { CaptainId, EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { presentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { selectSoloRequestTargets } from "./soloRequests.ts";

const environmentId = EnvironmentId.make("duet-host");
const parent = { environmentId, threadId: ThreadId.make("captain:release:0") };

it("keeps a side chat's request, which the Duet no longer shows anywhere else", () => {
  const requestId = RuntimeRequestId.make("side-chat-approval");
  const sideChat = presentThreadShell(environmentId, {
    ...v2ThreadShell,
    id: ThreadId.make("side-chat"),
    title: "Side chat",
    lineage: { ...v2ThreadShell.lineage, parentThreadId: parent.threadId, sideChat: true },
    pendingRuntimeRequest: {
      id: requestId,
      kind: "command",
      createdAt: DateTime.makeUnsafe("2026-11-30T20:00:00Z"),
    },
  });

  expect(
    selectSoloRequestTargets({
      parent,
      captainId: CaptainId.make("release"),
      children: [sideChat],
      assignments: null,
    }).map(({ thread, request }) => ({ thread, request: request?.id })),
  ).toEqual([
    { thread: { environmentId, threadId: ThreadId.make("side-chat") }, request: requestId },
  ]);
});
