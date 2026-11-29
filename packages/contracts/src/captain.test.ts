import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { Captain, CaptainSnapshot, captainEarlierConversations } from "./captain.ts";

const decodeCaptain = Schema.decodeUnknownSync(Captain);
const decodeSnapshot = Schema.decodeUnknownSync(CaptainSnapshot);
const encodeSnapshot = Schema.encodeSync(CaptainSnapshot);
const decodeLegacySnapshot = Schema.decodeUnknownSync(
  CaptainSnapshot.mapFields(
    ({ fleetProjects: _projects, fleetEnvironments: _environments, ...fields }) => fields,
  ),
);

it("decodes Captain snapshots both with and without the fleet additions", () => {
  const legacy = { captains: [], documents: [], memories: [] };
  expect(decodeSnapshot(legacy)).toEqual(legacy);
  const current = decodeSnapshot({ ...legacy, fleetProjects: [], fleetEnvironments: [] });
  expect(current.fleetProjects).toEqual([]);
  expect(decodeLegacySnapshot(encodeSnapshot(current))).toEqual(legacy);
});

const olderServerCaptain = {
  id: "maria",
  name: "Maria",
  role: "Coordinator",
  instructions: "",
  avatar: { preset: "compass", color: "violet" },
  scopedProjectIds: [],
  reportPolicy: "react",
  primaryThreadId: "captain:maria:0",
  earlierThreadIds: [],
  createdAt: "2026-11-24T12:00:00.000Z",
  updatedAt: "2026-11-24T12:00:00.000Z",
  archivedAt: null,
};

describe("Captain", () => {
  it("decodes a Captain from a server before Chorus as a non-coordinating Duet", () => {
    const decoded = decodeCaptain(olderServerCaptain);
    expect(decoded.coordinatorOnly).toBe(false);
    expect(decoded.kind).toBe("duet");
    expect(decodeCaptain({ ...olderServerCaptain, coordinatorOnly: true }).coordinatorOnly).toBe(
      true,
    );
    expect(decodeCaptain({ ...olderServerCaptain, kind: "chorus" }).kind).toBe("chorus");
  });

  it("decodes Captains without end reasons and derives manual endings", () => {
    const decoded = decodeCaptain({
      ...olderServerCaptain,
      earlierThreadIds: ["captain:maria:0"],
      primaryThreadId: "captain:maria:1",
    });
    expect(decoded.earlierThreadEndReasons).toBeUndefined();
    expect(captainEarlierConversations(decoded)).toEqual([
      { threadId: "captain:maria:0", endReason: "manual" },
    ]);
  });

  it("keeps end reasons aligned with earlier conversations", () => {
    const decoded = decodeCaptain({
      ...olderServerCaptain,
      earlierThreadIds: ["captain:maria:0", "captain:maria:1"],
      earlierThreadEndReasons: ["context_overflow", "threshold"],
      primaryThreadId: "captain:maria:2",
    });
    expect(captainEarlierConversations(decoded)).toEqual([
      { threadId: "captain:maria:0", endReason: "context_overflow" },
      { threadId: "captain:maria:1", endReason: "threshold" },
    ]);
  });
});
