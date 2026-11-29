import { CaptainId, EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  capability: true as boolean | undefined,
  canRead: true,
  phase: "connected",
  captains: null as unknown,
  snapshots: {} as Record<string, unknown>,
  subscriptions: [] as unknown[],
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => ({
    environment: { capabilities: { captains: true, captainScratchLineage: state.capability } },
  })) as never,
}));
vi.mock(import("../../state/server"), () => ({
  serverEnvironment: {
    configValueAtom: () => "config",
    captainScratchLineageLive: (target: { input: { conversationThreadId: string } }) => {
      state.subscriptions.push(target);
      return target.input.conversationThreadId;
    },
  } as never,
}));
vi.mock(import("../../state/session"), () => ({
  useEnvironmentScope: (() => state.canRead) as never,
}));
vi.mock(import("../../state/environments"), () => ({
  useEnvironment: (() => ({ connection: { phase: state.phase } })) as never,
}));
vi.mock(import("./useCaptain"), () => ({
  useCaptains: (() => ({ data: state.captains })) as never,
}));
vi.mock(import("../../state/query"), () => ({
  useEnvironmentQuery: ((atom: string | null) => {
    const data = atom === null ? null : (state.snapshots[atom] ?? null);
    return { data, isSuccess: data !== null, isPending: false };
  }) as never,
}));

import { render } from "../../../test/render";
import { useCaptainScratchLineage } from "./useCaptainScratchLineage";

const environmentId = EnvironmentId.make("environment");
const captainId = CaptainId.make("duet");
const current = ThreadId.make("captain:duet:1");
const earlier = ThreadId.make("captain:duet:0");

const entry = (conversationThreadId: ThreadId, title: string, statusAvailable = true) => ({
  origin: { environmentId, captainId, kind: "duet", threadId: conversationThreadId },
  destination: {
    environmentId: EnvironmentId.make("studio"),
    label: "Mac Studio",
    threadId: ThreadId.make(`scratch-${title}`),
    projectId: "scratch",
    link: "",
  },
  state: { title, status: "running", archived: false, pendingRequestKind: null },
  acceptedAt: "2026-11-29T10:00:00.000Z",
  lastConfirmedAt: "2026-11-29T10:05:00.000Z",
  statusAvailable,
});

function Probe(props: { readonly threadRef: ScopedThreadRef }) {
  const rows = useCaptainScratchLineage(props.threadRef);
  return (
    <ul>
      {rows.map((row) => (
        <li
          key={row.key}
        >{`${row.entry.state.title}:${row.status}:${row.live ? "live" : "last-known"}`}</li>
      ))}
    </ul>
  );
}

const rowsText = () =>
  Array.from(document.querySelectorAll("li"), (item) => item.textContent).join("|");

function setup() {
  state.capability = true;
  state.canRead = true;
  state.phase = "connected";
  state.captains = {
    captains: [{ id: captainId, primaryThreadId: current, earlierThreadIds: [earlier] }],
  };
  state.snapshots = {};
  state.subscriptions = [];
}

it("subscribes with the Captain and the displayed conversation, keeping attribution across a reset", async () => {
  setup();
  state.snapshots = {
    [earlier]: { entries: [entry(earlier, "old"), entry(current, "other")] },
    [current]: { entries: [entry(current, "new")] },
  };
  await using screen = await render(<Probe threadRef={{ environmentId, threadId: earlier }} />);

  expect(state.subscriptions).toContainEqual({
    environmentId,
    input: { captainId, conversationThreadId: earlier },
  });
  // An entry attributed to another conversation never shows in this one.
  expect(rowsText()).toBe("old:working:live");

  await screen.rerender(<Probe threadRef={{ environmentId, threadId: current }} />);
  expect(rowsText()).toBe("new:working:live");
});

it("does not subscribe without the capability or orchestration read access", async () => {
  setup();
  state.snapshots = { [current]: { entries: [entry(current, "new")] } };
  state.capability = undefined;
  await using screen = await render(<Probe threadRef={{ environmentId, threadId: current }} />);
  expect(state.subscriptions).toEqual([]);
  expect(rowsText()).toBe("");

  state.capability = true;
  state.canRead = false;
  await screen.rerender(<Probe threadRef={{ environmentId, threadId: current }} />);
  expect(state.subscriptions).toEqual([]);
  expect(rowsText()).toBe("");
});

it("keeps the last known status offline and through a reconnect until a new answer arrives", async () => {
  setup();
  const first = { entries: [entry(current, "new")] };
  state.snapshots = { [current]: first };
  const threadRef = { environmentId, threadId: current };
  await using screen = await render(<Probe threadRef={threadRef} />);
  expect(rowsText()).toBe("new:working:live");

  state.phase = "disconnected";
  await screen.rerender(<Probe threadRef={{ ...threadRef }} />);
  expect(rowsText()).toBe("new:working:last-known");

  // Reconnected, but still holding the snapshot from before the drop.
  state.phase = "connected";
  await screen.rerender(<Probe threadRef={{ ...threadRef }} />);
  expect(rowsText()).toBe("new:working:last-known");

  state.snapshots = { [current]: { entries: [entry(current, "new")] } };
  await screen.rerender(<Probe threadRef={{ ...threadRef }} />);
  expect(rowsText()).toBe("new:working:live");

  // The source itself can report that it could not confirm the destination recently.
  state.snapshots = { [current]: { entries: [entry(current, "new", false)] } };
  await screen.rerender(<Probe threadRef={{ ...threadRef }} />);
  expect(rowsText()).toBe("new:working:last-known");
});

it("ignores threads that are not a Captain conversation", async () => {
  setup();
  await using _screen = await render(
    <Probe threadRef={{ environmentId, threadId: ThreadId.make("ordinary") }} />,
  );
  expect(state.subscriptions).toEqual([]);
  expect(rowsText()).toBe("");
});
