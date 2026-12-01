import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";

import {
  Captain,
  CaptainContinuityResult,
  CaptainResetInput,
  CaptainSnapshot,
  captainEarlierConversations,
} from "./captain.ts";
import { CaptainPeerMessage } from "./captainPeer.ts";

const decodeCaptain = Schema.decodeUnknownSync(Captain);
const decodeContinuity = Schema.decodeUnknownSync(CaptainContinuityResult);
const decodeReset = Schema.decodeUnknownSync(CaptainResetInput);
const decodeCurrentSnapshot = Schema.decodeUnknownSync(CaptainSnapshot);
const encodeCurrentSnapshot = Schema.encodeSync(CaptainSnapshot);
const decodeLegacySnapshot = Schema.decodeUnknownSync(
  Schema.Struct({
    captains: CaptainSnapshot.fields.captains,
    documents: CaptainSnapshot.fields.documents,
    memories: CaptainSnapshot.fields.memories,
  }),
);

it("decodes Captain snapshots both with and without the fleet additions", () => {
  const legacy = { captains: [], documents: [], memories: [] };
  expect(decodeCurrentSnapshot(legacy)).toEqual(legacy);
  const current = decodeCurrentSnapshot({ ...legacy, fleetProjects: [], fleetEnvironments: [] });
  expect(current.fleetProjects).toEqual([]);
  expect(current.fleetEnvironments).toEqual([]);
  expect(decodeLegacySnapshot(encodeCurrentSnapshot(current))).toEqual(legacy);
});

it("marks stored peer messages as peer mail on decode", () => {
  const decode = Schema.decodeUnknownSync(CaptainPeerMessage);
  const legacy = {
    id: "a61096c7-e114-4c49-8354-30d684739c38",
    status: "delivered",
    sourceEnvironmentId: "studio",
    sourceThreadId: "captain:sender:0",
    sourceTitle: "Sender",
    recipientEnvironmentId: "office",
    recipientThreadId: "captain:release:0",
    recipientCaptainId: "release",
    recipientName: "Release",
    intent: "note",
    text: "Deploy finished.",
    createdAt: "2026-11-24T10:00:00.000Z",
  };
  expect(decode(legacy).origin).toBe("peer-mail");
  expect(() => decode({ ...legacy, origin: "user" })).toThrow();
});

it("decodes continuity metadata without exposing contents or dropping known documents", () => {
  expect(
    decodeContinuity({
      summary: {
        captainId: "maria",
        documents: [
          { name: "NOTES.md", hasContent: true, content: "Private notes" },
          { name: "FUTURE.md", hasContent: true },
        ],
        memoryCount: 2,
        essentialMemoryCount: 1,
        memories: ["Private memory"],
      },
    }),
  ).toEqual({
    summary: {
      captainId: "maria",
      documents: [{ name: "NOTES.md", hasContent: true }],
      memoryCount: 2,
      essentialMemoryCount: 1,
    },
  });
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

it("decodes captain snapshots across the 0.2.17 recovery boundary in both directions", () => {
  const oldFrame = { captains: [olderServerCaptain], documents: [], memories: [] };
  expect(decodeCurrentSnapshot(oldFrame).handoffRecoveries).toBeUndefined();
  const next = decodeCurrentSnapshot({
    ...oldFrame,
    handoffRecoveries: [
      {
        captainId: "maria",
        previousThreadId: "captain:maria:0",
        primaryThreadId: "captain:maria:1",
        reason: "manual",
        state: "pending",
        regenerationRequired: true,
        failureCode: null,
        failureMessage: null,
        factsGeneratedAt: null,
        attempts: 0,
        createdAt: olderServerCaptain.createdAt,
        updatedAt: olderServerCaptain.updatedAt,
      },
    ],
  });
  const wire = encodeCurrentSnapshot(next);
  expect(decodeLegacySnapshot(wire)).toEqual(decodeLegacySnapshot(oldFrame));
  const oldReset = { captainId: "maria", expectedThreadId: "captain:maria:0" };
  expect(decodeReset(oldReset)).toEqual(oldReset);
});
