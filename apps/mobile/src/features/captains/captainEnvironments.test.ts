import {
  CaptainId,
  EnvironmentId,
  ThreadId,
  type Captain,
  type CaptainSnapshot,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import { threadKey } from "@t3tools/client-runtime/state/entities";

import {
  captainConversationForHeader,
  liveCaptainEnvironments,
  resolveCaptainEnvironments,
  threadListCaptainConversationKeys,
} from "./captainEnvironments";

const home = EnvironmentId.make("home");

const captain = (id: string, archivedAt: string | null = null): Captain => ({
  id: CaptainId.make(id),
  name: id,
  role: "",
  instructions: "",
  avatar: { preset: "circle", color: "blue" },
  scopedProjectIds: [],
  reportPolicy: "react",
  coordinatorOnly: false,
  kind: "duet",
  primaryThreadId: ThreadId.make(`captain:${id}:1`),
  earlierThreadIds: [],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  archivedAt,
});

const snapshot = (captains: ReadonlyArray<Captain>): CaptainSnapshot => ({
  captains,
  documents: [],
  memories: [],
});

const candidate = (captainsCapability: boolean | undefined, enabled = true) => [
  { environmentId: home, label: "Home", captainsCapability, enabled },
];

const resolve = (input: {
  readonly capability?: boolean | undefined;
  readonly readable?: boolean;
  readonly denied?: boolean;
  readonly enabled?: boolean;
  readonly includeArchived?: boolean;
  readonly live?: AsyncResult.AsyncResult<CaptainSnapshot, unknown>;
  readonly cached?: ReadonlyArray<Captain>;
}) => {
  const state = {
    candidates: candidate("capability" in input ? input.capability : true, input.enabled),
    readable: new Set(input.readable ? [home] : []),
    denied: new Set(input.denied ? [home] : []),
    live: input.live ? [{ environmentId: home, result: input.live }] : [],
    cached: new Map(input.cached ? [[home, input.cached]] : []),
    includeArchived: input.includeArchived ?? false,
  };
  return resolveCaptainEnvironments(state);
};

describe("resolveCaptainEnvironments", () => {
  it("draws cached Captains before the host has answered, so launch starts in the Duet shell", () => {
    const [environment] = resolve({ capability: undefined, cached: [captain("ye")] });
    expect(environment?.status).toBe("loading");
    expect(environment?.snapshot).toBeNull();
    expect(environment?.captains.map(({ id }) => id)).toEqual(["ye"]);
  });

  it("keeps cached Captains while the live list loads", () => {
    const [environment] = resolve({
      readable: true,
      live: AsyncResult.initial(true),
      cached: [captain("ye"), captain("old", "2026-11-02T00:00:00.000Z")],
    });
    expect(environment?.captains.map(({ id }) => id)).toEqual(["ye"]);
  });

  it("keeps cached Duets when read scope arrives before capability", () => {
    const cached = [captain("ye")];
    const [environment] = resolve({ readable: true, capability: undefined, cached });
    expect(environment).toMatchObject({ status: "loading", snapshot: null, captains: cached });
  });

  it("hides cached Home rows until their connection is re-enabled", () => {
    const cached = [captain("ye")];
    expect(
      resolve({ enabled: false, readable: true, cached }).flatMap(({ captains }) => captains),
    ).toEqual([]);
    expect(resolve({ enabled: true, readable: true, cached })[0]?.captains).toEqual(cached);
  });

  it("omits a disabled connection from Inbox and Tasks instead of reporting it as loading", () => {
    const cached = [captain("ye")];
    expect(resolve({ enabled: false, cached }).map(({ status }) => status)).toEqual([]);
    expect(resolve({ enabled: true, cached }).map(({ status }) => status)).toEqual(["loading"]);
    expect(liveCaptainEnvironments(candidate(true, false), new Set([home]))).toEqual([]);
  });

  it("replaces the cached list once the live one arrives", () => {
    const [environment] = resolve({
      readable: true,
      live: AsyncResult.success(snapshot([captain("comfy")])),
      cached: [captain("ye")],
    });
    expect(environment?.status).toBe("ready");
    expect(environment?.captains.map(({ id }) => id)).toEqual(["comfy"]);
  });

  it("keeps archived profiles in the snapshot and out of the Home list", () => {
    const archivedAt = "2026-11-02T00:00:00.000Z";
    const chorus = { ...captain("chorus", archivedAt), kind: "chorus" as const };
    const [environment] = resolve({
      readable: true,
      live: AsyncResult.success(snapshot([captain("old", archivedAt), chorus])),
    });
    expect(environment?.captains).toEqual([]);
    expect(environment?.snapshot?.captains).toContain(chorus);
  });

  it("hides archived Duet and Chorus conversations in Threads even during search", () => {
    const archivedAt = "2026-11-02T00:00:00.000Z";
    const duet = {
      ...captain("duet", archivedAt),
      earlierThreadIds: [ThreadId.make("captain:duet:0")],
    };
    const chorus = { ...captain("chorus", archivedAt), kind: "chorus" as const };
    const active = captain("ye");
    const captains = [duet, chorus, active];
    const archivedKeys = [
      chorus.primaryThreadId,
      ...duet.earlierThreadIds,
      duet.primaryThreadId,
    ].map((threadId) => threadKey({ environmentId: home, threadId }));
    const activeKey = threadKey({ environmentId: home, threadId: active.primaryThreadId });
    for (const source of [
      { readable: true, live: AsyncResult.success(snapshot(captains)) },
      { cached: captains },
    ]) {
      const environments = resolve({ ...source, includeArchived: true });
      expect(threadListCaptainConversationKeys(environments, "all").split("\n")).toEqual([
        ...archivedKeys,
        activeKey,
      ]);
      expect(threadListCaptainConversationKeys(environments, "archived").split("\n")).toEqual(
        archivedKeys,
      );
    }
  });

  it("drops cached Captains when the host denies reading them or does not run Captains", () => {
    expect(resolve({ denied: true, cached: [captain("ye")] })).toEqual([]);
    expect(resolve({ capability: false, cached: [captain("ye")] })).toEqual([]);
  });

  it("leaves out an unanswered host with nothing cached", () => {
    expect(resolve({ capability: undefined })).toEqual([]);
  });
});

describe("liveCaptainEnvironments", () => {
  it("subscribes only to readable hosts that run Captains", () => {
    expect(liveCaptainEnvironments(candidate(true), new Set([home]))).toHaveLength(1);
    expect(liveCaptainEnvironments(candidate(undefined), new Set([home]))).toHaveLength(0);
    expect(liveCaptainEnvironments(candidate(true), new Set())).toHaveLength(0);
  });
});

it("shows the conversation hero for Duets and Chorus history but keeps other threads' headers", () => {
  const earlier = ThreadId.make("captain:chorus:0");
  const duet = captain("duet");
  const chorus = { ...captain("chorus"), kind: "chorus" as const, earlierThreadIds: [earlier] };
  const archived = captain("archived", "2026-11-02T00:00:00.000Z");
  const captains = [duet, chorus, archived];
  expect(captainConversationForHeader(captains, duet.primaryThreadId)).toBe(duet);
  expect(captainConversationForHeader(captains, earlier)).toBe(chorus);
  expect(captainConversationForHeader(captains, archived.primaryThreadId)).toBe(archived);
  expect(captainConversationForHeader(captains, ThreadId.make("solo:chorus"))).toBeNull();
  expect(captainConversationForHeader(captains, ThreadId.make("ordinary"))).toBeNull();
});
